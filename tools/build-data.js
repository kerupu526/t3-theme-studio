// lib/data.js + lib/palettes.js → src-tauri/data.json (read by the Rust app and handed to the UI).
//   node tools/build-data.js          write it
//   node tools/build-data.js --check  exit 1 when it is out of date (npm test)
const fs = require("fs");
const path = require("path");
const D = require("../lib/data");

const OUT = path.join(__dirname, "..", "src-tauri", "data.json");
const data = {
  ROLES: D.ROLES, STOCK: D.STOCK, GROUPS: D.GROUPS, ROLE_LABEL: D.ROLE_LABEL, APP_VARS: D.APP_VARS,
  SELECTORS: D.SELECTORS, RESERVED_IDS: [...D.RESERVED_IDS], LIMITS: D.LIMITS, PRESETS: D.PRESETS,
};
const text = JSON.stringify(data, null, 1) + "\n";
if (process.argv.includes("--check")) {
  let cur = "";
  try { cur = fs.readFileSync(OUT, "utf8"); } catch {}
  // CI checks out with core.autocrlf, so the file may have CRLF line ends
  if (cur.replace(/\r\n/g, "\n") !== text) { console.error("src-tauri/data.json is out of date: run node tools/build-data.js"); process.exit(1); }
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, text);
  console.log("wrote", OUT);
}
