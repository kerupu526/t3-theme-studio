//! Port of lib/t3assets.js: reads T3 Code's real stylesheet (and the fonts it references) out of the
//! user's own T3 Code install (`resources/server.asar`), so the designer preview renders with exactly the
//! CSS the app uses. Nothing from T3 Code is shipped: the files are copied into a local cache keyed by the
//! install's size and mtime (`<cache root>/<size>-<floor(mtimeMs)>`).

use serde_json::Value;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const CSS_NAME: &str = "t3.css";

/// A cached copy of T3 Code's stylesheet: `dir/css` is the CSS, the fonts sit next to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct T3Css {
    pub dir: PathBuf,
    /// File name of the stylesheet inside `dir` (always [`CSS_NAME`]).
    pub css: String,
    /// The `server.asar` it came from.
    pub source: PathBuf,
}

fn home_dir() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Where T3 Code's `server.asar` may be, in order (`T3_THEME_STUDIO_SERVER_ASAR` first).
pub fn candidates() -> Vec<PathBuf> {
    let mut list = Vec::new();
    if let Some(p) = env_path("T3_THEME_STUDIO_SERVER_ASAR") {
        list.push(p);
    }
    if cfg!(windows) {
        let la = env_path("LOCALAPPDATA").unwrap_or_else(|| home_dir().join("AppData").join("Local"));
        list.push(la.join("Programs").join("t3code").join("resources").join("server.asar"));
    } else if cfg!(target_os = "macos") {
        for n in ["T3 Code (Beta).app", "T3 Code.app"] {
            list.push(Path::new("/Applications").join(n).join("Contents/Resources/server.asar"));
            list.push(home_dir().join("Applications").join(n).join("Contents/Resources/server.asar"));
        }
    } else {
        for p in ["/opt/T3 Code (Beta)/resources/server.asar", "/opt/T3 Code/resources/server.asar", "/opt/t3code/resources/server.asar"] {
            list.push(PathBuf::from(p));
        }
    }
    list
}

/// `%LOCALAPPDATA%\t3-theme-studio\t3-css` (Windows), `~/Library/Caches/...` (macOS), `~/.cache/...` (others).
pub fn cache_root() -> PathBuf {
    let base = if cfg!(windows) {
        env_path("LOCALAPPDATA").unwrap_or_else(home_dir)
    } else if cfg!(target_os = "macos") {
        home_dir().join("Library").join("Caches")
    } else {
        home_dir().join(".cache")
    };
    base.join("t3-theme-studio").join("t3-css")
}

// ------------------------------------------------------------------------------------------ asar

/// Minimal read-only asar reader (header + file offsets), as in the JS.
struct Asar {
    file: File,
    header: Value,
    base: u64,
}

impl Asar {
    fn open(path: &Path) -> std::io::Result<Asar> {
        let mut file = File::open(path)?;
        let mut head = [0u8; 16];
        file.read_exact(&mut head)?;
        // pickle: [4: payload size][4: header pickle size]; header pickle: [4: payload size][4: string length][string]
        let header_size = u32::from_le_bytes(head[4..8].try_into().unwrap()) as u64;
        let json_len = u32::from_le_bytes(head[12..16].try_into().unwrap()) as usize;
        let mut buf = vec![0u8; json_len];
        file.read_exact(&mut buf)?;
        let header: Value = serde_json::from_str(&String::from_utf8_lossy(&buf))
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        Ok(Asar { file, header, base: 8 + header_size })
    }

    fn node(&self, p: &str) -> Option<&Value> {
        let mut n = &self.header;
        for part in p.split('/').filter(|s| !s.is_empty()) {
            n = n.get("files")?.get(part)?;
            if !truthy(n) {
                return None;
            }
        }
        Some(n)
    }

    fn read(&mut self, n: &Value) -> std::io::Result<Vec<u8>> {
        let bad = || std::io::Error::new(std::io::ErrorKind::InvalidData, "bad asar entry");
        let size = n.get("size").and_then(Value::as_u64).ok_or_else(bad)?;
        // `offset` is a string in asar headers (Number(n.offset) in the JS)
        let offset = match n.get("offset") {
            Some(Value::String(s)) => s.trim().parse::<u64>().map_err(|_| bad())?,
            Some(Value::Number(x)) => x.as_u64().ok_or_else(bad)?,
            _ => return Err(bad()),
        };
        let mut out = vec![0u8; size as usize];
        self.file.seek(SeekFrom::Start(self.base + offset))?;
        self.file.read_exact(&mut out)?;
        Ok(out)
    }
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `css.replace(/url\((["']?)\/assets\/([^"')?#]+)([^"')]*)\1\)/g, ...)`: drops the `/assets/` prefix and
/// returns the referenced file names (first-seen order, no duplicates). The regex is deterministic (no
/// useful backtracking), so a scanner at every `url(` gives the same matches.
pub fn rewrite_urls(css: &str) -> (String, Vec<String>) {
    let mut out = String::with_capacity(css.len());
    let mut refs: Vec<String> = Vec::new();
    let mut i = 0;
    let b = css.as_bytes();
    while let Some(off) = css[i..].find("url(") {
        let start = i + off;
        out.push_str(&css[i..start]);
        match match_url(css, start + 4) {
            Some((q, file, rest, end)) => {
                if !refs.iter().any(|r| r == file) {
                    refs.push(file.to_string());
                }
                out.push_str("url(");
                out.push_str(q);
                out.push_str(file);
                out.push_str(rest);
                out.push_str(q);
                out.push(')');
                i = end;
            }
            None => {
                // no match here: keep the "u" and search again from the next character
                out.push(b[start] as char);
                i = start + 1;
            }
        }
    }
    out.push_str(&css[i..]);
    (out, refs)
}

/// Tries the rest of the regex after `url(` at byte `p`. Returns (quote, file, rest, end byte).
fn match_url(s: &str, p: usize) -> Option<(&str, &str, &str, usize)> {
    let b = s.as_bytes();
    let q = match b.get(p) {
        Some(b'"') => "\"",
        Some(b'\'') => "'",
        _ => "",
    };
    let mut j = p + q.len();
    if !s[j..].starts_with("/assets/") {
        return None;
    }
    j += "/assets/".len();
    let f0 = j;
    while j < b.len() && !matches!(b[j], b'"' | b'\'' | b')' | b'?' | b'#') {
        j += 1;
    }
    if j == f0 {
        return None;
    }
    let f1 = j;
    while j < b.len() && !matches!(b[j], b'"' | b'\'' | b')') {
        j += 1;
    }
    let r1 = j;
    if !s[j..].starts_with(q) {
        return None;
    }
    j += q.len();
    if b.get(j) != Some(&b')') {
        return None;
    }
    Some((q, &s[f0..f1], &s[f1..r1], j + 1))
}

// ------------------------------------------------------------------------------------------ cache

fn cache_dir_name(meta: &fs::Metadata) -> String {
    let ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{}-{}", meta.len(), ms)
}

/// Finds the installed T3 Code and makes sure its stylesheet is cached. `None` when T3 Code isn't
/// installed or its stylesheet can't be found.
pub fn ensure_t3_css() -> Option<T3Css> {
    ensure_t3_css_from(&candidates(), &cache_root())
}

/// [`ensure_t3_css`] with explicit `server.asar` candidates and cache root (for tests).
pub fn ensure_t3_css_from(candidates: &[PathBuf], cache_root: &Path) -> Option<T3Css> {
    let asar_file = candidates.iter().find(|p| fs::metadata(p).map(|m| m.is_file()).unwrap_or(false))?;
    let st = fs::metadata(asar_file).ok()?;
    let dir = cache_root.join(cache_dir_name(&st));
    let found = || T3Css { dir: dir.clone(), css: CSS_NAME.to_string(), source: asar_file.clone() };
    if dir.join(CSS_NAME).exists() {
        return Some(found());
    }
    extract(asar_file, &dir).ok().flatten().map(|_| found())
}

fn extract(asar_file: &Path, dir: &Path) -> std::io::Result<Option<()>> {
    let mut a = Asar::open(asar_file)?;
    let assets = match a.node("apps/server/dist/client/assets") {
        Some(n) => n.clone(),
        None => return Ok(None),
    };
    let files = match assets.get("files") {
        Some(Value::Object(f)) => f,
        _ => return Ok(None),
    };
    // the main stylesheet is the one carrying the app's own rules; its hashed name changes every release
    let mut main: Option<String> = None;
    let mut main_len = 0;
    for (name, n) in files {
        if !name.ends_with(".css") || n.get("files").is_some_and(truthy) || n.get("unpacked").is_some_and(truthy) {
            continue;
        }
        let text = String::from_utf8_lossy(&a.read(n)?).into_owned();
        let len = utf16_len(&text);
        if text.contains(".chat-markdown") && text.contains("--font-sans") && (main.is_none() || len > main_len) {
            main = Some(text);
            main_len = len;
        }
    }
    let Some(main) = main else { return Ok(None) };
    let mut tmp = dir.as_os_str().to_owned();
    tmp.push(format!(".tmp-{}", std::process::id()));
    let tmp = PathBuf::from(tmp);
    fs::create_dir_all(&tmp)?;
    let (css, refs) = rewrite_urls(&main);
    for f in &refs {
        if let Some(n) = files.get(f.as_str()) {
            if truthy(n) && !n.get("files").is_some_and(truthy) && !n.get("unpacked").is_some_and(truthy) {
                fs::write(tmp.join(f), a.read(n)?)?;
            }
        }
    }
    fs::write(tmp.join(CSS_NAME), css)?;
    let _ = fs::remove_dir_all(dir);
    fs::rename(&tmp, dir)?;
    Ok(Some(()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_rewrite() {
        let (css, refs) = rewrite_urls(
            r#"a{src:url(/assets/a.woff2) url("/assets/b.woff2?v=1#x") url('/assets/c.ttf"') url(/x/y.png) url(/assets/) url("/assets/a.woff2")}"#,
        );
        assert_eq!(
            css,
            r#"a{src:url(a.woff2) url("b.woff2?v=1#x") url('/assets/c.ttf"') url(/x/y.png) url(/assets/) url("a.woff2")}"#
        );
        assert_eq!(refs, vec!["a.woff2", "b.woff2"]);
    }
}
