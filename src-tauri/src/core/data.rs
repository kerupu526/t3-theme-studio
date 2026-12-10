//! Facts about T3 Code's theme system (port of lib/data.js + lib/palettes.js).
//! The values live in `src-tauri/data.json`, written by `node tools/build-data.js`.
use indexmap::IndexMap;
use serde::Deserialize;
use std::sync::OnceLock;

/// The raw json text (handed to the UI verbatim).
pub const DATA_JSON: &str = include_str!("../../data.json");

/// A value per appearance.
#[derive(Deserialize, Clone, Debug)]
pub struct Modes<T> {
    pub light: T,
    pub dark: T,
}

impl<T> Modes<T> {
    /// "light" -> light, anything else -> dark.
    pub fn get(&self, mode: &str) -> &T {
        if mode == "light" {
            &self.light
        } else {
            &self.dark
        }
    }
}

/// Role group as the in-app theme editor shows it: `(role, label)` rows.
#[derive(Deserialize, Clone, Debug)]
pub struct Group {
    pub title: String,
    pub roles: Vec<(String, String)>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub css_chars: usize,
    pub file_bytes: usize,
    pub total_bytes: usize,
    pub max_themes: usize,
    pub image_bytes: usize,
}

/// One-click starting palette: background, accent, text.
#[derive(Deserialize, Clone, Debug)]
pub struct Preset {
    pub name: String,
    pub canvas: String,
    pub accent: String,
    pub text: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub struct Data {
    pub roles: Vec<String>,
    pub stock: Modes<IndexMap<String, String>>,
    pub groups: Vec<Group>,
    pub role_label: IndexMap<String, String>,
    pub app_vars: IndexMap<String, String>,
    pub selectors: Vec<(String, String)>,
    pub reserved_ids: Vec<String>,
    pub limits: Limits,
    pub presets: Modes<Vec<Preset>>,
}

impl Data {
    pub fn is_role(&self, r: &str) -> bool {
        self.roles.iter().any(|x| x == r)
    }
    pub fn is_reserved_id(&self, id: &str) -> bool {
        self.reserved_ids.iter().any(|x| x == id)
    }
}

pub fn data() -> &'static Data {
    static DATA: OnceLock<Data> = OnceLock::new();
    DATA.get_or_init(|| serde_json::from_str(DATA_JSON).expect("data.json is valid"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn loads() {
        let d = super::data();
        assert_eq!(d.roles.len(), 61);
        assert_eq!(d.limits.css_chars, 100000);
        assert!(d.is_reserved_id("t3-code"));
        assert_eq!(d.stock.get("light").len(), 61);
    }
}
