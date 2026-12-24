//! Server API tests (was test/roundtrip.js part 6). Temp folders and a missing CLI only: never the real
//! T3 Code or its themes folder.
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use t3studio::server::{start_hub, Hooks, Options};

struct Res {
    status: u16,
    headers: String,
    body: String,
}

/// Minimal HTTP/1.1 client (Connection: close) so the tests need no HTTP crate.
fn request(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: Option<&Value>) -> Res {
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let mut req = format!("{} {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\nContent-Length: {}\r\n", method, path, port, body.len());
    for (k, v) in headers {
        req += &format!("{}: {}\r\n", k, v);
    }
    req += "\r\n";
    req += &body;
    s.write_all(req.as_bytes()).unwrap();
    let mut buf = vec![];
    s.read_to_end(&mut buf).unwrap();
    let text = String::from_utf8_lossy(&buf).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    Res { status, headers: head.to_lowercase(), body: body.to_string() }
}

fn tmpdir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("t3ts-rs-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    // long path: watching an 8.3 short name misbehaves on Windows
    t3studio::server::hub::real_path(&d)
}

fn token_of(url: &str) -> String {
    url.split("t=").nth(1).unwrap().split('&').next().unwrap().to_string()
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(f).await.unwrap()
}

fn options(tmp: &Path, port: u16) -> Options {
    Options {
        themes_dir: Some(tmp.join("themes")),
        work_dir: Some(tmp.join("work")),
        state_file: Some(tmp.join("recent.json")),
        cli: Some(tmp.join("no-t3.exe")),
        port,
        shell: None,
        open_on_start: vec![],
        hooks: Hooks::default(),
        log: Arc::new(|_| {}),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn studio_api() {
    let tmp = tmpdir("studio");
    let t1 = t3studio::core::theme::template("neon", "Neon", "dark", true, true);
    let src = tmp.join("neon.t3theme.css");
    std::fs::write(&src, &t1).unwrap();
    let mut opts = options(&tmp, 47831);
    opts.hooks.trash = Some(Box::new(|_| panic!("open files must not reach the trash hook")));
    let hub = start_hub(opts).await.unwrap();
    let port = hub.port;
    let htok = token_of(&hub.url);

    // the hub refuses foreign hosts and missing tokens
    let r = blocking(move || request(port, "GET", "/", &[], None)).await;
    assert_eq!(r.status, 403);
    let ht = htok.clone();
    let r = blocking(move || request(port, "GET", &format!("/?t={}", ht), &[], None)).await;
    assert_eq!(r.status, 200);
    assert!(r.body.contains("window.__T3_SHELL__"));

    let ht = htok.clone();
    let s2 = src.to_string_lossy().into_owned();
    let r = blocking(move || request(port, "POST", "/api/open", &[("X-Token", &ht), ("Content-Type", "application/json")], Some(&json!({ "file": s2 })))).await;
    assert_eq!(r.status, 200, "{}", r.body);
    let info: Value = serde_json::from_str(&r.body).unwrap();
    let url = info["url"].as_str().unwrap().to_string();
    assert!(url.contains("/d/1/?t=") && url.contains("&embed=1&k="), "{}", url);
    let tok = token_of(&url);
    assert_eq!(info["id"], "neon");

    // designer page
    let t = tok.clone();
    let r = blocking(move || request(port, "GET", &format!("/d/1/?t={}", t), &[], None)).await;
    assert_eq!(r.status, 200);
    assert!(r.body.contains("window.__T3_CFG__") && r.body.contains("T3Model"));

    // System font discovery never returns file paths and requires the document token.
    let denied = blocking(move || request(port, "GET", "/d/1/api/fonts", &[], None)).await;
    assert_eq!(denied.status, 403);
    let t = tok.clone();
    let fonts = blocking(move || request(port, "GET", "/d/1/api/fonts", &[("X-Token", &t)], None)).await;
    assert_eq!(fonts.status, 200);
    let payload: Value = serde_json::from_str(&fonts.body).unwrap();
    let families = payload["families"].as_array().unwrap();
    assert!(families.iter().all(|v| v.as_str().is_some_and(|s| !s.trim().is_empty())));
    assert!(families.windows(2).all(|pair| pair[0].as_str() < pair[1].as_str()));

    // SSE: the hello comment, then pushed messages
    let t = tok.clone();
    let sse = std::thread::spawn(move || {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.write_all(format!("GET /d/1/api/events?t={} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n", t).as_bytes()).unwrap();
        let mut got = String::new();
        let mut buf = [0u8; 4096];
        while !got.contains("\"type\":\"text\"") {
            match s.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => got.push_str(&String::from_utf8_lossy(&buf[..n])),
            }
        }
        got
    });
    tokio::time::sleep(Duration::from_millis(300)).await;

    // the code panel writes the whole file and republishes it
    let edited = t1.replace("@name Neon", "@name Neon Two");
    let (t, e) = (tok.clone(), edited.clone());
    let r = blocking(move || request(port, "POST", "/d/1/api/text", &[("X-Token", &t)], Some(&json!({ "text": e })))).await;
    assert_eq!(r.status, 200, "{}", r.body);
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["type"], "model");
    assert_eq!(j["text"], edited.as_str());
    assert_eq!(j["model"]["meta"]["name"], "Neon Two");
    assert_eq!(std::fs::read_to_string(&src).unwrap(), edited);
    let published: Value = serde_json::from_str(&std::fs::read_to_string(tmp.join("themes").join("neon.json")).unwrap()).unwrap();
    assert_eq!(published["name"], "Neon Two");
    let got = sse.join().unwrap();
    assert!(got.contains(": hi") && got.contains("text/event-stream") && got.contains("\"type\":\"text\""), "{}", got);

    let t = tok.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/text", &[("X-Token", &t)], Some(&json!({})))).await;
    assert_eq!(r.status, 400);
    assert!(r.body.contains("text가 없습니다"));

    // A directory at the file path forces a write error even under privileged CI users.
    std::fs::remove_file(&src).unwrap();
    std::fs::create_dir(&src).unwrap();
    for route in ["text", "text", "undo"] {
        let t = tok.clone();
        let r = blocking(move || request(port, "POST", &format!("/d/1/api/{route}"), &[("X-Token", &t)], Some(&json!({"text":"unsaved"})))).await;
        assert!(r.status >= 400, "{route}: {}", r.body);
    }
    std::fs::remove_dir(&src).unwrap();
    std::fs::write(&src, &edited).unwrap();

    // undo / redo
    let t = tok.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/live", &[("X-Token", &t)], Some(&json!({"live":false})))).await;
    assert_eq!(r.status, 200, "{}", r.body);
    let target = tmp.join("themes/neon.json");
    let before = std::fs::read(&target).unwrap();
    let t = tok.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/undo", &[("X-Token", &t)], Some(&json!({})))).await;
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["model"]["meta"]["name"], "Neon");
    assert_eq!(j["built"]["live"], false);
    assert_eq!(std::fs::read(&target).unwrap(), before);
    assert_eq!(std::fs::read_to_string(&src).unwrap(), t1);
    let t = tok.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/live", &[("X-Token", &t)], Some(&json!({"live":true})))).await;
    assert_eq!(r.status, 200, "{}", r.body);
    assert_ne!(std::fs::read(&target).unwrap(), before);
    let t = tok.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/redo", &[("X-Token", &t)], Some(&json!({})))).await;
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["model"]["meta"]["name"], "Neon Two");

    // designer edits (model → file)
    let mut model = j["model"].clone();
    model["colors"]["dark"]["canvas"] = json!("#123456");
    let t = tok.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/update", &[("X-Token", &t)], Some(&json!({ "model": model })))).await;
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["type"], "built", "{}", r.body);
    assert!(std::fs::read_to_string(&src).unwrap().contains("--canvas: #123456;"));

    // assets: add (base64), list, serve, delete
    let t = tok.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/asset", &[("X-Token", &t)], Some(&json!({ "name": "dot.svg", "data": "PHN2Zz48L3N2Zz4=" })))).await;
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["added"], "dot.svg", "{}", r.body);
    assert_eq!(std::fs::read_to_string(tmp.join("assets").join("dot.svg")).unwrap(), "<svg></svg>");
    let t = tok.clone();
    let r = blocking(move || request(port, "GET", &format!("/d/1/f/{}/assets/dot.svg", t), &[], None)).await;
    assert_eq!(r.status, 200);
    assert!(r.headers.contains("image/svg+xml"));
    let t = tok.clone();
    blocking(move || request(port, "POST", "/d/1/api/asset-delete", &[("X-Token", &t)], Some(&json!({ "name": "dot.svg" })))).await;
    assert!(!tmp.join("assets").join("dot.svg").exists());

    // Monaco files are served, nothing outside its folder is
    let t = tok.clone();
    let r = blocking(move || request(port, "GET", &format!("/d/1/f/{}/monaco/vs/loader.js", t), &[], None)).await;
    assert_eq!(r.status, 200);
    assert!(r.headers.contains("javascript"));
    let t = tok.clone();
    let r = blocking(move || request(port, "GET", &format!("/d/1/f/{}/monaco/%2e%2e%2f%2e%2e%2fpackage.json", t), &[], None)).await;
    assert_eq!(r.status, 404);
    let r = blocking(move || request(port, "GET", "/d/1/f/bad/monaco/vs/loader.js", &[], None)).await;
    assert_eq!(r.status, 403);
    let t = tok.clone();
    let r = blocking(move || request(port, "GET", &format!("/d/1/f/{}/assets/..%2f..%2fneon.t3theme.css", t), &[], None)).await;
    assert_eq!(r.status, 404);
    // API needs the token header
    let r = blocking(move || request(port, "GET", "/d/1/api/state", &[], None)).await;
    assert_eq!(r.status, 403);

    // apply without a CLI fails with a message, not a crash
    let t = tok.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/apply", &[("X-Token", &t)], Some(&json!({})))).await;
    assert_eq!(r.status, 400);

    // another editor changes the file → reloaded
    let other = edited.replace("@name Neon Two", "@name Outside");
    std::fs::write(&src, &other).unwrap();
    tokio::time::sleep(Duration::from_millis(800)).await;
    let t = tok.clone();
    let r = blocking(move || request(port, "GET", "/d/1/api/state", &[("X-Token", &t)], None)).await;
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["text"], other.as_str());
    assert_eq!(j["model"]["meta"]["name"], "Outside");

    // ...also when it goes back to exactly what the studio itself last wrote
    let t = tok.clone();
    let ours = other.replace("@name Outside", "@name Ours");
    let text = ours.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/text", &[("X-Token", &t)], Some(&json!({ "text": text })))).await;
    assert_eq!(r.status, 200, "{}", r.body);
    for (text, name) in [(&other, "Outside"), (&ours, "Ours"), (&other, "Outside")] {
        std::fs::write(&src, text).unwrap();
        tokio::time::sleep(Duration::from_millis(800)).await;
        let t = tok.clone();
        let r = blocking(move || request(port, "GET", "/d/1/api/state", &[("X-Token", &t)], None)).await;
        let j: Value = serde_json::from_str(&r.body).unwrap();
        assert_eq!(j["model"]["meta"]["name"], name);
    }

    // a read-only file refuses the edit, and no save leaves a temporary file behind
    let mut perm = std::fs::metadata(&src).unwrap().permissions();
    perm.set_readonly(true);
    std::fs::set_permissions(&src, perm.clone()).unwrap();
    let t = tok.clone();
    let r = blocking(move || request(port, "POST", "/d/1/api/text", &[("X-Token", &t)], Some(&json!({ "text": "unsaved" })))).await;
    assert_eq!(r.status, 400, "{}", r.body);
    assert_eq!(std::fs::read_to_string(&src).unwrap(), other);
    #[allow(clippy::permissions_set_readonly_false)]
    perm.set_readonly(false);
    std::fs::set_permissions(&src, perm).unwrap();
    assert!(!std::fs::read_dir(&tmp).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().ends_with(".tmp")));

    // Trashing an open document must never bypass the editor's save handshake.
    let ht = htok.clone();
    let file = src.clone();
    let r = blocking(move || request(port, "POST", "/api/trash", &[("X-Token", &ht)], Some(&json!({ "file": file })))).await;
    assert_eq!(r.status, 400);
    assert!(r.body.contains("먼저 탭을 닫아 주세요"));
    assert_eq!(std::fs::read_to_string(&src).unwrap(), other);

    // closing the tab
    let ht = htok.clone();
    blocking(move || request(port, "POST", "/api/close", &[("X-Token", &ht)], Some(&json!({ "n": 1 })))).await;
    let t = tok.clone();
    let r = blocking(move || request(port, "GET", &format!("/d/1/?t={}", t), &[], None)).await;
    assert_eq!(r.status, 404);

    hub.close();
    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn hub_new_theme() {
    let tmp = tmpdir("hub");
    let hub = start_hub(options(&tmp, 47832)).await.unwrap();
    let port = hub.port;
    let ht = token_of(&hub.url);

    // bad token / foreign host
    let r = blocking(move || request(port, "GET", "/api/home", &[("X-Token", "nope")], None)).await;
    assert_eq!(r.status, 403);

    // a new theme from the home screen comes with the AI guide
    let t = ht.clone();
    let r = blocking(move || request(port, "POST", "/api/new", &[("X-Token", &t)], Some(&json!({ "name": "밤바다", "preset": 1 })))).await;
    assert_eq!(r.status, 200, "{}", r.body);
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["id"], "bambada");
    assert!(tmp.join("work").join("T3-THEME-GUIDE.md").exists(), "guide not written");
    assert!(tmp.join("work").join("밤바다.t3theme.css").exists());
    assert!(tmp.join("themes").join("bambada.json").exists());

    // the same name again gets a new id and file
    let t = ht.clone();
    let r = blocking(move || request(port, "POST", "/api/new", &[("X-Token", &t)], Some(&json!({ "name": "밤바다" })))).await;
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["id"], "bambada-2");
    assert!(tmp.join("work").join("밤바다-2.t3theme.css").exists());

    // duplicate, home listing, desktop-only actions refused in browser mode
    let t = ht.clone();
    let f = tmp.join("work").join("밤바다.t3theme.css").to_string_lossy().into_owned();
    let r = blocking(move || request(port, "POST", "/api/duplicate", &[("X-Token", &t)], Some(&json!({ "file": f })))).await;
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["id"], "bambada-copy", "{}", r.body);
    let t = ht.clone();
    let r = blocking(move || request(port, "GET", "/api/home", &[("X-Token", &t)], None)).await;
    let home: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(home["open"].as_array().unwrap().len(), 2);
    assert_eq!(home["work"]["files"].as_array().unwrap().len(), 3);
    assert_eq!(home["installed"].as_array().unwrap().len(), 2);
    assert_eq!(home["active"], Value::Null);
    assert_eq!(home["desktop"]["trash"], false);
    let t = ht.clone();
    let r = blocking(move || request(port, "POST", "/api/trash", &[("X-Token", &t)], Some(&json!({ "file": "x.t3theme.css" })))).await;
    assert_eq!(r.status, 400);
    assert!(r.body.contains("데스크톱 앱에서만"));

    // importing an installed theme
    std::fs::write(tmp.join("themes").join("ocean-x.json"), r##"{"name":"바다","appearance":"light","colors":{"canvas":"#fff","accent":"#00f"}}"##).unwrap();
    let t = ht.clone();
    let r = blocking(move || request(port, "POST", "/api/import", &[("X-Token", &t)], Some(&json!({ "id": "ocean-x" })))).await;
    let j: Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(j["name"], "바다", "{}", r.body);
    assert!(tmp.join("work").join("바다.t3theme.css").exists());

    // recent files survive a restart
    hub.close();
    let recent: Value = serde_json::from_str(&std::fs::read_to_string(tmp.join("recent.json")).unwrap()).unwrap();
    assert_eq!(recent["recent"].as_array().unwrap().len(), 4);
    let _ = std::fs::remove_dir_all(&tmp);
}
