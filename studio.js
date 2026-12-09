#!/usr/bin/env node
// T3 Theme Studio — standalone designer (no VS Code needed).
//   node studio.js [theme.t3theme.css ...] [--themes-dir DIR] [--work-dir DIR] [--state-file F] [--port N] [--cli PATH] [--browser] [--no-open]
// Opens the desktop app (Electron) when it is installed; otherwise serves the designer to your browser.
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const { startHub } = require("./lib/hub");

const raw = process.argv.slice(2);
const argv = raw.slice();
const opt = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const flag = (name) => { const i = argv.indexOf(name); if (i < 0) return false; argv.splice(i, 1); return true; };
const themesDir = opt("--themes-dir") || undefined;
const port = +(opt("--port") || 0);
const cli = opt("--cli") || undefined;
const workDir = opt("--work-dir") || undefined;
const stateFile = opt("--state-file") || undefined;
const noOpen = flag("--no-open");
const useBrowser = flag("--browser");

function electronBinary() {
  try {
    const p = require("electron"); // under plain Node this resolves to the Electron executable path
    return typeof p === "string" && fs.existsSync(p) ? p : null;
  } catch { return null; }
}

function runDesktop(bin) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = raw.filter((a) => a !== "--browser");
  const child = cp.spawn(bin, [path.join(__dirname, "app", "main.js"), ...args], { stdio: "inherit", env, windowsHide: false });
  child.on("error", () => runHere());
  child.on("exit", (code) => process.exit(code || 0));
}

async function runHere() {
  // files given on the command line open as tabs; must exist (new themes are made from the home screen)
  const files = argv.filter((a) => /\.t3theme\.css$/i.test(a)).map((a) => path.resolve(a));
  for (const f of files) if (!fs.existsSync(f)) { console.error(`파일이 없어요: ${f}`); process.exit(1); }
  const hub = await startHub({ themesDir, workDir, stateFile, port, cli, openOnStart: files, log: (l) => console.log(l) });
  console.log(`\nT3 Theme Studio`);
  console.log(`  테마 폴더:    ${hub.themesDir}`);
  console.log(`  내 테마 폴더: ${hub.workDir}`);
  console.log(`  주소:         ${hub.url}`);
  console.log("  종료: Ctrl+C\n");
  if (noOpen) return;
  const url = hub.url;
  const cmd = process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  cp.exec(cmd);
}

const bin = !noOpen && !useBrowser && electronBinary();
if (bin) runDesktop(bin);
else runHere().catch((e) => { console.error(e.message || e); process.exit(1); });
