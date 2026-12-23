//! Port of the server-side half of lib/model.js: the editable theme model -> .t3theme.css text,
//! plus `derivePalette`. The browser keeps using model.js itself.
use super::data::{data, Data};
use super::text::{js_trim, js_trim_end, js_trim_start, utf16_len};
use indexmap::IndexMap;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

pub const DESIGNER_START: &str = "@designer-start";
pub const DESIGNER_END: &str = "@designer-end";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Meta {
    pub id: String,
    pub name: String,
    pub appearance: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Colors {
    pub light: IndexMap<String, String>,
    pub dark: IndexMap<String, String>,
}

impl Colors {
    /// "light" -> light, anything else -> dark.
    pub fn get(&self, mode: &str) -> &IndexMap<String, String> {
        if mode == "light" {
            &self.light
        } else {
            &self.dark
        }
    }
    pub fn get_mut(&mut self, mode: &str) -> &mut IndexMap<String, String> {
        if mode == "light" {
            &mut self.light
        } else {
            &mut self.dark
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Font {
    pub family: String,
    pub src: String,
}

/// A designer rule. `mode` is "all", "dark" or "light"; props are `[prop, value]` pairs.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Rule {
    pub sel: String,
    pub mode: String,
    pub props: Vec<(String, String)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub priority: Vec<Option<bool>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Model {
    pub meta: Meta,
    pub colors: Colors,
    pub fonts: Vec<Font>,
    pub rules: Vec<Rule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub syntax: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub important: Option<bool>,
    pub raw: String,
}

// `\s*!important\s*$` with JS `\s` and an ASCII-only /i (JS's non-unicode /i never folds non-ASCII
// letters onto ASCII ones).
pub(crate) static IMPORTANT_END: LazyLock<Regex> = LazyLock::new(|| {
    let ws = super::text::JS_SPACE_CLASS;
    Regex::new(&format!(r"[{ws}]*!(?i-u:important)[{ws}]*$")).unwrap()
});

pub fn meta_header(meta: &Meta) -> String {
    let name = if meta.name.is_empty() { &meta.id } else { &meta.name };
    let ap = if meta.appearance == "light" { "light" } else { "dark" };
    format!(
        "/*\n * T3 Code 테마 — 저장하지 않아도 편집 즉시 T3 Code에 반영돼요.\n * @id {}\n * @name {}\n * @appearance {}\n */\n",
        meta.id, name, ap
    )
}

pub fn color_block(mode: &str, palette: &IndexMap<String, String>, d: &Data) -> String {
    if palette.is_empty() {
        return String::new();
    }
    let title = if mode == "dark" { "다크" } else { "라이트" };
    let mut out = format!("\n/* ── {title} 모드 색 ── */\n.t3-colors-{mode} {{\n");
    let mut seen = std::collections::HashSet::new();
    // palette[r] is tested for truthiness: an empty value is not listed in its group
    let set = |r: &str| palette.get(r).filter(|v| !v.is_empty());
    for g in &d.groups {
        let rows: Vec<&str> = g.roles.iter().map(|(r, _)| r.as_str()).filter(|r| set(r).is_some()).collect();
        if rows.is_empty() {
            continue;
        }
        out += &format!("  /* {} */\n", g.title);
        for r in rows {
            seen.insert(r);
            let pad = " ".repeat(30usize.saturating_sub(utf16_len(r)).max(1));
            let label = d.role_label.get(r).filter(|l| !l.is_empty()).map(String::as_str).unwrap_or(r);
            out += &format!("  --{r}: {};{pad}/* {label} */\n", palette[r]);
        }
    }
    for (r, v) in palette {
        if !seen.contains(r.as_str()) {
            out += &format!("  --{r}: {v};\n");
        }
    }
    out + "}\n"
}

pub fn prefix_selector(sel: &str, mode: &str) -> String {
    if mode != "dark" && mode != "light" {
        return sel.to_string();
    }
    let pre = if mode == "dark" { ".dark " } else { ":root:not(.dark) " };
    split_top(sel, ',').iter().map(|s| format!("{pre}{}", js_trim(s))).collect::<Vec<_>>().join(",\n")
}

/// `/^[\w-]+$/.test(f) ? `"${f}"` : JSON.stringify(f)`.
pub fn quote_family(f: &str) -> String {
    if !f.is_empty() && f.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        format!("\"{f}\"")
    } else {
        // serde_json escapes like JSON.stringify (\" \\ \n ..., other controls as lowercase \u00xx)
        serde_json::to_string(f).unwrap()
    }
}

/// Designer CSS. `important` adds !important to every declaration except custom properties.
pub fn designer_css(model: &Model, important: bool) -> String {
    let mut out = String::new();
    for f in &model.fonts {
        if f.family.is_empty() || f.src.is_empty() {
            continue;
        }
        out += &format!(
            "@font-face {{\n  font-family: {};\n  src: url(\"{}\");\n  font-display: swap;\n}}\n",
            quote_family(&f.family),
            f.src
        );
    }
    if let Some(default) = model.important {
        out += &format!("/* @important {default} */\n");
    }
    if let Some(syntax) = &model.syntax {
        let json = syntax.to_string().replace('/', "\\u002f").replace('@', "\\u0040");
        out += &format!("/* @syntax {json} */\n");
    }
    for r in &model.rules {
        let props: Vec<_> = r.props.iter().enumerate().filter(|(_, (p, v))| !p.is_empty() && !js_trim(v).is_empty()).collect();
        if (props.is_empty() && r.target.is_none()) || r.sel.is_empty() {
            continue;
        }
        if r.target.is_some() || r.priority.iter().any(Option::is_some) {
            let meta = serde_json::json!([r.sel, r.priority]).to_string().replace('/', "\\u002f").replace('@', "\\u0040");
            out += &format!("/* @rule {meta} */\n");
        }
        out += &format!("{} {{\n", prefix_selector(r.target.as_ref().unwrap_or(&r.sel), &r.mode));
        for (i, (p, v)) in props {
            let val = IMPORTANT_END.replace(js_trim(v), "");
            let imp = if r.priority.get(i).copied().flatten().unwrap_or(important && !p.starts_with("--")) { " !important" } else { "" };
            out += &format!("  {p}: {val}{imp};\n");
        }
        out += "}\n";
    }
    out
}

pub fn designer_block(model: &Model) -> String {
    format!(
        "\n/* {DESIGNER_START} — GUI 디자이너가 관리하는 영역 (직접 고쳐도 되지만 단순 규칙만 유지돼요) */\n{}/* {DESIGNER_END} */\n",
        designer_css(model, model.important.unwrap_or(true))
    )
}

/// Canonical file text: meta, color blocks, designer block, then the user's own CSS verbatim.
pub fn serialize(model: &Model) -> String {
    let d = data();
    let ap = if model.meta.appearance == "light" { "light" } else { "dark" };
    let other = if ap == "dark" { "light" } else { "dark" };
    let mut out = meta_header(&model.meta);
    out += &color_block(ap, model.colors.get(ap), d);
    out += &color_block(other, model.colors.get(other), d);
    out += &designer_block(model);
    let raw = js_trim_start(&model.raw);
    if !raw.is_empty() {
        // raw.replace(/\s*$/, "\n")
        out += "\n";
        out += js_trim_end(raw);
        out += "\n";
    }
    out
}

/// Split on a separator at top level (outside quotes/parens/brackets).
pub fn split_top(s: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut q: Option<char> = None;
    let mut cur = String::new();
    let mut it = s.chars();
    while let Some(c) = it.next() {
        if let Some(qc) = q {
            cur.push(c);
            if c == '\\' {
                if let Some(n) = it.next() {
                    cur.push(n);
                }
            } else if c == qc {
                q = None;
            }
            continue;
        }
        if c == '"' || c == '\'' {
            q = Some(c);
            cur.push(c);
            continue;
        }
        if c == '(' || c == '[' {
            depth += 1;
        } else if c == ')' || c == ']' {
            depth = depth.saturating_sub(1);
        }
        if c == sep && depth == 0 {
            out.push(std::mem::take(&mut cur));
            continue;
        }
        cur.push(c);
    }
    if !js_trim(&cur).is_empty() {
        out.push(cur);
    }
    out
}

// ---------------------------------------------------------------- palette from a few base colors
type Rgb = [f64; 3];

static HEX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$").unwrap());

pub fn hex_rgb(h: &str) -> Option<Rgb> {
    let caps = HEX_RE.captures(js_trim(h))?;
    let mut s = caps[1].to_string();
    if s.len() == 3 {
        s = s.chars().flat_map(|c| [c, c]).collect();
    }
    let p = |i: usize| u8::from_str_radix(&s[i..i + 2], 16).unwrap() as f64;
    Some([p(0), p(2), p(4)])
}

/// JS Math.round: floor(x + 0.5).
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

pub fn rgb_hex(c: Rgb) -> String {
    let mut out = String::from("#");
    for x in c {
        out += &format!("{:02x}", js_round(x.clamp(0.0, 255.0)) as u32);
    }
    out
}

pub fn mix_rgb(a: Rgb, b: Rgb, t: f64) -> Rgb {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

pub fn luminance(c: Rgb) -> f64 {
    let l = c.map(|x| {
        let x = x / 255.0;
        if x <= 0.03928 {
            x / 12.92
        } else {
            ((x + 0.055) / 1.055).powf(2.4)
        }
    });
    0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]
}

pub fn contrast_on(c: Rgb) -> &'static str {
    if luminance(c) > 0.42 {
        "#111111"
    } else {
        "#ffffff"
    }
}

/// Full 61-role palette from background, accent and (optional) text color, all `#hex`.
/// `stock` supplies status colors (error/warning/search) that shouldn't follow the theme hue.
/// Key order is exactly that of the JS object literal.
pub fn derive_palette(
    canvas: &str,
    accent: &str,
    text: Option<&str>,
    stock: Option<&IndexMap<String, String>>,
) -> Option<IndexMap<String, String>> {
    let bg = hex_rgb(canvas)?;
    let ac = hex_rgb(accent)?;
    let dark = luminance(bg) < 0.18;
    let fg = text.and_then(hex_rgb).unwrap_or(if dark { [236.0, 236.0, 240.0] } else { [39.0, 39.0, 42.0] });
    let m = |t: f64| rgb_hex(mix_rgb(bg, fg, t));
    let mt = |t: f64, to: Rgb| rgb_hex(mix_rgb(bg, to, t));
    let black = [0.0; 3];
    let white = [255.0; 3];
    let side = if dark { mix_rgb(bg, black, 0.28) } else { mix_rgb(bg, fg, 0.025) };
    let sm = |t: f64| rgb_hex(mix_rgb(side, fg, t));
    let raised = if dark { m(0.05) } else { mt(0.6, white) };
    let muted = rgb_hex(mix_rgb(fg, bg, 0.45));
    let (fg_hex, bg_hex, ac_hex) = (rgb_hex(fg), rgb_hex(bg), rgb_hex(ac));
    let empty = IndexMap::new();
    let s = stock.unwrap_or(&empty);
    // `s.x || fallback`
    let sv = |k: &str| s.get(k).filter(|v| !v.is_empty()).cloned();
    let err = sv("error").and_then(|v| hex_rgb(&v)).unwrap_or([251.0, 44.0, 54.0]);
    let warn = sv("warning").and_then(|v| hex_rgb(&v)).unwrap_or([254.0, 154.0, 0.0]);
    let pick = |a: String, b: String| if dark { a } else { b };

    let entries: Vec<(&str, String)> = vec![
        ("canvas", bg_hex.clone()),
        ("chrome", bg_hex.clone()),
        ("toolbar", bg_hex.clone()),
        ("toolbarForeground", fg_hex.clone()),
        ("toolbarBorder", m(0.09)),
        ("toolbarControl", pick(m(0.04), mt(0.7, white))),
        ("toolbarControlForeground", fg_hex.clone()),
        ("toolbarControlHover", m(0.08)),
        ("surface", pick(m(0.04), mt(0.7, white))),
        ("surfaceRaised", raised),
        ("surfaceOverlay", pick(m(0.06), mt(0.8, white))),
        ("text", fg_hex.clone()),
        ("textMuted", muted.clone()),
        ("border", m(0.09)),
        ("input", m(0.13)),
        ("focus", ac_hex.clone()),
        ("accent", ac_hex.clone()),
        ("accentForeground", contrast_on(ac).to_string()),
        ("secondary", pick(m(0.04), m(0.02))),
        ("secondaryForeground", fg_hex.clone()),
        ("muted", pick(m(0.04), m(0.02))),
        ("mutedForeground", muted.clone()),
        ("placeholder", muted.clone()),
        ("secondaryLabel", muted.clone()),
        ("iconMuted", muted.clone()),
        ("accentSurface", mt(if dark { 0.16 } else { 0.1 }, ac)),
        ("accentSurfaceForeground", fg_hex.clone()),
        ("messageSurface", m(if dark { 0.08 } else { 0.05 })),
        ("messageForeground", fg_hex.clone()),
        ("messageAction", ac_hex.clone()),
        ("messageActionForeground", contrast_on(ac).to_string()),
        ("messageActionHover", rgb_hex(mix_rgb(ac, if dark { white } else { black }, 0.12))),
        ("codeBackground", pick(m(0.03), mt(0.7, white))),
        ("codeForeground", fg_hex.clone()),
        ("error", rgb_hex(err)),
        ("errorForeground", sv("errorForeground").unwrap_or_else(|| rgb_hex(err))),
        ("errorSurface", mt(if dark { 0.16 } else { 0.08 }, err)),
        ("warning", rgb_hex(warn)),
        ("warningForeground", sv("warningForeground").unwrap_or_else(|| rgb_hex(warn))),
        ("warningSurface", mt(if dark { 0.16 } else { 0.08 }, warn)),
        ("update", ac_hex.clone()),
        ("updateForeground", ac_hex.clone()),
        ("updateSurface", mt(if dark { 0.16 } else { 0.1 }, ac)),
        ("searchMatchBackground", sv("searchMatchBackground").unwrap_or_else(|| "#ffde8b".into())),
        ("searchMatchForeground", sv("searchMatchForeground").unwrap_or_else(|| "#21180a".into())),
        ("searchMatchActiveBackground", sv("searchMatchActiveBackground").unwrap_or_else(|| "#eea52b".into())),
        ("searchMatchActiveForeground", sv("searchMatchActiveForeground").unwrap_or_else(|| "#21180a".into())),
        ("sidebar", rgb_hex(side)),
        ("sidebarForeground", fg_hex.clone()),
        ("sidebarMutedForeground", muted.clone()),
        ("sidebarControlSurface", sm(0.06)),
        ("sidebarRowHover", sm(0.05)),
        ("sidebarRowActive", sm(0.08)),
        ("sidebarRowSelected", sm(0.09)),
        ("sidebarBorder", m(0.08)),
        ("terminalBackground", bg_hex.clone()),
        ("terminalForeground", fg_hex.clone()),
        ("terminalCursor", ac_hex.clone()),
        ("terminalSelection", mt(0.3, ac)),
        ("terminalScrollbar", m(0.18)),
        ("terminalScrollbarHover", m(0.28)),
    ];
    Some(entries.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounding_and_hex() {
        assert_eq!(rgb_hex([0.5, 254.5, 300.0]), "#01ffff");
        assert_eq!(hex_rgb("#fffff"), Some([255.0; 3]));
        assert_eq!(hex_rgb("#ffff"), None);
        assert_eq!(hex_rgb(" #12345678 "), Some([0x12 as f64, 0x34 as f64, 0x56 as f64]));
    }
}
