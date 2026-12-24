//! One designer for one theme file (lib/server.js createStudio): keeps the file published into T3 Code's
//! themes folder, serves the designer page and its API under the hub's /d/<n>/, pushes changes over SSE,
//! and reloads when another editor changes the file.
use super::http::{self, js_str, ok, send};
use super::page;
use crate::core::host::{self, Publisher, PublishResult};
use crate::core::t3assets::{self, T3Css};
use crate::core::theme;
use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::Response;
use base64::Engine;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::sync::{broadcast, mpsc};

pub type Log = Arc<dyn Fn(&str) + Send + Sync>;
const BODY_LIMIT: usize = 24 * 1024 * 1024;

struct State {
    text: String,
    publisher: Publisher,
    live: bool,
    last: PublishResult,
    undo: Vec<String>,
    redo: Vec<String>,
    /// T3 Code's current theme: None = not known yet (left out of messages), Some(Null) = none
    active: Option<Value>,
}

pub struct Studio {
    pub file: PathBuf,
    pub token: String,
    base_dir: PathBuf,
    themes_dir: PathBuf,
    pause_file: PathBuf,
    cli: Option<PathBuf>,
    origin: String,
    log: Log,
    t3: Option<T3Css>,
    state: Mutex<State>,
    tx: Mutex<Option<broadcast::Sender<String>>>,
    watchers: Mutex<Vec<notify::RecommendedWatcher>>,
    assets_watched: Mutex<bool>,
}

fn built_msg(st: &State) -> Value {
    let r = &st.last;
    json!({
        "type": "built",
        "diagnostics": r.analysis.diagnostics,
        "stats": r.analysis.built.stats,
        "published": r.published, "live": st.live, "ok": r.ok,
        "message": r.message,
    })
}

fn b64(v: Option<&Value>) -> Vec<u8> {
    // Buffer.from(s, "base64") skips characters outside the alphabet and doesn't need padding
    let s: String = js_str(v).chars().filter(|c| c.is_ascii_alphanumeric() || *c == '+' || *c == '/' || *c == '-' || *c == '_').map(|c| match c {
        '-' => '+',
        '_' => '/',
        c => c,
    }).collect();
    let s = if s.len() % 4 == 1 { &s[..s.len() - 1] } else { &s[..] };
    base64::engine::general_purpose::STANDARD_NO_PAD.decode(s).unwrap_or_default()
}

/// The pushed messages, ending at the first gap: a page that fell behind reconnects and reads the whole state
/// again instead of going on without the edits it missed.
fn pushed(rx: broadcast::Receiver<String>) -> impl futures_util::Stream<Item = String> {
    use tokio_stream::StreamExt;
    tokio_stream::wrappers::BroadcastStream::new(rx).map_while(|m| m.ok())
}

impl Studio {
    /// `base` is the absolute URL of the mount point without a trailing slash (http://127.0.0.1:1234/d/3).
    pub fn create(file: PathBuf, pause_file: PathBuf, themes_dir: PathBuf, cli: Option<PathBuf>, base: String, log: Log) -> Result<Arc<Studio>, String> {
        let base_dir = file.parent().map(Path::to_path_buf).unwrap_or_default();
        let text = std::fs::read_to_string(&file).map_err(|e| format!("{}: {}", file.display(), e))?;
        let mut publisher = Publisher::new(themes_dir.clone());
        let live = !pause_file.try_exists().map_err(|e| e.to_string())?;
        let last = publisher.publish_if(&text, &base_dir, live);
        let t3 = t3assets::ensure_t3_css();
        if let Some(t) = &t3 {
            log(&format!("T3 Code 스타일시트: {}", t.source.display()));
        }
        let (tx, _) = broadcast::channel(256);
        let studio = Arc::new(Studio {
            file,
            token: http::random_token(),
            base_dir,
            themes_dir, pause_file,
            cli,
            origin: base,
            log,
            t3,
            state: Mutex::new(State { text, publisher, live, last, undo: vec![], redo: vec![], active: None }),
            tx: Mutex::new(Some(tx)),
            watchers: Mutex::new(vec![]),
            assets_watched: Mutex::new(false),
        });
        studio.watch_file();
        studio.watch_assets();
        // which theme T3 Code is showing right now (so the UI can say whether edits are live)
        let weak = Arc::downgrade(&studio);
        let cli = studio.cli.clone();
        tokio::spawn(async move {
            let a = host::active_theme(cli.as_deref()).await;
            if let Some(s) = weak.upgrade() {
                let v = a.map(Value::from).unwrap_or(Value::Null);
                s.state.lock().unwrap().active = Some(v.clone());
                s.broadcast(&json!({ "type": "active", "active": v }));
            }
        });
        Ok(studio)
    }

    pub fn url(&self, extra: &str) -> String {
        format!("{}/?t={}{}", self.origin, self.token, extra)
    }

    /// The published theme id (for the hub's same-id warning).
    pub fn last_id(&self) -> String {
        self.state.lock().unwrap().last.id.clone()
    }

    fn broadcast(&self, msg: &Value) {
        if let Some(tx) = self.tx.lock().unwrap().as_ref() {
            let _ = tx.send(msg.to_string());
        }
    }

    fn bg_url(&self, id: &str) -> Value {
        match host::bg_file(&self.themes_dir, id) {
            Some(f) => {
                let ms = std::fs::metadata(&f).map(|m| http::mtime_ms(&m)).unwrap_or(0.0);
                // `mtimeMs | 0` in the old code: only a cache buster
                Value::from(format!("{}/f/{}/bg?v={}", self.origin, self.token, (ms as i64) as i32))
            }
            None => Value::Null,
        }
    }

    fn assets(&self, st: &State) -> Value {
        serde_json::to_value(host::list_assets(&self.base_dir, Some(&st.last.analysis.built.stats))).unwrap_or(Value::Null)
    }

    fn state_msg(&self, st: &State, kind: &str) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("type".into(), kind.into());
        m.insert("model".into(), serde_json::to_value(&st.last.analysis.model).unwrap_or(Value::Null));
        m.insert("built".into(), built_msg(&st));
        m.insert("assets".into(), self.assets(st));
        m.insert("bgUrl".into(), self.bg_url(&st.last.id));
        m.insert("assetBase".into(), format!("{}/f/{}/", self.origin, self.token).into());
        m.insert("fileName".into(), self.file.to_string_lossy().into_owned().into());
        m.insert("text".into(), st.text.clone().into());
        m.insert("monaco".into(), page::has_monaco().into());
        m.insert(
            "t3CssUrl".into(),
            self.t3.as_ref().map(|t| Value::from(format!("{}/f/{}/t3/{}", self.origin, self.token, t.css))).unwrap_or(Value::Null),
        );
        if let Some(a) = &st.active {
            m.insert("active".into(), a.clone());
        }
        m.insert("t3Prefs".into(), host::t3_prefs(&host::t3_home()));
        Value::Object(m)
    }

    fn republish(&self, st: &mut State) {
        st.last = st.publisher.publish_if(&st.text, &self.base_dir, st.live);
        if st.last.published {
            (self.log)(&format!("↻ {} {}.json 갱신", clock(), st.last.id));
        } else if !st.last.ok {
            let errs: Vec<&str> = st.last.analysis.diagnostics.iter().filter(|d| d.severity == "error").map(|d| d.message.as_str()).collect();
            (self.log)(&format!("✕ {}: {}", st.last.message, errs.join(" / ")));
        }
    }

    /// `from`: the page that asked (its own id), so the other pages of this file (the designer, its panel windows)
    /// pick the change up from the broadcast and the one that made it doesn't apply it twice
    fn set_text(&self, st: &mut State, next: String, history: bool, from: &Value) -> Result<(), String> {
        if next == st.text {
            self.republish(st);
            return Ok(());
        }
        // Commit the in-memory state only after the file accepts the edit.
        host::replace_file(&self.file, next.as_bytes()).map_err(|e| e.to_string())?;
        if history {
            let prev = st.text.clone();
            st.undo.push(prev);
            if st.undo.len() > 200 {
                st.undo.remove(0);
            }
            st.redo.clear();
        }
        st.text = next;
        self.republish(st);
        self.broadcast(&json!({
            "type": "text", "text": st.text, "from": from,
            "model": serde_json::to_value(&st.last.analysis.model).unwrap_or(Value::Null), "built": built_msg(&st),
        }));
        Ok(())
    }

    // ------------------------------------------------------------ file watching
    /// Calls `f` once things settle `ms` after the last event from `watch`.
    fn debounce(self: &Arc<Self>, dir: &Path, ms: u64, f: fn(&Studio)) -> bool {
        use notify::Watcher;
        let (etx, mut erx) = mpsc::unbounded_channel::<()>();
        let mut w = match notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(ev) = res {
                if !ev.paths.is_empty() && !matches!(ev.kind, notify::EventKind::Access(_)) {
                    let _ = etx.send(());
                }
            }
        }) {
            Ok(w) => w,
            Err(_) => return false,
        };
        if w.watch(dir, notify::RecursiveMode::NonRecursive).is_err() {
            return false;
        }
        self.watchers.lock().unwrap().push(w);
        let weak: Weak<Studio> = Arc::downgrade(self);
        tokio::spawn(async move {
            while erx.recv().await.is_some() {
                loop {
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_millis(ms)) => break,
                        more = erx.recv() => if more.is_none() { return },
                    }
                }
                match weak.upgrade() {
                    Some(s) => f(&s),
                    None => return,
                }
            }
        });
        true
    }

    /// external edits (any text editor) → reload
    fn watch_file(self: &Arc<Self>) {
        let dir = self.base_dir.clone();
        self.debounce(&dir, 120, |s| {
            // Read under the lock: text read before one of our own saves would undo that save here.
            let mut st = s.state.lock().unwrap();
            let Ok(disk) = std::fs::read_to_string(&s.file) else { return };
            if disk != st.text {
                let prev = std::mem::replace(&mut st.text, disk);
                st.undo.push(prev);
                st.redo.clear();
                s.republish(&mut st);
                let msg = s.state_msg(&st, "model");
                drop(st);
                s.broadcast(&msg);
            }
        });
    }

    fn watch_assets(self: &Arc<Self>) {
        let adir = self.base_dir.join("assets");
        let mut watched = self.assets_watched.lock().unwrap();
        if *watched || !adir.is_dir() {
            return;
        }
        *watched = self.debounce(&adir, 150, |s| {
            let mut st = s.state.lock().unwrap();
            s.republish(&mut st);
            let msg = json!({ "type": "assets", "assets": s.assets(&st), "built": built_msg(&st) });
            drop(st);
            s.broadcast(&msg);
        });
    }

    pub fn close(&self) {
        self.tx.lock().unwrap().take();
        self.watchers.lock().unwrap().clear();
    }

    // ------------------------------------------------------------ http
    async fn api(self: &Arc<Self>, route: &str, b: Value) -> Result<Value, String> {
        let s = self;
        match route {
            "GET /api/fonts" => {
                // Scan on demand, outside the async executor and the document lock.
                static FAMILIES: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
                tokio::task::spawn_blocking(|| {
                    let names = FAMILIES.get_or_init(|| {
                        let mut db = fontdb::Database::new();
                        db.load_system_fonts();
                        let mut names = std::collections::BTreeSet::new();
                        for face in db.faces() {
                            for (name, _) in &face.families {
                                let name = name.trim();
                                if !name.is_empty() && !name.contains(['"', '\\', '{', '}', ';']) && !name.chars().any(char::is_control) {
                                    names.insert(name.to_owned());
                                }
                            }
                        }
                        names.into_iter().collect()
                    });
                    json!({ "families": names })
                }).await.map_err(|_| "설치된 글꼴을 불러오지 못했습니다.".to_string())
            }
            "GET /api/state" => {
                let st = s.state.lock().unwrap();
                Ok(s.state_msg(&st, "init"))
            }
            "POST /api/update" => {
                let model = host::clean_model(b.get("model").unwrap_or(&Value::Null));
                let mut st = s.state.lock().unwrap();
                s.set_text(&mut st, theme::serialize(&model), true, b.get("client").unwrap_or(&Value::Null))?;
                Ok(built_msg(&st))
            }
            // the code panel: the whole file as typed
            "POST /api/text" => {
                let Some(Value::String(text)) = b.get("text") else { return Err("text가 없습니다".into()) };
                let mut st = s.state.lock().unwrap();
                s.set_text(&mut st, text.clone(), true, b.get("client").unwrap_or(&Value::Null))?;
                Ok(s.state_msg(&st, "model"))
            }
            "POST /api/asset" => {
                let added = host::add_asset(&s.base_dir, &js_str(b.get("name")), &b64(b.get("data")))?;
                s.watch_assets();
                let mut st = s.state.lock().unwrap();
                s.republish(&mut st);
                Ok(json!({ "type": "assets", "added": added, "assets": s.assets(&st), "built": built_msg(&st) }))
            }
            "POST /api/asset-delete" => {
                host::delete_asset(&s.base_dir, &js_str(b.get("name")))?;
                let mut st = s.state.lock().unwrap();
                s.republish(&mut st);
                Ok(json!({ "type": "assets", "assets": s.assets(&st), "built": built_msg(&st) }))
            }
            "POST /api/bg" => {
                let st = s.state.lock().unwrap();
                if !st.live { return Err("배경 이미지를 변경하려면 실시간 반영을 켜 주세요.".into()); }
                let id = st.last.id.clone();
                host::set_background(&s.themes_dir, &id, &js_str(b.get("name")), &b64(b.get("data")))?;
                s.broadcast(&json!({ "type": "toast", "text": "테마 배경 이미지를 저장했습니다" }));
                // the other pages of this file (a panel window set it, the designer's canvas shows it)
                s.broadcast(&json!({ "type": "bg", "bgUrl": s.bg_url(&id) }));
                Ok(json!({ "type": "bg", "bgUrl": s.bg_url(&id) }))
            }
            "POST /api/bg-delete" => {
                let st = s.state.lock().unwrap();
                if !st.live { return Err("배경 이미지를 변경하려면 실시간 반영을 켜 주세요.".into()); }
                let id = st.last.id.clone();
                host::remove_background(&s.themes_dir, &id);
                s.broadcast(&json!({ "type": "bg", "bgUrl": null }));
                Ok(json!({ "type": "bg", "bgUrl": null }))
            }
            "POST /api/live" => {
                let live = b["live"].as_bool().ok_or("실시간 반영 설정을 확인해 주세요.")?;
                let mut st = s.state.lock().unwrap();
                if live != st.live {
                    if live {
                        std::fs::remove_file(&s.pause_file).map_err(|e| e.to_string())?;
                    } else {
                        host::write_atomic(&s.pause_file, b"paused").map_err(|e| e.to_string())?;
                    }
                    st.live = live;
                    s.republish(&mut st);
                    s.broadcast(&built_msg(&st));
                }
                Ok(built_msg(&st))
            }
            "POST /api/apply" => {
                let (ok, id, name) = {
                    let st = s.state.lock().unwrap();
                    if !st.live { return Err("실시간 반영을 켠 뒤 적용해 주세요.".into()); }
                    (st.last.ok, st.last.id.clone(), st.last.analysis.model.meta.name.clone())
                };
                if !ok {
                    return Err("오류를 먼저 고쳐야 적용할 수 있습니다".into());
                }
                host::run_cli(&["theme", "set", &id], s.cli.as_deref()).await?;
                s.state.lock().unwrap().active = Some(Value::from(id.clone()));
                s.broadcast(&json!({ "type": "active", "active": id }));
                let label = if name.is_empty() { id.clone() } else { name };
                Ok(json!({ "type": "toast", "text": format!("T3 Code 테마를 '{}'(으)로 바꿨습니다", label) }))
            }
            "POST /api/active" => {
                let a = host::active_theme(s.cli.as_deref()).await.map(Value::from).unwrap_or(Value::Null);
                s.state.lock().unwrap().active = Some(a.clone());
                Ok(json!({ "type": "active", "active": a, "t3Prefs": host::t3_prefs(&host::t3_home()) }))
            }
            "POST /api/undo" => {
                let mut st = s.state.lock().unwrap();
                let Some(prev) = st.undo.last().cloned() else { return Ok(json!({ "type": "toast", "text": "더 되돌릴 작업이 없습니다" })) };
                let cur = st.text.clone();
                s.set_text(&mut st, prev, false, b.get("client").unwrap_or(&Value::Null))?;
                st.undo.pop();
                st.redo.push(cur);
                Ok(s.state_msg(&st, "model"))
            }
            "POST /api/redo" => {
                let mut st = s.state.lock().unwrap();
                let Some(next) = st.redo.last().cloned() else { return Ok(json!({ "type": "toast", "text": "다시 실행할 작업이 없습니다" })) };
                let cur = st.text.clone();
                s.set_text(&mut st, next, false, b.get("client").unwrap_or(&Value::Null))?;
                st.redo.pop();
                st.undo.push(cur);
                Ok(s.state_msg(&st, "model"))
            }
            _ => Err("\u{0}".into()),
        }
    }

    fn file_route(&self, rest: &str) -> Response {
        if rest == "bg" {
            let id = self.state.lock().unwrap().last.id.clone();
            return http::send_file(host::bg_file(&self.themes_dir, &id).as_deref());
        }
        if let Some(m) = rest.strip_prefix("monaco/") {
            if let Some(data) = page::monaco_file(m) {
                let ext = m.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
                return send(StatusCode::OK, data.into_owned(), http::mime_for(&ext));
            }
            if page::has_monaco() {
                return http::not_found();
            }
        }
        if let Some(name) = rest.strip_prefix("t3/") {
            if let Some(t3) = &self.t3 {
                if !name.is_empty() && !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-') {
                    return http::send_file(Some(&t3.dir.join(name)));
                }
            }
        }
        match rest.strip_prefix("assets/") {
            Some(name) if !name.is_empty() && !name.contains(['/', '\\']) && !name.starts_with('.') => {
                http::send_file(Some(&self.base_dir.join("assets").join(name)))
            }
            _ => http::not_found(),
        }
    }

    fn events(&self) -> Response {
        let Some(rx) = self.tx.lock().unwrap().as_ref().map(|t| t.subscribe()) else { return http::not_found() };
        use futures_util::StreamExt;
        let hi = futures_util::stream::once(async { Ok::<Bytes, std::convert::Infallible>(Bytes::from_static(b": hi\n\n")) });
        let msgs = pushed(rx).map(|s| Ok::<Bytes, std::convert::Infallible>(Bytes::from(format!("data: {}\n\n", s))));
        let mut r = send(StatusCode::OK, Body::from_stream(hi.chain(msgs)), "text/event-stream");
        r.headers_mut().insert("connection", axum::http::HeaderValue::from_static("keep-alive"));
        r
    }

    /// `rel`: request path relative to the mount point ("/", "/api/state", "/f/<token>/…")
    pub async fn handle(self: Arc<Self>, method: Method, uri: Uri, rel: &str, headers: HeaderMap, body: Body) -> Response {
        if method == Method::GET && rel == "/" {
            if http::query_param(&uri, "t").as_deref() != Some(self.token.as_str()) {
                return send(StatusCode::FORBIDDEN, "토큰이 필요합니다. 터미널에 표시된 주소로 열어 주세요.", http::TEXT);
            }
            return send(StatusCode::OK, page::designer_html(&self.token), http::HTML);
        }
        if method == Method::GET {
            if let Some(rest) = rel.strip_prefix("/f/") {
                if let Some((tok, rest)) = rest.split_once('/') {
                    if !tok.is_empty() && tok.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) {
                        if tok != self.token {
                            return http::error(StatusCode::FORBIDDEN, "bad token");
                        }
                        return match http::decode_component(rest) {
                            Ok(r) => self.file_route(&r),
                            Err(e) => http::error(StatusCode::BAD_REQUEST, &e),
                        };
                    }
                }
            }
        }
        if rel == "/api/events" {
            if http::query_param(&uri, "t").as_deref() != Some(self.token.as_str()) {
                return http::error(StatusCode::FORBIDDEN, "bad token");
            }
            return self.events();
        }
        let route = format!("{} {}", method, rel);
        if !ROUTES.contains(&route.as_str()) {
            return http::not_found();
        }
        if http::header_str(&headers, "x-token") != Some(self.token.as_str()) {
            return http::error(StatusCode::FORBIDDEN, "bad token");
        }
        let b = if method == Method::POST {
            match http::read_json(body, BODY_LIMIT).await {
                Ok(b) => b,
                Err(e) => return http::error(StatusCode::BAD_REQUEST, &e),
            }
        } else {
            json!({})
        };
        match self.api(&route, b).await {
            Ok(v) => ok(v),
            Err(e) => http::error(StatusCode::BAD_REQUEST, &e),
        }
    }
}

const ROUTES: &[&str] = &[
    "GET /api/fonts", "GET /api/state", "POST /api/update", "POST /api/text", "POST /api/asset", "POST /api/asset-delete", "POST /api/bg",
    "POST /api/bg-delete", "POST /api/live", "POST /api/apply", "POST /api/active", "POST /api/undo", "POST /api/redo",
];

/// toLocaleTimeString()-ish wall clock for the log
fn clock() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    // local offset isn't available without a time crate; the log only needs something readable
    let s = secs % 86400;
    format!("{:02}:{:02}:{:02} UTC", s / 3600, (s / 60) % 60, s % 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt;

    #[tokio::test]
    async fn a_page_that_fell_behind_is_disconnected() {
        let (tx, rx) = broadcast::channel(2);
        let behind = pushed(rx);
        for i in 0..5 {
            tx.send(i.to_string()).unwrap();
        }
        let next = pushed(tx.subscribe());
        tx.send("5".into()).unwrap();
        drop(tx);
        assert!(behind.collect::<Vec<_>>().await.is_empty());
        assert_eq!(next.collect::<Vec<_>>().await, ["5"]);
    }
}
