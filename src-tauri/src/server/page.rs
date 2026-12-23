//! The designer and home-screen pages (scripts and styles inlined), as lib/page.js built them.
//! Files are embedded in the executable; debug builds read them from disk on every request (rust-embed),
//! so editing media/ only needs a reload.
use base64::Engine;
use serde_json::{Map, Value};
use std::borrow::Cow;

#[derive(rust_embed::Embed)]
#[folder = "../media/"]
#[include = "*.js"]
#[include = "*.css"]
#[include = "*.json"]
#[include = "*.html"]
#[include = "icon-small.svg"]
struct Media;

#[derive(rust_embed::Embed)]
#[folder = "../lib/"]
#[include = "model.js"]
struct Lib;

/// Monaco (VS Code's editor) for the code panel: only what the CSS language needs.
#[derive(rust_embed::Embed)]
#[folder = "../node_modules/monaco-editor/min/"]
#[include = "vs/loader.js"]
#[include = "vs/nls.messages.ko.js"]
#[include = "vs/editor/*"]
#[include = "vs/base/**/*"]
#[include = "vs/language/css/*"]
#[include = "vs/basic-languages/css/*"]
struct Monaco;

fn media(name: &str) -> String {
    Media::get(name).map(|f| String::from_utf8_lossy(&f.data).into_owned()).unwrap_or_default()
}

/// A Monaco file under min/ (e.g. "vs/loader.js").
pub fn monaco_file(rel: &str) -> Option<Cow<'static, [u8]>> {
    Monaco::get(rel).map(|f| f.data)
}

pub fn has_monaco() -> bool {
    Monaco::get("vs/loader.js").is_some()
}

fn safe_script(s: &str) -> String {
    let re = regex::Regex::new(r"(?i)</script").unwrap();
    re.replace_all(s, r"<\/script").into_owned()
}

fn cfg_json(v: &Value) -> String {
    v.to_string().replace('<', "\\u003c")
}

fn ui_data() -> Value {
    let mut d: Map<String, Value> = serde_json::from_str(crate::core::data::DATA_JSON).unwrap_or_default();
    d.remove("RESERVED_IDS");
    Value::Object(d)
}

fn icon_link(logo: &str) -> String {
    format!(
        r#"<link rel="icon" href="data:image/svg+xml;base64,{}">"#,
        base64::engine::general_purpose::STANDARD.encode(logo.as_bytes())
    )
}

fn model_js() -> String {
    Lib::get("model.js").map(|f| String::from_utf8_lossy(&f.data).into_owned()).unwrap_or_default()
}

pub fn designer_html(token: &str) -> String {
    let logo = media("icon-small.svg").trim().to_string();
    let t3_preview: Value = serde_json::from_str(&media("t3-preview.json")).unwrap_or(Value::Null);
    let mut cfg = Map::new();
    cfg.insert("token".into(), token.into());
    cfg.insert("data".into(), ui_data());
    cfg.insert("mockHtml".into(), media("mock.html").into());
    cfg.insert("t3Preview".into(), t3_preview);
    cfg.insert("syntaxColors".into(), serde_json::from_str(include_str!("../../../media/syntax-colors.json")).unwrap());
    cfg.insert("isolated".into(), std::env::var_os("T3_THEME_STUDIO_ISOLATED").is_some().into());
    cfg.insert("logoSvg".into(), logo.clone().into());
    format!(
        "<!doctype html>\n<html lang=\"ko\"><head><meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>T3 Theme Studio</title>\n{}\n<style>{}</style>\n</head><body>\n<script>window.__T3_CFG__ = {};</script>\n<script>{}</script>\n<script>{}</script>\n<script>{}</script>\n<script>{}</script>\n</body></html>",
        icon_link(&logo),
        media("designer.css"),
        cfg_json(&Value::Object(cfg)),
        safe_script(&model_js()),
        safe_script(&media("icons.js")),
        safe_script(&media("code.js")),
        safe_script(&media("designer.js")),
    )
}

/// The app's outer page: tab strip + home screen (file manager). Tabs are iframes of designer_html.
pub fn shell_html(token: &str, shell: Option<&str>, open_on_start: &[String]) -> String {
    let logo = media("icon-small.svg").trim().to_string();
    let raw: Map<String, Value> = serde_json::from_str(crate::core::data::DATA_JSON).unwrap_or_default();
    let mut cfg = Map::new();
    cfg.insert("token".into(), token.into());
    cfg.insert("shell".into(), shell.map(Value::from).unwrap_or(Value::Null));
    cfg.insert("openOnStart".into(), open_on_start.iter().map(|s| Value::from(s.as_str())).collect::<Vec<_>>().into());
    cfg.insert("isolated".into(), std::env::var_os("T3_THEME_STUDIO_ISOLATED").is_some().into());
    cfg.insert("logoSvg".into(), logo.clone().into());
    cfg.insert("presets".into(), raw.get("PRESETS").cloned().unwrap_or(Value::Null));
    cfg.insert("stock".into(), raw.get("STOCK").cloned().unwrap_or(Value::Null));
    format!(
        "<!doctype html>\n<html lang=\"ko\"><head><meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>T3 Theme Studio</title>\n{}\n<style>{}</style>\n</head><body>\n<script>window.__T3_SHELL__ = {};</script>\n<script>{}</script>\n<script>{}</script>\n<script>{}</script>\n</body></html>",
        icon_link(&logo),
        media("shell.css"),
        cfg_json(&Value::Object(cfg)),
        safe_script(&model_js()),
        safe_script(&media("icons.js")),
        safe_script(&media("shell.js")),
    )
}
