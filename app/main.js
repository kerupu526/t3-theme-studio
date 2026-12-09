// T3 Theme Studio desktop app (Electron).
//   npx electron app/main.js [theme.t3theme.css ...] [--themes-dir DIR] [--work-dir DIR] [--state-file F] [--port N] [--cli PATH]
// The hub server (home screen + one designer per tab) runs inside this main process; the window loads it
// over 127.0.0.1. Files given on the command line open as tabs; without one the home screen shows.
const { app, BrowserWindow, dialog, session, shell } = require("electron");
const path = require("path");
const { startHub } = require("../lib/hub");

const ROOT = path.join(__dirname, "..");
const ICON = path.join(ROOT, "media", process.platform === "win32" ? "icon.ico" : "icon.png");
const SHELL = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";

app.setName("T3 Theme Studio");
if (process.platform === "win32") app.setAppUserModelId("kerupu526.t3-theme-studio");

// ---------------------------------------------------------------- args
const argv = process.argv.slice(process.defaultApp ? 2 : 1);
const opt = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const themesDir = opt("--themes-dir") || undefined;
const port = +(opt("--port") || 0);
const cli = opt("--cli") || undefined;
const workDir = opt("--work-dir") || undefined;
const stateFile = opt("--state-file") || undefined;
const themeFiles = (list) => list.filter((a) => !a.startsWith("--") && /\.t3theme\.css$/i.test(a)).map((a) => path.resolve(a));
const fileArgs = themeFiles(argv);

// one window: opening another .t3theme.css (Explorer, command line) adds a tab to the running app
// (not with custom folders: that's a separate test/dev session)
const primary = !!(themesDir || workDir) || app.requestSingleInstanceLock();
if (!primary) app.quit();
let win = null;
app.on("second-instance", (_e, args) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  for (const f of themeFiles(args.slice(1))) win.webContents.executeJavaScript(`window.__shell && window.__shell.openFile(${JSON.stringify(f)})`).catch(() => {});
});

async function main() {
  // nothing in this app needs camera, notifications, etc.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  let hub;
  try {
    hub = await startHub({
      themesDir, workDir, stateFile, port, cli, shell: SHELL, openOnStart: fileArgs, log: (l) => console.log(l),
      hooks: {
        pickOpen: async () => {
          const r = await dialog.showOpenDialog(win, { title: "테마 파일 열기", properties: ["openFile"], filters: [{ name: "T3 테마", extensions: ["css"] }] });
          return r.canceled ? null : r.filePaths[0];
        },
        reveal: async (f) => shell.showItemInFolder(f),
        trash: async (f) => shell.trashItem(f),
        openPath: async (d) => { const err = await shell.openPath(d); if (err) throw new Error(err); },
      },
    });
  } catch (e) {
    dialog.showErrorBox("T3 Theme Studio", `시작하지 못했어요.\n${e.message}`);
    return app.quit();
  }
  console.log(`\nT3 Theme Studio\n  테마 폴더: ${hub.themesDir}\n  내 테마 폴더: ${hub.workDir}\n`);

  const origin = new URL(hub.url).origin;
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 960, minHeight: 600, show: false,
    title: "T3 Theme Studio", icon: ICON, backgroundColor: "#181818",
    titleBarStyle: "hidden",
    ...(SHELL === "mac" ? { trafficLightPosition: { x: 14, y: 13 } } : { titleBarOverlay: { color: "#181818", symbolColor: "#c4c4c4", height: 40 } }),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.removeMenu();
  win.once("ready-to-show", () => win.show());
  win.webContents.on("did-finish-load", () => win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {}));

  // stay on the local designer; anything else goes to the system browser or nowhere
  win.webContents.on("will-navigate", (e, url) => { if (new URL(url).origin !== origin) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // developer shortcuts without a menu bar
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown") return;
    const mod = input.control || input.meta;
    if (mod && input.shift && input.key.toLowerCase() === "i") { win.webContents.toggleDevTools(); e.preventDefault(); }
    else if (mod && input.key.toLowerCase() === "r") { win.webContents.reloadIgnoringCache(); e.preventDefault(); }
  });

  win.on("closed", () => { hub.close(); win = null; app.quit(); });
  win.webContents.on("did-fail-load", (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3) dialog.showErrorBox("T3 Theme Studio", `디자이너 화면을 불러오지 못했어요 (${desc}).`);
  });
  // the first navigation swaps renderer processes, which can reject this promise even though the page loads fine
  win.loadURL(hub.url).catch(() => {});
}

app.on("window-all-closed", () => app.quit());
if (primary) app.whenReady().then(main).catch((e) => { console.error(e); app.quit(); });
