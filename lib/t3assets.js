// Reads T3 Code's real stylesheet (and the fonts it references) out of the user's own T3 Code install,
// so the designer preview renders with exactly the CSS the app uses. Nothing from T3 Code is shipped with
// this extension: the files are copied into a local cache keyed by the install's size and mtime.
// Inside Electron (VS Code's extension host, the studio app) the plain `fs` treats *.asar files as
// folders, so read the archive with the unpatched module.
let fs;
try { fs = require("original-fs"); } catch { fs = require("fs"); }
const os = require("os");
const path = require("path");

const CSS_NAME = "t3.css";

function candidates() {
  const list = [];
  if (process.env.T3_THEME_STUDIO_SERVER_ASAR) list.push(process.env.T3_THEME_STUDIO_SERVER_ASAR);
  if (process.platform === "win32") {
    const la = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    list.push(path.join(la, "Programs", "t3code", "resources", "server.asar"));
  } else if (process.platform === "darwin") {
    for (const n of ["T3 Code (Beta).app", "T3 Code.app"]) {
      list.push(path.join("/Applications", n, "Contents", "Resources", "server.asar"));
      list.push(path.join(os.homedir(), "Applications", n, "Contents", "Resources", "server.asar"));
    }
  } else {
    list.push("/opt/T3 Code (Beta)/resources/server.asar", "/opt/T3 Code/resources/server.asar", "/opt/t3code/resources/server.asar");
  }
  return list;
}

function cacheRoot() {
  const base = process.platform === "win32" ? (process.env.LOCALAPPDATA || os.homedir())
    : process.platform === "darwin" ? path.join(os.homedir(), "Library", "Caches") : path.join(os.homedir(), ".cache");
  return path.join(base, "t3-theme-studio", "t3-css");
}

/** Minimal read-only asar reader (header + file offsets). */
function openAsar(file) {
  const fd = fs.openSync(file, "r");
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  const headerSize = head.readUInt32LE(4);   // pickle: [4: payload size][4: header pickle size]
  const jsonLen = head.readUInt32LE(12);     // header pickle: [4: payload size][4: string length][string]
  const buf = Buffer.alloc(jsonLen);
  fs.readSync(fd, buf, 0, jsonLen, 16);
  const header = JSON.parse(buf.toString("utf8"));
  const base = 8 + headerSize;
  const node = (p) => {
    let n = header;
    for (const part of p.split("/").filter(Boolean)) { n = n && n.files && n.files[part]; if (!n) return null; }
    return n;
  };
  const read = (n) => {
    const out = Buffer.alloc(n.size);
    fs.readSync(fd, out, 0, n.size, base + Number(n.offset));
    return out;
  };
  return { node, read, close: () => fs.closeSync(fd) };
}

/**
 * Finds the installed T3 Code and makes sure its stylesheet is cached.
 * @returns {{ dir: string, css: string, source: string } | null}
 */
function ensureT3Css() {
  const asarFile = candidates().find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  if (!asarFile) return null;
  const st = fs.statSync(asarFile);
  const dir = path.join(cacheRoot(), `${st.size}-${Math.floor(st.mtimeMs)}`);
  if (fs.existsSync(path.join(dir, CSS_NAME))) return { dir, css: CSS_NAME, source: asarFile };

  let a;
  try {
    a = openAsar(asarFile);
    const assets = a.node("apps/server/dist/client/assets");
    if (!assets || !assets.files) return null;
    // the main stylesheet is the one carrying the app's own rules; its hashed name changes every release
    let main = null;
    for (const [name, n] of Object.entries(assets.files)) {
      if (!name.endsWith(".css") || n.files || n.unpacked) continue;
      const text = a.read(n).toString("utf8");
      if (text.includes(".chat-markdown") && text.includes("--font-sans") && (!main || text.length > main.length)) main = text;
    }
    if (!main) return null;
    const tmp = dir + ".tmp-" + process.pid;
    fs.mkdirSync(tmp, { recursive: true });
    const refs = new Set();
    const css = main.replace(/url\((["']?)\/assets\/([^"')?#]+)([^"')]*)\1\)/g, (_, q, file, rest) => {
      refs.add(file);
      return `url(${q}${file}${rest}${q})`;
    });
    for (const f of refs) {
      const n = assets.files[f];
      if (n && !n.files && !n.unpacked) fs.writeFileSync(path.join(tmp, f), a.read(n));
    }
    fs.writeFileSync(path.join(tmp, CSS_NAME), css);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
    return { dir, css: CSS_NAME, source: asarFile };
  } catch {
    return null;
  } finally {
    if (a) a.close();
  }
}

/**
 * The cached stylesheet with its fonts inlined as data: URIs, for hosts where the preview iframe can't
 * fetch files (VS Code webviews don't serve resources to srcdoc iframes).
 * @param {{ dir: string, css: string }} t3  result of ensureT3Css()
 */
function inlinedT3Css(t3) {
  const out = path.join(t3.dir, "t3-inline.css");
  try { return fs.readFileSync(out, "utf8"); } catch {}
  const MIME = { woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf", svg: "image/svg+xml", png: "image/png" };
  const css = fs.readFileSync(path.join(t3.dir, t3.css), "utf8").replace(/url\((["']?)([\w.-]+)([^"')]*)\1\)/g, (all, q, file) => {
    const ext = path.extname(file).slice(1).toLowerCase();
    let data;
    try { data = fs.readFileSync(path.join(t3.dir, file)); } catch { return all; }
    return `url("data:${MIME[ext] || "application/octet-stream"};base64,${data.toString("base64")}")`;
  });
  try { fs.writeFileSync(out, css); } catch {}
  return css;
}

module.exports = { ensureT3Css, inlinedT3Css, cacheRoot };
