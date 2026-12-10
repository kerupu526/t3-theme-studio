#!/usr/bin/env node
// Builds a release, uploads the installer to the home server's release folder (served by Docker/Caddy over
// Tailscale), then attaches all files (installer + portable exe) to the GitHub Release v<version> with gh (no Actions).
//
//   npm run release                      test, build the exes, upload to the home server, then GitHub
//   npm run release -- --no-build        upload what is already in dist/ for the current version
//   npm run release -- --no-home         skip the home server (GitHub only)
//   npm run release -- --no-github       skip GitHub (home server only)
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
}

const dist = "dist";
const want = [
  [dist, `T3-Theme-Studio-Setup-${version}.exe`],
  [dist, `T3-Theme-Studio-Setup-${version}.exe.blockmap`],
  [dist, `T3-Theme-Studio-${version}-portable.exe`],
];
const missing = want.filter(([d, f]) => !fs.existsSync(path.join(root, d, f))).map(([, f]) => f);
if (!fs.existsSync(path.join(root, dist, "latest.yml"))) missing.push("latest.yml");
if (missing.length) { console.error("빌드 파일이 없어요: " + missing.join(", ")); process.exit(1); }
const latest = fs.readFileSync(path.join(root, dist, "latest.yml"), "utf8");
if (!latest.includes(`version: ${version}`)) { console.error(`dist/latest.yml이 ${version} 버전이 아니에요. 다시 빌드하세요.`); process.exit(1); }

const files = [...want.map(([d, f]) => `${d}/${f}`), `${dist}/latest.yml`];
// the home server gets the installer only (its uplink is slow); the portable exe goes to GitHub only
const homeFiles = want.filter(([, f]) => !/-portable\.exe$/.test(f)).map(([d, f]) => `${d}/${f}`);
if (!process.argv.includes("--no-home")) uploadHome();
if (!process.argv.includes("--no-github")) uploadGitHub();

function uploadHome() {
console.log(`\n${HOST}:~/${DIR} 에 ${version} 올리는 중…`);
run("ssh", [HOST, `mkdir -p ~/${DIR}`]);
run("scp", [...homeFiles, `${HOST}:${DIR}/`]);
run("scp", [`${dist}/latest.yml`, `${HOST}:${DIR}/latest.yml`]);

// keep the newest KEEP versions (by semver in the file names); latest.yml and other files stay
const prune = `cd ~/${DIR} && ls | grep -oE '[0-9]+\\.[0-9]+\\.[0-9]+' | sort -uV | head -n -${KEEP} | while read v; do rm -f -- *-"$v".exe *-"$v".exe.blockmap *-"$v"-portable.exe *-"$v".vsix; echo "지운 버전: $v"; done; true`;
run("ssh", [HOST, prune]);
console.log(`\n홈서버 완료: ${URL}`);
}

/** Attaches the files to the GitHub Release v<version>: creates it if missing, otherwise overwrites the files. */
function uploadGitHub() {
  const tag = `v${version}`;
  const quiet = (cmd, args) => { try { return execFileSync(cmd, args, { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; } };
  console.log(`\nGitHub Release ${tag} 에 올리는 중…`);
  if (quiet("gh", ["release", "view", tag, "--json", "tagName"]) !== null) {
    run("gh", ["release", "upload", tag, ...files, "--clobber"]);
    // gh create publishes only after its uploads; an interrupted run leaves a draft behind
    run("gh", ["release", "edit", tag, "--draft=false"]);
  } else {
    // tag the commit that was built, if GitHub has it; otherwise gh tags the default branch
    const head = quiet("git", ["rev-parse", "HEAD"]);
    const pushed = head && quiet("git", ["branch", "-r", "--contains", head]);
    if (!pushed) console.warn("지금 커밋이 GitHub에 없어서 기본 브랜치 최신 커밋에 태그를 붙여요. 먼저 git push 하는 게 좋아요.");
    run("gh", ["release", "create", tag, ...files, "--title", tag, "--generate-notes", ...(pushed ? ["--target", head] : [])]);
  }
  console.log(`\nGitHub 완료: ${quiet("gh", ["release", "view", tag, "--json", "url", "-q", ".url"]) || tag}`);
}
