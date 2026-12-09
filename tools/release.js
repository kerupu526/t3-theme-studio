#!/usr/bin/env node
// Builds a release and uploads it to the home server's release folder (served by Docker/Caddy over Tailscale).
//
//   npm run release            test, build exe + vsix, upload, keep the newest KEEP versions on the server
//   npm run release -- --no-build   upload what is already in dist/ for the current version
//
// Server: ssh alias "homesrv", folder ~/t3-theme-studio/releases, URL http://mirror.example:3300/
// latest.yml goes up last, so a reader never sees a version whose files aren't there yet.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const HOST = process.env.RELEASE_HOST || "homesrv";
const DIR = process.env.RELEASE_DIR || "t3-theme-studio/releases"; // relative to the server user's home
const URL = "http://mirror.example:3300/";
const KEEP = 3;

const root = path.join(__dirname, "..");
const { version } = require(path.join(root, "package.json"));
// npm needs a shell on Windows; ssh/scp must not get one (cmd.exe would eat the remote command's | and quotes)
const run = (cmd, args, shell = false) => execFileSync(cmd, args, { cwd: root, stdio: "inherit", shell });
const npm = (...args) => run("npm", args, process.platform === "win32");

if (!process.argv.includes("--no-build")) {
  npm("test");
  npm("run", "dist");
  npm("run", "vsix");
}

const dist = "dist";
const want = [
  [dist, `T3-Theme-Studio-Setup-${version}.exe`],
  [dist, `T3-Theme-Studio-Setup-${version}.exe.blockmap`],
  [dist, `T3-Theme-Studio-${version}-portable.exe`],
  [".", `t3-theme-studio-${version}.vsix`],
];
const missing = want.filter(([d, f]) => !fs.existsSync(path.join(root, d, f))).map(([, f]) => f);
if (!fs.existsSync(path.join(root, dist, "latest.yml"))) missing.push("latest.yml");
if (missing.length) { console.error("빌드 파일이 없어요: " + missing.join(", ")); process.exit(1); }
const latest = fs.readFileSync(path.join(root, dist, "latest.yml"), "utf8");
if (!latest.includes(`version: ${version}`)) { console.error(`dist/latest.yml이 ${version} 버전이 아니에요. 다시 빌드하세요.`); process.exit(1); }

console.log(`\n${HOST}:~/${DIR} 에 ${version} 올리는 중…`);
run("ssh", [HOST, `mkdir -p ~/${DIR}`]);
run("scp", [...want.map(([d, f]) => `${d}/${f}`), `${HOST}:${DIR}/`]);
run("scp", [`${dist}/latest.yml`, `${HOST}:${DIR}/latest.yml`]);

// keep the newest KEEP versions (by semver in the file names); latest.yml and other files stay
const prune = `cd ~/${DIR} && ls | grep -oE '[0-9]+\\.[0-9]+\\.[0-9]+' | sort -uV | head -n -${KEEP} | while read v; do rm -f -- *-"$v".exe *-"$v".exe.blockmap *-"$v"-portable.exe *-"$v".vsix; echo "지운 버전: $v"; done; true`;
run("ssh", [HOST, prune]);
console.log(`\n완료: ${URL}`);
