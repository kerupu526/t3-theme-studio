// The studio app's hub: one local server for the home screen (a small theme file manager) and every open
// tab. Each open file gets its own designer (lib/server.js createStudio) mounted under /d/<n>/, so all tabs
// share one origin and the shell page can talk to them directly.
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const T = require("./theme");
const H = require("./host");
const D = require("./data");
const M = require("./model");
const { createStudio, ensureThemeFile, localHost } = require("./server");
const { shellHtml } = require("./page");

const EXT_RE = /\.t3theme\.css$/i;
const RECENT_MAX = 40;

function stateDir() {
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "t3-theme-studio");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "t3-theme-studio");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "t3-theme-studio");
}
const defaultWorkDir = () => path.join(os.homedir(), "T3Themes");
const samePath = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const realPath = (f) => { try { return fs.realpathSync.native(f); } catch { return path.resolve(f); } };

/** Colors a card needs to draw a tiny T3 Code window. */
function swatch(pal) {
  const k = ["canvas", "sidebar", "text", "textMuted", "accent", "messageSurface", "border", "codeBackground", "sidebarRowSelected"];
  return Object.fromEntries(k.map((r) => [r, pal[r]]));
}

/** Card data for one .t3theme.css file (never throws). */
function describeFile(file) {
  const base = { file, dir: path.dirname(file), fileName: path.basename(file), name: path.basename(file).replace(EXT_RE, "") };
  let st;
  try { st = fs.statSync(file); } catch { return { ...base, exists: false }; }
  try {
    const p = T.parse(fs.readFileSync(file, "utf8"));
    const mode = p.meta.appearance === "light" ? "light" : "dark";
    const other = mode === "dark" ? "light" : "dark";
    return {
      ...base, exists: true, mtime: st.mtimeMs, id: p.meta.id || "", name: p.meta.name || p.meta.id || base.name, appearance: mode,
      modes: Object.keys(p.colors[other] || {}).length ? [mode, other] : [mode],
      swatch: swatch({ ...D.STOCK[mode], ...(p.colors[mode] || {}) }),
    };
  } catch (e) {
    return { ...base, exists: true, mtime: st.mtimeMs, broken: e.message || String(e) };
  }
}

/** Card data for a theme T3 Code has installed (<themesDir>/<id>.json). */
function describeInstalled(file) {
  try {
    const t = JSON.parse(fs.readFileSync(file, "utf8"));
    const id = path.basename(file, ".json");
    const mode = t.appearance === "light" ? "light" : "dark";
    return {
      id, file, name: t.name || id, appearance: mode, mtime: fs.statSync(file).mtimeMs,
      modes: t.variants && Object.keys(t.variants).length ? [mode, mode === "dark" ? "light" : "dark"] : [mode],
      swatch: swatch({ ...D.STOCK[mode], ...(t.colors || {}) }),
    };
  } catch { return null; }
}

// Hangul → Revised Romanization, so a Korean theme name still gives a readable id (밤바다 → bambada)
const RR_I = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const RR_V = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
const RR_F = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];
const romanize = (s) => String(s || "").replace(/[\uac00-\ud7a3]/g, (ch) => {
  const c = ch.charCodeAt(0) - 0xac00;
  return RR_I[Math.floor(c / 588)] + RR_V[Math.floor((c % 588) / 28)] + RR_F[c % 28];
});
const slug = (s) => romanize(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);

/** A cheat sheet next to the user's themes, for AI assistants (and people) editing the CSS by hand. */
function writeGuide(dir, themesDir) {
  const file = path.join(dir, "T3-THEME-GUIDE.md");
  if (fs.existsSync(file)) return;
  const roles = D.GROUPS.map((g) => `### ${g.title}\n` + g.roles.map(([r, l]) => `- \`--${r}\`: ${l}`).join("\n")).join("\n\n");
  const sels = D.SELECTORS.map(([s, l]) => `- \`${s}\`: ${l}`).join("\n");
  const vars = Object.entries(D.APP_VARS).map(([v, r]) => `\`var(--${v})\` → ${r}`).join(", ");
  try {
    fs.writeFileSync(file, `# T3 Code 테마 가이드 (T3 Theme Studio)

AI 어시스턴트에게 이 파일을 보여 주면 테마 작업이 쉬워져요.

## 파일 형식 (\`<id>.t3theme.css\`)
- 맨 위 주석: \`@id\`(소문자, 숫자, 하이픈. 내장 테마 이름은 못 써요), \`@name\`, \`@appearance\`(light 또는 dark, 주 모드)
- \`.t3-colors-dark { --역할: <색>; }\`, \`.t3-colors-light { ... }\`: 색 역할. 색 값만 써요(#hex, rgb(), oklch() 등). var()는 안 돼요.
  - \`canvas\`와 \`accent\`만 줘도 앱이 나머지 색을 만들어요. 나머지는 하나씩 덮어쓸 수 있어요.
- 그 밖의 CSS는 모두 테마의 \`css\`로 들어가요(앱 스타일 뒤에 적용, 최대 100,000자). 한쪽 모드만: \`.dark\` / \`:root:not(.dark)\`
- 안 되는 것: \`@import\`, \`image-set()\`, \`src()\`, data:나 #id가 아닌 \`url()\`
- 적용이 안 되면 \`!important\`를 붙여요. 터미널 글자, 파일 트리, diff 안쪽은 CSS로 못 바꿔요. 색 역할을 쓰세요.
- 이미지와 폰트: 이 폴더의 \`assets/\`에 넣고 \`url("./assets/파일명")\`으로 써요. 반영할 때 data: URI로 자동으로 들어가요(CSS 전체 100,000자 안).
- 배경 사진: 디자이너의 에셋 탭에서 정하고 \`var(--theme-background-image)\`로 써요.
- \`@designer-start\` ~ \`@designer-end\` 사이는 디자이너가 관리해요(\`셀렉터 { 속성: 값 }\` 규칙만). 그 아래 CSS는 그대로 남아요.
- 앱에서 열려 있으면 고치는 대로 \`${themesDir}${path.sep}<id>.json\`에 저장되고 T3 Code에 바로 반영돼요.

## 색 역할 (${D.ROLES.length}개)
${roles}

## 안정 셀렉터 (나머지 클래스 이름은 T3 업데이트마다 바뀌어요)
${sels}

## 앱 CSS 변수
${vars}, \`var(--theme-background-image)\`
`, "utf8");
  } catch {}
}

/**
 * @param {object} o
 * @param {string} [o.themesDir] T3 Code themes folder
 * @param {string} [o.workDir]   where new themes are created (default ~/T3Themes)
 * @param {string} [o.stateFile] recent-files store
 * @param {string} [o.cli]       t3 CLI
 * @param {number} [o.port]
 * @param {string} [o.shell]     "win" | "mac" | "linux" when the page is the desktop app's title bar
 * @param {object} [o.hooks]     desktop-only actions: pickOpen() → path|null, reveal(file), trash(file), openPath(dir)
 * @param {(line: string) => void} [o.log]
 */
function startHub(o = {}) {
  const themesDir = path.resolve(o.themesDir || H.defaultThemesDir());
  const workDir = path.resolve(o.workDir || defaultWorkDir());
  const stateFile = o.stateFile || path.join(stateDir(), "recent.json");
  const cli = o.cli ? path.resolve(o.cli) : undefined;
  const hooks = o.hooks || {};
  const log = o.log || (() => {});
  const token = crypto.randomBytes(18).toString("hex");
  let server;
  const origin = () => `http://127.0.0.1:${server.address().port}`;

  // -------------------------------------------------------------- recent files
  let store = { recent: [] };
  try { store = { recent: [], ...JSON.parse(fs.readFileSync(stateFile, "utf8")) }; } catch {}
  const saveStore = () => { try { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); H.writeAtomic(stateFile, JSON.stringify(store, null, 2)); } catch {} };
  function touchRecent(file) {
    store.recent = [{ file, at: Date.now() }, ...store.recent.filter((r) => !samePath(r.file, file))].slice(0, RECENT_MAX);
    saveStore();
  }
  function forget(file) {
    store.recent = store.recent.filter((r) => !samePath(r.file, file));
    saveStore();
  }

  // -------------------------------------------------------------- T3 Code's current theme (CLI is slow → cached)
  let active = { id: undefined, at: 0, pending: null };
  function activeId(force) {
    if (!force && Date.now() - active.at < 4000 && active.id !== undefined) return Promise.resolve(active.id);
    if (!active.pending) {
      active.pending = H.activeTheme(cli).then((id) => { active = { id, at: Date.now(), pending: null }; return id; });
    }
    return active.pending;
  }

  // -------------------------------------------------------------- open documents (tabs)
  const docs = new Map(); // n → { n, file, key, studio }
  let seq = 0;
  function docInfo(d) {
    return { n: d.n, file: d.file, url: d.studio.url(`&embed=1&k=${d.key}`), ...describeFile(d.file) };
  }
  function openDoc(file) {
    file = realPath(file);
    if (!EXT_RE.test(file)) throw new Error(".t3theme.css 파일만 열 수 있어요");
    if (!fs.existsSync(file)) throw new Error(`파일이 없어요: ${file}`);
    for (const d of docs.values()) if (samePath(d.file, file)) { touchRecent(file); return docInfo(d); }
    const n = ++seq;
    const key = crypto.createHash("sha1").update(process.platform === "win32" ? file.toLowerCase() : file).digest("hex").slice(0, 12);
    const studio = createStudio({ file, themesDir, cli, log, base: () => `${origin()}/d/${n}` });
    const d = { n, file, key, studio };
    docs.set(n, d);
    touchRecent(file);
    log(`열림: ${file}`);
    const info = docInfo(d);
    // two tabs publishing the same id would overwrite each other's <id>.json
    const twin = [...docs.values()].find((x) => x !== d && x.studio.last.id && x.studio.last.id === d.studio.last.id);
    if (twin) info.warning = `'${twin.file}'도 같은 id(${d.studio.last.id})를 써요. 두 탭이 같은 테마를 번갈아 덮어써요.`;
    return info;
  }
  function closeDoc(n) {
    const d = docs.get(+n);
    if (!d) return;
    d.studio.close();
    docs.delete(+n);
  }
  function closeFileDocs(file) {
    for (const d of [...docs.values()]) if (samePath(d.file, file)) closeDoc(d.n);
  }

  // -------------------------------------------------------------- listings
  function listDir(dir) {
    try {
      return fs.readdirSync(dir).filter((f) => EXT_RE.test(f)).map((f) => describeFile(path.join(dir, f)))
        .sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    } catch { return []; }
  }
  function knownIds() {
    const ids = new Set(D.RESERVED_IDS || []);
    try { for (const f of fs.readdirSync(themesDir)) if (f.endsWith(".json")) ids.add(f.slice(0, -5)); } catch {}
    for (const c of listDir(workDir)) if (c.id) ids.add(c.id);
    for (const r of store.recent) { const c = describeFile(r.file); if (c.id) ids.add(c.id); }
    return ids;
  }
  function uniqueId(want) {
    const ids = knownIds();
    let id = slug(want) || "my-theme";
    if (!T.ID_RE.test(id)) id = "theme-" + id;
    if (!ids.has(id)) return id;
    for (let i = 2; ; i++) if (!ids.has(`${id}-${i}`)) return `${id}-${i}`;
  }
  function uniqueFile(dir, stem) {
    let f = path.join(dir, `${stem}.t3theme.css`);
    for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${stem}-${i}.t3theme.css`);
    return f;
  }
  const fileStem = (name, id) => (String(name || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || id);
  function requireTheme(file) {
    const f = realPath(String(file || ""));
    if (!EXT_RE.test(f)) throw new Error(".t3theme.css 파일만 다룰 수 있어요");
    return f;
  }

  async function home() {
    const id = await activeId();
    const recent = store.recent.map((r) => ({ ...describeFile(r.file), openedAt: r.at }));
    let installed = [];
    try { installed = fs.readdirSync(themesDir).filter((f) => f.endsWith(".json")).map((f) => describeInstalled(path.join(themesDir, f))).filter(Boolean); } catch {}
    // link installed themes to a source file we know about, so "edit" opens that instead of importing again
    const sources = [...recent, ...listDir(workDir)].filter((c) => c.exists && c.id);
    for (const t of installed) { const s = sources.find((c) => c.id === t.id); if (s) t.source = s.file; }
    installed.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    return {
      active: id, themesDir, homeDir: os.homedir(), recent, installed,
      work: { dir: workDir, exists: fs.existsSync(workDir), files: listDir(workDir) },
      open: [...docs.values()].map(docInfo),
      desktop: { pick: !!hooks.pickOpen, reveal: !!hooks.reveal, trash: !!hooks.trash, openPath: !!hooks.openPath },
    };
  }

  // -------------------------------------------------------------- http
  function send(res, code, body, type = "application/json; charset=utf-8") {
    res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on("data", (c) => { size += c.length; if (size > 1024 * 1024) { reject(new Error("요청이 너무 커요")); req.destroy(); } else chunks.push(c); });
      req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch (e) { reject(e); } });
      req.on("error", reject);
    });
  }
  const need = (fn, what) => { if (!fn) throw new Error(`${what}는 데스크톱 앱에서만 할 수 있어요`); return fn; };

  const api = {
    "GET /api/home": () => home(),
    "POST /api/open": (b) => openDoc(String(b.file || "")),
    "POST /api/close": (b) => { closeDoc(b.n); return { ok: true }; },
    "POST /api/pick": async () => {
      const f = await need(hooks.pickOpen, "파일 고르기")();
      return f ? openDoc(f) : { canceled: true };
    },
    "POST /api/new": (b) => {
      const appearance = b.appearance === "light" ? "light" : "dark";
      const name = String(b.name || "").trim().slice(0, 80) || "새 테마";
      const id = uniqueId(b.id || name);
      fs.mkdirSync(workDir, { recursive: true });
      const file = uniqueFile(workDir, fileStem(name, id));
      let text = T.template({ id, name, appearance });
      const preset = (D.PRESETS[appearance] || [])[+b.preset];
      if (preset) {
        const model = T.toModel(T.parse(text));
        const pal = M.derivePalette(preset, D.STOCK[appearance]);
        if (pal) model.colors[appearance] = pal;
        text = T.serialize(model);
      }
      fs.writeFileSync(file, text);
      writeGuide(workDir, themesDir);
      return openDoc(file);
    },
    "POST /api/import": (b) => {
      const id = String(b.id || "");
      if (!/^[a-z0-9-]+$/.test(id)) throw new Error("잘못된 테마 id예요");
      const src = path.join(themesDir, id + ".json");
      if (!fs.existsSync(src)) throw new Error("T3 Code에 그 테마가 없어요");
      const known = [...store.recent.map((r) => describeFile(r.file)), ...listDir(workDir)].find((c) => c.exists && c.id === id);
      if (known) return openDoc(known.file);
      const text = T.fromJson(fs.readFileSync(src, "utf8"), id);
      fs.mkdirSync(workDir, { recursive: true });
      const file = uniqueFile(workDir, fileStem(T.parse(text).meta.name, id));
      fs.writeFileSync(file, text);
      writeGuide(workDir, themesDir);
      return openDoc(file);
    },
    "POST /api/duplicate": (b) => {
      const src = requireTheme(b.file);
      const model = T.toModel(T.parse(fs.readFileSync(src, "utf8")));
      const name = `${model.meta.name || model.meta.id} 복사본`;
      model.meta.id = uniqueId(`${model.meta.id || "theme"}-copy`);
      model.meta.name = name;
      // next to the original so ./assets/… still resolve
      const file = uniqueFile(path.dirname(src), fileStem(name, model.meta.id));
      fs.writeFileSync(file, T.serialize(model));
      touchRecent(realPath(file));
      return describeFile(realPath(file));
    },
    "POST /api/forget": (b) => { forget(realPath(String(b.file || ""))); return { ok: true }; },
    "POST /api/trash": async (b) => {
      const f = requireTheme(b.file);
      const trash = need(hooks.trash, "휴지통으로 보내기");
      closeFileDocs(f);
      await trash(f);
      forget(f);
      return { ok: true };
    },
    "POST /api/reveal": async (b) => { await need(hooks.reveal, "폴더에서 보기")(realPath(String(b.file || ""))); return { ok: true }; },
    "POST /api/open-folder": async (b) => {
      const dir = b.which === "themes" ? themesDir : workDir;
      fs.mkdirSync(dir, { recursive: true });
      await need(hooks.openPath, "폴더 열기")(dir);
      return { ok: true };
    },
    "POST /api/apply": async (b) => {
      const id = String(b.id || "");
      if (!/^[a-z0-9-]+$/.test(id)) throw new Error("잘못된 테마 id예요");
      await H.runCli(["theme", "set", id], cli);
      active = { id, at: Date.now(), pending: null };
      return { ok: true, active: id };
    },
  };

  server = http.createServer(async (req, res) => {
    if (!localHost(req)) return send(res, 403, { error: "forbidden host" });
    const u = new URL(req.url, "http://x");
    // an open tab's designer
    const dm = u.pathname.match(/^\/d\/(\d+)(\/.*)$/);
    if (dm) {
      const d = docs.get(+dm[1]);
      if (!d) return send(res, 404, "이 탭은 닫혔어요.", "text/plain; charset=utf-8");
      return d.studio.handle(req, res, u, dm[2]);
    }
    try {
      if (req.method === "GET" && u.pathname === "/") {
        if (u.searchParams.get("t") !== token) return send(res, 403, "토큰이 필요해요.", "text/plain; charset=utf-8");
        return send(res, 200, shellHtml({ cfg: { token, shell: o.shell || null, openOnStart: o.openOnStart || [] } }), "text/html; charset=utf-8");
      }
      const route = api[`${req.method} ${u.pathname}`];
      if (!route) return send(res, 404, { error: "not found" });
      if (req.headers["x-token"] !== token) return send(res, 403, { error: "bad token" });
      const body = req.method === "POST" ? await readBody(req) : {};
      send(res, 200, await route(body));
    } catch (e) {
      send(res, 400, { error: e.message || String(e) });
    }
  });

  function close() {
    for (const d of docs.values()) d.studio.close();
    docs.clear();
    server.close();
  }

  // a fixed port keeps the origin (and with it each tab's saved UI state in localStorage) the same across runs
  const ports = o.port ? [o.port] : [47615, 47616, 47617, 0];
  return new Promise((resolve, reject) => {
    const tryNext = () => {
      const p = ports.shift();
      server.once("error", (e) => (e.code === "EADDRINUSE" && ports.length ? tryNext() : reject(e)));
      server.listen(p, "127.0.0.1", () => {
        server.removeAllListeners("error");
        resolve({ url: `${origin()}/?t=${token}`, themesDir, workDir, close });
      });
    };
    tryNext();
  });
}

module.exports = { startHub, describeFile, stateDir, defaultWorkDir, ensureThemeFile, writeGuide, slug, romanize };
