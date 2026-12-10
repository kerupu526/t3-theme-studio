// Local designer server: serves the designer page on 127.0.0.1 behind a random token and keeps the
// theme file published into T3 Code's themes folder. Used by studio.js (Node) and app/main.js (Electron).
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const T = require("./theme");
const H = require("./host");
const { designerHtml } = require("./page");
const { ensureT3Css } = require("./t3assets");

// Monaco (VS Code's editor) for the code panel, served from node_modules on first use
let MONACO = null;
try { MONACO = path.join(path.dirname(require.resolve("monaco-editor/package.json")), "min"); } catch {}

/** Normalise a path to a `.t3theme.css` file, creating it from the template when missing. */
function ensureThemeFile(file) {
  file = path.resolve(file);
  if (!/\.t3theme\.css$/i.test(file)) file += ".t3theme.css";
  let created = false;
  if (!fs.existsSync(file)) {
    const id = path.basename(file).replace(/\.t3theme\.css$/i, "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "my-theme";
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, T.template({ id, name: id, appearance: "dark" }));
    created = true;
  }
  // long path (fs.watch on Windows asserts on 8.3 short names like KERUPU~1)
  return { file: fs.realpathSync.native(file), created };
}

/**
 * One designer for one theme file, as a request handler. Mounted by the hub (app with tabs) under
 * /d/<n>/, or served alone by startStudio(). All paths below are relative to the mount point.
 * @param {object} o
 * @param {string} o.file        theme source (.t3theme.css), must exist
 * @param {() => string} o.base  absolute URL of the mount point, no trailing slash (http://127.0.0.1:1234/d/3)
 * @param {string} [o.themesDir] T3 Code themes folder
 * @param {number} [o.port]      0 = any free port
 * @param {string} [o.cli]       path to the t3 CLI
 * @param {(line: string) => void} [o.log]
 * @returns {Promise<{url: string, file: string, themesDir: string, last: object, close: () => void}>}
 */
function createStudio(o) {
  const file = o.file;
  const themesDir = path.resolve(o.themesDir || H.defaultThemesDir());
  const cli = o.cli ? path.resolve(o.cli) : undefined;
  const log = o.log || (() => {});
  const baseDir = path.dirname(file);

  // -------------------------------------------------------------- state
  const token = crypto.randomBytes(18).toString("hex");
  const publisher = new H.Publisher({ themesDir });
  let text = fs.readFileSync(file, "utf8");
  let last = publisher.publish(text, baseDir);
  const undoStack = [], redoStack = [];
  let selfWrite = null;
  const clients = new Set();
  const origin = o.base;

  const builtMsg = (r) => ({ type: "built", diagnostics: r.diagnostics, stats: r.built.stats, published: r.published, message: r.message });
  function bgUrl(id) {
    const f = H.bgFile(themesDir, id);
    return f ? `${origin()}/f/${token}/bg?v=${fs.statSync(f).mtimeMs | 0}` : null;
  }
  // T3 Code's own stylesheet, copied from the local install (null when T3 Code isn't installed → mock preview)
  let t3 = null;
  try { t3 = ensureT3Css(); } catch {}
  if (t3) log(`T3 Code 스타일시트: ${t3.source}`);
  // which theme T3 Code is showing right now (so the UI can say whether edits are live)
  let active;
  H.activeTheme(cli).then((a) => { active = a; broadcast({ type: "active", active }); });
  function stateMsg(type) {
    return {
      type, model: last.model, built: builtMsg(last), assets: H.listAssets(baseDir, last.built.stats), bgUrl: bgUrl(last.id),
      assetBase: `${origin()}/f/${token}/`, fileName: file, text, monaco: !!MONACO, t3CssUrl: t3 ? `${origin()}/f/${token}/t3/${t3.css}` : null, active, t3Prefs: H.t3Prefs(),
    };
  }
  function broadcast(msg) {
    const data = `data: ${JSON.stringify(msg)}\n\n`;
    for (const c of clients) c.write(data);
  }
  function republish() {
    last = publisher.publish(text, baseDir);
    if (last.published) log(`↻ ${new Date().toLocaleTimeString()} ${last.id}.json 갱신`);
    else if (!last.ok) log(`✕ ${last.message}: ${last.diagnostics.filter((d) => d.severity === "error").map((d) => d.message).join(" / ")}`);
    return last;
  }
  function setText(next, { history = true } = {}) {
    if (next === text) return republish();
    if (history) { undoStack.push(text); if (undoStack.length > 200) undoStack.shift(); redoStack.length = 0; }
    text = next;
    selfWrite = next;
    fs.writeFileSync(file, next);
    republish();
    broadcast({ type: "text", text });
    return last;
  }

  // external edits (any text editor) → reload
  let watchTimer;
  const fileWatcher = fs.watch(baseDir, (ev, name) => {
    if (!name) return;
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      let disk;
      try { disk = fs.readFileSync(file, "utf8"); } catch { return; }
      if (disk !== text && disk !== selfWrite) {
        undoStack.push(text); redoStack.length = 0;
        text = disk; republish();
        broadcast(stateMsg("model"));
      }
    }, 120);
  });
  const adir = path.join(baseDir, "assets");
  let assetsWatcher = null;
  function watchAssets() {
    if (assetsWatcher || !fs.existsSync(adir)) return;
    assetsWatcher = fs.watch(adir, () => { clearTimeout(watchTimer); watchTimer = setTimeout(() => { republish(); broadcast({ type: "assets", assets: H.listAssets(baseDir, last.built.stats), built: builtMsg(last) }); }, 150); });
  }
  watchAssets();

  // -------------------------------------------------------------- http
  const MIME = { ...T.MIME, jpg: "image/jpeg", jpeg: "image/jpeg", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8" };
  function send(res, code, body, type = "application/json; charset=utf-8") {
    res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }
  function readBody(req, limit = 24 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("요청이 너무 커요")); req.destroy(); } else chunks.push(c); });
      req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch (e) { reject(e); } });
      req.on("error", reject);
    });
  }
  function sendFile(res, f) {
    if (!f || !fs.existsSync(f)) return send(res, 404, { error: "not found" });
    send(res, 200, fs.readFileSync(f), MIME[path.extname(f).slice(1).toLowerCase()] || "application/octet-stream");
  }

  const api = {
    "GET /api/state": () => stateMsg("init"),
    "POST /api/update": (b) => builtMsg(setText(T.serialize(H.cleanModel(b.model)))),
    // the code panel: the whole file as typed
    "POST /api/text": (b) => {
      if (typeof b.text !== "string") throw new Error("text가 없어요");
      setText(b.text);
      return stateMsg("model");
    },
    "POST /api/asset": (b) => {
      const added = H.addAsset(baseDir, b.name, Buffer.from(String(b.data || ""), "base64"));
      watchAssets(); republish();
      return { type: "assets", added, assets: H.listAssets(baseDir, last.built.stats), built: builtMsg(last) };
    },
    "POST /api/asset-delete": (b) => {
      H.deleteAsset(baseDir, b.name); republish();
      return { type: "assets", assets: H.listAssets(baseDir, last.built.stats), built: builtMsg(last) };
    },
    "POST /api/bg": (b) => {
      H.setBackground(themesDir, last.id, b.name, Buffer.from(String(b.data || ""), "base64"));
      broadcast({ type: "toast", text: "테마 배경 이미지를 저장했어요" });
      return { type: "bg", bgUrl: bgUrl(last.id) };
    },
    "POST /api/bg-delete": () => { H.removeBackground(themesDir, last.id); return { type: "bg", bgUrl: null }; },
    "POST /api/apply": async () => {
      if (!last.ok) throw new Error("오류를 먼저 고쳐야 적용할 수 있어요");
      await H.runCli(["theme", "set", last.id], cli);
      active = last.id;
      broadcast({ type: "active", active });
      return { type: "toast", text: `T3 Code 테마를 '${last.model.meta.name || last.id}'(으)로 바꿨어요` };
    },
    "POST /api/active": async () => { active = await H.activeTheme(cli); return { type: "active", active, t3Prefs: H.t3Prefs() }; },
    "POST /api/undo": () => {
      if (!undoStack.length) return { type: "toast", text: "더 되돌릴 게 없어요" };
      redoStack.push(text); setText(undoStack.pop(), { history: false });
      return stateMsg("model");
    },
    "POST /api/redo": () => {
      if (!redoStack.length) return { type: "toast", text: "다시 실행할 게 없어요" };
      undoStack.push(text); setText(redoStack.pop(), { history: false });
      return stateMsg("model");
    },
  };

  /** @param {string} rel request path relative to the mount point ("/", "/api/state", "/f/<token>/…") */
  async function handle(req, res, u, rel) {
    try {
      if (req.method === "GET" && rel === "/") {
        if (u.searchParams.get("t") !== token) return send(res, 403, "토큰이 필요해요. 터미널에 표시된 주소로 여세요.", "text/plain; charset=utf-8");
        return send(res, 200, designerHtml({ cfg: { token } }), "text/html; charset=utf-8");
      }
      const fm = rel.match(/^\/f\/([0-9a-f]+)\/(.*)$/);
      if (req.method === "GET" && fm) {
        if (fm[1] !== token) return send(res, 403, { error: "bad token" });
        const rest = decodeURIComponent(fm[2]);
        if (rest === "bg") return sendFile(res, H.bgFile(themesDir, last.id));
        if (rest.startsWith("monaco/") && MONACO) {
          const f = path.resolve(MONACO, rest.slice(7));
          if (!f.startsWith(MONACO + path.sep)) return send(res, 404, { error: "not found" });
          return sendFile(res, f);
        }
        const tm = rest.match(/^t3\/([\w.-]+)$/);
        if (tm && t3 && !tm[1].startsWith(".")) return sendFile(res, path.join(t3.dir, tm[1]));
        const am = rest.match(/^assets\/([^/\\]+)$/);
        if (!am || am[1].startsWith(".")) return send(res, 404, { error: "not found" });
        return sendFile(res, path.join(adir, am[1]));
      }
      if (rel === "/api/events") {
        if (u.searchParams.get("t") !== token) return send(res, 403, { error: "bad token" });
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.write(": hi\n\n");
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      const route = api[`${req.method} ${rel}`];
      if (!route) return send(res, 404, { error: "not found" });
      if (req.headers["x-token"] !== token) return send(res, 403, { error: "bad token" });
      const body = req.method === "POST" ? await readBody(req) : {};
      send(res, 200, await route(body));
    } catch (e) {
      send(res, 400, { error: e.message || String(e) });
    }
  }

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const c of clients) c.end();
    clients.clear();
    fileWatcher.close();
    if (assetsWatcher) assetsWatcher.close();
  }

  return {
    handle, close, file, themesDir, token,
    get last() { return last; },
    url: (extra = "") => `${origin()}/?t=${token}${extra}`,
  };
}

/** Only 127.0.0.1 / localhost may talk to the local servers (DNS-rebinding guard). */
const localHost = (req) => ["127.0.0.1", "localhost"].includes((req.headers.host || "").split(":")[0]);

/** A single designer on its own port (`node studio.js --browser` without the hub, tests). */
function startStudio(o) {
  let server;
  const studio = createStudio({ ...o, base: () => `http://127.0.0.1:${server.address().port}` });
  server = http.createServer((req, res) => {
    if (!localHost(req)) { res.writeHead(403); return res.end("forbidden host"); }
    const u = new URL(req.url, "http://x");
    studio.handle(req, res, u, u.pathname);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port || 0, "127.0.0.1", () => resolve({
      url: studio.url(), file: studio.file, themesDir: studio.themesDir, last: studio.last,
      close: () => { studio.close(); server.close(); },
    }));
  });
}

module.exports = { startStudio, createStudio, ensureThemeFile, localHost };
