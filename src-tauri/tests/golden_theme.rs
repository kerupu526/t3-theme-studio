//! Compares core::theme / core::model with the JS implementation's outputs in test/golden
//! (written by `node tools/golden.js`).
use serde_json::Value;
use std::path::PathBuf;
use t3studio::core::data::data;
use t3studio::core::model::{derive_palette, split_top};
use t3studio::core::theme::{
    asset_kind, build, data_uri, from_json, has_errors, is_literal_color, parse, serialize, template, theme_json, to_model,
};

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

/// First difference between two strings, with some context.
fn str_diff(path: &str, got: &str, want: &str) -> Option<String> {
    if got == want {
        return None;
    }
    let (g, w): (Vec<char>, Vec<char>) = (got.chars().collect(), want.chars().collect());
    let i = g.iter().zip(&w).take_while(|(a, b)| a == b).count();
    let ctx = |v: &[char]| -> String { v[i.saturating_sub(40)..(i + 60).min(v.len())].iter().collect() };
    Some(format!(
        "{path}: strings differ at char {i} (lengths {} vs {})\n  got:  {:?}\n  want: {:?}",
        g.len(),
        w.len(),
        ctx(&g),
        ctx(&w)
    ))
}

/// First difference between two json values (object key order included).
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

/// 1.0 reworded the check messages (해요체 → 합니다체). The golden files keep 0.8's text, so the same
/// rewording is applied to their messages before comparing; everything else still has to match exactly.
const THEME_REWORD: &[(&str, &str)] = &[
    ("허용되지 않아요", "허용되지 않습니다"),
    ("(url()을 쓰세요)", "(url()을 써 주세요)"),
    ("GUI가 다시 쓸 때 사라져요. 아래 '직접 작성 CSS'로 옮기세요", "GUI가 다시 쓸 때 사라집니다. 아래 '직접 작성 CSS'로 옮겨 주세요"),
    ("닫히지 않은 { 가 있어요", "닫히지 않은 { 가 있습니다"),
    ("@id가 없어요. 헤더 주석에 `@id my-theme` 를 넣으세요", "@id가 없습니다. 헤더 주석에 `@id my-theme` 를 넣어 주세요"),
    ("는 소문자/숫자/하이픈만 쓸 수 있어요", "는 소문자/숫자/하이픈만 쓸 수 있습니다"),
    ("는 내장 테마 이름이라 쓸 수 없어요", "는 내장 테마 이름이라 쓸 수 없습니다"),
    ("@appearance 는 light 또는 dark 여야 해요", "@appearance 는 light 또는 dark 여야 합니다"),
    ("@designer-end 주석이 없어요", "@designer-end 주석이 없습니다"),
    ("— 무시돼요", "— 무시됩니다"),
    ("는 리터럴 색이 아니에요", "는 리터럴 색이 아닙니다"),
    ("외부 url()은 앱이 지워요", "외부 url()은 앱이 지웁니다"),
    ("으로 쓰세요", "으로 써 주세요"),
    ("블록에 색이 하나도 없어요", "블록에 색이 하나도 없습니다"),
    ("지원하지 않는 형식이에요", "지원하지 않는 형식입니다"),
    ("테마 폴더 밖의 파일은 쓸 수 없어요", "테마 폴더 밖의 파일은 쓸 수 없습니다"),
    ("파일이 없어요", "파일이 없습니다"),
    ("자예요 (에셋", "자입니다 (에셋"),
];

fn reword(diags: &Value) -> Value {
    let mut v = diags.clone();
    if let Value::Array(items) = &mut v {
        for d in items {
            if let Some(Value::String(m)) = d.get_mut("message") {
                for (a, b) in THEME_REWORD {
                    *m = m.replace(a, b);
                }
            }
        }
    }
    v
}

struct Report(Vec<String>);
impl Report {
    fn value(&mut self, path: &str, got: impl serde::Serialize, want: &Value) {
        if let Some(d) = diff(path, &serde_json::to_value(got).unwrap(), want) {
            self.0.push(d);
        }
    }
    fn string(&mut self, path: &str, got: &str, want: &Value) {
        match want.as_str() {
            Some(w) => {
                if let Some(d) = str_diff(path, got, w) {
                    self.0.push(d);
                }
            }
            None => self.0.push(format!("{path}: golden is not a string: {}", short(want))),
        }
    }
    fn finish(self) {
        if !self.0.is_empty() {
            panic!("{} difference(s):\n\n{}", self.0.len(), self.0.join("\n\n"));
        }
    }
}

#[test]
fn fixtures() {
    let fix = root().join("fixtures");
    let mut files: Vec<_> = std::fs::read_dir(&fix)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|f| f.ends_with(".t3theme.css"))
        .collect();
    files.sort();
    assert!(files.len() >= 10, "fixtures missing");
    let mut r = Report(vec![]);
    for f in &files {
        let stem = f.trim_end_matches(".t3theme.css");
        let g = read_json(root().join("golden").join(format!("{stem}.json")));
        let text = std::fs::read_to_string(fix.join(f)).unwrap();
        let parsed = parse(&text);
        let mut want_parse = g["parse"].clone();
        want_parse["diagnostics"] = reword(&g["parse"]["diagnostics"]);
        r.value(&format!("{stem}.parse"), &parsed, &want_parse);
        let model = to_model(&parsed);
        r.value(&format!("{stem}.model"), &model, &g["model"]);
        r.string(&format!("{stem}.serialized"), &serialize(&model), &g["serialized"]);
        let built = build(&parsed, Some(&fix));
        r.value(&format!("{stem}.build.diagnostics"), &built.diagnostics, &reword(&g["build"]["diagnostics"]));
        r.value(&format!("{stem}.build.stats"), &built.stats, &g["build"]["stats"]);
        r.string(&format!("{stem}.build.json"), &theme_json(&built.theme), &g["build"]["json"]);
        r.string(&format!("{stem}.buildNoBase"), &theme_json(&build(&parsed, None).theme), &g["buildNoBase"]);
        let all: Vec<_> = parsed.diagnostics.iter().chain(&built.diagnostics).cloned().collect();
        r.value(&format!("{stem}.ok"), !has_errors(&all), &g["ok"]);
    }
    r.finish();
}

#[test]
fn functions() {
    let g = read_json(root().join("golden").join("functions.json"));
    let d = data();
    let mut r = Report(vec![]);
    let s = |v: &Value| v.as_str().unwrap_or_default().to_string();

    for (i, c) in g["templates"].as_array().unwrap().iter().enumerate() {
        let a = &c["args"];
        let out = template(
            &s(&a["id"]),
            &s(&a["name"]),
            a["appearance"].as_str().unwrap_or("dark"),
            a["full"].as_bool().unwrap_or(true),
            a["bothModes"].as_bool().unwrap_or(true),
        );
        r.string(&format!("templates[{i}]"), &out, &c["out"]);
    }

    for (i, c) in g["fromJson"].as_array().unwrap().iter().enumerate() {
        match from_json(&s(&c["json"]), &s(&c["fallbackId"])) {
            Ok(out) => r.string(&format!("fromJson[{i}]"), &out, &c["out"]),
            Err(e) => r.0.push(format!("fromJson[{i}]: error {e}")),
        }
    }

    for (i, c) in g["derivePalette"].as_array().unwrap().iter().enumerate() {
        let b = &c["base"];
        let stock = c["mode"].as_str().map(|m| d.stock.get(m));
        let out = derive_palette(&s(&b["canvas"]), &s(&b["accent"]), b["text"].as_str(), stock);
        r.value(&format!("derivePalette[{i}]"), out, &c["out"]);
    }

    for (i, c) in g["isLiteralColor"].as_array().unwrap().iter().enumerate() {
        r.value(&format!("isLiteralColor[{i}] {:?}", s(&c["v"])), is_literal_color(&s(&c["v"])), &c["out"]);
    }

    for (i, c) in g["splitTop"].as_array().unwrap().iter().enumerate() {
        let sep = s(&c["sep"]).chars().next().unwrap();
        r.value(&format!("splitTop[{i}]"), split_top(&s(&c["s"]), sep), &c["out"]);
    }

    for c in g["dataUri"].as_array().unwrap() {
        let file = s(&c["file"]);
        match data_uri(&root().join("fixtures").join("assets").join(&file)) {
            Ok(out) => r.string(&format!("dataUri {file}"), &out, &c["out"]),
            Err(e) => r.0.push(format!("dataUri {file}: error {e}")),
        }
    }

    for c in g["assetKind"].as_array().unwrap() {
        r.value(&format!("assetKind {}", s(&c["n"])), asset_kind(&s(&c["n"])), &c["out"]);
    }

    // /api/new: template + preset palette
    for (i, c) in g["newTheme"].as_array().unwrap().iter().enumerate() {
        let appearance = s(&c["appearance"]);
        let mut text = template("t", "새 테마", &appearance, true, true);
        let preset = c["preset"].as_u64().and_then(|p| d.presets.get(&appearance).get(p as usize));
        if let Some(p) = preset {
            let mut model = to_model(&parse(&text));
            if let Some(pal) = derive_palette(&p.canvas, &p.accent, Some(&p.text), Some(d.stock.get(&appearance))) {
                *model.colors.get_mut(&appearance) = pal;
            }
            text = serialize(&model);
        }
        r.string(&format!("newTheme[{i}]"), &text, &c["out"]);
    }

    // /api/duplicate
    {
        let text = std::fs::read_to_string(root().join("fixtures").join("designer-edit.t3theme.css")).unwrap();
        let mut model = to_model(&parse(&text));
        model.meta.id = "hand-copy".into();
        let base = if model.meta.name.is_empty() { model.meta.id.clone() } else { model.meta.name.clone() };
        model.meta.name = format!("{base} 복사본");
        r.string("duplicate", &serialize(&model), &g["duplicate"]);
    }

    r.finish();
}
