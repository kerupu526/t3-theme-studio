//! Compares core::host / core::names with the JS implementation's outputs in test/golden/functions.json
//! (written by `node tools/golden.js`), plus Publisher / asset / t3assets behaviour in temp dirs.
use serde_json::Value;
use std::path::{Path, PathBuf};
use t3studio::core::host::{self, Publisher};
use t3studio::core::names;
use t3studio::core::theme;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("test")
}
fn read_json(p: PathBuf) -> Value {
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}
fn short(v: &Value) -> String {
    let s = v.to_string();
    if s.chars().count() > 300 {
        s.chars().take(300).collect::<String>() + "…"
    } else {
        s
    }
}
fn str_diff(path: &str, got: &str, want: &str) -> Option<String> {
    if got == want {
        return None;
    }
    let (g, w): (Vec<char>, Vec<char>) = (got.chars().collect(), want.chars().collect());
    let i = g.iter().zip(&w).take_while(|(a, b)| a == b).count();
    let ctx = |v: &[char]| -> String { v[i.saturating_sub(40)..(i + 60).min(v.len())].iter().collect() };
    Some(format!("{path}: strings differ at char {i} (lengths {} vs {})\n  got:  {:?}\n  want: {:?}", g.len(), w.len(), ctx(&g), ctx(&w)))
}
fn diff(path: &str, got: &Value, want: &Value) -> Option<String> {
    match (got, want) {
        (Value::Object(a), Value::Object(b)) => {
            let (ka, kb): (Vec<_>, Vec<_>) = (a.keys().collect(), b.keys().collect());
            for k in &kb {
                if !a.contains_key(*k) {
                    return Some(format!("{path}.{k}: missing (want {})", short(&b[*k])));
                }
            }
            for k in &ka {
                if !b.contains_key(*k) {
                    return Some(format!("{path}.{k}: unexpected (got {})", short(&a[*k])));
                }
            }
            for k in &kb {
                if let Some(d) = diff(&format!("{path}.{k}"), &a[*k], &b[*k]) {
                    return Some(d);
                }
            }
            (ka != kb).then(|| format!("{path}: key order differs\n  got:  {ka:?}\n  want: {kb:?}"))
        }
        (Value::Array(a), Value::Array(b)) => {
            for (i, (x, y)) in a.iter().zip(b).enumerate() {
                if let Some(d) = diff(&format!("{path}[{i}]"), x, y) {
                    return Some(d);
                }
            }
            (a.len() != b.len()).then(|| format!("{path}: length {} vs {}", a.len(), b.len()))
        }
        (Value::String(a), Value::String(b)) => str_diff(path, a, b),
        _ => (got != want).then(|| format!("{path}: got {} want {}", short(got), short(want))),
    }
}

#[derive(Default)]
struct Report(Vec<String>);
impl Report {
    fn value(&mut self, path: &str, got: impl serde::Serialize, want: &Value) {
        if let Some(d) = diff(path, &serde_json::to_value(got).unwrap(), want) {
            self.0.push(d);
        }
    }
    fn string(&mut self, path: &str, got: &str, want: &str) {
        if let Some(d) = str_diff(path, got, want) {
            self.0.push(d);
        }
    }
    fn finish(self) {
        if !self.0.is_empty() {
            panic!("{} difference(s):\n\n{}", self.0.len(), self.0.join("\n\n"));
        }
    }
}

#[test]
fn functions() {
    let g = read_json(root().join("golden").join("functions.json"));
    let fix = root().join("fixtures");
    let s = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let mut r = Report::default();

    for (i, c) in g["slug"].as_array().unwrap().iter().enumerate() {
        r.string(&format!("slug[{i}].romanize"), &names::romanize(&s(&c["s"])), &s(&c["romanize"]));
        r.string(&format!("slug[{i}].slug"), &names::slug(&s(&c["s"])), &s(&c["slug"]));
    }
    for (i, c) in g["fileStem"].as_array().unwrap().iter().enumerate() {
        r.string(&format!("fileStem[{i}]"), &names::file_stem(&s(&c["name"]), &s(&c["id"])), &s(&c["out"]));
    }
    for (i, c) in g["cleanModel"].as_array().unwrap().iter().enumerate() {
        r.value(&format!("cleanModel[{i}]"), host::clean_model(&c["in"]), &c["out"]);
    }

    let text = std::fs::read_to_string(fix.join("assets.t3theme.css")).unwrap();
    let built = theme::build(&theme::parse(&text), Some(&fix));
    r.value("listAssets", host::list_assets(&fix, Some(&built.stats)), &g["listAssets"]);
    r.value("listAssetsNoStats", host::list_assets(&fix, None), &g["listAssetsNoStats"]);

    for c in g["safeName"].as_array().unwrap() {
        let n = s(&c["n"]);
        match host::safe_name(&n) {
            Ok(o) => match c.get("out") {
                Some(w) => r.string(&format!("safeName {n:?}"), &o, w.as_str().unwrap()),
                None => r.0.push(format!("safeName {n:?}: got Ok({o:?}), want error {}", short(&c["error"]))),
            },
            Err(e) => match c.get("error") {
                // 1.0 reworded this message (해요체 → 합니다체); the golden file keeps 0.8's text
                Some(w) => r.string(&format!("safeName {n:?} error"), &e, &w.as_str().unwrap().replace("올바르지 않아요", "올바르지 않습니다")),
                None => r.0.push(format!("safeName {n:?}: got Err({e:?}), want {}", short(&c["out"]))),
            },
        }
    }

    for c in g["t3Prefs"].as_array().unwrap() {
        let home = s(&c["home"]);
        // T3 Code 0.1.17 also sets --glass-backdrop-filter next to --glass-blur; the golden file keeps 0.8's output
        let mut want = c["out"].clone();
        if let Some(Value::Object(st)) = want.get_mut("style") {
            if let Some(blur) = st.get("--glass-blur").cloned() {
                let off = if blur == "0px" { "none" } else { "" };
                let mut next = serde_json::Map::new();
                for (k, v) in std::mem::take(st) {
                    let after_blur = k == "--glass-blur";
                    next.insert(k, v);
                    if after_blur {
                        next.insert("--glass-backdrop-filter".into(), Value::from(off));
                    }
                }
                *st = next;
            }
        }
        r.value(&format!("t3Prefs {home}"), host::t3_prefs(&fix.join(&home)), &want);
    }

    r.string("guide", &names::guide_text("C:\\T3\\themes"), g["guide"].as_str().unwrap());
    r.finish();
}

// ---------------------------------------------------------------- temp dirs
fn tmp(name: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("t3studio-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    std::fs::canonicalize(&p).unwrap()
}

#[test]
fn publisher() {
    let t = tmp("pub");
    let themes = t.join("themes");
    let base = t.join("work");
    std::fs::create_dir_all(&base).unwrap();
    let mut p = Publisher::new(themes.clone());
    let a = theme::template("aaa", "A", "dark", true, true);

    let r = p.publish(&a, &base);
    assert!(r.ok && r.published, "{}", r.message);
    let file = themes.join("aaa.json");
    assert!(file.exists());
    let first = std::fs::read_to_string(&file).unwrap();

    // identical text: no write (tamper with the file to see it isn't rewritten)
    std::fs::write(&file, "tampered").unwrap();
    let r = p.publish(&a, &base);
    assert!(r.ok && !r.published);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "tampered");
    std::fs::write(&file, &first).unwrap();

    // error text: nothing published
    let bad = format!("{a}\n.x {{ background: url(\"@import\"); }}\n@import url(x.css);\n");
    let before = std::fs::read_dir(&themes).unwrap().count();
    let r = p.publish(&bad, &base);
    if !r.ok {
        assert!(!r.published);
        assert_eq!(std::fs::read_dir(&themes).unwrap().count(), before);
    }

    // rename: background moves, old json deleted (unchanged)
    std::fs::write(themes.join("aaa.png"), b"png").unwrap();
    let b = a.replace("@id aaa", "@id bbb");
    assert_ne!(a, b, "template has no '@id aaa'");
    let r = p.publish(&b, &base);
    assert!(r.ok && r.published, "{}", r.message);
    assert!(themes.join("bbb.json").exists());
    assert!(!themes.join("aaa.json").exists(), "old json should be deleted");
    assert!(themes.join("bbb.png").exists() && !themes.join("aaa.png").exists());

    // rename with the old json edited by someone else: kept
    std::fs::write(themes.join("bbb.json"), "edited").unwrap();
    let c = a.replace("@id aaa", "@id ccc");
    let r = p.publish(&c, &base);
    assert!(r.ok && r.published);
    assert!(themes.join("ccc.json").exists());
    assert_eq!(std::fs::read_to_string(themes.join("bbb.json")).unwrap(), "edited");
    let _ = std::fs::remove_dir_all(&t);
}

#[test]
fn assets_and_background() {
    let t = tmp("assets");
    let base = t.join("w");
    let themes = t.join("themes");
    assert_eq!(host::add_asset(&base, "a.png", b"1").unwrap(), "a.png");
    assert_eq!(host::add_asset(&base, "a.png", b"2").unwrap(), "a-1.png");
    assert!(host::add_asset(&base, "x.exe", b"").is_err());
    assert_eq!(host::list_assets(&base, None).len(), 2);
    host::delete_asset(&base, "a.png").unwrap();
    host::delete_asset(&base, "../nothing.png").unwrap();
    assert_eq!(host::list_assets(&base, None).len(), 1);

    assert!(host::set_background(&themes, "Bad Id", "a.png", b"x").is_err());
    assert!(host::set_background(&themes, "ok", "a.gif", b"x").is_err());
    assert!(host::set_background(&themes, "ok", "a.png", &vec![0u8; 16 * 1024 * 1024 + 1]).unwrap_err().contains("16MB"));
    host::set_background(&themes, "ok", "a.JPEG", b"x").unwrap();
    assert!(themes.join("ok.jpg").exists());
    host::set_background(&themes, "ok", "b.png", b"y").unwrap();
    assert!(themes.join("ok.png").exists() && !themes.join("ok.jpg").exists());
    assert_eq!(host::bg_file(&themes, "ok").unwrap(), themes.join("ok.png"));
    host::remove_background(&themes, "ok");
    assert!(host::bg_file(&themes, "ok").is_none());
    let _ = std::fs::remove_dir_all(&t);
}

#[tokio::test]
async fn cli_missing() {
    let e = host::run_cli(&["theme", "show"], Some(Path::new("Z:\\no\\such\\t3.exe"))).await.unwrap_err();
    assert!(e.starts_with("지정한 t3 CLI 파일이 없습니다") && e.contains(r"Z:\no\such\t3.exe"), "{e}");
    assert!(host::active_theme(Some(Path::new("Z:\\no\\such\\t3.exe"))).await.is_none());
}

#[test]
fn t3assets_matches_js_cache() {
    use t3studio::core::t3assets as ta;
    let Some(asar) = ta::candidates().into_iter().find(|p| p.is_file()) else {
        eprintln!("skipped: no T3 Code server.asar");
        return;
    };
    let js_dir = ta::cache_root().join(ta_dir_name(&asar));
    if !js_dir.join("t3.css").exists() {
        eprintln!("skipped: JS cache {} missing (run ensureT3Css once)", js_dir.display());
        return;
    }
    let root = tmp("t3css");
    let got = ta::ensure_t3_css_from(&[asar], &root).expect("extract");
    let list = |d: &Path| {
        let mut v: Vec<(String, Vec<u8>)> =
            std::fs::read_dir(d).unwrap().map(|e| e.unwrap()).map(|e| (e.file_name().to_string_lossy().into_owned(), std::fs::read(e.path()).unwrap())).collect();
        // t3-inline.css is a leftover of an older JS version (nothing in the repo writes it any more)
        v.retain(|x| x.0 != "t3-inline.css");
        v.sort();
        v
    };
    let (a, b) = (list(&got.dir), list(&js_dir));
    assert_eq!(a.iter().map(|x| &x.0).collect::<Vec<_>>(), b.iter().map(|x| &x.0).collect::<Vec<_>>(), "file sets differ");
    for (x, y) in a.iter().zip(&b) {
        assert!(x.1 == y.1, "{} differs ({} vs {} bytes)", x.0, x.1.len(), y.1.len());
    }
    let _ = std::fs::remove_dir_all(&root);
}

fn ta_dir_name(asar: &Path) -> String {
    use std::time::UNIX_EPOCH;
    let m = std::fs::metadata(asar).unwrap();
    let ms = m.modified().unwrap().duration_since(UNIX_EPOCH).unwrap().as_millis();
    format!("{}-{}", m.len(), ms)
}
