// Golden outputs of the JS implementation (lib/theme.js, lib/model.js, lib/host.js, lib/hub.js) for the
// Rust port to match: `cargo test` compares src-tauri's results with test/golden/*.json.
//   node tools/golden.js
// Inputs: test/fixtures/*.t3theme.css (+ test/fixtures/assets), plus the function cases below.
const fs = require("fs");
const path = require("path");
const T = require("../lib/theme");
const M = require("../lib/model");
const D = require("../lib/data");
const H = require("../lib/host");
const { writeGuide, slug, romanize } = require("../lib/hub");

const ROOT = path.join(__dirname, "..");
const FIX = path.join(ROOT, "test", "fixtures");
const OUT = path.join(ROOT, "test", "golden");
fs.mkdirSync(OUT, { recursive: true });
const write = (name, obj) => fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj, null, 1) + "\n");

// ---------------------------------------------------------------- per fixture
const files = fs.readdirSync(FIX).filter((f) => f.endsWith(".t3theme.css")).sort();
for (const f of files) {
  const text = fs.readFileSync(path.join(FIX, f), "utf8");
  const parsed = T.parse(text);
  const built = T.build(parsed, FIX);
  const diagnostics = [...parsed.diagnostics, ...built.diagnostics];
  const ok = !T.hasErrors(diagnostics);
  write(f.replace(/\.t3theme\.css$/, ".json"), {
    input: f,
    parse: parsed,
    model: T.toModel(parsed),
    serialized: T.serialize(T.toModel(parsed)),
    build: { diagnostics: built.diagnostics, stats: built.stats, json: JSON.stringify(built.theme, null, 2) + "\n" },
    buildNoBase: JSON.stringify(T.build(parsed).theme, null, 2) + "\n",
    ok,
  });
}

// ---------------------------------------------------------------- functions
const fn = {};

fn.templates = [
  { id: "neon", name: "Neon" },
  { id: "paper", name: "종이 🌸", appearance: "light" },
  { id: "mini", name: "Mini", appearance: "dark", full: false, bothModes: false },
  { id: "mini2", name: "", appearance: "light", full: false, bothModes: true },
].map((args) => ({ args, out: T.template(args) }));

fn.fromJson = [
  [{ name: "Ocean", appearance: "light", colors: { canvas: "#fff", accent: "#00f", madeUp: "#123" }, variants: { dark: { canvas: "#000" } }, css: ".a { color: red }" }, "ocean"],
  [{ id: "My Theme!!", label: "Labelled", colors: {} }, "x"],
  [{ colors: { canvas: "#111" } }, "fallback-id"],
  [{ colors: { canvas: "#111" } }, "Ünïcode__ID"],
  [{}, ""],
  ['{"name":"from string","appearance":"dark","colors":{"accent":"#abc"}}', "str"],
].map(([json, id]) => ({ json: typeof json === "string" ? json : JSON.stringify(json), fallbackId: id, out: T.fromJson(json, id) }));

fn.derivePalette = [];
for (const mode of ["dark", "light"]) for (const p of D.PRESETS[mode]) fn.derivePalette.push({ mode, base: p, out: M.derivePalette(p, D.STOCK[mode]) });
for (const base of [
  { canvas: "#101010", accent: "#ff0066", text: "#eeeeee" },
  { canvas: "#fff", accent: "#0af" },
  { canvas: "#808080", accent: "#808080", text: "nope" },
  { canvas: "#12345678", accent: "#abcdef" },
  { canvas: "bad", accent: "#abcdef" },
]) for (const mode of ["dark", "light"]) fn.derivePalette.push({ mode, base, out: M.derivePalette(base, D.STOCK[mode]) });
fn.derivePalette.push({ mode: null, base: { canvas: "#202020", accent: "#ff8800" }, out: M.derivePalette({ canvas: "#202020", accent: "#ff8800" }) });

fn.isLiteralColor = ["#fff", "#ffff", "#ffffff", "#ffffffff", "#fffff", "red", "RED", "rgb(1,2,3)", "rgba(1 2 3 / 50%)", "oklch(0.7 0.1 200)",
  "color(display-p3 1 0 0)", "var(--x)", "calc(1px)", "#fff !important", "", "  ", "rgb(var(--x))", "hsl(1 2% 3%)", "light-dark(#fff, #000)", "transparent", " #abc "]
  .map((v) => ({ v, out: T.isLiteralColor(v) }));

fn.splitTop = [
  ["a, b, c", ","], ['[data-x="a,b"], .c', ","], ["rgb(1,2,3), x", ","], ["a;b;;c; ", ";"], ["'q;\\'x';y", ";"], ["", ","], [" , a", ","],
].map(([s, sep]) => ({ s, sep, out: M.splitTop(s, sep) }));

fn.slug = ["밤바다", "My Theme!!", "  -- Hello__World --  ", "Ünïcode ﬁ ①②", "가나다라마바사아자차카타파하".repeat(3), "", "123", "쀍똠뷁", "テーマ"]
  .map((s) => ({ s, romanize: romanize(s), slug: slug(s) }));

// hub.js fileStem (not exported): same expression
const fileStem = (name, id) => (String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || id);
fn.fileStem = [["밤바다", "x"], ['a/b\\c:d*e?f"g<h>i|j', "x"], ["", "fallback"], ["   ", "fb"], ["😀".repeat(40), "e"], ["x".repeat(70), "y"], ["tab\there\nnl", "z"]]
  .map(([name, id]) => ({ name, id, out: fileStem(name, id) }));

fn.cleanModel = [
  { meta: { id: "a*/b", name: "x\ny", appearance: "light" }, colors: { dark: { canvas: "#000", "bad key": "#fff", ok: "a{b", text: " #fff " }, light: { accent: "*/#f00\r\n" } },
    fonts: [{ family: 'My "F"\\', src: "./assets/f.woff2" }, { family: "", src: "x" }, null],
    rules: [{ sel: ".a{}", mode: "dark", props: [["color", "red;;"], ["--x", "1"], ["bad prop", "1"], ["margin", ""], ["pad", "{x}"], "nope"] }, { sel: "", props: [["a", "b"]] }, { sel: ".b", mode: "weird", props: [] }],
    raw: "raw */ text" },
  {},
  null,
  { meta: { id: 5 }, colors: null, fonts: null, rules: null, raw: 7 },
].map((m) => ({ in: m, out: H.cleanModel(m) }));

fn.dataUri = ["dot.svg", "f.woff2", "pix.png"].map((f) => ({ file: f, out: T.dataUri(path.join(FIX, "assets", f)) }));
fn.assetKind = ["a.png", "b.WOFF2", "c.txt", "d", "e.svg", "f.otf", "g.jpeg"].map((n) => ({ n, out: T.assetKind(n) }));

fn.listAssets = H.listAssets(FIX, T.build(T.parse(fs.readFileSync(path.join(FIX, "assets.t3theme.css"), "utf8")), FIX).stats);
fn.listAssetsNoStats = H.listAssets(FIX);

fn.safeName = ["a.png", "../x.png", ".hidden.png", "한글 파일.png", "we!rd@na#me.webp", "x.exe", "", "a..b.png", "dir/sub/ok.svg"].map((n) => {
  try { return { n, out: H.safeName(n) }; } catch (e) { return { n, error: e.message }; }
});

// t3Prefs: one T3 home per case under test/fixtures/t3home-*
fn.t3Prefs = [];
for (const d of fs.readdirSync(FIX).filter((x) => x.startsWith("t3home-")).sort()) fn.t3Prefs.push({ home: d, out: H.t3Prefs(path.join(FIX, d)) });
fn.t3Prefs.push({ home: "t3home-missing", out: H.t3Prefs(path.join(FIX, "t3home-missing")) });

// the AI guide (the themes dir is fixed so the text doesn't depend on this machine)
{
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "t3golden-"));
  writeGuide(tmp, "C:\\T3\\themes");
  fn.guide = fs.readFileSync(path.join(tmp, "T3-THEME-GUIDE.md"), "utf8");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// /api/new: template + preset palette
fn.newTheme = [];
for (const appearance of ["dark", "light"]) for (const preset of [undefined, 0, 3, 99]) {
  let text = T.template({ id: "t", name: "새 테마", appearance });
  const p = (D.PRESETS[appearance] || [])[preset];
  if (p) {
    const model = T.toModel(T.parse(text));
    const pal = M.derivePalette(p, D.STOCK[appearance]);
    if (pal) model.colors[appearance] = pal;
    text = T.serialize(model);
  }
  fn.newTheme.push({ appearance, preset: preset === undefined ? null : preset, out: text });
}

// /api/duplicate: model of a fixture with a new id and name
fn.duplicate = (() => {
  const model = T.toModel(T.parse(fs.readFileSync(path.join(FIX, "designer-edit.t3theme.css"), "utf8")));
  model.meta.id = "hand-copy"; model.meta.name = `${model.meta.name || model.meta.id} 복사본`;
  return T.serialize(model);
})();

write("functions.json", fn);
console.log(`golden: ${files.length} fixtures + functions → ${path.relative(ROOT, OUT)}`);
