// Node-side logic: .t3theme.css source  <->  model  ->  T3 Code theme JSON (with assets inlined).
const fs = require("fs");
const path = require("path");
const D = require("./data");
const M = require("./model");
const { ROLES, STOCK, RESERVED_IDS, LIMITS } = D;

const ROLE_SET = new Set(ROLES);
const COLOR_BLOCK = { ".t3-colors-light": "light", ".t3-colors-dark": "dark" };
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// --- tiny CSS scanner: top-level rules + comments, skipping strings ---------------------------
function scan(text, from = 0, to = text.length) {
  const comments = [], rules = [];
  let depth = 0, selStart = from, open = -1;
  for (let i = from; i < to; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      comments.push({ start: i, end: stop, body: text.slice(i + 2, end < 0 ? text.length : end) });
      if (depth === 0 && open < 0 && text.slice(selStart, i).trim() === "") selStart = stop;
      i = stop - 1;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < to && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      i = j;
      continue;
    }
    if (c === "{") { if (depth === 0) open = i; depth++; }
    else if (c === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && open >= 0) {
        rules.push({ selStart, selector: text.slice(selStart, open).trim(), open, close: i });
        open = -1; selStart = i + 1;
      }
    } else if (c === ";" && depth === 0) selStart = i + 1;
  }
  return { comments, rules, unclosed: depth > 0 };
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?(\*\/|$)/g, " ");
const blank = (s) => s.replace(/\/\*[\s\S]*?(\*\/|$)/g, (m) => " ".repeat(m.length));

function isLiteralColor(v) {
  const s = v.trim();
  if (!s || /var\(|calc\(|!important/i.test(s)) return false;
  return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) ||
    /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)$/i.test(s) || /^[a-z]+$/i.test(s);
}

// url(...) occurrences: returns [{start,end,value,quoted}] on comment-blanked text
const URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;
function findUrls(clean) {
  const out = [];
  let m;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(clean))) out.push({ start: m.index, end: m.index + m[0].length, value: (m[1] ?? m[2] ?? m[3] ?? "").trim() });
  return out;
}
const isLocalPath = (u) => u !== "" && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(u);
const isAllowedUrl = (u) => /^(?:data:|#)/i.test(u);

const BLOCKED = [
  [/@import\b/gi, "@import는 허용되지 않아요 (파일을 불러올 수 없음). 에셋은 assets/ 폴더 + url(\"./assets/파일\")로"],
  [/image-set\(/gi, "image-set()은 허용되지 않아요"],
  [/\bsrc\(/gi, "src()는 허용되지 않아요 (url()을 쓰세요)"],
];

function parseDecls(body) {
  return M.splitTop(body, ";").map((d) => {
    const i = d.indexOf(":");
    if (i < 0) return null;
    return [d.slice(0, i).trim(), d.slice(i + 1).trim().replace(/\s*!important\s*$/i, "")];
  }).filter((x) => x && x[0]);
}

function parseDesigner(text, from, to, diag) {
  const fonts = [], rules = [];
  const { rules: found } = scan(text, from, to);
  for (const r of found) {
    const body = blank(text.slice(r.open + 1, r.close));
    if (/^@font-face$/i.test(r.selector)) {
      const decl = Object.fromEntries(parseDecls(body).map(([k, v]) => [k.toLowerCase(), v]));
      const fam = (decl["font-family"] || "").replace(/^["']|["']$/g, "");
      const src = (findUrls(decl.src || "")[0] || {}).value;
      if (fam && src) fonts.push({ family: fam, src });
      continue;
    }
    if (r.selector.startsWith("@")) { diag(r.selStart, r.open, "warning", "디자이너 영역의 @규칙은 GUI가 다시 쓸 때 사라져요. 아래 '직접 작성 CSS'로 옮기세요"); continue; }
    const parts = M.splitTop(r.selector, ",").map((s) => s.trim());
    let mode = "all";
    if (parts.every((p) => p.startsWith(".dark "))) mode = "dark";
    else if (parts.every((p) => p.startsWith(":root:not(.dark) "))) mode = "light";
    const sel = mode === "all" ? parts.join(", ") : parts.map((p) => p.replace(/^\.dark |^:root:not\(\.dark\) /, "")).join(", ");
    const props = parseDecls(body);
    const existing = rules.find((x) => x.sel === sel && x.mode === mode);
    if (existing) existing.props.push(...props); else rules.push({ sel, mode, props });
  }
  return { fonts, rules };
}

/**
 * Parse a .t3theme.css document.
 * -> { meta, colors, fonts, rules, raw, css, localUrls, diagnostics }
 *    css = what T3 gets (before asset inlining); raw = user's own CSS outside managed regions
 */
function parse(text) {
  const diagnostics = [];
  const diag = (start, end, severity, message) => diagnostics.push({ start, end, severity, message });
  const { comments, rules, unclosed } = scan(text);
  if (unclosed) diag(Math.max(0, text.length - 1), text.length, "error", "닫히지 않은 { 가 있어요");

  // meta
  const meta = { id: "", name: "", appearance: "dark" };
  let metaRange = null;
  for (const cm of comments) {
    if (!/@(id|name|appearance)\b/.test(cm.body)) continue;
    const re = /@(id|name|appearance)[ \t]+([^\r\n*]+)/g;
    let m;
    while ((m = re.exec(cm.body))) meta[m[1]] = m[2].trim();
    metaRange = [cm.start, cm.end];
    break;
  }
  const at = metaRange || [0, Math.min(1, text.length)];
  if (!meta.id) diag(at[0], at[1], "error", "@id가 없어요. 헤더 주석에 `@id my-theme` 를 넣으세요");
  else if (!ID_RE.test(meta.id) || meta.id.length > 64) diag(at[0], at[1], "error", `@id "${meta.id}"는 소문자/숫자/하이픈만 쓸 수 있어요`);
  else if (RESERVED_IDS.has(meta.id)) diag(at[0], at[1], "error", `@id "${meta.id}"는 내장 테마 이름이라 쓸 수 없어요`);
  if (!meta.name) meta.name = meta.id;
  if (meta.appearance !== "light" && meta.appearance !== "dark") { diag(at[0], at[1], "error", "@appearance 는 light 또는 dark 여야 해요"); meta.appearance = "dark"; }

  // designer region (between marker comments)
  const startC = comments.find((c) => c.body.includes(M.DESIGNER_START));
  const endC = startC && comments.find((c) => c.start > startC.start && c.body.includes(M.DESIGNER_END));
  let designerRange = null, designer = { fonts: [], rules: [] };
  if (startC && endC) {
    designerRange = [startC.start, endC.end];
    designer = parseDesigner(text, startC.end, endC.start, diag);
  } else if (startC) diag(startC.start, startC.end, "warning", "@designer-end 주석이 없어요");

  // color blocks (outside designer region)
  const colors = { light: {}, dark: {} };
  const managed = [];
  if (metaRange) managed.push(metaRange);
  if (designerRange) managed.push(designerRange);
  for (const r of rules) {
    const mode = COLOR_BLOCK[r.selector];
    if (!mode || (designerRange && r.open > designerRange[0] && r.open < designerRange[1])) continue;
    // swallow the comment right before the block (its title)
    const prev = comments.filter((c) => c.end <= r.selStart && text.slice(c.end, r.selStart).trim() === "").pop();
    const prevOk = prev && !(metaRange && prev.start === metaRange[0]) && !/@designer-(start|end)/.test(prev.body);
    managed.push([prevOk ? prev.start : r.selStart, r.close + 1]);
    const clean = blank(text.slice(r.open + 1, r.close));
    const declRe = /(--([A-Za-z][A-Za-z0-9]*))\s*:\s*([^;]*?)\s*(?:;|$)/g;
    let m;
    while ((m = declRe.exec(clean))) {
      const role = m[2], value = m[3], p = r.open + 1 + m.index;
      if (!ROLE_SET.has(role)) { diag(p, p + m[1].length, "warning", `알 수 없는 색 역할 "${role}" — 무시돼요`); continue; }
      if (!isLiteralColor(value)) { diag(p, p + m[0].length, "error", `"${value}"는 리터럴 색이 아니에요 (#hex, rgb(), oklch() 등만 가능, var() 불가)`); continue; }
      colors[mode][role] = value;
    }
  }
  managed.sort((a, b) => a[0] - b[0]);

  // raw = everything unmanaged, verbatim; css = unmanaged + designer region, comments stripped
  let raw = "", css = "", pos = 0;
  for (const [s, e] of managed) {
    if (e <= pos) continue;
    if (s < pos) { if (designerRange && s === designerRange[0]) css += text.slice(pos, e); pos = e; continue; }
    raw += text.slice(pos, s);
    css += text.slice(pos, s);
    if (designerRange && s === designerRange[0]) css += text.slice(s, e);
    pos = e;
  }
  raw += text.slice(pos);
  css += text.slice(pos);
  raw = raw.replace(/^\s+/, "").replace(/\s+$/, "");
  raw = raw ? raw + "\n" : "";
  css = stripComments(css).replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();

  // lint urls + blocked functions on the original text (positions map back)
  const inMeta = (i) => managed.some(([a, b]) => i >= a && i < b && !(designerRange && a === designerRange[0]));
  const clean = blank(text);
  for (const [re, msg] of BLOCKED) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(clean))) if (!inMeta(m.index)) diag(m.index, m.index + m[0].length, "error", msg);
  }
  const localUrls = [];
  for (const u of findUrls(clean)) {
    if (inMeta(u.start)) continue;
    if (isAllowedUrl(u.value)) continue;
    if (isLocalPath(u.value)) { localUrls.push(u); continue; }
    diag(u.start, u.end, "error", "외부 url()은 앱이 지워요 (background 전체가 무효가 됨). 파일은 assets/ 폴더에 넣고 url(\"./assets/파일명\")으로 쓰세요");
  }

  if (!Object.keys(colors[meta.appearance]).length && !css) diag(at[0], at[1], "error", `.t3-colors-${meta.appearance} 블록에 색이 하나도 없어요`);
  return { meta, colors, fonts: designer.fonts, rules: designer.rules, raw, css, localUrls, diagnostics };
}

// ---- assets -------------------------------------------------------------------------------
const MIME = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  svg: "image/svg+xml", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf",
};
const assetKind = (name) => {
  const e = path.extname(name).slice(1).toLowerCase();
  return ["woff2", "woff", "ttf", "otf"].includes(e) ? "font" : MIME[e] ? "image" : "other";
};

function dataUri(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  const mime = MIME[ext];
  if (!mime) throw new Error(`지원하지 않는 형식이에요 (.${ext})`);
  const buf = fs.readFileSync(file);
  if (ext === "svg") {
    const svg = buf.toString("utf8").replace(/<\?xml[^>]*>\s*/i, "").replace(/\s+/g, " ").trim().replace(/"/g, "'");
    return "data:image/svg+xml," + svg.replace(/[%#<>{}\\^`|]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
  }
  return `data:${mime};base64,${buf.toString("base64")}`;
}

function resolveAsset(baseDir, rel) {
  const clean = rel.split(/[?#]/)[0];
  const abs = path.resolve(baseDir, decodeURIComponent(clean));
  const root = path.resolve(baseDir) + path.sep;
  return abs.startsWith(root) ? abs : null;
}

/** Build the JSON for <themesDir>/<id>.json. Inlines local url()s relative to baseDir. */
function build(parsed, baseDir) {
  const diagnostics = [];
  const { meta, colors } = parsed;
  let css = parsed.css;
  const assets = [];
  if (baseDir) {
    const cache = new Map();
    css = css.replace(URL_RE, (all, a, b, c) => {
      const v = (a ?? b ?? c ?? "").trim();
      if (!isLocalPath(v)) return all;
      if (!cache.has(v)) {
        const abs = resolveAsset(baseDir, v);
        let uri = null, err = null;
        try {
          if (!abs) throw new Error("테마 폴더 밖의 파일은 쓸 수 없어요");
          if (!fs.existsSync(abs)) throw new Error("파일이 없어요");
          uri = dataUri(abs);
          assets.push({ path: v, bytes: fs.statSync(abs).size, chars: uri.length });
        } catch (e) { err = e.message; }
        cache.set(v, { uri, err });
      }
      const r = cache.get(v);
      return r.uri ? `url("${r.uri}")` : all;
    });
    for (const [v, r] of cache) {
      if (!r.err) continue;
      for (const u of parsed.localUrls.filter((x) => x.value === v)) diagnostics.push({ start: u.start, end: u.end, severity: "error", message: `${v}: ${r.err}` });
    }
  }
  if (css.length > LIMITS.cssChars) {
    const a = assets.reduce((s, x) => s + x.chars, 0);
    diagnostics.push({ start: 0, end: 1, severity: "error", message: `CSS가 ${css.length.toLocaleString()}자예요 (에셋 ${a.toLocaleString()}자 포함). 최대 ${LIMITS.cssChars.toLocaleString()}자` });
  }
  const other = meta.appearance === "dark" ? "light" : "dark";
  // Every role is written out. T3 Code fills a missing role from its own fallback palette (T3 Chat's, not
  // the stock one the designer shows) and never clears a role left over from the previous theme, so a
  // partial palette would look different in the app than in the preview.
  const full = (mode) => ({ ...STOCK[mode], ...colors[mode] });
  const theme = { version: 1, name: meta.name, appearance: meta.appearance, colors: full(meta.appearance) };
  if (Object.keys(colors[other]).length) theme.variants = { [other]: full(other) };
  if (css) theme.css = css;
  const assetChars = assets.reduce((s, x) => s + x.chars, 0);
  return { theme, diagnostics, stats: { cssChars: css.length, limit: LIMITS.cssChars, assetChars, assets } };
}

const hasErrors = (list) => list.some((d) => d.severity === "error");
const toModel = (p) => ({ meta: { ...p.meta }, colors: { light: { ...p.colors.light }, dark: { ...p.colors.dark } }, fonts: p.fonts, rules: p.rules, raw: p.raw });
const serialize = (model) => M.serialize(model, D);

const SAMPLE_RAW = `/* ── 직접 작성 CSS ──  앱 스타일 뒤에 적용돼요. 안 먹히면 !important.
   한쪽 모드만: .dark ...  /  :root:not(.dark) ...
   에셋: 이 파일 옆 assets/ 폴더에 넣고 url("./assets/파일명") — 자동으로 내장돼요.
   Ctrl+Space 로 안정 셀렉터 / 앱 변수 자동완성. */

svg.lucide {
  stroke-width: 1.75;
}
`;

function template({ id, name, appearance = "dark", full = true, bothModes = true }) {
  const essentials = new Set(["canvas", "accent", "text", "border", "sidebar", "messageSurface", "messageAction", "codeBackground"]);
  const pick = (mode) => Object.fromEntries(Object.entries(STOCK[mode]).filter(([r]) => full || essentials.has(r)));
  const other = appearance === "dark" ? "light" : "dark";
  return serialize({
    meta: { id, name, appearance },
    colors: { [appearance]: pick(appearance), [other]: bothModes ? pick(other) : {} },
    fonts: [],
    rules: [
      { sel: "[data-user-message-bubble]", mode: "all", props: [["border-radius", "14px"]] },
      { sel: ".chat-markdown-codeblock", mode: "all", props: [["border-radius", "10px"]] },
    ],
    raw: SAMPLE_RAW,
  });
}

function fromJson(json, fallbackId) {
  const t = typeof json === "string" ? JSON.parse(json) : json;
  const appearance = t.appearance === "light" ? "light" : "dark";
  const other = appearance === "dark" ? "light" : "dark";
  const id = (t.id || fallbackId || "my-theme").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "my-theme";
  return serialize({
    meta: { id, name: t.name || t.label || id, appearance },
    colors: { [appearance]: { ...(t.colors || {}) }, [other]: { ...((t.variants || {})[other] || {}) } },
    fonts: [], rules: [],
    raw: t.css ? `/* ── 직접 작성 CSS (가져온 테마) ── */\n${t.css}\n` : SAMPLE_RAW,
  });
}

module.exports = { parse, build, hasErrors, toModel, serialize, template, fromJson, isLiteralColor, ID_RE, assetKind, dataUri, MIME };
