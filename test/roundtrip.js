const assert = require("assert");
const fs = require("fs"), os = require("os"), path = require("path");
const T = require("../lib/theme");

// 1. template is a fixed point
const t1 = T.template({ id: "neon", name: "Neon" });
const p1 = T.parse(t1);
assert.deepStrictEqual(p1.diagnostics, []);
assert.strictEqual(T.serialize(T.toModel(p1)), t1, "template not stable");
assert.strictEqual(p1.rules.length, 2);

// 2. hand-written file: raw survives verbatim
const raw = `/* my notes ✨ */
@media (max-width: 900px) {
  [data-slot="sidebar"] { display: none }
}
@keyframes glow { 50% { box-shadow: 0 0 12px hotpink } }


.weird   {color:red;;  }
`;
const hand = `/*\n * @id hand\n * @name Hand\n * @appearance light\n */\n.t3-colors-light { --canvas: #fff; --accent: #f0f; }\n` + raw;
const p2 = T.parse(hand);
assert.deepStrictEqual(p2.diagnostics.filter((d) => d.severity === "error"), []);
assert.strictEqual(p2.raw, raw.replace(/\s+$/, "") + "\n");
const m2 = T.toModel(p2);
m2.rules.push({ sel: '[data-slot="sidebar"], [data-chat-header]', mode: "dark", props: [["background", "#000"], ["border-radius", "8px"]] });
m2.fonts.push({ family: "My Font", src: "./assets/f.woff2" });
const s2 = T.serialize(m2);
const p3 = T.parse(s2);
assert.ok(s2.includes(raw.replace(/\s+$/, "")), "raw not preserved verbatim");
assert.deepStrictEqual(p3.rules, m2.rules);
assert.deepStrictEqual(p3.fonts, m2.fonts);
assert.strictEqual(T.serialize(T.toModel(p3)), s2, "not a fixed point after designer edit");
assert.ok(p3.css.includes('.dark [data-slot="sidebar"]') && p3.css.includes("!important"));

// 3. asset inlining
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3ts-"));
fs.mkdirSync(path.join(dir, "assets"));
fs.writeFileSync(path.join(dir, "assets", "dot.svg"), '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><circle cx="2" cy="2" r="1" fill="#ff2d95"/></svg>');
fs.writeFileSync(path.join(dir, "assets", "f.woff2"), Buffer.from("d09GMgABAAAAAAA", "base64"));
const withAssets = s2 + `\n.x { background: url("./assets/dot.svg") repeat; }\n.y { background: url(assets/missing.png); }\n.z { background: url(https://evil.example/a.png); }\n`;
const p4 = T.parse(withAssets);
const remote = p4.diagnostics.filter((d) => /외부 url/.test(d.message));
assert.strictEqual(remote.length, 1);
const b4 = T.build(p4, dir);
assert.ok(b4.theme.css.includes("data:image/svg+xml,%3Csvg"), "svg not inlined");
assert.ok(b4.theme.css.includes("data:font/woff2;base64,"), "font not inlined");
assert.ok(!b4.theme.css.includes("%23ff2d95") === false, "# must be escaped");
assert.strictEqual(b4.diagnostics.filter((d) => /missing\.png/.test(d.message)).length, 1);
assert.strictEqual(b4.stats.assets.length, 2);
// path escape is refused
const p5 = T.parse(t1 + `\n.q { background: url("../../etc/x.png"); }\n`);
assert.ok(T.build(p5, dir).diagnostics.some((d) => /밖의 파일/.test(d.message)));
fs.rmSync(dir, { recursive: true, force: true });

// 4. real-preview variables use T3 Code's own --app-theme-* names
const M = require("../lib/model");
const D = require("../lib/data");
assert.strictEqual(M.appThemeVar("canvas"), "--app-theme-canvas");
assert.strictEqual(M.appThemeVar("sidebarRowSelected"), "--app-theme-sidebar-row-selected");
assert.strictEqual(M.appThemeVar("terminalSelection"), "--app-theme-terminal-selection-background");
const realVars = M.varsCss(D.STOCK.dark, D, null, true);
assert.ok(realVars.includes("--app-theme-message-surface:") && !realVars.includes("--t3r-"), "real vars wrong");
assert.ok(M.varsCss(D.STOCK.dark, D, null, false).includes("--background:var(--t3r-canvas)"), "mock shims missing");

// 4b. palettes from base colors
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

// 5. shipped preview markup carries no machine-specific or remote content
const prev = fs.readFileSync(path.join(__dirname, "..", "media", "t3-preview.json"), "utf8");
assert.ok(!/DESKTOP-|kerupu|<script|contenteditable="true"/i.test(prev), "preview snapshot not sanitized");
assert.ok(!/(?:src|href)=\\?"https?:/i.test(prev), "remote url in preview snapshot");

// 6. servers (temp folders and a missing CLI only: never the real T3 Code)
(async () => {
  const { startStudio } = require("../lib/server");
  const { startHub } = require("../lib/hub");
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "t3ts-srv-"))); // long path: fs.watch asserts on 8.3 names
  const themesDir = path.join(tmp, "themes"), cli = path.join(tmp, "no-t3.exe");
  const src = path.join(tmp, "neon.t3theme.css");
  fs.writeFileSync(src, t1);
  const st = await startStudio({ file: src, themesDir, cli, port: 0 });
  try {
    const u = new URL(st.url), token = u.searchParams.get("t");
    const post = (p, body) => fetch(new URL(p, u.origin), { method: "POST", headers: { "Content-Type": "application/json", "X-Token": token }, body: JSON.stringify(body) });
    // the code panel writes the whole file and republishes it
    const edited = t1.replace("@name Neon", "@name Neon Two");
    const r = await post("/api/text", { text: edited });
    assert.strictEqual(r.status, 200);
    const j = await r.json();
    assert.strictEqual(j.type, "model");
    assert.strictEqual(j.text, edited);
    assert.strictEqual(j.model.meta.name, "Neon Two");
    assert.strictEqual(fs.readFileSync(src, "utf8"), edited);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(themesDir, "neon.json"), "utf8")).name, "Neon Two");
    assert.strictEqual((await post("/api/text", {})).status, 400);
    // Monaco files are served, nothing outside its folder is
    const lr = await fetch(new URL(`/f/${token}/monaco/vs/loader.js`, u.origin));
    assert.strictEqual(lr.status, 200);
    assert.ok(/javascript/.test(lr.headers.get("content-type")));
    assert.strictEqual((await fetch(new URL(`/f/${token}/monaco/%2e%2e%2f%2e%2e%2fpackage.json`, u.origin))).status, 404);
    assert.strictEqual((await fetch(new URL(`/f/bad/monaco/vs/loader.js`, u.origin))).status, 403);
  } finally { st.close(); }

  // a new theme from the home screen comes with the AI guide
  const hub = await startHub({ themesDir, workDir: path.join(tmp, "work"), stateFile: path.join(tmp, "recent.json"), cli, port: 47830 });
  try {
    const u = new URL(hub.url), token = u.searchParams.get("t");
    const r = await fetch(new URL("/api/new", u.origin), { method: "POST", headers: { "Content-Type": "application/json", "X-Token": token }, body: JSON.stringify({ name: "밤바다" }) });
    assert.strictEqual(r.status, 200);
    assert.ok(fs.existsSync(path.join(tmp, "work", "T3-THEME-GUIDE.md")), "guide not written");
  } finally { hub.close(); }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("all round-trip tests passed; inlined css chars:", b4.stats.cssChars);
})().catch((e) => { console.error(e); process.exit(1); });
