//! Small HTTP helpers shared by the hub and the per-file studios (same headers and error shapes as the
//! old Node servers).
use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::Response;
use serde_json::Value;

pub const JSON: &str = "application/json; charset=utf-8";
pub const TEXT: &str = "text/plain; charset=utf-8";
pub const HTML: &str = "text/html; charset=utf-8";

pub fn send(code: StatusCode, body: impl Into<Body>, ctype: &str) -> Response {
    let mut r = Response::new(body.into());
    *r.status_mut() = code;
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(ctype).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    r
}

pub fn json(code: StatusCode, v: &Value) -> Response {
    send(code, v.to_string(), JSON)
}

pub fn ok(v: Value) -> Response {
    json(StatusCode::OK, &v)
}

pub fn error(code: StatusCode, msg: &str) -> Response {
    json(code, &serde_json::json!({ "error": msg }))
}

pub fn not_found() -> Response {
    error(StatusCode::NOT_FOUND, "not found")
}

/// Only 127.0.0.1 / localhost may talk to the local servers (DNS-rebinding guard).
pub fn local_host(headers: &HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    let name = host.split(':').next().unwrap_or("");
    name == "127.0.0.1" || name == "localhost"
}

pub fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

/// URLSearchParams.get(name)
pub fn query_param(uri: &Uri, name: &str) -> Option<String> {
    let q = uri.query()?;
    for pair in q.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if form_decode(k) == name {
            return Some(form_decode(v));
        }
    }
    None
}

fn form_decode(s: &str) -> String {
    let s = s.replace('+', " ");
    percent_encoding::percent_decode_str(&s).decode_utf8_lossy().into_owned()
}

/// decodeURIComponent: fails on a malformed sequence or invalid UTF-8.
pub fn decode_component(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if i + 2 >= b.len() || !b[i + 1].is_ascii_hexdigit() || !b[i + 2].is_ascii_hexdigit() {
                return Err("URI malformed".into());
            }
            i += 3;
            continue;
        }
        i += 1;
    }
    percent_encoding::percent_decode_str(s).decode_utf8().map(|c| c.into_owned()).map_err(|_| "URI malformed".to_string())
}

/// Reads a JSON request body (empty → {}), refusing bodies over `limit` bytes.
pub async fn read_json(body: Body, limit: usize) -> Result<Value, String> {
    let bytes = axum::body::to_bytes(body, limit).await.map_err(|_| "요청이 너무 큽니다".to_string())?;
    if bytes.is_empty() {
        return Ok(Value::Object(Default::default()));
    }
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

/// JS `String(v || "")` for a JSON value.
pub fn js_str(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => {
            if n.as_f64() == Some(0.0) {
                String::new()
            } else {
                js_number(n)
            }
        }
        Some(Value::Bool(true)) => "true".into(),
        Some(Value::Array(a)) => a.iter().map(|x| match x {
            Value::Null => String::new(),
            other => js_str(Some(other)),
        }).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// JS number → string for the integers/simple decimals the UI sends.
pub fn js_number(n: &serde_json::Number) -> String {
    if let Some(i) = n.as_i64() {
        return i.to_string();
    }
    let f = n.as_f64().unwrap_or(0.0);
    if f.fract() == 0.0 && f.abs() < 1e21 {
        format!("{}", f as i64)
    } else {
        format!("{}", f)
    }
}

/// `+v` for an index sent by the UI (number or numeric string); None when not a number.
pub fn js_index(v: Option<&Value>) -> Option<i64> {
    match v? {
        Value::Number(n) => n.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

pub fn mime_for(ext: &str) -> &'static str {
    match ext {
        "jpg" | "jpeg" => "image/jpeg",
        "css" => "text/css; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "html" => "text/html; charset=utf-8",
        e => crate::core::theme::mime(e).unwrap_or("application/octet-stream"),
    }
}

pub fn send_file(path: Option<&std::path::Path>) -> Response {
    let Some(p) = path else { return not_found() };
    match std::fs::read(p) {
        Ok(bytes) => {
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            send(StatusCode::OK, bytes, mime_for(&ext))
        }
        Err(_) => not_found(),
    }
}

pub fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

pub fn mtime_ms(meta: &std::fs::Metadata) -> f64 {
    meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

pub fn random_token() -> String {
    let mut b = [0u8; 18];
    getrandom::fill(&mut b).expect("random");
    hex::encode(b)
}
