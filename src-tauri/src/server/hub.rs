//! The hub (lib/hub.js): one local server for the home screen (a small theme file manager) and every open
//! tab. Each open file gets its own Studio mounted under /d/<n>/, so all tabs share one origin.
use super::http::{self, js_index, js_str, ok, send};
use super::page;
use super::studio::{Log, Studio};
use crate::core::{data::data, host, model, names, theme};
use axum::body::Body;
use axum::extract::{Request, State as AxState};
use axum::http::{Method, StatusCode};
use axum::response::Response;
use serde_json::{json, Map, Value};
use sha1::{Digest, Sha1};
use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const RECENT_MAX: usize = 40;
const BODY_LIMIT: usize = 1024 * 1024;

pub type BoxFut<T> = Pin<Box<dyn Future<Output = T> + Send>>;
type PathHook = Box<dyn Fn(PathBuf) -> BoxFut<Result<(), String>> + Send + Sync>;

/// Desktop-only actions (the app provides them; the browser mode has none).
#[derive(Default)]
pub struct Hooks {
    pub pick_open: Option<Box<dyn Fn() -> BoxFut<Option<PathBuf>> + Send + Sync>>,
    pub reveal: Option<PathHook>,
    pub trash: Option<PathHook>,
    pub open_path: Option<PathHook>,
}

pub struct Options {
    pub themes_dir: Option<PathBuf>,
    pub work_dir: Option<PathBuf>,
    pub state_file: Option<PathBuf>,
    pub cli: Option<PathBuf>,
    pub port: u16,
    /// "win" | "mac" | "linux" when the page is the desktop app's title bar
    pub shell: Option<String>,
    pub open_on_start: Vec<PathBuf>,
    pub hooks: Hooks,
    pub log: Log,
}

struct Doc {
    n: u32,
    file: PathBuf,
    key: String,
    studio: Arc<Studio>,
}

struct Inner {
    store: Map<String, Value>,
    docs: BTreeMap<u32, Doc>,
    seq: u32,
}

pub struct Hub {
    pub themes_dir: PathBuf,
    pub work_dir: PathBuf,
    state_file: PathBuf,
    cli: Option<PathBuf>,
    token: String,
    shell: Option<String>,
    open_on_start: Vec<String>,
    hooks: Hooks,
    log: Log,
    port: std::sync::OnceLock<u16>,
    inner: Mutex<Inner>,
    /// T3 Code's current theme (the CLI is slow → cached 4 s; the lock also merges concurrent asks)
    active: tokio::sync::Mutex<(Option<Option<String>>, Option<Instant>)>,
}

pub struct HubHandle {
    pub url: String,
    pub port: u16,
    pub themes_dir: PathBuf,
    pub work_dir: PathBuf,
    pub hub: Arc<Hub>,
    shutdown: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

impl HubHandle {
    pub fn close(&self) {
        self.hub.close_all();
        if let Some(tx) = self.shutdown.lock().unwrap().take() {
            let _ = tx.send(());
        }
    }
}

// ---------------------------------------------------------------- paths
fn is_theme_file(p: &Path) -> bool {
    p.to_string_lossy().to_lowercase().ends_with(".t3theme.css")
}

fn path_key(p: &Path) -> String {
    let s = p.to_string_lossy().into_owned();
    if cfg!(windows) { s.to_lowercase() } else { s }
}

fn same_path(a: &Path, b: &Path) -> bool {
    path_key(a) == path_key(b)
}

/// path.resolve: absolute and normalized, without touching the disk
pub fn resolve(p: &Path) -> PathBuf {
    let abs = if p.is_absolute() { p.to_path_buf() } else { std::env::current_dir().unwrap_or_default().join(p) };
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            c => out.push(c.as_os_str()),
        }
    }
    out
}

/// fs.realpathSync.native (long path, real case), falling back to path.resolve
pub fn real_path(p: &Path) -> PathBuf {
    match std::fs::canonicalize(p) {
        Ok(c) => strip_verbatim(c),
        Err(_) => resolve(p),
    }
}

fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", rest));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    p
}

fn home_dir() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_default()
}

pub fn state_dir() -> PathBuf {
    if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| home_dir().join("AppData").join("Local")).join("t3-theme-studio")
    } else if cfg!(target_os = "macos") {
        home_dir().join("Library").join("Application Support").join("t3-theme-studio")
    } else {
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home_dir().join(".config")).join("t3-theme-studio")
    }
}

pub fn default_work_dir() -> PathBuf {
    home_dir().join("T3Themes")
}

fn ps(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

// ---------------------------------------------------------------- cards
/// Colors a card needs to draw a tiny T3 Code window.
fn swatch(mode: &str, colors: Option<&Map<String, Value>>) -> Value {
    let stock = data().stock.get(mode);
    let keys = ["canvas", "sidebar", "text", "textMuted", "accent", "messageSurface", "border", "codeBackground", "sidebarRowSelected"];
    let mut out = Map::new();
    for k in keys {
        let v = colors.and_then(|c| c.get(k)).cloned().or_else(|| stock.get(k).map(|s| Value::from(s.as_str())));
        out.insert(k.into(), v.unwrap_or(Value::Null));
    }
    Value::Object(out)
}

/// Card data for one .t3theme.css file (never fails).
pub fn describe_file(file: &Path) -> Value {
    let file_name = file.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let stem = strip_ext(&file_name);
    let mut m = Map::new();
    m.insert("file".into(), ps(file).into());
    m.insert("dir".into(), file.parent().map(ps).unwrap_or_default().into());
    m.insert("fileName".into(), file_name.clone().into());
    m.insert("name".into(), stem.clone().into());
    let Ok(meta) = std::fs::metadata(file) else {
        m.insert("exists".into(), false.into());
        return Value::Object(m);
    };
    m.insert("exists".into(), true.into());
    m.insert("mtime".into(), http::mtime_ms(&meta).into());
    match std::fs::read(file).map_err(|e| e.to_string()).and_then(|b| String::from_utf8(b).map_err(|e| e.to_string())) {
        Ok(text) => {
            let p = theme::parse(&text);
            let mode = if p.meta.appearance == "light" { "light" } else { "dark" };
            let other = if mode == "dark" { "light" } else { "dark" };
            let name = if !p.meta.name.is_empty() { p.meta.name.clone() } else if !p.meta.id.is_empty() { p.meta.id.clone() } else { stem };
            m.insert("id".into(), p.meta.id.clone().into());
            m.insert("name".into(), name.into());
            m.insert("appearance".into(), mode.into());
            let modes: Vec<&str> = if p.colors.get(other).is_empty() { vec![mode] } else { vec![mode, other] };
            m.insert("modes".into(), json!(modes));
            let colors: Map<String, Value> = p.colors.get(mode).iter().map(|(k, v)| (k.clone(), Value::from(v.as_str()))).collect();
            m.insert("swatch".into(), swatch(mode, Some(&colors)));
        }
        Err(e) => {
            m.insert("broken".into(), e.into());
        }
    }
    Value::Object(m)
}

fn strip_ext(file_name: &str) -> String {
    let lower = file_name.to_lowercase();
    if lower.ends_with(".t3theme.css") {
        file_name[..file_name.len() - ".t3theme.css".len()].to_string()
    } else {
        file_name.to_string()
    }
}

/// Card data for a theme T3 Code has installed (<themesDir>/<id>.json).
fn describe_installed(file: &Path) -> Option<Value> {
    let t: Value = serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()?;
    let id = file.file_stem()?.to_string_lossy().into_owned();
    let mode = if t.get("appearance").and_then(Value::as_str) == Some("light") { "light" } else { "dark" };
    let other = if mode == "dark" { "light" } else { "dark" };
    let has_variants = t.get("variants").and_then(Value::as_object).is_some_and(|v| !v.is_empty());
    let name = t.get("name").map(|v| js_str(Some(v))).filter(|s| !s.is_empty()).unwrap_or_else(|| id.clone());
    let mtime = std::fs::metadata(file).ok().map(|m| http::mtime_ms(&m))?;
    Some(json!({
        "id": id, "file": ps(file), "name": name, "appearance": mode, "mtime": mtime,
        "modes": if has_variants { json!([mode, other]) } else { json!([mode]) },
        "swatch": swatch(mode, t.get("colors").and_then(Value::as_object)),
    }))
}

fn mtime_of(v: &Value) -> f64 {
    v.get("mtime").and_then(Value::as_f64).unwrap_or(0.0)
}

fn str_of<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

impl Hub {
    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port.get().copied().unwrap_or(0))
    }

    // ------------------------------------------------------------ recent files
    fn recent(&self, inner: &Inner) -> Vec<(String, Value)> {
        inner.store.get("recent").and_then(Value::as_array).map(|a| {
            a.iter().filter_map(|r| Some((r.get("file")?.as_str()?.to_string(), r.get("at").cloned().unwrap_or(Value::Null)))).collect()
        }).unwrap_or_default()
    }

    fn save_store(&self, inner: &Inner) {
        if let Some(dir) = self.state_file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let text = serde_json::to_string_pretty(&Value::Object(inner.store.clone())).unwrap_or_default();
        let _ = host::write_atomic(&self.state_file, text.as_bytes());
    }

    fn touch_recent(&self, inner: &mut Inner, file: &Path) {
        let mut list = vec![json!({ "file": ps(file), "at": http::now_ms() as u64 })];
        for (f, at) in self.recent(inner) {
            if !same_path(Path::new(&f), file) {
                list.push(json!({ "file": f, "at": at }));
            }
        }
        list.truncate(RECENT_MAX);
        inner.store.insert("recent".into(), Value::Array(list));
        self.save_store(inner);
    }

    fn forget(&self, inner: &mut Inner, file: &Path) {
        let list: Vec<Value> = self.recent(inner).into_iter().filter(|(f, _)| !same_path(Path::new(f), file)).map(|(f, at)| json!({ "file": f, "at": at })).collect();
        inner.store.insert("recent".into(), Value::Array(list));
        self.save_store(inner);
    }

    async fn active_id(&self, force: bool) -> Option<String> {
        let mut a = self.active.lock().await;
        if !force {
            if let (Some(id), Some(at)) = (&a.0, a.1) {
                if at.elapsed() < Duration::from_millis(4000) {
                    return id.clone();
                }
            }
        }
        let id = host::active_theme(self.cli.as_deref()).await;
        *a = (Some(id.clone()), Some(Instant::now()));
        id
    }

    async fn set_active(&self, id: &str) {
        *self.active.lock().await = (Some(Some(id.to_string())), Some(Instant::now()));
    }

    // ------------------------------------------------------------ open documents (tabs)
    fn doc_info(&self, d: &Doc) -> Value {
        let mut info = Map::new();
        info.insert("n".into(), d.n.into());
        info.insert("file".into(), ps(&d.file).into());
        info.insert("url".into(), d.studio.url(&format!("&embed=1&k={}", d.key)).into());
        if let Value::Object(card) = describe_file(&d.file) {
            for (k, v) in card {
                info.insert(k, v);
            }
        }
        Value::Object(info)
    }

    pub fn open_doc(&self, file: &Path) -> Result<Value, String> {
        let file = real_path(file);
        if !is_theme_file(&file) {
            return Err(".t3theme.css 파일만 열 수 있습니다".into());
        }
        if !file.exists() {
            return Err(format!("파일이 없습니다: {}", file.display()));
        }
        let mut inner = self.inner.lock().unwrap();
        if let Some(n) = inner.docs.values().find(|d| same_path(&d.file, &file)).map(|d| d.n) {
            self.touch_recent(&mut inner, &file);
            return Ok(self.doc_info(&inner.docs[&n]));
        }
        inner.seq += 1;
        let n = inner.seq;
        let key = hex::encode(Sha1::digest(path_key(&file).as_bytes()))[..12].to_string();
        let pause_file = self.state_file.with_extension(format!("{key}.paused"));
        let studio = Studio::create(file.clone(), pause_file, self.themes_dir.clone(), self.cli.clone(), format!("{}/d/{}", self.origin(), n), self.log.clone())?;
        inner.docs.insert(n, Doc { n, file: file.clone(), key, studio: studio.clone() });
        self.touch_recent(&mut inner, &file);
        (self.log)(&format!("열림: {}", file.display()));
        let mut info = self.doc_info(&inner.docs[&n]);
        // two tabs publishing the same id would overwrite each other's <id>.json
        let id = studio.last_id();
        if !id.is_empty() {
            if let Some(twin) = inner.docs.values().find(|x| x.n != n && x.studio.last_id() == id) {
                info["warning"] = format!("'{}'도 같은 id({})를 씁니다. 두 탭이 같은 테마를 번갈아 덮어씁니다.", twin.file.display(), id).into();
            }
        }
        Ok(info)
    }

    fn close_doc(&self, inner: &mut Inner, n: u32) {
        if let Some(d) = inner.docs.remove(&n) {
            d.studio.close();
        }
    }

    fn close_all(&self) {
        let mut inner = self.inner.lock().unwrap();
        for d in inner.docs.values() {
            d.studio.close();
        }
        inner.docs.clear();
    }

    // ------------------------------------------------------------ listings
    fn list_dir(&self, dir: &Path) -> Vec<Value> {
        let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
        let mut out: Vec<Value> = rd.flatten().filter(|e| is_theme_file(Path::new(&e.file_name()))).map(|e| describe_file(&dir.join(e.file_name()))).collect();
        out.sort_by(|a, b| mtime_of(b).partial_cmp(&mtime_of(a)).unwrap_or(std::cmp::Ordering::Equal));
        out
    }

    fn known_ids(&self, inner: &Inner) -> std::collections::HashSet<String> {
        let mut ids: std::collections::HashSet<String> = data().reserved_ids.iter().cloned().collect();
        if let Ok(rd) = std::fs::read_dir(&self.themes_dir) {
            for e in rd.flatten() {
                let n = e.file_name().to_string_lossy().into_owned();
                if let Some(id) = n.strip_suffix(".json") {
                    ids.insert(id.to_string());
                }
            }
        }
        for c in self.list_dir(&self.work_dir) {
            let id = str_of(&c, "id");
            if !id.is_empty() {
                ids.insert(id.to_string());
            }
        }
        for (f, _) in self.recent(inner) {
            let c = describe_file(Path::new(&f));
            let id = str_of(&c, "id");
            if !id.is_empty() {
                ids.insert(id.to_string());
            }
        }
        ids
    }

    fn unique_id(&self, inner: &Inner, want: &str) -> String {
        let ids = self.known_ids(inner);
        let mut id = names::slug(want);
        if id.is_empty() {
            id = "my-theme".into();
        }
        if !theme::valid_id(&id) {
            id = format!("theme-{}", id);
        }
        if !ids.contains(&id) {
            return id;
        }
        (2..).map(|i| format!("{}-{}", id, i)).find(|c| !ids.contains(c)).unwrap()
    }

    fn unique_file(dir: &Path, stem: &str) -> PathBuf {
        let mut f = dir.join(format!("{}.t3theme.css", stem));
        let mut i = 2;
        while f.exists() {
            f = dir.join(format!("{}-{}.t3theme.css", stem, i));
            i += 1;
        }
        f
    }

    fn require_theme(file: &Value) -> Result<PathBuf, String> {
        let f = real_path(Path::new(&js_str(Some(file))));
        if !is_theme_file(&f) {
            return Err(".t3theme.css 파일만 다룰 수 있습니다".into());
        }
        Ok(f)
    }

    async fn home(&self) -> Value {
        let id = self.active_id(false).await;
        let inner = self.inner.lock().unwrap();
        let recent: Vec<Value> = self.recent(&inner).into_iter().map(|(f, at)| {
            let mut c = describe_file(Path::new(&f));
            c["openedAt"] = at;
            c
        }).collect();
        let mut installed: Vec<Value> = std::fs::read_dir(&self.themes_dir).map(|rd| {
            rd.flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".json")).filter_map(|e| describe_installed(&self.themes_dir.join(e.file_name()))).collect()
        }).unwrap_or_default();
        let work_files = self.list_dir(&self.work_dir);
        // link installed themes to a source file we know about, so "edit" opens that instead of importing again
        let sources: Vec<&Value> = recent.iter().chain(work_files.iter()).filter(|c| c.get("exists") == Some(&Value::Bool(true)) && !str_of(c, "id").is_empty()).collect();
        for t in installed.iter_mut() {
            if let Some(s) = sources.iter().find(|c| str_of(c, "id") == str_of(t, "id")) {
                t["source"] = s.get("file").cloned().unwrap_or(Value::Null);
            }
        }
        installed.sort_by(|a, b| mtime_of(b).partial_cmp(&mtime_of(a)).unwrap_or(std::cmp::Ordering::Equal));
        json!({
            "active": id, "themesDir": ps(&self.themes_dir), "homeDir": ps(&home_dir()), "recent": recent, "installed": installed,
            "work": { "dir": ps(&self.work_dir), "exists": self.work_dir.exists(), "files": work_files },
            "open": inner.docs.values().map(|d| self.doc_info(d)).collect::<Vec<_>>(),
            "desktop": { "pick": self.hooks.pick_open.is_some(), "reveal": self.hooks.reveal.is_some(), "trash": self.hooks.trash.is_some(), "openPath": self.hooks.open_path.is_some() },
        })
    }

    fn write_new(&self, file: &Path, text: &str) -> Result<(), String> {
        std::fs::create_dir_all(&self.work_dir).map_err(|e| e.to_string())?;
        std::fs::write(file, text).map_err(|e| e.to_string())?;
        names::write_guide(&self.work_dir, &self.themes_dir);
        Ok(())
    }

    fn need<'a, T>(hook: &'a Option<T>, what: &str) -> Result<&'a T, String> {
        hook.as_ref().ok_or_else(|| format!("{}는 데스크톱 앱에서만 할 수 있습니다", what))
    }

    async fn api(&self, route: &str, b: Value) -> Result<Value, String> {
        match route {
            "GET /api/home" => Ok(self.home().await),
            "POST /api/open" => self.open_doc(Path::new(&js_str(b.get("file")))),
            "POST /api/close" => {
                if let Some(n) = js_index(b.get("n")) {
                    let mut inner = self.inner.lock().unwrap();
                    self.close_doc(&mut inner, n as u32);
                }
                Ok(json!({ "ok": true }))
            }
            "POST /api/pick" => {
                let f = Self::need(&self.hooks.pick_open, "파일 고르기")?().await;
                match f {
                    Some(f) => self.open_doc(&f),
                    None => Ok(json!({ "canceled": true })),
                }
            }
            "POST /api/new" => {
                let appearance = if b.get("appearance").and_then(Value::as_str) == Some("light") { "light" } else { "dark" };
                let name_in = js_str(b.get("name"));
                let name = crate::core::text::utf16_prefix(crate::core::text::js_trim(&name_in), 80).to_string();
                let name = if name.is_empty() { "새 테마".to_string() } else { name };
                let file = {
                    let inner = self.inner.lock().unwrap();
                    let want = js_str(b.get("id"));
                    let id = self.unique_id(&inner, if want.is_empty() { &name } else { &want });
                    let file = Self::unique_file(&self.work_dir, &names::file_stem(&name, &id));
                    let mut text = theme::template(&id, &name, appearance, true, true);
                    let preset = js_index(b.get("preset")).and_then(|i| usize::try_from(i).ok()).and_then(|i| data().presets.get(appearance).get(i));
                    let mut m = theme::to_model(&theme::parse(&text));
                    m.important = Some(false);
                    if let Some(p) = preset {
                        if let Some(pal) = model::derive_palette(&p.canvas, &p.accent, Some(&p.text), Some(data().stock.get(appearance))) {
                            if appearance == "light" { m.colors.light = pal } else { m.colors.dark = pal }
                        }
                    }
                    text = theme::serialize(&m);
                    self.write_new(&file, &text)?;
                    file
                };
                self.open_doc(&file)
            }
            "POST /api/import" => {
                let id = js_str(b.get("id"));
                if id.is_empty() || !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
                    return Err("잘못된 테마 id입니다".into());
                }
                let src = self.themes_dir.join(format!("{}.json", id));
                if !src.exists() {
                    return Err("T3 Code에 그 테마가 없습니다".into());
                }
                let known = {
                    let inner = self.inner.lock().unwrap();
                    let mut cards: Vec<Value> = self.recent(&inner).into_iter().map(|(f, _)| describe_file(Path::new(&f))).collect();
                    cards.extend(self.list_dir(&self.work_dir));
                    cards.into_iter().find(|c| c.get("exists") == Some(&Value::Bool(true)) && str_of(c, "id") == id)
                };
                if let Some(k) = known {
                    return self.open_doc(Path::new(str_of(&k, "file")));
                }
                let json_text = std::fs::read_to_string(&src).map_err(|e| e.to_string())?;
                let text = theme::from_json(&json_text, &id)?;
                let p = theme::parse(&text);
                let file = Self::unique_file(&self.work_dir, &names::file_stem(&p.meta.name, &id));
                self.write_new(&file, &text)?;
                self.open_doc(&file)
            }
            "POST /api/duplicate" => {
                let src = Self::require_theme(b.get("file").unwrap_or(&Value::Null))?;
                let text = std::fs::read_to_string(&src).map_err(|e| e.to_string())?;
                let mut m = theme::to_model(&theme::parse_editor(&text));
                let name = format!("{} 복사본", if m.meta.name.is_empty() { &m.meta.id } else { &m.meta.name });
                let mut inner = self.inner.lock().unwrap();
                m.meta.id = self.unique_id(&inner, &format!("{}-copy", if m.meta.id.is_empty() { "theme" } else { &m.meta.id }));
                m.meta.name = name.clone();
                // next to the original so ./assets/… still resolve
                let file = Self::unique_file(src.parent().unwrap_or(Path::new(".")), &names::file_stem(&name, &m.meta.id));
                std::fs::write(&file, theme::serialize(&m)).map_err(|e| e.to_string())?;
                let real = real_path(&file);
                self.touch_recent(&mut inner, &real);
                Ok(describe_file(&real))
            }
            "POST /api/forget" => {
                let f = real_path(Path::new(&js_str(b.get("file"))));
                let mut inner = self.inner.lock().unwrap();
                self.forget(&mut inner, &f);
                Ok(json!({ "ok": true }))
            }
            "POST /api/trash" => {
                let f = Self::require_theme(b.get("file").unwrap_or(&Value::Null))?;
                let trash = Self::need(&self.hooks.trash, "휴지통으로 보내기")?;
                {
                    let mut inner = self.inner.lock().unwrap();
                    let ns: Vec<u32> = inner.docs.values().filter(|d| same_path(&d.file, &f)).map(|d| d.n).collect();
                    for n in ns {
                        self.close_doc(&mut inner, n);
                    }
                }
                trash(f.clone()).await?;
                let mut inner = self.inner.lock().unwrap();
                self.forget(&mut inner, &f);
                Ok(json!({ "ok": true }))
            }
            "POST /api/reveal" => {
                let reveal = Self::need(&self.hooks.reveal, "폴더에서 보기")?;
                reveal(real_path(Path::new(&js_str(b.get("file"))))).await?;
                Ok(json!({ "ok": true }))
            }
            "POST /api/open-folder" => {
                let dir = if b.get("which").and_then(Value::as_str) == Some("themes") { &self.themes_dir } else { &self.work_dir };
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
                let open = Self::need(&self.hooks.open_path, "폴더 열기")?;
                open(dir.clone()).await?;
                Ok(json!({ "ok": true }))
            }
            "POST /api/apply" => {
                let id = js_str(b.get("id"));
                if id.is_empty() || !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
                    return Err("잘못된 테마 id입니다".into());
                }
                host::run_cli(&["theme", "set", &id], self.cli.as_deref()).await?;
                self.set_active(&id).await;
                Ok(json!({ "ok": true, "active": id }))
            }
            _ => Err("not found".into()),
        }
    }

    async fn handle(self: Arc<Self>, req: Request) -> Response {
        let (parts, body) = req.into_parts();
        if !http::local_host(&parts.headers) {
            return http::error(StatusCode::FORBIDDEN, "forbidden host");
        }
        let path = parts.uri.path().to_string();
        // an open tab's designer
        if let Some(rest) = path.strip_prefix("/d/") {
            let (num, rel) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
            if !num.is_empty() && num.bytes().all(|c| c.is_ascii_digit()) && !rel.is_empty() {
                let studio = num.parse::<u32>().ok().and_then(|n| self.inner.lock().unwrap().docs.get(&n).map(|d| d.studio.clone()));
                return match studio {
                    Some(s) => s.handle(parts.method, parts.uri.clone(), rel, parts.headers, body).await,
                    None => send(StatusCode::NOT_FOUND, "이 탭은 닫혔습니다.", http::TEXT),
                };
            }
        }
        if parts.method == Method::GET && path == "/" {
            if http::query_param(&parts.uri, "t").as_deref() != Some(self.token.as_str()) {
                return send(StatusCode::FORBIDDEN, "토큰이 필요합니다.", http::TEXT);
            }
            return send(StatusCode::OK, page::shell_html(&self.token, self.shell.as_deref(), &self.open_on_start), http::HTML);
        }
        let route = format!("{} {}", parts.method, path);
        if !HUB_ROUTES.contains(&route.as_str()) {
            return http::not_found();
        }
        if http::header_str(&parts.headers, "x-token") != Some(self.token.as_str()) {
            return http::error(StatusCode::FORBIDDEN, "bad token");
        }
        let b = if parts.method == Method::POST {
            match http::read_json(body, BODY_LIMIT).await {
                Ok(b) => b,
                Err(e) => return http::error(StatusCode::BAD_REQUEST, &e),
            }
        } else {
            let _ = Body::empty();
            json!({})
        };
        match self.api(&route, b).await {
            Ok(v) => ok(v),
            Err(e) => http::error(StatusCode::BAD_REQUEST, &e),
        }
    }
}

const HUB_ROUTES: &[&str] = &[
    "GET /api/home", "POST /api/open", "POST /api/close", "POST /api/pick", "POST /api/new", "POST /api/import", "POST /api/duplicate",
    "POST /api/forget", "POST /api/trash", "POST /api/reveal", "POST /api/open-folder", "POST /api/apply",
];

/// Starts the hub on 127.0.0.1. A fixed port keeps the origin (and with it each tab's saved UI state in
/// localStorage) the same across runs: 47615–47617, then any free port.
pub async fn start_hub(o: Options) -> Result<HubHandle, String> {
    let themes_dir = resolve(&o.themes_dir.unwrap_or_else(host::default_themes_dir));
    let work_dir = resolve(&o.work_dir.unwrap_or_else(default_work_dir));
    let state_file = o.state_file.unwrap_or_else(|| state_dir().join("recent.json"));
    let cli = o.cli.map(|c| resolve(&c));
    let mut store: Map<String, Value> = Map::new();
    store.insert("recent".into(), json!([]));
    if let Ok(t) = std::fs::read_to_string(&state_file) {
        if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&t) {
            for (k, v) in m {
                store.insert(k, v);
            }
        }
    }
    let hub = Arc::new(Hub {
        themes_dir: themes_dir.clone(),
        work_dir: work_dir.clone(),
        state_file,
        cli,
        token: http::random_token(),
        shell: o.shell,
        open_on_start: o.open_on_start.iter().map(|p| ps(p)).collect(),
        hooks: o.hooks,
        log: o.log,
        port: std::sync::OnceLock::new(),
        inner: Mutex::new(Inner { store, docs: BTreeMap::new(), seq: 0 }),
        active: tokio::sync::Mutex::new((None, None)),
    });

    let ports: Vec<u16> = if o.port != 0 { vec![o.port] } else { vec![47615, 47616, 47617, 0] };
    let mut listener = None;
    let mut last_err = String::new();
    for (i, p) in ports.iter().enumerate() {
        match tokio::net::TcpListener::bind(("127.0.0.1", *p)).await {
            Ok(l) => {
                listener = Some(l);
                break;
            }
            Err(e) => {
                last_err = e.to_string();
                if e.kind() != std::io::ErrorKind::AddrInUse || i + 1 == ports.len() {
                    return Err(last_err);
                }
            }
        }
    }
    let listener = listener.ok_or(last_err)?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let _ = hub.port.set(port);

    let app = axum::Router::new().fallback(|AxState(h): AxState<Arc<Hub>>, req: Request| async move { h.handle(req).await }).with_state(hub.clone());
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).with_graceful_shutdown(async { let _ = rx.await; }).await;
    });
    Ok(HubHandle {
        url: format!("http://127.0.0.1:{}/?t={}", port, hub.token),
        port,
        themes_dir,
        work_dir,
        hub,
        shutdown: Mutex::new(Some(tx)),
    })
}
