//! Port of lib/theme.js: .t3theme.css source <-> model -> T3 Code theme JSON (with assets inlined).
//!
//! Positions: the JS code works in UTF-16 indices. Here the scanner works on byte offsets (every CSS
//! delimiter is ASCII) and positions are converted to UTF-16 only when they are emitted
//! (diagnostics, url ranges), so the numbers equal what Monaco and the JS version see.
use super::data::data;
use super::model::{split_top, Colors, Font, Meta, Model, Rule, DESIGNER_END, DESIGNER_START, IMPORTANT_END};
use super::text::{js_trim, js_trim_end, js_trim_start, thousands, utf16_len, JS_SPACE_CLASS};
use base64::Engine;
use indexmap::IndexMap;
use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

pub use super::model::serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Diagnostic {
    /// UTF-16 offset (Monaco uses these)
    pub start: usize,
    pub end: usize,
    pub severity: String,
    pub message: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct UrlRef {
    pub start: usize,
    pub end: usize,
    pub value: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Parsed {
    pub meta: Meta,
    pub colors: Colors,
    pub fonts: Vec<Font>,
    pub rules: Vec<Rule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub syntax: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub important: Option<bool>,
    /// the user's own CSS outside the managed regions, verbatim
    pub raw: String,
    /// what T3 gets (before asset inlining)
    pub css: String,
    #[serde(rename = "localUrls")]
    pub local_urls: Vec<UrlRef>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct AssetStat {
    pub path: String,
    pub bytes: u64,
    pub chars: usize,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Stats {
    #[serde(rename = "cssChars")]
    pub css_chars: usize,
    pub limit: usize,
    #[serde(rename = "assetChars")]
    pub asset_chars: usize,
    pub assets: Vec<AssetStat>,
}

#[derive(Clone, Debug)]
pub struct Built {
    /// insertion-ordered theme object for <themesDir>/<id>.json
    pub theme: Value,
    pub diagnostics: Vec<Diagnostic>,
    pub stats: Stats,
}

fn diag(start: usize, end: usize, severity: &str, message: String) -> Diagnostic {
    Diagnostic { start, end, severity: severity.into(), message }
}

// ---------------------------------------------------------------- regexes
// JS's non-unicode /i only folds ASCII letters, hence `(?i-u:...)` around ASCII words.
static ID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z0-9]+(?:-[a-z0-9]+)*$").unwrap());
static META_TEST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"@(?:id|name|appearance)(?-u:\b)").unwrap());
static META_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"@(id|name|appearance)[ \t]+([^\r\n*]+)").unwrap());
static URL_RE: LazyLock<Regex> = LazyLock::new(|| {
    let ws = JS_SPACE_CLASS;
    Regex::new(&format!(r#"(?i-u:url)\([{ws}]*(?:"([^"]*)"|'([^']*)'|([^)"'{ws}]*))[{ws}]*\)"#)).unwrap()
});
static DECL_RE: LazyLock<Regex> = LazyLock::new(|| {
    let ws = JS_SPACE_CLASS;
    Regex::new(&format!(r"(--([A-Za-z][A-Za-z0-9]*))[{ws}]*:[{ws}]*([^;]*?)[{ws}]*(?:;|$)")).unwrap()
});
static LOCAL_EXCLUDE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:[a-zA-Z][a-zA-Z0-9+.\-]*:|//|#|/)").unwrap());
static ALLOWED_URL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:(?i-u:data):|#)").unwrap());
static NOT_LITERAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i-u:var)\(|(?i-u:calc)\(|!(?i-u:important)").unwrap());
static HEX_COLOR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$").unwrap()
});
static FN_COLOR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?i-u:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)$").unwrap()
});
static WORD_COLOR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-zA-Z]+$").unwrap());
/// Layout properties the prompt placeholder copies from the prompt text (PROMPT_SHARED in designer.js).
static PROMPT_SHARED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:translate|transform|scale|rotate|position|top|right|bottom|left|inset(?:-.+)?|(?:min-|max-)?width|margin(?:-.+)?|padding(?:-.+)?|box-sizing)$").unwrap()
});
static PROMPT_V_MARGIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^margin-(?:top|bottom|block(?:-start|-end)?)$").unwrap());
static PROMPT_H_MARGIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^margin(?:-(?:left|right|inline(?:-start|-end)?))?$").unwrap());
static AUTO_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bauto\b").unwrap());
const PROMPT_PLACEHOLDER: &str = r#":where([data-slot="composer-host"]) .text-placeholder"#;
static BLOCKED: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    vec![
        (
            Regex::new(r"@(?i-u:import)(?-u:\b)").unwrap(),
            "@import는 허용되지 않습니다 (파일을 불러올 수 없음). 에셋은 assets/ 폴더 + url(\"./assets/파일\")로",
        ),
        (Regex::new(r"(?i-u:image-set)\(").unwrap(), "image-set()은 허용되지 않습니다"),
        (Regex::new(r"(?-u:\b)(?i-u:src)\(").unwrap(), "src()는 허용되지 않습니다 (url()을 써 주세요)"),
    ]
});
static XML_DECL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"<\?(?i-u:xml)[^>]*>[{}]*", JS_SPACE_CLASS)).unwrap()
});
static NON_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new("[^a-z0-9-]+").unwrap());
static JS_SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!("[{}]+", JS_SPACE_CLASS)).unwrap());

/// ID_RE: lowercase letters, digits and single hyphens.
pub fn valid_id(id: &str) -> bool {
    ID_RE.is_match(id)
}

// ---------------------------------------------------------------- tiny CSS scanner
struct Comment<'a> {
    start: usize,
    end: usize,
    body: &'a str,
}

struct ScanRule {
    sel_start: usize,
    selector: String,
    open: usize,
    close: usize,
}

/// Top-level rules + comments, skipping strings. Byte offsets.
fn scan(text: &str, from: usize, to: usize) -> (Vec<Comment<'_>>, Vec<ScanRule>, bool) {
    let b = text.as_bytes();
    let (mut comments, mut rules) = (Vec::new(), Vec::new());
    let mut depth = 0usize;
    let mut sel_start = from;
    let mut open: Option<usize> = None;
    let mut i = from;
    while i < to {
        let c = b[i];
        if c == b'/' && b.get(i + 1) == Some(&b'*') {
            // note: like the JS, the end marker is searched in the whole text, not just up to `to`
            let end = text[i + 2..].find("*/").map(|e| e + i + 2);
            let stop = end.map_or(text.len(), |e| e + 2);
            comments.push(Comment { start: i, end: stop, body: &text[i + 2..end.unwrap_or(text.len())] });
            if depth == 0 && open.is_none() && js_trim(&text[sel_start..i]).is_empty() {
                sel_start = stop;
            }
            i = stop;
            continue;
        }
        if c == b'"' || c == b'\'' {
            // a string ends at its quote or at a newline
            let mut j = i + 1;
            while j < to && b[j] != c && b[j] != b'\n' {
                j += if b[j] == b'\\' { 2 } else { 1 };
            }
            i = j + 1;
            continue;
        }
        if c == b'{' {
            if depth == 0 {
                open = Some(i);
            }
            depth += 1;
        } else if c == b'}' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                if let Some(o) = open {
                    rules.push(ScanRule { sel_start, selector: js_trim(&text[sel_start..o]).to_string(), open: o, close: i });
                    open = None;
                    sel_start = i + 1;
                }
            }
        } else if c == b';' && depth == 0 {
            sel_start = i + 1;
        }
        i += 1;
    }
    (comments, rules, depth > 0)
}

/// `s.replace(/\/\*[\s\S]*?(\*\/|$)/g, f)`: each comment (an unclosed one runs to the end).
fn replace_comments(s: &str, f: impl Fn(&str) -> String) -> String {
    let mut out = String::with_capacity(s.len());
    let mut pos = 0;
    while let Some(k) = s[pos..].find("/*") {
        let start = pos + k;
        let end = s[start + 2..].find("*/").map_or(s.len(), |e| start + 2 + e + 2);
        out += &s[pos..start];
        out += &f(&s[start..end]);
        pos = end;
    }
    out += &s[pos..];
    out
}

fn strip_comments(s: &str) -> String {
    replace_comments(s, |_| " ".into())
}

/// Comments -> spaces of the same JS length (UTF-16 units), so UTF-16 offsets in the result equal
/// those in the input. (Byte offsets do not: an emoji in a comment becomes 2 spaces.)
fn blank(s: &str) -> String {
    replace_comments(s, |m| " ".repeat(utf16_len(m)))
}

/// UTF-16 offset for each byte offset of a string (plus one past the end).
struct U16Map(Vec<usize>);
impl U16Map {
    fn new(s: &str) -> Self {
        let mut v = Vec::with_capacity(s.len() + 1);
        let mut u = 0;
        for c in s.chars() {
            for _ in 0..c.len_utf8() {
                v.push(u);
            }
            u += c.len_utf16();
        }
        v.push(u);
        U16Map(v)
    }
    fn at(&self, byte: usize) -> usize {
        self.0[byte]
    }
}

pub fn is_literal_color(v: &str) -> bool {
    let s = js_trim(v);
    if s.is_empty() || NOT_LITERAL.is_match(s) {
        return false;
    }
    HEX_COLOR.is_match(s) || FN_COLOR.is_match(s) || WORD_COLOR.is_match(s)
}

/// url(...) occurrences in `clean` (comment-blanked text): (byte start, byte end, value).
fn find_urls(clean: &str) -> Vec<(usize, usize, String)> {
    URL_RE
        .captures_iter(clean)
        .map(|m| {
            let all = m.get(0).unwrap();
            let v = m.get(1).or(m.get(2)).or(m.get(3)).map_or("", |x| x.as_str());
            (all.start(), all.end(), js_trim(v).to_string())
        })
        .collect()
}

fn is_local_path(u: &str) -> bool {
    !u.is_empty() && !LOCAL_EXCLUDE.is_match(u)
}

fn parse_decls(body: &str) -> Vec<(String, String)> {
    split_top(body, ';')
        .into_iter()
        .filter_map(|d| {
            let i = d.find(':')?;
            let k = js_trim(&d[..i]).to_string();
            let v = IMPORTANT_END.replace(js_trim(&d[i + 1..]), "").into_owned();
            (!k.is_empty()).then_some((k, v))
        })
        .collect()
}

/// `s.replace(/^["']|["']$/g, "")`: one leading and one (other) trailing quote.
fn strip_quotes(s: &str) -> &str {
    let mut s0 = 0;
    if s.starts_with(['"', '\'']) {
        s0 = 1;
    }
    let rest = &s[s0..];
    if rest.ends_with(['"', '\'']) {
        &rest[..rest.len() - 1]
    } else {
        rest
    }
}

fn parse_designer(default: Option<bool>, text: &str, from: usize, to: usize, u16: &U16Map, diags: &mut Vec<Diagnostic>) -> (Vec<Font>, Vec<Rule>) {
    let mut fonts = Vec::new();
    let mut rules: Vec<Rule> = Vec::new();
    let (comments, found, _) = scan(text, from, to);
    for r in found {
        let body = blank(&text[r.open + 1..r.close]);
        if r.selector.eq_ignore_ascii_case("@font-face") {
            // Object.fromEntries: later keys win
            let mut decl: IndexMap<String, String> = IndexMap::new();
            for (k, v) in parse_decls(&body) {
                decl.insert(k.to_lowercase(), v);
            }
            let fam = strip_quotes(decl.get("font-family").map_or("", String::as_str)).to_string();
            let src = find_urls(decl.get("src").map_or("", String::as_str)).into_iter().next().map(|u| u.2);
            if let Some(src) = src.filter(|s| !s.is_empty()) {
                if !fam.is_empty() {
                    fonts.push(Font { family: fam, src });
                }
            }
            continue;
        }
        if r.selector.starts_with('@') {
            diags.push(diag(
                u16.at(r.sel_start),
                u16.at(r.open),
                "warning",
                "디자이너 영역의 @규칙은 GUI가 다시 쓸 때 사라집니다. 아래 '직접 작성 CSS'로 옮겨 주세요".into(),
            ));
            continue;
        }
        let parts: Vec<String> = split_top(&r.selector, ',').iter().map(|s| js_trim(s).to_string()).collect();
        // (like Array.every, an empty selector counts as "dark")
        let mode = if parts.iter().all(|p| p.starts_with(".dark ")) {
            "dark"
        } else if parts.iter().all(|p| p.starts_with(":root:not(.dark) ")) {
            "light"
        } else {
            "all"
        };
        let sel = if mode == "all" {
            parts.join(", ")
        } else {
            parts
                .iter()
                .map(|p| p.strip_prefix(".dark ").or_else(|| p.strip_prefix(":root:not(.dark) ")).unwrap_or(p))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let props = parse_decls(&body);
        let meta = comments.iter().rev().find(|c| c.end <= r.sel_start)
            .filter(|c| text[c.end..r.sel_start].trim().is_empty())
            .and_then(|c| c.body.trim().strip_prefix("@rule "))
            .and_then(|s| serde_json::from_str::<(String, Vec<Option<bool>>)>(s).ok());
        let (base, saved) = meta.unwrap_or_else(|| (sel.clone(), vec![]));
        let target = (sel != base).then_some(sel);
        let mut priority = Vec::new();
        if let Some(default) = default {
            // The actual declaration wins over stale editor metadata after a code edit.
            for part in split_top(&body, ';') {
                let Some((key, value)) = part.split_once(':') else { continue };
                if key.trim().is_empty() { continue; }
                let used = IMPORTANT_END.is_match(js_trim(value));
                let inherited = default && !key.trim().starts_with("--");
                let pinned = saved.get(priority.len()).is_some_and(Option::is_some);
                priority.push((pinned || used != inherited).then_some(used));
            }
        }
        if let Some(existing) = rules.iter_mut().find(|x| x.sel == base && x.mode == mode && x.target == target) {
            existing.props.extend(props);
            existing.priority.extend(priority);
        } else {
            rules.push(Rule { sel: base, mode: mode.into(), props, priority, target });
        }
    }
    (fonts, rules)
}

/// `css.replace(/[ \t]+$/gm, "")`: `$` with the m flag also matches before \r, \u2028 and \u2029.
fn strip_trailing_blanks(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut pending = String::new();
    for c in s.chars() {
        if c == ' ' || c == '\t' {
            pending.push(c);
            continue;
        }
        if !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
            out += &pending;
        }
        pending.clear();
        out.push(c);
    }
    out
}

/// `s.replace(/\n{3,}/g, "\n\n")`
fn squeeze_newlines(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut run = 0;
    for c in s.chars() {
        if c == '\n' {
            run += 1;
            if run <= 2 {
                out.push(c);
            }
        } else {
            run = 0;
            out.push(c);
        }
    }
    out
}

fn valid_syntax(value: &Value) -> bool {
    let Some(modes) = value.as_object() else { return false };
    modes.iter().all(|(mode, tokens)| {
        matches!(mode.as_str(), "dark" | "light") && tokens.as_object().is_some_and(|tokens| {
            tokens.iter().all(|(name, style)| {
                !name.is_empty() && name != "__proto__" && style.as_object().is_some_and(|fields| {
                    fields.iter().all(|(key, v)| match key.as_str() {
                        "color" => v.as_str().is_some_and(|s| matches!(s.len(), 7 | 9) && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())),
                        "font_style" => matches!(v.as_str(), Some("italic" | "normal")),
                        "font_weight" => matches!(v.as_u64(), Some(400 | 700)),
                        _ => false,
                    })
                })
            })
        })
    })
}

// Keep the original format API for legacy templates and callers.
pub fn parse(text: &str) -> Parsed { parse_document(text, false) }

pub fn parse_editor(text: &str) -> Parsed { parse_document(text, true) }

fn parse_document(text: &str, editing: bool) -> Parsed {
    let d = data();
    let u16 = U16Map::new(text);
    let len16 = u16.at(text.len());
    let mut diagnostics = Vec::new();
    let (comments, rules, unclosed) = scan(text, 0, text.len());
    if unclosed {
        diagnostics.push(diag(len16.saturating_sub(1), len16, "error", "닫히지 않은 { 가 있습니다".into()));
    }

    // meta (from the first comment that mentions one of the keys)
    let mut meta = Meta { id: String::new(), name: String::new(), appearance: "dark".into() };
    let mut meta_range: Option<(usize, usize)> = None;
    for cm in &comments {
        if !META_TEST.is_match(cm.body) {
            continue;
        }
        for m in META_RE.captures_iter(cm.body) {
            let v = js_trim(&m[2]).to_string();
            match &m[1] {
                "id" => meta.id = v,
                "name" => meta.name = v,
                _ => meta.appearance = v,
            }
        }
        meta_range = Some((cm.start, cm.end));
        break;
    }
    // `at` in UTF-16
    let at = meta_range.map_or((0, len16.min(1)), |(a, b)| (u16.at(a), u16.at(b)));
    if meta.id.is_empty() {
        diagnostics.push(diag(at.0, at.1, "error", "@id가 없습니다. 헤더 주석에 `@id my-theme` 를 넣어 주세요".into()));
    } else if !valid_id(&meta.id) || utf16_len(&meta.id) > 64 {
        diagnostics.push(diag(at.0, at.1, "error", format!("@id \"{}\"는 소문자/숫자/하이픈만 쓸 수 있습니다", meta.id)));
    } else if d.is_reserved_id(&meta.id) {
        diagnostics.push(diag(at.0, at.1, "error", format!("@id \"{}\"는 내장 테마 이름이라 쓸 수 없습니다", meta.id)));
    }
    if meta.name.is_empty() {
        meta.name = meta.id.clone();
    }
    if meta.appearance != "light" && meta.appearance != "dark" {
        diagnostics.push(diag(at.0, at.1, "error", "@appearance 는 light 또는 dark 여야 합니다".into()));
        meta.appearance = "dark".into();
    }

    // designer region (between marker comments)
    let start_c = comments.iter().find(|c| c.body.contains(DESIGNER_START));
    let end_c = start_c.and_then(|s| comments.iter().find(|c| c.start > s.start && c.body.contains(DESIGNER_END)));
    let mut important = editing.then_some(false);
    let mut syntax = None;
    let mut designer_range: Option<(usize, usize)> = None;
    let (mut fonts, mut drules) = (Vec::new(), Vec::new());
    match (start_c, end_c) {
        (Some(s), Some(e)) => {
            for c in comments.iter().filter(|c| c.start >= s.end && c.end <= e.start) {
                if let Some(value) = c.body.trim().strip_prefix("@important ") {
                    if let Ok(v) = value.parse::<bool>() { important = Some(v); }
                }
                let Some(json) = c.body.trim().strip_prefix("@syntax ") else { continue };
                match serde_json::from_str::<Value>(json) {
                    Ok(value) if syntax.is_none() && valid_syntax(&value) => syntax = Some(value),
                    _ => diagnostics.push(diag(u16.at(c.start), u16.at(c.end), "error", "구문 강조 설정의 형식이나 중복 여부를 확인해 주세요.".into())),
                }
            }
            designer_range = Some((s.start, e.end));
            (fonts, drules) = parse_designer(important, text, s.end, e.start, &u16, &mut diagnostics);
        }
        (Some(s), None) => {
            diagnostics.push(diag(u16.at(s.start), u16.at(s.end), "warning", "@designer-end 주석이 없습니다".into()));
        }
        _ => {}
    }

    // color blocks (outside designer region)
    let mut colors = Colors::default();
    let mut managed: Vec<(usize, usize)> = Vec::new();
    if let Some(r) = meta_range {
        managed.push(r);
    }
    if let Some(r) = designer_range {
        managed.push(r);
    }
    for r in &rules {
        let mode = match r.selector.as_str() {
            ".t3-colors-light" => "light",
            ".t3-colors-dark" => "dark",
            _ => continue,
        };
        if designer_range.is_some_and(|(a, b)| r.open > a && r.open < b) {
            continue;
        }
        // swallow the comment right before the block (its title)
        let prev = comments
            .iter()
            .rev()
            .find(|c| c.end <= r.sel_start && js_trim(&text[c.end..r.sel_start]).is_empty());
        let prev_ok = prev.filter(|p| {
            !meta_range.is_some_and(|m| p.start == m.0)
                && !p.body.contains("@designer-start")
                && !p.body.contains("@designer-end")
        });
        managed.push((prev_ok.map_or(r.sel_start, |p| p.start), r.close + 1));
        let clean = blank(&text[r.open + 1..r.close]);
        let cmap = U16Map::new(&clean);
        let base = u16.at(r.open + 1);
        for m in DECL_RE.captures_iter(&clean) {
            let all = m.get(0).unwrap();
            let role = &m[2];
            let value = &m[3];
            let p = base + cmap.at(all.start());
            if !d.is_role(role) {
                diagnostics.push(diag(p, p + utf16_len(&m[1]), "warning", format!("알 수 없는 색 역할 \"{role}\" — 무시됩니다")));
                continue;
            }
            if !is_literal_color(value) {
                diagnostics.push(diag(
                    p,
                    p + utf16_len(all.as_str()),
                    "error",
                    format!("\"{value}\"는 리터럴 색이 아닙니다 (#hex, rgb(), oklch() 등만 가능, var() 불가)"),
                ));
                continue;
            }
            colors.get_mut(mode).insert(role.to_string(), value.to_string());
        }
    }
    managed.sort_by_key(|r| r.0);

    // raw = everything unmanaged, verbatim; css = unmanaged + designer region, comments stripped
    let is_designer = |s: usize| designer_range.is_some_and(|d| d.0 == s);
    let (mut raw, mut css) = (String::new(), String::new());
    let mut pos = 0;
    for &(s, e) in &managed {
        if e <= pos {
            continue;
        }
        if s < pos {
            if is_designer(s) {
                css += &text[pos..e];
            }
            pos = e;
            continue;
        }
        raw += &text[pos..s];
        css += &text[pos..s];
        if is_designer(s) {
            css += &text[s..e];
        }
        pos = e;
    }
    raw += &text[pos..];
    css += &text[pos..];
    let raw = js_trim_end(js_trim_start(&raw));
    let raw = if raw.is_empty() { String::new() } else { format!("{raw}\n") };
    let css = js_trim(&squeeze_newlines(&strip_trailing_blanks(&strip_comments(&css)))).to_string();

    // lint urls + blocked functions on the original text (positions map back)
    let managed16: Vec<(usize, usize, bool)> = managed.iter().map(|&(a, b)| (u16.at(a), u16.at(b), is_designer(a))).collect();
    let in_meta = |i: usize| managed16.iter().any(|&(a, b, des)| i >= a && i < b && !des);
    let clean = blank(text);
    let cmap = U16Map::new(&clean);
    for (re, msg) in BLOCKED.iter() {
        for m in re.find_iter(&clean) {
            let (s, e) = (cmap.at(m.start()), cmap.at(m.end()));
            if !in_meta(s) {
                diagnostics.push(diag(s, e, "error", (*msg).into()));
            }
        }
    }
    let mut local_urls = Vec::new();
    for (s, e, value) in find_urls(&clean) {
        let (s, e) = (cmap.at(s), cmap.at(e));
        if in_meta(s) || ALLOWED_URL.is_match(&value) {
            continue;
        }
        if is_local_path(&value) {
            local_urls.push(UrlRef { start: s, end: e, value });
            continue;
        }
        diagnostics.push(diag(
            s,
            e,
            "error",
            "외부 url()은 앱이 지웁니다 (background 전체가 무효가 됨). 파일은 assets/ 폴더에 넣고 url(\"./assets/파일명\")으로 써 주세요".into(),
        ));
    }

    if colors.get(&meta.appearance).is_empty() && css.is_empty() {
        diagnostics.push(diag(at.0, at.1, "error", format!(".t3-colors-{} 블록에 색이 하나도 없습니다", meta.appearance)));
    }
    Parsed { meta, colors, fonts, syntax, important, rules: drules, raw, css, local_urls, diagnostics }
}

// ---------------------------------------------------------------- assets
/// theme.js MIME table (by lowercase extension, without the dot).
pub fn mime(ext_lower: &str) -> Option<&'static str> {
    Some(match ext_lower {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => return None,
    })
}

/// Node `path.extname` (win32 separators), without the leading dot, lowercased.
fn ext_lower(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    match base.rfind('.') {
        Some(i) if i > 0 && base != ".." => base[i + 1..].to_lowercase(),
        _ => String::new(),
    }
}

/// "font", "image" or "other".
pub fn asset_kind(name: &str) -> &'static str {
    let e = ext_lower(name);
    if ["woff2", "woff", "ttf", "otf"].contains(&e.as_str()) {
        "font"
    } else if mime(&e).is_some() {
        "image"
    } else {
        "other"
    }
}

fn io_message(e: &std::io::Error, file: &Path) -> String {
    if file.is_dir() {
        return "EISDIR: illegal operation on a directory, read".into();
    }
    e.to_string()
}

pub fn data_uri(file: &Path) -> Result<String, String> {
    let ext = ext_lower(&file.to_string_lossy());
    let mime = mime(&ext).ok_or_else(|| format!("지원하지 않는 형식입니다 (.{ext})"))?;
    let buf = std::fs::read(file).map_err(|e| io_message(&e, file))?;
    if ext == "svg" {
        let text = String::from_utf8_lossy(&buf);
        let svg = XML_DECL.replace(&text, "");
        let svg = JS_SPACES.replace_all(&svg, " ");
        let svg = js_trim(&svg).replace('"', "'");
        let mut out = String::from("data:image/svg+xml,");
        for c in svg.chars() {
            if "%#<>{}\\^`|".contains(c) {
                out += &format!("%{:02X}", c as u32);
            } else {
                out.push(c);
            }
        }
        return Ok(out);
    }
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&buf)))
}

/// JS `decodeURIComponent`: throws (here: Err) on a malformed % sequence or invalid UTF-8.
fn decode_uri_component(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3).filter(|h| h.bytes().all(|c| c.is_ascii_hexdigit()));
            let h = hex.ok_or("URI malformed")?;
            out.push(u8::from_str_radix(h, 16).unwrap());
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "URI malformed".to_string())
}

/// Node `path.resolve`: join, make absolute against the cwd, and normalize `.`/`..` lexically.
fn resolve_path(base: &Path, rel: &str) -> PathBuf {
    let mut joined = base.join(rel);
    if !joined.is_absolute() {
        if let Ok(cwd) = std::env::current_dir() {
            joined = cwd.join(joined);
        }
    }
    let mut out = PathBuf::new();
    for c in joined.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// The absolute file for a local url, or None when it points outside `base_dir`.
fn resolve_asset(base_dir: &Path, rel: &str) -> Result<Option<PathBuf>, String> {
    let clean = rel.split(['?', '#']).next().unwrap_or("");
    let abs = resolve_path(base_dir, &decode_uri_component(clean)?);
    let root = resolve_path(base_dir, "");
    // abs.startsWith(root + sep): strictly inside
    Ok((abs != root && abs.starts_with(&root)).then_some(abs))
}

// T3 Code 0.1.17 drops syntax from environment themes. Its chat highlighter
// emits inline Pierre colors, with an extra contrast adjustment in light mode.
fn syntax_css(syntax: &Value) -> String {
    static PALETTE: LazyLock<Value> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../../../media/syntax-colors.json")).unwrap()
    });
    let mut out = String::new();
    if !valid_syntax(syntax) { return out; }
    for (mode, root) in [("light", ":root:not(.dark)"), ("dark", ":root.dark")] {
        for (token, color) in PALETTE[mode].as_object().unwrap() {
            // Light Pierre assigns parameters and punctuation the same color.
            if mode == "light" && token == "punctuation" && syntax[mode]["variable.parameter"].is_object() { continue; }
            let Some(style) = syntax[mode][token].as_object() else { continue };
            if style.is_empty() { continue; }
            let hex = color.as_str().unwrap();
            out += &format!(r#"{root} .chat-markdown-codeblock .chat-markdown-shiki span:is([style^="color:{hex}" i],[style^="color: {hex}" i],[style*=";color:{hex}" i],[style*="; color: {hex}" i]){{"#);
            for (key, prop) in [("color", "color"), ("font_style", "font-style"), ("font_weight", "font-weight")] {
                if let Some(value) = style.get(key) {
                    out += &format!("{prop}:{}!important;", js_string(value));
                }
            }
            out += "}\n";
        }
    }
    out
}

/// The rules build() appends for the prompt text: proofing marks under a text gradient, and the placeholder's
/// box. from_json() recognizes this exact text at the end of a published theme.
fn prompt_css(rules: &[Rule]) -> String {
    let mut css = String::new();
    // Match promptProofingCss in the preview, including unedited older themes.
    for r in rules {
        if r.sel != ".composer-tiptap" || r.target.is_some() || !r.props.iter().any(|(p, _)| p == "--studio-text-gradient") {
            continue;
        }
        for selector in [
            ".composer-tiptap p",
            ".composer-tiptap :where(*)::spelling-error, .composer-tiptap::spelling-error",
            ".composer-tiptap :where(*)::grammar-error, .composer-tiptap::grammar-error",
        ] {
            css.push('\n');
            css.push_str(&super::model::prefix_selector(selector, &r.mode));
            css.push_str(" { color: transparent !important; caret-color: var(--foreground, CanvasText); }");
        }
    }
    // Match promptLayoutCss in the preview: the placeholder shares the prompt text's grid cell, so
    // it gets the text's -m-1 p-1 box once and then the text's position, width and spacing per mode.
    // The text is a block in a block and the placeholder a grid item, so auto margins are adjusted.
    let copies: Vec<(&str, Vec<(String, String)>)> = rules
        .iter()
        .filter(|r| r.sel == ".composer-tiptap" && r.target.is_none())
        .filter_map(|r| {
            let mut shared: Vec<(String, String)> = r
                .props
                .iter()
                .map(|(p, v)| (p.clone(), js_trim(v).to_string()))
                .filter(|(p, v)| PROMPT_SHARED.is_match(p) && !v.is_empty())
                .map(|(p, v)| {
                    let v = if v == "auto" && PROMPT_V_MARGIN.is_match(&p) { "0px".to_string() } else { v };
                    (p, v)
                })
                .collect();
            if shared.iter().any(|(p, v)| PROMPT_H_MARGIN.is_match(p) && AUTO_WORD.is_match(v)) && !shared.iter().any(|(p, _)| p == "width") {
                shared.push(("width".into(), "100%".into()));
            }
            (!shared.is_empty()).then_some((r.mode.as_str(), shared))
        })
        .collect();
    if !copies.is_empty() {
        css.push('\n');
        css.push_str(PROMPT_PLACEHOLDER);
        css.push_str(" { margin: calc(var(--spacing) * -1); padding: var(--spacing); }");
        for (mode, shared) in copies {
            css.push('\n');
            css.push_str(&super::model::prefix_selector(PROMPT_PLACEHOLDER, mode));
            css.push_str(" {");
            for (p, v) in shared {
                css.push_str(&format!(" {p}: {v};"));
            }
            css.push_str(" }");
        }
    }
    css
}

/// Takes the prompt rules behind prompt_css() out of published CSS, along with that generated text, so the
/// designer can edit them and build() writes the generated part again. CSS that doesn't end with exactly what
/// its own prompt rules generate was written by hand and stays as it is.
fn take_prompt_rules(css: &str) -> Option<(String, Vec<Rule>)> {
    let css = js_trim_end(css);
    let u16 = U16Map::new(css);
    let (_, found, _) = scan(css, 0, css.len());
    let mut spans = Vec::new();
    let mut rules = Vec::new();
    for r in found {
        let (_, one) = parse_designer(Some(false), css, r.sel_start, r.close + 1, &u16, &mut Vec::new());
        let Some(one) = one.into_iter().next().filter(|x| x.sel == ".composer-tiptap") else { continue };
        // the designer never writes nested rules, nor the same selector and mode twice
        if css[r.open + 1..r.close].contains('{') || rules.iter().any(|x: &Rule| x.mode == one.mode) {
            return None;
        }
        spans.push(r.sel_start..r.close + 1);
        rules.push(one);
        let generated = prompt_css(&rules);
        let Some(user) = css.strip_suffix(&generated).filter(|u| !generated.is_empty() && spans.iter().all(|s| s.end <= u.len())) else { continue };
        let mut rest = String::new();
        let mut pos = 0;
        for s in spans {
            rest += &user[pos..s.start];
            pos = s.end;
        }
        rest += &user[pos..];
        return Some((js_trim(&rest).to_string(), rules));
    }
    None
}

/// Build the JSON for <themesDir>/<id>.json. Inlines local url()s relative to `base_dir`.
pub fn build(parsed: &Parsed, base_dir: Option<&Path>) -> Built {
    let d = data();
    let mut diagnostics = Vec::new();
    let meta = &parsed.meta;
    let mut css = parsed.css.clone();
    let mut assets: Vec<AssetStat> = Vec::new();
    if let Some(base_dir) = base_dir {
        // value -> (data uri, error)
        let mut cache: IndexMap<String, (Option<String>, Option<String>)> = IndexMap::new();
        css = URL_RE
            .replace_all(&css, |m: &regex::Captures| {
                let all = m.get(0).unwrap().as_str().to_string();
                let v = js_trim(m.get(1).or(m.get(2)).or(m.get(3)).map_or("", |x| x.as_str())).to_string();
                if !is_local_path(&v) {
                    return all;
                }
                if !cache.contains_key(&v) {
                    let res = (|| -> Result<String, String> {
                        // (in the JS a malformed %-sequence throws out of build(); here it is reported)
                        let abs = resolve_asset(base_dir, &v)?.ok_or("테마 폴더 밖의 파일은 쓸 수 없습니다")?;
                        if !abs.exists() {
                            return Err("파일이 없습니다".into());
                        }
                        let uri = data_uri(&abs)?;
                        let bytes = std::fs::metadata(&abs).map_err(|e| e.to_string())?.len();
                        assets.push(AssetStat { path: v.clone(), bytes, chars: utf16_len(&uri) });
                        Ok(uri)
                    })();
                    cache.insert(v.clone(), match res {
                        Ok(u) => (Some(u), None),
                        Err(e) => (None, Some(e)),
                    });
                }
                match &cache[&v].0 {
                    Some(uri) => format!("url(\"{uri}\")"),
                    None => all,
                }
            })
            .into_owned();
        for (v, (_, err)) in &cache {
            let Some(err) = err else { continue };
            for u in parsed.local_urls.iter().filter(|x| &x.value == v) {
                diagnostics.push(diag(u.start, u.end, "error", format!("{v}: {err}")));
            }
        }
    }
    if let Some(syntax) = &parsed.syntax {
        css = syntax_css(syntax) + &css;
    }
    css += &prompt_css(&parsed.rules);
    let css_chars = utf16_len(&css);
    let asset_chars: usize = assets.iter().map(|a| a.chars).sum();
    if css_chars > d.limits.css_chars {
        diagnostics.push(diag(
            0,
            1,
            "error",
            format!(
                "CSS가 {}자입니다 (에셋 {}자 포함). 최대 {}자",
                thousands(css_chars),
                thousands(asset_chars),
                thousands(d.limits.css_chars)
            ),
        ));
    }
    let other = if meta.appearance == "dark" { "light" } else { "dark" };
    // Every role is written out. T3 Code fills a missing role from its own fallback palette (T3 Chat's, not
    // the stock one the designer shows) and never clears a role left over from the previous theme, so a
    // partial palette would look different in the app than in the preview.
    let full = |mode: &str| -> Value {
        let mut m: Map<String, Value> = d.stock.get(mode).iter().map(|(k, v)| (k.clone(), Value::String(v.clone()))).collect();
        for (k, v) in parsed.colors.get(mode) {
            m.insert(k.clone(), Value::String(v.clone()));
        }
        Value::Object(m)
    };
    let mut theme = Map::new();
    theme.insert("version".into(), Value::from(1));
    theme.insert("name".into(), Value::String(meta.name.clone()));
    theme.insert("appearance".into(), Value::String(meta.appearance.clone()));
    if let Some(syntax) = &parsed.syntax {
        theme.insert("syntax".into(), syntax.clone());
    }
    theme.insert("colors".into(), full(&meta.appearance));
    if !parsed.colors.get(other).is_empty() {
        let mut variants = Map::new();
        variants.insert(other.into(), full(other));
        theme.insert("variants".into(), Value::Object(variants));
    }
    if !css.is_empty() {
        theme.insert("css".into(), Value::String(css));
    }
    Built {
        theme: Value::Object(theme),
        diagnostics,
        stats: Stats { css_chars, limit: d.limits.css_chars, asset_chars, assets },
    }
}

/// `JSON.stringify(theme, null, 2) + "\n"`.
pub fn theme_json(theme: &Value) -> String {
    serde_json::to_string_pretty(theme).unwrap() + "\n"
}

pub fn has_errors(d: &[Diagnostic]) -> bool {
    d.iter().any(|x| x.severity == "error")
}

pub fn to_model(p: &Parsed) -> Model {
    Model {
        meta: p.meta.clone(),
        colors: p.colors.clone(),
        fonts: p.fonts.clone(),
        rules: p.rules.clone(),
        important: p.important,
        syntax: p.syntax.clone(),
        raw: p.raw.clone(),
    }
}

const SAMPLE_RAW: &str = r#"/* ── 직접 작성 CSS ──  앱 스타일 뒤에 적용돼요. 안 먹히면 !important.
   한쪽 모드만: .dark ...  /  :root:not(.dark) ...
   에셋: 이 파일 옆 assets/ 폴더에 넣고 url("./assets/파일명") — 자동으로 내장돼요.
   Ctrl+Space 로 안정 셀렉터 / 앱 변수 자동완성. */

svg.lucide {
  stroke-width: 1.75;
}
"#;

/// A new theme file. JS defaults: appearance "dark", full = true, both_modes = true.
pub fn template(id: &str, name: &str, appearance: &str, full: bool, both_modes: bool) -> String {
    const ESSENTIALS: [&str; 8] =
        ["canvas", "accent", "text", "border", "sidebar", "messageSurface", "messageAction", "codeBackground"];
    let d = data();
    let pick = |mode: &str| -> IndexMap<String, String> {
        d.stock
            .get(mode)
            .iter()
            .filter(|(r, _)| full || ESSENTIALS.contains(&r.as_str()))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect()
    };
    let other = if appearance == "dark" { "light" } else { "dark" };
    let mut colors = Colors::default();
    *colors.get_mut(appearance) = pick(appearance);
    *colors.get_mut(other) = if both_modes { pick(other) } else { IndexMap::new() };
    let px = |p: &str, v: &str| (p.to_string(), v.to_string());
    serialize(&Model {
        meta: Meta { id: id.into(), name: name.into(), appearance: appearance.into() },
        colors,
        fonts: vec![],
        rules: vec![
            Rule { sel: "[data-user-message-bubble]".into(), mode: "all".into(), props: vec![px("border-radius", "14px")], ..Rule::default() },
            Rule { sel: ".chat-markdown-codeblock".into(), mode: "all".into(), props: vec![px("border-radius", "10px")], ..Rule::default() },
        ],
        important: None,
        syntax: None,
        raw: SAMPLE_RAW.into(),
    })
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// JS `String(v)` (close enough for json values).
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Array(a) => a
            .iter()
            .map(|x| if x.is_null() { String::new() } else { js_string(x) })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
        other => other.to_string(),
    }
}

/// `{ ...obj }` of a json value as a palette (non-objects spread to nothing).
fn spread_colors(v: Option<&Value>) -> IndexMap<String, String> {
    match v {
        Some(Value::Object(m)) => m.iter().map(|(k, v)| (k.clone(), js_string(v))).collect(),
        _ => IndexMap::new(),
    }
}

/// A .t3theme.css from T3 Code theme JSON.
pub fn from_json(json: &str, fallback_id: &str) -> Result<String, String> {
    let t: Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    if t.is_null() {
        return Err("Cannot read properties of null (reading 'appearance')".into());
    }
    let get = |k: &str| t.get(k);
    let appearance = if get("appearance").and_then(Value::as_str) == Some("light") { "light" } else { "dark" };
    let other = if appearance == "dark" { "light" } else { "dark" };
    let id_src = if truthy(get("id")) {
        get("id").unwrap().as_str().ok_or("t.id.toLowerCase is not a function")?.to_string()
    } else if !fallback_id.is_empty() {
        fallback_id.to_string()
    } else {
        "my-theme".to_string()
    };
    // .toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")
    let id = NON_ID.replace_all(&id_src.to_lowercase(), "-").trim_matches('-').to_string();
    let id = if id.is_empty() { "my-theme".to_string() } else { id };
    let name = if truthy(get("name")) {
        js_string(get("name").unwrap())
    } else if truthy(get("label")) {
        js_string(get("label").unwrap())
    } else {
        id.clone()
    };
    let mut colors = Colors::default();
    *colors.get_mut(appearance) = if truthy(get("colors")) { spread_colors(get("colors")) } else { IndexMap::new() };
    let variant = get("variants").filter(|v| truthy(Some(v))).and_then(|v| v.get(other)).filter(|v| truthy(Some(v)));
    *colors.get_mut(other) = spread_colors(variant);
    let mut rules = vec![];
    let raw = if truthy(get("css")) {
        let css = js_string(get("css").unwrap());
        let generated = get("syntax").map(syntax_css).unwrap_or_default();
        let mut user = css.strip_prefix(&generated).unwrap_or(&css).to_string();
        if let Some((rest, taken)) = take_prompt_rules(&user) {
            (user, rules) = (rest, taken);
        }
        format!("/* ── 직접 작성 CSS (가져온 테마) ── */\n{user}\n")
    } else {
        SAMPLE_RAW.to_string()
    };
    let syntax = get("syntax").filter(|v| !v.is_null()).cloned();
    if syntax.as_ref().is_some_and(|s| !valid_syntax(s)) {
        return Err("구문 강조 설정 형식을 확인해 주세요.".into());
    }
    Ok(serialize(&Model {
        // the taken rules carry their own !important flags
        important: (!rules.is_empty()).then_some(false),
        syntax,
        meta: Meta { id, name, appearance: appearance.into() },
        colors,
        fonts: vec![],
        rules,
        raw,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_marks_follow_gradient_mode_without_editing_source() {
        let mut m = to_model(&parse_editor(&template("demo", "Demo", "dark", true, true)));
        m.rules[0].sel = ".composer-tiptap".into();
        m.rules[0].mode = "dark".into();
        m.rules[0].props.push(("--studio-text-gradient".into(), "linear-gradient(red,blue)".into()));
        let src = serialize(&m);
        assert!(!src.contains("::spelling-error"));
        let built = build(&parse_editor(&src), None);
        let css = built.theme["css"].as_str().unwrap();
        assert!(css.contains(".dark .composer-tiptap::spelling-error"));
        assert!(css.contains(".dark .composer-tiptap::grammar-error"));
    }

    #[test]
    fn imported_prompt_gradient_stays_editable() {
        let words = |b: &Built| b.theme["css"].as_str().unwrap().split_whitespace().collect::<Vec<_>>().join(" ");
        let gradient = |mode: &str| Rule {
            sel: ".composer-tiptap".into(),
            mode: mode.into(),
            props: [
                ("--studio-text-gradient", "linear-gradient(135deg in oklch, #ff0000 0%, #0000ff 100%)"),
                ("background-image", "var(--studio-text-gradient)"),
                ("background-clip", "text"),
                ("-webkit-text-fill-color", "transparent"),
                ("padding-left", "12px"),
            ].map(|(p, v)| (p.to_string(), v.to_string())).to_vec(),
            ..Rule::default()
        };
        for modes in [&["all"][..], &["dark"], &["light"], &["light", "dark"]] {
            for important in [true, false] {
                let mut m = to_model(&parse_editor(&template("demo", "Demo", "dark", true, true)));
                m.important = Some(important);
                m.rules.extend(modes.iter().map(|x| gradient(x)));
                let built = build(&parse_editor(&serialize(&m)), None);
                let text = from_json(&theme_json(&built.theme), "demo").unwrap();
                let mut back = to_model(&parse_editor(&text));
                assert_eq!(back.rules.iter().map(|r| r.mode.as_str()).collect::<Vec<_>>(), modes);
                assert!(!back.raw.contains(".composer-tiptap") && !back.raw.contains(".text-placeholder"), "{}", back.raw);
                assert!(back.raw.contains("svg.lucide") && back.raw.contains("[data-user-message-bubble]"));
                // nothing is lost or doubled on the way back
                let again = build(&parse_editor(&text), None);
                let sorted = |b: &Built| { let w = words(b); let mut v: Vec<String> = w.split('}').map(|x| x.trim().to_string()).collect(); v.sort(); v };
                assert_eq!(sorted(&again), sorted(&built));
                // removing the gradient leaves readable text in every mode
                back.rules.clear();
                let cleared = build(&parse_editor(&serialize(&back)), None);
                assert!(!words(&cleared).contains("transparent"), "{}", words(&cleared));
            }
        }
    }

    #[test]
    fn import_keeps_handwritten_prompt_css() {
        let proof = ".composer-tiptap p { color: transparent !important; caret-color: var(--foreground, CanvasText); }";
        for css in [
            proof.to_string(),
            format!(".composer-tiptap {{ color: red; }}\n{proof}"),
            format!(".composer-tiptap {{ --studio-text-gradient: linear-gradient(red, blue); }}\n{proof}"),
        ] {
            let input = serde_json::json!({"id":"demo","name":"Demo","appearance":"dark","css":css});
            let m = to_model(&parse_editor(&from_json(&input.to_string(), "demo").unwrap()));
            assert!(m.rules.is_empty());
            assert!(m.raw.contains(&css), "{}", m.raw);
        }
    }

    #[test]
    fn placeholder_follows_prompt_layout_without_editing_source() {
        let mut m = to_model(&parse_editor(&template("demo", "Demo", "dark", true, true)));
        let placeholder = PROMPT_PLACEHOLDER;
        let base = format!("\n{placeholder} {{ margin: calc(var(--spacing) * -1); padding: var(--spacing); }}");
        let rule = |mode: &str, props: &[(&str, &str)]| Rule {
            sel: ".composer-tiptap".into(),
            mode: mode.into(),
            props: props.iter().map(|(p, v)| (p.to_string(), v.to_string())).collect(),
            ..Rule::default()
        };
        m.rules = vec![rule("all", &[("color", "red")])];
        let built = build(&parse_editor(&serialize(&m)), None);
        assert!(!built.theme["css"].as_str().unwrap().contains(placeholder));

        // heights stay with the text; an !important on the text is not copied
        m.rules = vec![rule("light", &[("color", "red"), ("translate", "0px 86px"), ("padding-left", "12px"), ("height", "0px")])];
        m.rules[0].priority = vec![None, None, Some(true), Some(true)];
        let src = serialize(&m);
        assert!(!src.contains(".text-placeholder"));
        let built = build(&parse_editor(&src), None);
        let css = built.theme["css"].as_str().unwrap();
        assert!(css.ends_with(&format!("{base}\n:root:not(.dark) {placeholder} {{ translate: 0px 86px; padding-left: 12px; }}")));
        assert_eq!(built.stats.css_chars, utf16_len(css));

        // the box is written once, so a mode's own rule can't undo another mode's spacing;
        // auto margins act like they do on the text (a block in a block)
        m.rules = vec![
            rule("all", &[("padding", "20px"), ("margin-left", "auto"), ("margin-right", "auto"), ("margin-top", "auto")]),
            rule("dark", &[("translate", "0px 10px")]),
        ];
        let built = build(&parse_editor(&serialize(&m)), None);
        let css = built.theme["css"].as_str().unwrap();
        assert!(css.ends_with(&format!(
            "{base}\n{placeholder} {{ padding: 20px; margin-left: auto; margin-right: auto; margin-top: 0px; width: 100%; }}\n.dark {placeholder} {{ translate: 0px 10px; }}"
        )));
        assert_eq!(css.matches("var(--spacing)").count(), 2);
    }

    #[test]
    fn editor_preserves_priorities_and_selector_origin() {
        let old = template("demo", "Demo", "dark", true, true)
            .replace("14px !important;", "14px; color: red !important; --tone: blue !important;");
        let mut m = to_model(&parse_editor(&old));
        assert_eq!(m.rules[0].priority, vec![None, Some(true), Some(true)]);
        m.rules[0].target = Some(".sample:is(.a,.b)".into());
        m.rules[0].mode = "light".into();
        let text = serialize(&m);
        assert!(text.contains(":root:not(.dark) .sample:is(.a,.b) {"));
        assert!(text.contains("border-radius: 14px;"));
        assert!(text.contains("--tone: blue !important;"));
        assert_eq!(to_model(&parse_editor(&text)), m);
        let modified = parse_editor(&text.replace("red !important", "red"));
        assert_eq!(modified.rules[0].priority[1], Some(false));
        let mut changed = to_model(&modified);
        changed.important = Some(true);
        let saved = serialize(&changed);
        assert!(saved.contains("color: red;"));
        assert!(saved.contains("border-radius: 14px !important;"));
    }

    #[test]
    fn syntax_survives_import_edit_and_publish() {
        let syntax = serde_json::json!({
            "light":{"keyword":{"color":"#013456","font_weight":700}},
            "dark":{"comment":{"font_style":"italic"},"variable.member":{"color":"#abcdef80"}}
        });
        let input = serde_json::json!({"id":"demo","name":"Demo","appearance":"light","syntax":syntax});
        let text = from_json(&input.to_string(), "demo").unwrap();
        let model = to_model(&parse(&text));
        assert_eq!(model.syntax.as_ref(), Some(&syntax));
        let saved = serialize(&super::super::host::clean_model(&serde_json::to_value(model).unwrap()));
        let built = build(&parse(&saved), None);
        assert_eq!(built.theme["syntax"], syntax);
        let css = built.theme["css"].as_str().unwrap();
        assert!(css.contains(":root:not(.dark) .chat-markdown-codeblock .chat-markdown-shiki"));
        assert!(css.contains("color:#b12251"));
        assert!(css.contains("color:#013456!important;font-weight:700!important;"));
        assert!(css.contains("font-style:italic!important;"));
        assert_eq!(built.stats.css_chars, utf16_len(css));
        let imported = from_json(&theme_json(&built.theme), "demo").unwrap();
        let again = build(&parse(&imported), None);
        assert_eq!(again.theme["css"], built.theme["css"]);
        for bad in ["#fff", "red", "#GGGGGG"] {
            assert!(has_errors(&parse(&saved.replace("#013456", bad)).diagnostics));
        }
    }

    #[test]
    fn blank_keeps_utf16_length() {
        let s = "a/*😀*/b/* x";
        assert_eq!(utf16_len(&blank(s)), utf16_len(s));
        assert_eq!(strip_comments(s), "a b ");
    }

    #[test]
    fn ext() {
        assert_eq!(ext_lower("..png"), "png");
        assert_eq!(ext_lower(".png"), "");
        assert_eq!(ext_lower("a."), "");
        assert_eq!(ext_lower("x/.hidden"), "");
        assert_eq!(ext_lower("C:\\a.b\\c.WOFF2"), "woff2");
    }
}
