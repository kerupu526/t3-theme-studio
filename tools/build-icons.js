// Renders media/icon.svg (and icon-small.svg for tiny sizes) to media/icon.png + media/icon.ico.
//   npx electron tools/build-icons.js
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");

const MEDIA = path.join(__dirname, "..", "media");
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const SMALL_MAX = 32; // simplified artwork at and below this size

async function render(win, svgFile) {
  const svg = fs.readFileSync(path.join(MEDIA, svgFile), "utf8");
  const html = `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden">
    <img width="1024" height="1024" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></body></html>`;
  await win.loadURL("data:text/html;base64," + Buffer.from(html).toString("base64"));
  await new Promise((r) => setTimeout(r, 300));
  return win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
}

/** ICO with PNG-compressed entries (supported since Windows Vista). */
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(({ size, buf }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e);
    head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(buf.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += buf.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p.buf)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1024, height: 1024, transparent: true, frame: false, useContentSize: true,
    webPreferences: { offscreen: true, javascript: false } });
  const full = await render(win, "icon.svg");
  const small = await render(win, "icon-small.svg");
  const at = (img, n) => img.resize({ width: n, height: n, quality: "best" }).toPNG();
  const pngs = SIZES.map((n) => ({ size: n, buf: at(n <= SMALL_MAX ? small : full, n) }));
  fs.writeFileSync(path.join(MEDIA, "icon.png"), at(full, 256));
  fs.writeFileSync(path.join(MEDIA, "icon.ico"), ico(pngs));
  console.log(`icon.png 256px, icon.ico ${SIZES.join("/")} (captured ${full.getSize().width}px)`);
  app.quit();
});
