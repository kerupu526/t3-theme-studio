// Host logic for the studio server: T3 Code paths, publishing, assets, the t3 CLI, T3 Code's user settings.
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");
const T = require("./theme");
const D = require("./data");

const BG_EXTS = ["webp", "png", "jpg", "jpeg"];

function t3Home() { return process.env.T3CODE_HOME || path.join(os.homedir(), ".t3"); }
function defaultThemesDir() { return path.join(t3Home(), "userdata", "themes"); }
function defaultCli() {
  const p = path.join(t3Home(), "bin", process.platform === "win32" ? "t3.cmd" : "t3");
  return fs.existsSync(p) ? p : null;
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.t3studio-${process.pid}.tmp`; // not *.json: the app's watcher would parse it
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/** Parse + build. -> { parsed, model, built, diagnostics, ok } */
function analyze(text, baseDir) {
  const parsed = T.parse(text);
  const built = T.build(parsed, baseDir);
  const diagnostics = [...parsed.diagnostics, ...built.diagnostics];
  return { parsed, model: T.toModel(parsed), built, diagnostics, ok: !T.hasErrors(diagnostics) };
}

/**
 * Keeps one source document published into the T3 themes dir.
 * Handles @id renames (moves/cleans the old json + background image) and skips identical writes.
 */
class Publisher {
  constructor(opts = {}) {
    this.themesDir = opts.themesDir || defaultThemesDir();
    this.lastId = null;
    this.lastJson = null;
  }
  publish(text, baseDir) {
    const a = analyze(text, baseDir);
    const res = { ...a, published: false, id: a.parsed.meta.id, file: null, message: "" };
    if (!a.ok) { res.message = "오류가 있어 반영하지 않았어요"; return res; }
    const json = JSON.stringify(a.built.theme, null, 2) + "\n";
    if (Buffer.byteLength(json) > D.LIMITS.fileBytes) { res.ok = false; res.message = "테마 파일이 너무 커요"; return res; }
    const id = res.id;
    res.file = path.join(this.themesDir, id + ".json");
    if (this.lastId === id && this.lastJson === json && fs.existsSync(res.file)) { res.message = "동기화됨"; return res; }
    writeAtomic(res.file, json);
    if (this.lastId && this.lastId !== id) this.renameFrom(this.lastId, id);
    this.lastId = id; this.lastJson = json;
    res.published = true;
    res.message = "동기화됨";
    res.count = fs.readdirSync(this.themesDir).filter((f) => f.endsWith(".json")).length;
    return res;
  }
  renameFrom(oldId, newId) {
    const old = path.join(this.themesDir, oldId + ".json");
    try { if (fs.existsSync(old) && fs.readFileSync(old, "utf8") === this.lastJson) fs.unlinkSync(old); } catch {}
    for (const e of BG_EXTS) {
      const from = path.join(this.themesDir, `${oldId}.${e}`);
      if (!fs.existsSync(from)) continue;
      if (!bgFile(this.themesDir, newId)) { try { fs.renameSync(from, path.join(this.themesDir, `${newId}.${e}`)); } catch {} }
    }
  }
}

// ---- assets (in <baseDir>/assets) ----
function safeName(name) {
  const base = path.basename(String(name || "")).replace(/[^\w.\-가-힣 ]+/g, "_").trim();
  if (!base || base.startsWith(".") || base.includes("..")) throw new Error("파일 이름이 올바르지 않아요");
  if (!T.MIME[path.extname(base).slice(1).toLowerCase()]) throw new Error("지원 형식: png jpg webp gif avif svg woff2 woff ttf otf");
  return base;
}
function assetsDir(baseDir) { return path.join(baseDir, "assets"); }
function listAssets(baseDir, stats) {
  const dir = assetsDir(baseDir);
  if (!fs.existsSync(dir)) return [];
  const used = new Map((stats?.assets || []).map((a) => [a.path.replace(/^\.\//, ""), a.chars]));
  return fs.readdirSync(dir).filter((f) => T.MIME[path.extname(f).slice(1).toLowerCase()]).map((f) => {
    const size = fs.statSync(path.join(dir, f)).size;
    return { name: f, rel: `./assets/${f}`, size, kind: T.assetKind(f), inlineChars: used.get(`assets/${f}`) || 0, estChars: Math.ceil(size * 4 / 3) + 30 };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
function addAsset(baseDir, name, buffer) {
  const n = safeName(name);
  fs.mkdirSync(assetsDir(baseDir), { recursive: true });
  let target = n, i = 1;
  const ext = path.extname(n), stem = n.slice(0, -ext.length);
  while (fs.existsSync(path.join(assetsDir(baseDir), target))) target = `${stem}-${i++}${ext}`;
  fs.writeFileSync(path.join(assetsDir(baseDir), target), buffer);
  return target;
}
function deleteAsset(baseDir, name) {
  const n = path.basename(name);
  const f = path.join(assetsDir(baseDir), n);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

// ---- theme background image (<themesDir>/<id>.<ext>, up to 16MB) ----
function bgFile(themesDir, id) {
  if (!id) return null;
  for (const e of BG_EXTS) { const f = path.join(themesDir, `${id}.${e}`); if (fs.existsSync(f)) return f; }
  return null;
}
function setBackground(themesDir, id, name, buffer) {
  if (!T.ID_RE.test(id || "")) throw new Error("먼저 올바른 @id를 지정하세요");
  let ext = path.extname(name || "").slice(1).toLowerCase();
  if (ext === "jpeg") ext = "jpg";
  if (!["jpg", "png", "webp"].includes(ext)) throw new Error("배경 이미지는 jpg/png/webp만 돼요");
  if (buffer.length > D.LIMITS.imageBytes) throw new Error("배경 이미지는 16MB 이하여야 해요");
  removeBackground(themesDir, id);
  fs.mkdirSync(themesDir, { recursive: true });
  fs.writeFileSync(path.join(themesDir, `${id}.${ext}`), buffer);
}
function removeBackground(themesDir, id) {
  for (const e of BG_EXTS) { const f = path.join(themesDir, `${id}.${e}`); if (fs.existsSync(f)) fs.unlinkSync(f); }
}

// ---- t3 CLI ----
function runCli(args, cli = defaultCli()) {
  return new Promise((resolve, reject) => {
    if (!cli) return reject(new Error("t3 CLI를 찾지 못했어요 (~/.t3/bin/t3.cmd). T3 Code를 한 번 실행하세요."));
    const done = (err, so, se) => { const out = `${so || ""}${se || ""}`.trim(); err ? reject(new Error(out.split("\n").find((l) => /Error|error/.test(l)) || out || String(err))) : resolve(out); };
    if (/\.(cmd|bat)$/i.test(cli)) cp.exec(`"${cli}" ${args.map((a) => `"${a}"`).join(" ")}`, { timeout: 60000, windowsHide: true }, done);
    else cp.execFile(cli, args, { timeout: 60000 }, done);
  });
}

/** The theme T3 Code currently uses (`t3 theme show`), or null when none/unknown. */
async function activeTheme(cli = defaultCli()) {
  try {
    const out = await runCli(["theme", "show"], cli);
    const m = out.match(/Environment theme:\s*"([^"]+)"/i);
    return m ? m[1].trim() : null;
  } catch { return null; }
}

// ---- the user's T3 Code appearance settings (fonts etc.), mirrored onto the preview's <html> ----
// Same rules as T3 Code's appearanceFonts module: a custom family goes in front of the stock stack.
const T3_SANS = `-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif`;
const T3_MONO = `"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace`;
function fontList(s) {
  const q = (f) => { const t = f.trim(); return !t ? "" : /^(['"]).*\1$/.test(t) || /^[a-zA-Z][a-zA-Z0-9-]*$/.test(t) ? t : `"${t.replace(/"/g, "")}"`; };
  const l = String(s || "").split(",").map(q).filter(Boolean);
  return l.length ? l.join(", ") : null;
}
const clampInt = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
/**
 * Root styles T3 Code puts on <html> for the user's settings (client-settings.json), so the preview uses
 * the same fonts and sizes as the app. Always returns a value (stock settings when the file is missing).
 */
function t3Prefs(home = t3Home()) {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(path.join(home, "userdata", "client-settings.json"), "utf8")) || {}; } catch {}
  const sans = fontList(s.fontFamilySans), mono = fontList(s.fontFamilyCode);
  const code = clampInt(s.fontSizeCode, 10, 18, 13);
  const style = {
    "--font-sans": sans ? `${sans}, ${T3_SANS}` : "",
    "--font-mono": mono ? `${mono}, ${T3_MONO}` : "",
    "font-size": `${clampInt(s.fontSizeInterface, 12, 20, 16)}px`,
    "--font-size-code": `${code}px`,
    "--diffs-font-size": `${code}px`,
    "-webkit-font-smoothing": s.fontSmoothing === false ? "" : "antialiased",
  };
  if (Number.isFinite(s.glassOpacity)) {
    // as T3 Code does: 100% opacity is "glass off", which also drops the blur
    style["--glass-opacity"] = `${s.glassOpacity}%`;
    style["--glass-blur"] = s.glassOpacity === 100 ? "0px" : "";
  }
  const attrs = {};
  if (typeof s.chatWidth === "string" && /^[a-z-]+$/.test(s.chatWidth)) attrs["data-chat-width"] = s.chatWidth;
  return { style, attrs, sans: sans ? `${sans}, ${T3_SANS}` : T3_SANS, label: [s.fontFamilySans, s.fontFamilyCode].filter(Boolean).join(" · ") };
}

/** Clean a model coming from the UI so serialize() can't produce broken CSS. */
function cleanModel(m) {
  const str = (v) => String(v == null ? "" : v);
  const line = (v) => str(v).replace(/\*\//g, "").replace(/[\r\n]+/g, " ").trim();
  const meta = m && m.meta || {};
  const colors = { light: {}, dark: {} };
  for (const mode of ["light", "dark"]) for (const [k, v] of Object.entries((m && m.colors && m.colors[mode]) || {})) {
    if (/^[A-Za-z][\w-]*$/.test(k) && line(v) && !/[{};]/.test(v)) colors[mode][k] = line(v);
  }
  const fonts = ((m && m.fonts) || []).filter((f) => f && f.family && f.src).map((f) => ({ family: line(f.family).replace(/["\\]/g, ""), src: line(f.src).replace(/["\\]/g, "") }));
  const rules = ((m && m.rules) || []).map((r) => ({
    sel: line(r.sel).replace(/[{}]/g, ""),
    mode: ["dark", "light"].includes(r.mode) ? r.mode : "all",
    props: (r.props || []).filter((p) => Array.isArray(p) && /^-{0,2}[A-Za-z][\w-]*$/.test(str(p[0]).trim()) && line(p[1]))
      .map(([p, v]) => [str(p).trim(), line(v).replace(/[{}]/g, "").replace(/;+\s*$/, "")]),
  })).filter((r) => r.sel && r.props.length);
  return {
    meta: { id: line(meta.id), name: line(meta.name), appearance: meta.appearance === "light" ? "light" : "dark" },
    colors, fonts, rules, raw: str(m && m.raw),
  };
}

/** Data the designer UI needs (role tables etc.). */
function uiData() {
  return { ROLES: D.ROLES, STOCK: D.STOCK, GROUPS: D.GROUPS, ROLE_LABEL: D.ROLE_LABEL, APP_VARS: D.APP_VARS, SELECTORS: D.SELECTORS, LIMITS: D.LIMITS, PRESETS: D.PRESETS };
}

module.exports = { cleanModel, analyze, Publisher, listAssets, addAsset, deleteAsset, bgFile, setBackground, removeBackground, runCli, activeTheme, t3Prefs, uiData, defaultThemesDir, defaultCli, writeAtomic, safeName };
