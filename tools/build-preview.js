// Turns a DOM snapshot of the real T3 Code window (tools/snapshots/*.json, captured from a throwaway
// T3 instance with a fake agent and sample text only) into media/t3-preview.json, the markup the designer
// renders on top of T3 Code's own stylesheet.
//
// T3 Code is MIT-licensed (c) T3 Tools; the markup below is derived from its UI.
//
//   node tools/build-preview.js [tools/snapshots/t3-thread.json]
const fs = require("fs");
const path = require("path");

const src = path.resolve(process.argv[2] || path.join(__dirname, "snapshots", "t3-thread.json"));
const out = path.join(__dirname, "..", "media", "t3-preview.json");
const snap = JSON.parse(fs.readFileSync(src, "utf8"));

let body = snap.root;
const before = body.length;
const strip = [
  // machine name shown on the environment row
  [/DESKTOP-[A-Z0-9]+/g, "My PC"],
  // remote favicons (would hit the network from the preview)
  [/<span[^>]*>\s*<img[^>]*src="https?:\/\/[^"]*"[^>]*>\s*<\/span>/g, ""],
  [/<img[^>]*src="https?:\/\/[^"]*"[^>]*>/g, ""],
  [/\shref="https?:\/\/[^"]*"/g, ' href="#"'],
  // transient "Scroll to end" pill
  [/<button\b[^>]*data-scroll-to-end[^>]*>[\s\S]*?<\/button>/g, ""],
  // the preview is not editable
  [/\scontenteditable="(?:true|plaintext-only)"/g, ""],
  [/\sautofocus(?:="[^"]*")?/g, ""],
  [/<script\b[\s\S]*?<\/script>/gi, ""],
  [/\son[a-z]+="[^"]*"/gi, ""],
];
for (const [re, rep] of strip) body = body.replace(re, rep);

// T3 Code 0.1.17 folded `<v>:backdrop-blur-(--glass-blur) <v>:backdrop-saturate-(--glass-saturation)` into one
// `<v>:glass-backdrop` utility. Keep the old pair (older T3 stylesheets) and add the new one next to it.
body = body.replace(/class="([^"]*)"/g, (m, cls) => {
  const list = cls.split(/\s+/);
  const add = list
    .map((c) => c.match(/^(.*?)backdrop-blur-\(--glass-blur\)$/))
    .filter(Boolean)
    .map((x) => `${x[1]}glass-backdrop`)
    .filter((c) => !list.includes(c));
  return add.length ? `class="${[...list, ...add].join(" ")}"` : m;
});

for (const bad of [/DESKTOP-/, /https?:\/\/(?!www\.w3\.org)[^"\s]*"/, /kerupu/i, /[A-Z]:\\\\Users/]) {
  const m = body.match(bad);
  if (m) console.warn("⚠ 남은 항목:", m[0].slice(0, 80));
}

// <html> attributes: keep layout ones, drop the boot background (the theme decides it) and the dark class
// (the designer toggles it).
const htmlAttrs = { ...snap.htmlAttrs };
delete htmlAttrs.class;
htmlAttrs.style = String(htmlAttrs.style || "").split(";").map((s) => s.trim())
  .filter((s) => s && !/^background(-color)?\s*:/i.test(s)).join("; ");

const styles = (snap.styles || []).map((s) => s.text).filter(Boolean);

fs.writeFileSync(out, JSON.stringify({
  source: "T3 Code (MIT, (c) T3 Tools) - DOM snapshot with sample content",
  width: snap.vw, height: snap.vh, htmlAttrs, styles, body,
}));
console.log(`${path.relative(process.cwd(), out)}: body ${before} → ${body.length} chars, ${styles.length} inline styles`);
