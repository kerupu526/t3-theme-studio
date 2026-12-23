// Tests for the browser-side lib/model.js (the Rust side is tested by `cargo test` in src-tauri/).
const assert = require("assert");
const fs = require("fs"), path = require("path");
const M = require("../lib/model");
const D = require("../lib/data");

// real-preview variables use T3 Code's own --app-theme-* names
assert.strictEqual(M.appThemeVar("canvas"), "--app-theme-canvas");
assert.strictEqual(M.appThemeVar("sidebarRowSelected"), "--app-theme-sidebar-row-selected");
assert.strictEqual(M.appThemeVar("terminalSelection"), "--app-theme-terminal-selection-background");
const realVars = M.varsCss(D.STOCK.dark, D, null, true);
assert.ok(realVars.includes("--app-theme-message-surface:") && !realVars.includes("--t3r-"), "real vars wrong");
assert.ok(M.varsCss(D.STOCK.dark, D, null, false).includes("--background:var(--t3r-canvas)"), "mock shims missing");

// palettes from base colors
for (const m of ["dark", "light"]) for (const p of D.PRESETS[m]) {
  const pal = M.derivePalette(p, D.STOCK[m]);
  assert.deepStrictEqual(D.ROLES.filter((r) => !/^#[0-9a-f]{6}$/.test(pal[r] || "")), [], `${p.name}: incomplete palette`);
}
{
  const a = { canvas: "#101010", accent: "#ff0066", text: "#eeeeee" };
  const pal = M.derivePalette(a, D.STOCK.dark);
  const mine = { ...pal, sidebar: "#123456" };               // a hand-picked role
  const b = { ...a, canvas: "#202040" };
  const out = M.rederive(mine, a, b, D.STOCK.dark);
  assert.strictEqual(out.canvas, "#202040");
  assert.strictEqual(out.sidebar, "#123456", "hand-picked role overwritten");
  assert.notStrictEqual(out.surface, pal.surface, "derived role didn't follow the base");
  const fromStock = M.rederive({ ...D.STOCK.dark }, { canvas: "#0a0a0a", accent: "#346bf1", text: "#f5f5f5" }, { canvas: "#002244", accent: "#346bf1", text: "#f5f5f5" }, D.STOCK.dark);
  assert.notStrictEqual(fromStock.surface, D.STOCK.dark.surface, "stock values should follow the base");
}

const edited = M.designerCss({
  important: false,
  syntax: { light: { keyword: { color: "#013456" } } },
  rules: [{ sel: "body", target: ".example", mode: "light", priority: [true, false, null],
    props: [["color", "red"], ["width", "2px"], ["height", "4px"]] }],
});
assert.ok(edited.includes("/* @important false */"));
assert.ok(edited.includes('/* @syntax {"light":{"keyword":{"color":"#013456"}}} */'));
assert.ok(edited.includes(':root:not(.dark) .example {\n  color: red !important;\n  width: 2px;\n  height: 4px;'));

// the Rust side serializes the same way (golden files were made by the 0.8 JS implementation)
for (const f of fs.readdirSync(path.join(__dirname, "golden")).filter((f) => f.endsWith(".json") && f !== "functions.json")) {
  const g = JSON.parse(fs.readFileSync(path.join(__dirname, "golden", f), "utf8"));
  assert.strictEqual(M.serialize(g.model, D), g.serialized, `${f}: model.js serialize differs from the golden`);
}

// shipped preview markup carries no machine-specific or remote content
const prev = fs.readFileSync(path.join(__dirname, "..", "media", "t3-preview.json"), "utf8");
assert.ok(!/DESKTOP-|kerupu|<script|contenteditable="true"/i.test(prev), "preview snapshot not sanitized");
assert.ok(!/(?:src|href)=\\?"https?:/i.test(prev), "remote url in preview snapshot");

console.log("model.js tests passed");
