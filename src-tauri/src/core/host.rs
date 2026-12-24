//! Port of lib/host.js: T3 Code paths, publishing into the themes folder, assets, the t3 CLI, and
//! T3 Code's user settings (fonts etc.).

use crate::core::data::data;
use crate::core::model::{Colors, Font, Meta, Model, Rule};
use crate::core::text::{is_js_space, js_trim, JS_SPACE_CLASS};
use crate::core::theme::{self, Built, Diagnostic, Parsed, Stats};
use indexmap::IndexMap;
use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value};
use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

const BG_EXTS: [&str; 4] = ["webp", "png", "jpg", "jpeg"];

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).unwrap())
}

// ------------------------------------------------------------------------------------ paths

fn home_dir() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// `T3CODE_HOME`, or `~/.t3`.
pub fn t3_home() -> PathBuf {
    match std::env::var_os("T3CODE_HOME") {
        Some(v) if !v.is_empty() => PathBuf::from(v),
        _ => home_dir().join(".t3"),
    }
}

/// `<t3 home>/userdata/themes`
pub fn default_themes_dir() -> PathBuf {
    t3_home().join("userdata").join("themes")
}

/// `<t3 home>/bin/t3.cmd` (`t3` outside Windows), when it exists.
pub fn default_cli() -> Option<PathBuf> {
    let p = t3_home().join("bin").join(if cfg!(windows) { "t3.cmd" } else { "t3" });
    p.exists().then_some(p)
}

/// Writes `<file>.t3studio-<pid>.tmp` (not *.json: T3's watcher would parse it), then renames it over `file`.
pub fn write_atomic(file: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        if !dir.as_os_str().is_empty() {
            fs::create_dir_all(dir)?;
        }
    }
    let mut tmp = file.as_os_str().to_owned();
    tmp.push(format!(".t3studio-{}.tmp", std::process::id()));
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, data)?;
    fs::rename(&tmp, file)
}

/// Replaces the user's own file. The new text is complete on disk before it takes the old one's place, so a full
/// disk or a crash can't leave a cut-off theme.
pub fn replace_file(file: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind, Write};
    let resolved;
    let file = if file.is_symlink() {
        resolved = fs::canonicalize(file)?;
        resolved.as_path()
    } else {
        file
    };
    let old = fs::metadata(file).ok();
    // a rename could get past a read-only flag that a plain write respects
    if old.as_ref().is_some_and(|m| m.permissions().readonly()) {
        return Err(Error::new(ErrorKind::PermissionDenied, "읽기 전용 파일입니다"));
    }
    let mut tmp = file.as_os_str().to_owned();
    tmp.push(format!(".t3studio-{}.tmp", std::process::id()));
    let tmp = PathBuf::from(tmp);
    let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let swap = || {
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        if let Some(m) = &old {
            fs::set_permissions(&tmp, m.permissions())?;
        }
        fs::rename(&tmp, file)
    };
    swap().or_else(|e| {
        let _ = fs::remove_file(&tmp);
        // Another program may hold the file open without allowing a rename (Windows: 32 = sharing violation), or the
        // folder may refuse new files. Writing in place still works there.
        if e.kind() == ErrorKind::PermissionDenied || (cfg!(windows) && e.raw_os_error() == Some(32)) {
            fs::write(file, data)
        } else {
            Err(e)
        }
    })
}

// ------------------------------------------------------------------------------------ analyze / publish

/// Parse + build of one document.
pub struct Analysis {
    pub parsed: Parsed,
    pub model: Model,
    pub built: Built,
    /// parse diagnostics followed by build diagnostics
    pub diagnostics: Vec<Diagnostic>,
    pub ok: bool,
}

pub fn analyze(text: &str, base_dir: &Path) -> Analysis {
    let parsed = theme::parse_editor(text);
    let built = theme::build(&parsed, Some(base_dir));
    let mut diagnostics = parsed.diagnostics.clone();
    diagnostics.extend(built.diagnostics.iter().cloned());
    let ok = !theme::has_errors(&diagnostics);
    Analysis { model: theme::to_model(&parsed), parsed, built, diagnostics, ok }
}

pub struct PublishResult {
    pub analysis: Analysis,
    pub ok: bool,
    pub published: bool,
    pub id: String,
    pub file: Option<PathBuf>,
    pub message: String,
    /// number of *.json files in the themes folder, after an actual write
    pub count: Option<usize>,
}

/// Keeps one source document published into the T3 themes folder. Handles @id renames (moves/cleans the
/// old json + background image) and skips identical writes.
pub struct Publisher {
    pub themes_dir: PathBuf,
    last_id: Option<String>,
    last_json: Option<String>,
}

impl Publisher {
    pub fn new(themes_dir: PathBuf) -> Self {
        Publisher { themes_dir, last_id: None, last_json: None }
    }

    pub fn publish(&mut self, text: &str, base_dir: &Path) -> PublishResult {
        self.publish_if(text, base_dir, true)
    }

    pub fn publish_if(&mut self, text: &str, base_dir: &Path, live: bool) -> PublishResult {
        let a = analyze(text, base_dir);
        let id = a.parsed.meta.id.clone();
        let mut res = PublishResult { ok: a.ok, analysis: a, published: false, id, file: None, message: String::new(), count: None };
        if !res.ok {
            res.message = "오류가 있어 반영하지 않았습니다".into();
            return res;
        }
        let json = theme::theme_json(&res.analysis.built.theme);
        if json.len() > data().limits.file_bytes {
            res.ok = false;
            res.message = "테마 파일이 너무 큽니다".into();
            return res;
        }
        if !live {
            res.message = "작업 파일만 저장했습니다".into();
            return res;
        }
        let file = self.themes_dir.join(format!("{}.json", res.id));
        res.file = Some(file.clone());
        if self.last_id.as_deref() == Some(res.id.as_str()) && self.last_json.as_deref() == Some(json.as_str()) && file.exists() {
            res.message = "동기화됨".into();
            return res;
        }
        if let Err(e) = write_atomic(&file, json.as_bytes()) {
            // the JS throws here; we report it instead
            res.ok = false;
            res.message = format!("테마 파일을 쓰지 못했습니다: {e}");
            return res;
        }
        if let Some(old) = self.last_id.clone() {
            if old != res.id {
                self.rename_from(&old, &res.id);
            }
        }
        self.last_id = Some(res.id.clone());
        self.last_json = Some(json);
        res.published = true;
        res.message = "동기화됨".into();
        res.count = fs::read_dir(&self.themes_dir)
            .map(|rd| rd.filter_map(Result::ok).filter(|e| e.file_name().to_string_lossy().ends_with(".json")).count())
            .ok();
        res
    }

    fn rename_from(&self, old_id: &str, new_id: &str) {
        let old = self.themes_dir.join(format!("{old_id}.json"));
        if let (Ok(cur), Some(last)) = (fs::read_to_string(&old), self.last_json.as_deref()) {
            if cur == last {
                let _ = fs::remove_file(&old);
            }
        }
        for e in BG_EXTS {
            let from = self.themes_dir.join(format!("{old_id}.{e}"));
            if !from.exists() {
                continue;
            }
            if bg_file(&self.themes_dir, new_id).is_none() {
                let _ = fs::rename(&from, self.themes_dir.join(format!("{new_id}.{e}")));
            }
        }
    }
}

// ------------------------------------------------------------------------------------ JS path helpers

/// Node `path.basename` (win32 splits on both separators; trailing separators are ignored).
fn js_basename(p: &str) -> &str {
    let is_sep = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    let t = p.trim_end_matches(is_sep);
    let t = if cfg!(windows) && t.len() >= 2 && t.as_bytes()[1] == b':' && t.as_bytes()[0].is_ascii_alphabetic() && !t[..2].contains(is_sep) {
        // "C:foo" → "foo"
        if t.len() == 2 { "" } else { &t[2..] }
    } else {
        t
    };
    match t.rfind(is_sep) {
        Some(i) => &t[i + 1..],
        None => t,
    }
}

/// Node `path.extname` (with the dot) of the basename, ported literally.
fn js_extname(p: &str) -> &str {
    let b = js_basename(p).as_bytes();
    let (mut start_dot, mut pre_dot_state): (Option<usize>, i32) = (None, 0);
    for i in (0..b.len()).rev() {
        if b[i] == b'.' {
            if start_dot.is_none() {
                start_dot = Some(i);
            } else if pre_dot_state != 1 {
                pre_dot_state = 1;
            }
        } else if start_dot.is_some() {
            pre_dot_state = -1;
        }
    }
    let end = b.len();
    match start_dot {
        Some(d) if end > 0 && pre_dot_state != 0 && !(pre_dot_state == 1 && d == end - 1 && d == 1) => &js_basename(p)[d..],
        _ => "",
    }
}

/// `path.extname(p).slice(1)`
fn js_ext(p: &str) -> &str {
    let e = js_extname(p);
    if e.is_empty() { e } else { &e[1..] }
}

fn mime_of(name: &str) -> Option<&'static str> {
    theme::mime(&js_ext(name).to_lowercase())
}

// ------------------------------------------------------------------------------------ assets (<baseDir>/assets)

/// Cleans an uploaded file name; errors are the user-facing (Korean) messages.
pub fn safe_name(name: &str) -> Result<String, String> {
    static BAD: OnceLock<Regex> = OnceLock::new();
    let base = re(&BAD, r"[^A-Za-z0-9_.\-가-힣 ]+").replace_all(js_basename(name), "_");
    let base = js_trim(&base);
    if base.is_empty() || base.starts_with('.') || base.contains("..") {
        return Err("파일 이름이 올바르지 않습니다".into());
    }
    if mime_of(base).is_none() {
        return Err("지원 형식: png jpg webp gif avif svg woff2 woff ttf otf".into());
    }
    Ok(base.to_string())
}

fn assets_dir(base_dir: &Path) -> PathBuf {
    base_dir.join("assets")
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AssetInfo {
    pub name: String,
    pub rel: String,
    pub size: u64,
    pub kind: String,
    #[serde(rename = "inlineChars")]
    pub inline_chars: usize,
    #[serde(rename = "estChars")]
    pub est_chars: u64,
}

/// Files in `<base>/assets` with a known type, sorted like `a.name.localeCompare(b.name)`.
pub fn list_assets(base_dir: &Path, stats: Option<&Stats>) -> Vec<AssetInfo> {
    let dir = assets_dir(base_dir);
    let Ok(rd) = fs::read_dir(&dir) else { return Vec::new() };
    let mut used: IndexMap<String, usize> = IndexMap::new();
    if let Some(st) = stats {
        for a in &st.assets {
            used.insert(a.path.strip_prefix("./").unwrap_or(&a.path).to_string(), a.chars);
        }
    }
    let mut out: Vec<AssetInfo> = rd
        .filter_map(Result::ok)
        .filter_map(|e| {
            let f = e.file_name().to_string_lossy().into_owned();
            mime_of(&f)?;
            // statSync follows links; JS would throw on a broken one, we skip it
            let size = fs::metadata(dir.join(&f)).ok()?.len();
            Some(AssetInfo {
                rel: format!("./assets/{f}"),
                size,
                kind: theme::asset_kind(&f).to_string(),
                inline_chars: used.get(&format!("assets/{f}")).copied().unwrap_or(0),
                est_chars: (size * 4).div_ceil(3) + 30,
                name: f,
            })
        })
        .collect();
    out.sort_by(|a, b| locale_compare(&a.name, &b.name));
    out
}

/// Approximation of `String.prototype.localeCompare` with Node's ICU collator in the ko-KR locale
/// (CLDR order): punctuation and symbols < digits < Hangul < Latin < everything else; letters compare
/// without case and accents first, then lowercase before uppercase, then by code point.
pub fn locale_compare(a: &str, b: &str) -> Ordering {
    let ka: Vec<(u8, u32)> = primary_keys(a);
    let kb: Vec<(u8, u32)> = primary_keys(b);
    ka.cmp(&kb).then_with(|| {
        // tertiary: lowercase first
        let ta: Vec<bool> = a.chars().map(char::is_uppercase).collect();
        let tb: Vec<bool> = b.chars().map(char::is_uppercase).collect();
        ta.cmp(&tb)
    })
    .then_with(|| a.cmp(b))
}

fn primary_keys(s: &str) -> Vec<(u8, u32)> {
    use unicode_normalization::char::is_combining_mark;
    use unicode_normalization::UnicodeNormalization;
    s.nfd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(|c| c.to_lowercase())
        .map(|c| {
            let class = if c.is_ascii_digit() {
                2
            } else if ('\u{AC00}'..='\u{D7A3}').contains(&c) || ('\u{1100}'..='\u{11FF}').contains(&c) || ('\u{3130}'..='\u{318F}').contains(&c) {
                3
            } else if c.is_alphabetic() && (c as u32) < 0x250 {
                4
            } else if c.is_alphanumeric() {
                5
            } else if c.is_whitespace() {
                0
            } else {
                1
            };
            (class, punct_rank(c))
        })
        .collect()
}

/// CLDR root order for common ASCII punctuation (the rest by code point after them).
fn punct_rank(c: char) -> u32 {
    const ORDER: &str = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    match ORDER.find(c) {
        Some(i) => i as u32,
        None => 0x100 + c as u32,
    }
}

/// Adds a file to `<base>/assets` (renamed `stem-1.ext`, `stem-2.ext`, … when taken). Returns its name.
pub fn add_asset(base_dir: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    let n = safe_name(name)?;
    let dir = assets_dir(base_dir);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ext = js_extname(&n);
    let stem = &n[..n.len() - ext.len()];
    let mut target = n.clone();
    let mut i = 1;
    while dir.join(&target).exists() {
        target = format!("{stem}-{i}{ext}");
        i += 1;
    }
    fs::write(dir.join(&target), bytes).map_err(|e| e.to_string())?;
    Ok(target)
}

pub fn delete_asset(base_dir: &Path, name: &str) -> Result<(), String> {
    let f = assets_dir(base_dir).join(js_basename(name));
    if js_basename(name).is_empty() || !f.exists() {
        return Ok(());
    }
    fs::remove_file(&f).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------------------------ background (<themes>/<id>.<ext>)

pub fn bg_file(themes_dir: &Path, id: &str) -> Option<PathBuf> {
    if id.is_empty() {
        return None;
    }
    BG_EXTS.iter().map(|e| themes_dir.join(format!("{id}.{e}"))).find(|f| f.exists())
}

fn id_re_ok(id: &str) -> bool {
    static ID: OnceLock<Regex> = OnceLock::new();
    re(&ID, r"^[a-z0-9]+(?:-[a-z0-9]+)*$").is_match(id)
}

pub fn set_background(themes_dir: &Path, id: &str, name: &str, bytes: &[u8]) -> Result<(), String> {
    if !id_re_ok(id) {
        return Err("먼저 올바른 @id를 지정해 주세요".into());
    }
    let mut ext = js_ext(name).to_lowercase();
    if ext == "jpeg" {
        ext = "jpg".into();
    }
    if !["jpg", "png", "webp"].contains(&ext.as_str()) {
        return Err("배경 이미지는 jpg/png/webp만 쓸 수 있습니다".into());
    }
    if bytes.len() > data().limits.image_bytes {
        return Err("배경 이미지는 16MB 이하여야 합니다".into());
    }
    remove_background(themes_dir, id);
    fs::create_dir_all(themes_dir).map_err(|e| e.to_string())?;
    fs::write(themes_dir.join(format!("{id}.{ext}")), bytes).map_err(|e| e.to_string())
}

pub fn remove_background(themes_dir: &Path, id: &str) {
    for e in BG_EXTS {
        let f = themes_dir.join(format!("{id}.{e}"));
        if f.exists() {
            let _ = fs::remove_file(f);
        }
    }
}

// ------------------------------------------------------------------------------------ t3 CLI

const CLI_MISSING: &str = "t3 CLI를 찾지 못했습니다 (~/.t3/bin/t3.cmd). T3 Code를 한 번 실행해 주세요.";

/// Runs the t3 CLI (`cli`, or [`default_cli`] when `None`). Ok(trimmed stdout+stderr), or Err with a message for
/// the user (it goes into a toast as it is): the CLI's own error line (its first output line mentioning
/// "Error"/"error", else all output) after a Korean lead-in, or what went wrong starting it.
pub async fn run_cli(args: &[&str], cli: Option<&Path>) -> Result<String, String> {
    // a path given with --cli (tests, the trial copy) is not T3 Code's own: say that rather than "run T3 Code"
    let given = cli.is_some();
    let cli = match cli {
        Some(p) => p.to_path_buf(),
        None => default_cli().ok_or_else(|| CLI_MISSING.to_string())?,
    };
    let s = cli.to_string_lossy();
    let lower = s.to_lowercase();
    let mut cmd;
    if lower.ends_with(".cmd") || lower.ends_with(".bat") {
        // like cp.exec: cmd.exe /d /s /c "<"cli" "a" "b">"
        let line = std::iter::once(format!("\"{s}\"")).chain(args.iter().map(|a| format!("\"{a}\""))).collect::<Vec<_>>().join(" ");
        cmd = tokio::process::Command::new(std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into()));
        #[cfg(windows)]
        cmd.raw_arg(format!("/d /s /c \"{line}\""));
        #[cfg(not(windows))]
        cmd.arg("-c").arg(line);
    } else {
        cmd = tokio::process::Command::new(&cli);
        cmd.args(args);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
    let child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound && given {
            format!("지정한 t3 CLI 파일이 없습니다 ({s}). 실행할 때 준 --cli 경로를 확인해 주세요.")
        } else if e.kind() == std::io::ErrorKind::NotFound {
            format!("t3 CLI를 찾지 못했습니다 ({s}). T3 Code를 한 번 실행해 주세요.")
        } else {
            format!("t3 CLI를 실행하지 못했습니다: {e}")
        }
    })?;
    let (out, err) = match tokio::time::timeout(Duration::from_secs(60), child.wait_with_output()).await {
        Ok(Ok(o)) => {
            let text = format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
            let err = (!o.status.success()).then(|| match o.status.code() {
                Some(c) => format!("t3 CLI가 실패했습니다 (종료 코드 {c})"),
                None => "t3 CLI가 실패했습니다".to_string(),
            });
            (text, err)
        }
        Ok(Err(e)) => (String::new(), Some(format!("t3 CLI를 실행하지 못했습니다: {e}"))),
        Err(_) => (String::new(), Some("t3 CLI가 60초 안에 끝나지 않았습니다".to_string())),
    };
    let out = js_trim(&out).to_string();
    match err {
        None => Ok(out),
        Some(e) => Err(out
            .split('\n')
            .find(|l| l.contains("Error") || l.contains("error"))
            .map(|l| format!("T3 Code가 오류를 알렸습니다: {l}"))
            .unwrap_or_else(|| if out.is_empty() { e } else { format!("T3 Code가 오류를 알렸습니다: {out}") })),
    }
}

/// The theme T3 Code currently uses (`t3 theme show`), or None when none/unknown.
pub async fn active_theme(cli: Option<&Path>) -> Option<String> {
    static ENV: OnceLock<Regex> = OnceLock::new();
    let out = run_cli(&["theme", "show"], cli).await.ok()?;
    let m = ENV.get_or_init(|| Regex::new(&format!(r#"(?i)Environment theme:[{JS_SPACE_CLASS}]*"([^"]+)""#)).unwrap()).captures(&out)?;
    Some(js_trim(&m[1]).to_string())
}

// ------------------------------------------------------------------------------------ JS value coercions

/// JS `Number.prototype.toString()` for a finite double.
pub fn js_number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x == 0.0 {
        return "0".into();
    }
    let neg = x < 0.0;
    // shortest round-trip digits and exponent: "d.ddde±n"
    let e = format!("{:e}", x.abs());
    let (mant, exp) = e.split_once('e').unwrap();
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp.parse::<i32>().unwrap() + 1; // decimal point position
    let mut s = String::new();
    if k <= n && n <= 21 {
        s.push_str(&digits);
        s.push_str(&"0".repeat((n - k) as usize));
    } else if 0 < n && n <= 21 {
        s.push_str(&digits[..n as usize]);
        s.push('.');
        s.push_str(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        s.push_str("0.");
        s.push_str(&"0".repeat((-n) as usize));
        s.push_str(&digits);
    } else {
        let e = n - 1;
        let sign = if e < 0 { '-' } else { '+' };
        s.push_str(&digits[..1]);
        if k > 1 {
            s.push('.');
            s.push_str(&digits[1..]);
        }
        s.push('e');
        s.push(sign);
        s.push_str(&e.abs().to_string());
    }
    if neg {
        format!("-{s}")
    } else {
        s
    }
}

/// JS `String(v)` for a JSON value (`null` → "null").
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => match n.as_f64() {
            Some(x) => js_number(x),
            None => n.to_string(),
        },
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(|e| if e.is_null() { String::new() } else { js_string(e) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// JS truthiness of a JSON value (`None` = undefined).
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// JS property access `v.key` on a JSON value (only objects have properties here).
fn prop<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    match v {
        Some(Value::Object(m)) => m.get(key),
        _ => None,
    }
}

// ------------------------------------------------------------------------------------ T3 Code settings

const T3_SANS: &str = r#"-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif"#;
const T3_MONO: &str = r#""SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace"#;

/// T3 Code's appearanceFonts rule: a custom family list, quoted where needed (None when empty).
fn font_list(s: Option<&Value>) -> Option<String> {
    let src = if truthy(s) { js_string(s.unwrap()) } else { String::new() };
    let q = |f: &str| -> String {
        let t = js_trim(f);
        if t.is_empty() {
            return String::new();
        }
        let chars: Vec<char> = t.chars().collect();
        // /^(['"]).*\1$/  (`.` doesn't match line terminators)
        let quoted = chars.len() >= 2
            && (chars[0] == '\'' || chars[0] == '"')
            && chars[chars.len() - 1] == chars[0]
            && !chars[1..chars.len() - 1].iter().any(|c| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'));
        // /^[a-zA-Z][a-zA-Z0-9-]*$/
        let ident = chars[0].is_ascii_alphabetic() && chars.iter().all(|c| c.is_ascii_alphanumeric() || *c == '-');
        if quoted || ident {
            t.to_string()
        } else {
            format!("\"{}\"", t.replace('"', ""))
        }
    };
    let l: Vec<String> = src.split(',').map(q).filter(|x| !x.is_empty()).collect();
    (!l.is_empty()).then(|| l.join(", "))
}

/// `Number.isFinite(v) ? min(hi, max(lo, Math.round(v))) : d`
fn clamp_int(v: Option<&Value>, lo: f64, hi: f64, d: i64) -> i64 {
    match v.and_then(Value::as_f64) {
        Some(x) if x.is_finite() && matches!(v, Some(Value::Number(_))) => (x + 0.5).floor().max(lo).min(hi) as i64,
        _ => d,
    }
}

/// Root styles T3 Code puts on `<html>` for the user's settings (`<home>/userdata/client-settings.json`),
/// so the preview uses the same fonts and sizes. Always returns a value (stock settings when the file is
/// missing). Shape: `{ style: {...}, attrs: {...}, sans, label }`.
pub fn t3_prefs(home: &Path) -> Value {
    let parsed: Option<Value> = fs::read_to_string(home.join("userdata").join("client-settings.json"))
        .ok()
        // JSON.parse rejects a BOM too
        .and_then(|t| serde_json::from_str(&t).ok());
    let s = match parsed {
        Some(v @ Value::Object(_)) => Some(v),
        _ => None,
    };
    let s = s.as_ref();
    let sans = font_list(prop(s, "fontFamilySans"));
    let mono = font_list(prop(s, "fontFamilyCode"));
    let code = clamp_int(prop(s, "fontSizeCode"), 10.0, 18.0, 13);
    let mut style = Map::new();
    let mut put = |k: &str, v: String| {
        style.insert(k.to_string(), Value::String(v));
    };
    put("--font-sans", sans.as_ref().map(|x| format!("{x}, {T3_SANS}")).unwrap_or_default());
    put("--font-mono", mono.as_ref().map(|x| format!("{x}, {T3_MONO}")).unwrap_or_default());
    put("font-size", format!("{}px", clamp_int(prop(s, "fontSizeInterface"), 12.0, 20.0, 16)));
    put("--font-size-code", format!("{code}px"));
    put("--diffs-font-size", format!("{code}px"));
    put("-webkit-font-smoothing", if prop(s, "fontSmoothing") == Some(&Value::Bool(false)) { String::new() } else { "antialiased".into() });
    if let Some(Value::Number(n)) = prop(s, "glassOpacity") {
        if let Some(x) = n.as_f64().filter(|x| x.is_finite()) {
            // as T3 Code does: 100% opacity is "glass off", which also drops the blur
            put("--glass-opacity", format!("{}%", js_number(x)));
            put("--glass-blur", if x == 100.0 { "0px".into() } else { String::new() });
            // T3 Code 0.1.17: glass surfaces read --glass-backdrop-filter first
            put("--glass-backdrop-filter", if x == 100.0 { "none".into() } else { String::new() });
        }
    }
    if let Some(Value::Number(n)) = prop(s, "appearanceContrast") {
        if let Some(t) = n.as_f64().filter(|x| x.is_finite()) {
            // Settings > Appearance > Contrast (100 = stock)
            put("--appearance-contrast-base", format!("{}%", js_number(t.min(100.0))));
            put("--appearance-contrast-boost", format!("{}%", js_number((t - 100.0).max(0.0))));
            put("--appearance-contrast-border-boost", format!("{}%", js_number((t - 100.0).max(0.0) / 4.0)));
        }
    }
    let mut attrs = Map::new();
    for (key, attr) in [("chatWidth", "data-chat-width"), ("diffColorScheme", "data-diff-color-scheme"), ("htmlPreviewWidth", "data-html-preview-width")] {
        if let Some(Value::String(w)) = prop(s, key) {
            if !w.is_empty() && w.chars().all(|c| c.is_ascii_lowercase() || c == '-') {
                attrs.insert(attr.into(), Value::String(w.clone()));
            }
        }
    }
    let label = [prop(s, "fontFamilySans"), prop(s, "fontFamilyCode")]
        .into_iter()
        .filter(|v| truthy(*v))
        .map(|v| js_string(v.unwrap()))
        .collect::<Vec<_>>()
        .join(" · ");
    let mut out = Map::new();
    out.insert("style".into(), Value::Object(style));
    out.insert("attrs".into(), Value::Object(attrs));
    out.insert("sans".into(), Value::String(sans.map(|x| format!("{x}, {T3_SANS}")).unwrap_or_else(|| T3_SANS.to_string())));
    out.insert("label".into(), Value::String(label));
    Value::Object(out)
}

// ------------------------------------------------------------------------------------ clean model

/// `String(v == null ? "" : v)`
fn str_of(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(v) => js_string(v),
    }
}

/// `str(v).replace(/\*\//g, "").replace(/[\r\n]+/g, " ").trim()`
fn line_of(v: Option<&Value>) -> String {
    line_str(&str_of(v))
}

fn line_str(s: &str) -> String {
    let s = s.replace("*/", "");
    let mut out = String::with_capacity(s.len());
    let mut nl = false;
    for c in s.chars() {
        if c == '\r' || c == '\n' {
            if !nl {
                out.push(' ');
                nl = true;
            }
        } else {
            out.push(c);
            nl = false;
        }
    }
    js_trim(&out).to_string()
}

/// `^[A-Za-z][\w-]*$` (ASCII `\w`); with `dashes`, up to two leading `-` are allowed.
fn ident_ok(s: &str, dashes: bool) -> bool {
    let rest = if dashes {
        let t = s.strip_prefix('-').unwrap_or(s);
        t.strip_prefix('-').unwrap_or(t)
    } else {
        s
    };
    let mut cs = rest.chars();
    matches!(cs.next(), Some(c) if c.is_ascii_alphabetic()) && cs.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// `.replace(/;+\s*$/, "")` with JS `\s`
fn strip_trailing_semis(s: &str) -> String {
    let t = s.trim_end_matches(is_js_space);
    if !t.ends_with(';') {
        return s.to_string();
    }
    // the leftmost match: the start of the last run of ';' before the trailing whitespace
    let u = t.trim_end_matches(';');
    u.to_string()
}

/// Cleans a model coming from the UI (arbitrary JSON) so serialize() can't produce broken CSS.
/// Mirrors the JS coercions; where the JS would throw (non-array `fonts`/`rules`/`props`, a null rule),
/// the value is treated as empty instead.
pub fn clean_model(m: &Value) -> Model {
    let mv = Some(m);
    let meta = if truthy(mv) { prop(mv, "meta").filter(|v| truthy(Some(v))) } else { None };
    let mut colors = Colors { light: IndexMap::new(), dark: IndexMap::new() };
    for mode in ["light", "dark"] {
        let src = prop(prop(mv, "colors"), mode);
        let target = if mode == "light" { &mut colors.light } else { &mut colors.dark };
        if let Some(Value::Object(obj)) = src {
            for (k, v) in obj {
                let l = line_of(Some(v));
                if ident_ok(k, false) && !l.is_empty() && !js_string(v).contains(['{', '}', ';']) {
                    target.insert(k.clone(), l);
                }
            }
        }
    }
    let arr = |v: Option<&Value>| -> Vec<Value> {
        match v {
            Some(Value::Array(a)) => a.clone(),
            _ => Vec::new(),
        }
    };
    let fonts = arr(prop(mv, "fonts"))
        .iter()
        .filter(|f| truthy(Some(f)) && truthy(prop(Some(f), "family")) && truthy(prop(Some(f), "src")))
        .map(|f| Font {
            family: line_of(prop(Some(f), "family")).replace(['"', '\\'], ""),
            src: line_of(prop(Some(f), "src")).replace(['"', '\\'], ""),
        })
        .collect();
    let rules = arr(prop(mv, "rules"))
        .iter()
        .map(|r| {
            let r = Some(r);
            let mode = match prop(r, "mode") {
                Some(Value::String(s)) if s == "dark" || s == "light" => s.clone(),
                _ => "all".to_string(),
            };
            let props = arr(prop(r, "props"))
                .iter()
                .filter_map(|p| {
                    let Value::Array(p) = p else { return None };
                    let name = js_trim(&str_of(p.first())).to_string();
                    if !ident_ok(&name, true) || line_of(p.get(1)).is_empty() {
                        return None;
                    }
                    Some((name, strip_trailing_semis(&line_of(p.get(1)).replace(['{', '}'], ""))))
                })
                .collect::<Vec<_>>();
            let priority = prop(r, "priority").and_then(Value::as_array)
                .map(|a| a.iter().take(props.len()).map(Value::as_bool).collect()).unwrap_or_default();
            let target = prop(r, "target").and_then(Value::as_str).map(str::trim)
                .filter(|s| !s.is_empty() && !s.contains(['{', '}', ';']) && !s.contains("/*")).map(str::to_string);
            Rule { target, priority, sel: line_of(prop(r, "sel")).replace(['{', '}'], ""), mode, props }
        })
        .filter(|r| !r.sel.is_empty() && (!r.props.is_empty() || r.target.is_some()))
        .collect();
    let raw = if truthy(mv) { str_of(prop(mv, "raw")) } else { str_of(mv) };
    Model {
        meta: Meta {
            id: line_of(prop(meta, "id")),
            name: line_of(prop(meta, "name")),
            appearance: if prop(meta, "appearance") == Some(&Value::String("light".into())) { "light".into() } else { "dark".into() },
        },
        colors,
        fonts,
        rules,
        important: prop(mv, "important").and_then(Value::as_bool),
        syntax: prop(mv, "syntax").filter(|v| v.is_object()).cloned(),
        raw,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_like_js() {
        for (x, s) in [(5.0, "5"), (1.5, "1.5"), (-0.0, "0"), (1e21, "1e+21"), (1e-7, "1e-7"), (123456.789, "123456.789"), (0.000001, "0.000001"), (1.5e300, "1.5e+300"), (100.0, "100"), (-2.25, "-2.25")] {
            assert_eq!(js_number(x), s);
        }
    }

    #[test]
    fn path_helpers() {
        assert_eq!(js_ext(".hidden"), "");
        assert_eq!(js_ext("a.PNG"), "PNG");
        assert_eq!(js_ext("a."), "");
        assert_eq!(js_extname("a."), ".");
        assert_eq!(js_extname("..png"), ".png");
        assert_eq!(js_extname(".."), "");
        assert_eq!(js_extname("a.b.png"), ".png");
        assert_eq!(js_basename("dir/sub/ok.svg"), "ok.svg");
        assert_eq!(js_basename("../x.png"), "x.png");
    }

    #[test]
    fn trailing_semis() {
        assert_eq!(strip_trailing_semis("red;;"), "red");
        assert_eq!(strip_trailing_semis("a; ;"), "a; ");
        assert_eq!(strip_trailing_semis("a;b"), "a;b");
    }
}
