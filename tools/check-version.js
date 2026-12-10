// package.json and src-tauri/Cargo.toml must carry the same version (tauri.conf.json reads package.json).
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const pkg = require(path.join(root, "package.json")).version;
const m = fs.readFileSync(path.join(root, "src-tauri", "Cargo.toml"), "utf8").match(/^version\s*=\s*"([^"]+)"/m);
if (!m || m[1] !== pkg) {
  console.error(`버전이 달라요: package.json ${pkg}, src-tauri/Cargo.toml ${m ? m[1] : "?"}`);
  process.exit(1);
}
