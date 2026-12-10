// After `tauri build`: copies the installer and the standalone exe into dist/ under the release names
// (T3-Theme-Studio-Setup-<v>.exe, T3-Theme-Studio-<v>-portable.exe) and writes dist/latest.json.
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const { version } = require(path.join(root, "package.json"));
const rel = path.join(root, "src-tauri", "target", "release");
const dist = path.join(root, "dist");
fs.mkdirSync(dist, { recursive: true });

const out = [];
const copy = (from, name) => { fs.copyFileSync(from, path.join(dist, name)); out.push(name); };
copy(path.join(rel, "T3 Theme Studio.exe"), `T3-Theme-Studio-${version}-portable.exe`);
const nsis = path.join(rel, "bundle", "nsis");
const setup = fs.existsSync(nsis) && fs.readdirSync(nsis).find((f) => f.includes(`_${version}_`) && f.endsWith("-setup.exe"));
if (setup) {
  const name = `T3-Theme-Studio-Setup-${version}.exe`;
  copy(path.join(nsis, setup), name);
  // update manifest (Tauri updater format; `signature` comes once the updater is set up).
  // Points at the GitHub Release unless T3TS_MIRROR_URL names a mirror that serves the same files.
  const base = (process.env.T3TS_MIRROR_URL || `https://github.com/kerupu526/t3-theme-studio/releases/download/v${version}`).replace(/\/+$/, "");
  const latest = {
    version, notes: "", pub_date: new Date().toISOString(),
    platforms: { "windows-x86_64": { url: `${base}/${name}`, signature: "" } },
  };
  fs.writeFileSync(path.join(dist, "latest.json"), JSON.stringify(latest, null, 2) + "\n");
  out.push("latest.json");
}
for (const f of out) console.log(`${f}  ${(fs.statSync(path.join(dist, f)).size / 1048576).toFixed(2)} MB`);
