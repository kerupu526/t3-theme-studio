#!/usr/bin/env node
// Starts a release: runs the tests, pushes main and the tag v<version>. Nothing big leaves this PC.
//   1. GitHub Actions (.github/workflows/release.yml) builds the exes and publishes the GitHub Release.
//   2. Optionally, a mirror pulls the installer from that release (tools/homesrv-pull.sh, cron).
//      Set T3TS_MIRROR_URL to print its address at the end.
//
//   npm run release              test, push main, push the tag, then follow the Actions run
//   npm run release -- --no-test   skip the local tests (Actions runs them anyway)
//   npm run release -- --no-watch  don't wait for the Actions run
//
// Bump "version" in package.json and src-tauri/Cargo.toml (same value), add a "## <version>" section to
// CHANGELOG.md (it becomes the Release notes) and commit before running this.
const { execFileSync } = require("child_process");
const path = require("path");

const root = path.join(__dirname, "..");
const { version } = require(path.join(root, "package.json"));
const tag = `v${version}`;
const has = (f) => process.argv.includes(f);
const run = (cmd, args, shell = false) => execFileSync(cmd, args, { cwd: root, stdio: "inherit", shell });
const out = (cmd, args) => { try { return execFileSync(cmd, args, { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; } };
const fail = (msg) => { console.error(msg); process.exit(1); };

if (out("git", ["status", "--porcelain"])) fail("커밋하지 않은 변경이 있어요. 먼저 커밋하세요.");
if (out("git", ["branch", "--show-current"]) !== "main") fail("main 브랜치에서 배포하세요.");
if (out("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`])) fail(`${tag} 태그가 이미 있어요. package.json의 version을 올리세요.`);
if (out("git", ["ls-remote", "--tags", "origin", tag])) fail(`GitHub에 ${tag} 태그가 이미 있어요. package.json의 version을 올리세요.`);

run(process.execPath, ["tools/check-version.js"]); // package.json = src-tauri/Cargo.toml
if (out(process.execPath, ["tools/changelog.js", version]) === null) fail(`CHANGELOG.md에 ${version} 항목을 쓰고 커밋하세요.`);
if (!has("--no-test")) run("npm", ["test"], process.platform === "win32");

run("git", ["push", "origin", "main"]);
run("git", ["tag", "-a", tag, "-m", tag]);
run("git", ["push", "origin", tag]);
console.log(`\n${tag} 태그를 올렸어요. GitHub Actions가 빌드하고 Release에 올려요.`);

if (has("--no-watch")) process.exit(0);
// the run shows up a few seconds after the push
let id = null;
for (let i = 0; i < 15 && !id; i++) {
  id = out("gh", ["run", "list", "--workflow", "release.yml", "--branch", tag, "--limit", "1", "--json", "databaseId", "-q", ".[0].databaseId"]);
  if (!id) execFileSync(process.execPath, ["-e", "setTimeout(() => {}, 2000)"]);
}
if (!id) fail("Actions 실행을 찾지 못했어요. GitHub의 Actions 탭에서 확인하세요.");
run("gh", ["run", "watch", id, "--exit-status", "--interval", "15"]);
console.log(`\nGitHub 완료: ${out("gh", ["release", "view", tag, "--json", "url", "-q", ".url"]) || tag}`);
if (process.env.T3TS_MIRROR_URL) console.log(`미러는 5분 안에 받아 가요: ${process.env.T3TS_MIRROR_URL}`);
