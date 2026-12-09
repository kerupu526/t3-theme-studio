// Builds the designer HTML page (everything inlined so it works the same in a VS Code webview and a browser).
const fs = require("fs");
const path = require("path");
const host = require("./host");

const MEDIA = path.join(__dirname, "..", "media");
const read = (p) => fs.readFileSync(path.join(MEDIA, p), "utf8");
const safeScript = (s) => s.replace(/<\/script/gi, "<\\/script");

/**
 * @param {object} o
 * @param {"vscode"|"http"} o.mode
 * @param {string} [o.csp]   Content-Security-Policy (VS Code)
 * @param {string} [o.nonce]
 * @param {object} [o.cfg]   extra config (token, assetBase…)
 */
function designerHtml(o) {
  const nonce = o.nonce || "";
  const n = nonce ? ` nonce="${nonce}"` : "";
  const logo = read("icon-small.svg").trim();
  let t3Preview = null;
  try { t3Preview = JSON.parse(read("t3-preview.json")); } catch {}
  const cfg = { ...(o.cfg || {}), mode: o.mode, data: host.uiData(), mockHtml: read("mock.html"), t3Preview, logoSvg: logo };
  const json = JSON.stringify(cfg).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
${o.csp ? `<meta http-equiv="Content-Security-Policy" content="${o.csp}">` : ""}
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>T3 Theme Studio</title>
<link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(logo).toString("base64")}">
<style>${read("designer.css")}</style>
</head><body>
<script${n}>window.__T3_CFG__ = ${json};</script>
<script${n}>${safeScript(fs.readFileSync(path.join(__dirname, "model.js"), "utf8"))}</script>
<script${n}>${safeScript(read("icons.js"))}</script>
<script${n}>${safeScript(read("designer.js"))}</script>
</body></html>`;
}

/** The desktop app's outer page: tab strip + home screen (file manager). Tabs are iframes of designerHtml. */
function shellHtml(o) {
  const logo = read("icon-small.svg").trim();
  const D = require("./data");
  const cfg = { ...(o.cfg || {}), logoSvg: logo, presets: D.PRESETS, stock: D.STOCK };
  const json = JSON.stringify(cfg).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>T3 Theme Studio</title>
<link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(logo).toString("base64")}">
<style>${read("shell.css")}</style>
</head><body>
<script>window.__T3_SHELL__ = ${json};</script>
<script>${safeScript(fs.readFileSync(path.join(__dirname, "model.js"), "utf8"))}</script>
<script>${safeScript(read("icons.js"))}</script>
<script>${safeScript(read("shell.js"))}</script>
</body></html>`;
}

module.exports = { designerHtml, shellHtml };
