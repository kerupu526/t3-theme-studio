#!/usr/bin/env node
// Prints the CHANGELOG.md section for one version (default: package.json's), without its heading.
// Exits 1 when the section is missing or empty.
//   node tools/changelog.js [version]
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const version = (process.argv[2] || require(path.join(root, "package.json")).version).replace(/^v/, "");
const lines = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8").replace(/\r\n?/g, "\n").split("\n");
const esc = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const start = lines.findIndex((l) => new RegExp(`^##\\s+v?${esc}(\\s|$)`).test(l));
if (start < 0) {
  console.error(`CHANGELOG.md에 ${version} 항목이 없어요.`);
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
if (end < 0) end = lines.length;
const body = lines.slice(start + 1, end).join("\n").trim();
if (!body) {
  console.error(`CHANGELOG.md의 ${version} 항목이 비어 있어요.`);
  process.exit(1);
}
process.stdout.write(body + "\n");
