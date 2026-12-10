//! Naming helpers from lib/hub.js: theme ids from names (romanize + slug), file stems, and the
//! T3-THEME-GUIDE.md cheat sheet written next to the user's themes.

use crate::core::data::data;
use crate::core::text::{is_js_space, js_trim, utf16_prefix};
use std::path::{Path, MAIN_SEPARATOR};
use unicode_normalization::UnicodeNormalization;

// Hangul → Revised Romanization, so a Korean theme name still gives a readable id (밤바다 → bambada)
const RR_I: [&str; 19] = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const RR_V: [&str; 21] = [
    "a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i",
];
const RR_F: [&str; 28] = [
    "", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t",
];

/// Precomposed Hangul syllables (U+AC00..U+D7A3) → Revised Romanization; everything else unchanged.
pub fn romanize(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        let c = ch as u32;
        if (0xAC00..=0xD7A3).contains(&c) {
            let c = (c - 0xAC00) as usize;
            out.push_str(RR_I[c / 588]);
            out.push_str(RR_V[(c % 588) / 28]);
            out.push_str(RR_F[c % 28]);
        } else {
            out.push(ch);
        }
    }
    out
}

/// `romanize(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48)`
pub fn slug(s: &str) -> String {
    let norm: String = romanize(s).to_lowercase().nfkd().collect();
    let mut out = String::with_capacity(norm.len());
    let mut dash = false;
    for ch in norm.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            out.push(ch);
            dash = false;
        } else if !dash {
            out.push('-');
            dash = true;
        }
    }
    let t = out.trim_matches('-');
    // all ASCII now, so bytes = UTF-16 units
    t[..t.len().min(48)].to_string()
}

/// The file name (without extension) for a new theme file:
/// `name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || id`
pub fn file_stem(name: &str, id: &str) -> String {
    let mut s = String::with_capacity(name.len());
    let mut space = false;
    for ch in name.chars() {
        // the first replace makes " " out of runs of bad characters; the second collapses all whitespace runs
        let blank = matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\u{0}'..='\u{1F}') || is_js_space(ch);
        if blank {
            if !space {
                s.push(' ');
                space = true;
            }
        } else {
            s.push(ch);
            space = false;
        }
    }
    let out = utf16_prefix(js_trim(&s), 60);
    if out.is_empty() {
        id.to_string()
    } else {
        out.to_string()
    }
}

/// The content of T3-THEME-GUIDE.md (writeGuide in hub.js). `themes_dir` is shown as-is, followed by the
/// platform path separator (`path.sep`).
pub fn guide_text(themes_dir: &str) -> String {
    let d = data();
    let roles = d
        .groups
        .iter()
        .map(|g| {
            let lines: Vec<String> = g.roles.iter().map(|(r, l)| format!("- `--{r}`: {l}")).collect();
            format!("### {}\n{}", g.title, lines.join("\n"))
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    let sels = d.selectors.iter().map(|(s, l)| format!("- `{s}`: {l}")).collect::<Vec<_>>().join("\n");
    let vars = d.app_vars.iter().map(|(v, r)| format!("`var(--{v})` → {r}")).collect::<Vec<_>>().join(", ");
    let sep = MAIN_SEPARATOR;
    let n = d.roles.len();
    format!(
        r#"# T3 Code 테마 가이드 (T3 Theme Studio)

AI 어시스턴트에게 이 파일을 보여 주면 테마 작업이 쉬워져요.

## 파일 형식 (`<id>.t3theme.css`)
- 맨 위 주석: `@id`(소문자, 숫자, 하이픈. 내장 테마 이름은 못 써요), `@name`, `@appearance`(light 또는 dark, 주 모드)
- `.t3-colors-dark {{ --역할: <색>; }}`, `.t3-colors-light {{ ... }}`: 색 역할. 색 값만 써요(#hex, rgb(), oklch() 등). var()는 안 돼요.
  - `canvas`와 `accent`만 줘도 앱이 나머지 색을 만들어요. 나머지는 하나씩 덮어쓸 수 있어요.
- 그 밖의 CSS는 모두 테마의 `css`로 들어가요(앱 스타일 뒤에 적용, 최대 100,000자). 한쪽 모드만: `.dark` / `:root:not(.dark)`
- 안 되는 것: `@import`, `image-set()`, `src()`, data:나 #id가 아닌 `url()`
- 적용이 안 되면 `!important`를 붙여요. 터미널 글자, 파일 트리, diff 안쪽은 CSS로 못 바꿔요. 색 역할을 쓰세요.
- 이미지와 폰트: 이 폴더의 `assets/`에 넣고 `url("./assets/파일명")`으로 써요. 반영할 때 data: URI로 자동으로 들어가요(CSS 전체 100,000자 안).
- 배경 사진: 디자이너의 에셋 탭에서 정하고 `var(--theme-background-image)`로 써요.
- `@designer-start` ~ `@designer-end` 사이는 디자이너가 관리해요(`셀렉터 {{ 속성: 값 }}` 규칙만). 그 아래 CSS는 그대로 남아요.
- 앱에서 열려 있으면 고치는 대로 `{themes_dir}{sep}<id>.json`에 저장되고 T3 Code에 바로 반영돼요.

## 색 역할 ({n}개)
{roles}

## 안정 셀렉터 (나머지 클래스 이름은 T3 업데이트마다 바뀌어요)
{sels}

## 앱 CSS 변수
{vars}, `var(--theme-background-image)`
"#
    )
}

/// Writes T3-THEME-GUIDE.md into `dir` unless it already exists. Errors are ignored.
pub fn write_guide(dir: &Path, themes_dir: &Path) {
    let file = dir.join("T3-THEME-GUIDE.md");
    if file.exists() {
        return;
    }
    let _ = std::fs::write(&file, guide_text(&themes_dir.to_string_lossy()));
}
