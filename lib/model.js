// Isomorphic (node + browser): serialize the editable theme model into .t3theme.css text.
// Model = { meta:{id,name,appearance}, colors:{light:{},dark:{}}, fonts:[{family,src}], rules:[{sel,mode,props:[[p,v]]}], raw }
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.T3Model = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const DESIGNER_START = "@designer-start";
  const DESIGNER_END = "@designer-end";

  function metaHeader(meta) {
    return `/*\n * T3 Code 테마 — 저장하지 않아도 편집 즉시 T3 Code에 반영돼요.\n * @id ${meta.id}\n * @name ${meta.name || meta.id}\n * @appearance ${meta.appearance === "light" ? "light" : "dark"}\n */\n`;
  }

  function colorBlock(mode, palette, data) {
    const keys = Object.keys(palette || {});
    if (!keys.length) return "";
    let out = `\n/* ── ${mode === "dark" ? "다크" : "라이트"} 모드 색 ── */\n.t3-colors-${mode} {\n`;
    const seen = new Set();
    for (const g of data.GROUPS) {
      const rows = g.roles.filter(([r]) => palette[r]);
      if (!rows.length) continue;
      out += `  /* ${g.title} */\n`;
      for (const [r] of rows) {
        seen.add(r);
        out += `  --${r}: ${palette[r]};${" ".repeat(Math.max(1, 30 - r.length))}/* ${data.ROLE_LABEL[r] || r} */\n`;
      }
    }
    for (const r of keys) if (!seen.has(r)) out += `  --${r}: ${palette[r]};\n`;
    return out + "}\n";
  }

  function prefixSelector(sel, mode) {
    if (mode !== "dark" && mode !== "light") return sel;
    const pre = mode === "dark" ? ".dark " : ":root:not(.dark) ";
    return splitTop(sel, ",").map((s) => pre + s.trim()).join(",\n");
  }

  function quoteFamily(f) {
    return /^[\w-]+$/.test(f) ? `"${f}"` : JSON.stringify(f);
  }

  // Designer CSS. `important` adds !important to every declaration (the app's own rules are specific).
  function designerCss(model, opts) {
    const o = Object.assign({ important: model.important ?? true }, opts || {});
    let out = "";
    for (const f of model.fonts || []) {
      if (!f.family || !f.src) continue;
      out += `@font-face {\n  font-family: ${quoteFamily(f.family)};\n  src: url("${f.src}");\n  font-display: swap;\n}\n`;
    }
    if (typeof model.important === "boolean") out += "/* @important " + model.important + " */\n";
    if (model.syntax) {
      const json = JSON.stringify(model.syntax).replaceAll("/", "\\u002f").replaceAll("@", "\\u0040");
      out += '/* @syntax ' + json + ' */\n';
    }
    for (const r of model.rules || []) {
      const props = (r.props || []).filter(([p, v]) => p && v !== undefined && String(v).trim() !== "");
      if ((!props.length && !r.target) || !r.sel) continue;
      if (r.target || r.priority?.some(x => x != null)) {
        const meta = JSON.stringify([r.sel, r.priority || []]).replaceAll("/", "\\u002f").replaceAll("@", "\\u0040");
        out += "/* @rule " + meta + " */\n";
      }
      out += `${prefixSelector(r.target || r.sel, r.mode)} {\n`;
      for (const [i, [p, v]] of props.entries()) {
        const val = String(v).trim().replace(/\s*!important\s*$/i, "");
        const imp = (r.priority?.[i] ?? (o.important && !p.startsWith("--"))) ? " !important" : "";
        out += `  ${p}: ${val}${imp};\n`;
      }
      out += "}\n";
    }
    return out;
  }

  function designerBlock(model) {
    return `\n/* ${DESIGNER_START} — GUI 디자이너가 관리하는 영역 (직접 고쳐도 되지만 단순 규칙만 유지돼요) */\n${designerCss(model)}/* ${DESIGNER_END} */\n`;
  }

  /** Canonical file text: meta, color blocks, designer block, then the user's own CSS verbatim. */
  function serialize(model, data) {
    const ap = model.meta.appearance === "light" ? "light" : "dark";
    const other = ap === "dark" ? "light" : "dark";
    let out = metaHeader(model.meta);
    out += colorBlock(ap, model.colors[ap], data);
    out += colorBlock(other, model.colors[other], data);
    out += designerBlock(model);
    const raw = (model.raw || "").replace(/^\s+/, "");
    if (raw) out += "\n" + raw.replace(/\s*$/, "\n");
    return out;
  }

  // split on a separator at top level (outside quotes/parens/brackets)
  function splitTop(s, sep) {
    const out = [];
    let depth = 0, q = null, cur = "";
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === "\\") { cur += s[++i] || ""; } else if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
      if (c === sep && depth === 0) { out.push(cur); cur = ""; continue; }
      cur += c;
    }
    if (cur.trim() !== "") out.push(cur);
    return out;
  }

  /** CSS variables for a palette (role vars + the app's own variable names). */
  // role -> the variable T3 Code itself sets on <html> when a theme is active (kebab-case, one exception)
  function appThemeVar(role) {
    if (role === "terminalSelection") return "--app-theme-terminal-selection-background";
    return "--app-theme-" + role.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  }

  // `real`: the preview runs on T3 Code's own stylesheet, which derives every app variable from
  // --app-theme-* itself; only the mock needs the --t3r-* / app-variable shims.
  function varsCss(palette, data, bgUrl, real) {
    let v = ":root{";
    for (const [k, val] of Object.entries(palette)) v += real ? `${appThemeVar(k)}:${val};` : `--t3r-${k}:${val};`;
    if (!real) for (const [k, role] of Object.entries(data.APP_VARS)) v += `--${k}:var(--t3r-${role});`;
    if (bgUrl) v += `--theme-background-image:url("${bgUrl}");`;
    return v + "}";
  }

  // ---------------------------------------------------------------- palette from a few base colors
  function hexRgb(h) {
    const m = String(h || "").trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i);
    if (!m) return null;
    let s = m[1];
    if (s.length === 3) s = s.replace(/./g, (c) => c + c);
    return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
  }
  const rgbHex = (c) => "#" + c.map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, "0")).join("");
  const mixRgb = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
  function luminance(c) {
    const l = c.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
  }
  const contrastOn = (c) => (luminance(c) > 0.42 ? "#111111" : "#ffffff");

  /** The colors derivePalette() treats as inputs; everything else is computed from them. */
  const BASE_ROLES = ["canvas", "accent", "text"];

  /**
   * Full 61-role palette from background, accent and (optional) text color, all `#hex`.
   * `stock` supplies status colors (error/warning/search) that shouldn't follow the theme hue.
   */
  function derivePalette(base, stock) {
    const bg = hexRgb(base.canvas), ac = hexRgb(base.accent);
    if (!bg || !ac) return null;
    const dark = luminance(bg) < 0.18;
    const fg = hexRgb(base.text) || (dark ? [236, 236, 240] : [39, 39, 42]);
    const m = (t, to = fg, from = bg) => rgbHex(mixRgb(from, to, t));
    const black = [0, 0, 0], white = [255, 255, 255];
    const side = dark ? mixRgb(bg, black, 0.28) : mixRgb(bg, fg, 0.025);
    const sm = (t) => rgbHex(mixRgb(side, fg, t));
    const raised = dark ? m(0.05) : m(0.6, white);
    const muted = rgbHex(mixRgb(fg, bg, 0.45));
    const fgHex = rgbHex(fg), bgHex = rgbHex(bg), acHex = rgbHex(ac);
    const s = stock || {};
    const err = hexRgb(s.error) || [251, 44, 54], warn = hexRgb(s.warning) || [254, 154, 0];
    return {
      canvas: bgHex, chrome: bgHex, toolbar: bgHex, toolbarForeground: fgHex, toolbarBorder: m(0.09),
      toolbarControl: dark ? m(0.04) : m(0.7, white), toolbarControlForeground: fgHex, toolbarControlHover: m(0.08),
      surface: dark ? m(0.04) : m(0.7, white), surfaceRaised: raised, surfaceOverlay: dark ? m(0.06) : m(0.8, white),
      text: fgHex, textMuted: muted, border: m(0.09), input: m(0.13),
      focus: acHex, accent: acHex, accentForeground: contrastOn(ac),
      secondary: dark ? m(0.04) : m(0.02), secondaryForeground: fgHex, muted: dark ? m(0.04) : m(0.02), mutedForeground: muted,
      placeholder: muted, secondaryLabel: muted, iconMuted: muted,
      accentSurface: m(dark ? 0.16 : 0.1, ac), accentSurfaceForeground: fgHex,
      messageSurface: m(dark ? 0.08 : 0.05), messageForeground: fgHex,
      messageAction: acHex, messageActionForeground: contrastOn(ac), messageActionHover: rgbHex(mixRgb(ac, dark ? white : black, 0.12)),
      codeBackground: dark ? m(0.03) : m(0.7, white), codeForeground: fgHex,
      error: rgbHex(err), errorForeground: s.errorForeground || rgbHex(err), errorSurface: m(dark ? 0.16 : 0.08, err),
      warning: rgbHex(warn), warningForeground: s.warningForeground || rgbHex(warn), warningSurface: m(dark ? 0.16 : 0.08, warn),
      update: acHex, updateForeground: acHex, updateSurface: m(dark ? 0.16 : 0.1, ac),
      searchMatchBackground: s.searchMatchBackground || "#ffde8b", searchMatchForeground: s.searchMatchForeground || "#21180a",
      searchMatchActiveBackground: s.searchMatchActiveBackground || "#eea52b", searchMatchActiveForeground: s.searchMatchActiveForeground || "#21180a",
      sidebar: rgbHex(side), sidebarForeground: fgHex, sidebarMutedForeground: muted, sidebarControlSurface: sm(0.06),
      sidebarRowHover: sm(0.05), sidebarRowActive: sm(0.08), sidebarRowSelected: sm(0.09), sidebarBorder: m(0.08),
      terminalBackground: bgHex, terminalForeground: fgHex, terminalCursor: acHex, terminalSelection: m(0.3, ac),
      terminalScrollbar: m(0.18), terminalScrollbarHover: m(0.28),
    };
  }

  /**
   * Re-derive after a base color changed, keeping every role the user set by hand: a role is replaced
   * only when it is unset or still equals what the previous base colors produced.
   */
  function rederive(current, prevBase, nextBase, stock) {
    const next = derivePalette(nextBase, stock);
    if (!next) return null;
    const prev = derivePalette(prevBase, stock) || {};
    const s = stock || {};
    const out = { ...current };
    for (const [role, v] of Object.entries(next)) {
      if (BASE_ROLES.includes(role)) { if (nextBase[role]) out[role] = nextBase[role]; else if (role === "text") out[role] = v; continue; }
      const cur = current[role];
      const same = (x) => x && cur.toLowerCase() === String(x).toLowerCase();
      // untouched = unset, still the stock value, or still what the previous base colors produced
      if (cur == null || cur === "" || same(prev[role]) || same(s[role])) out[role] = v;
    }
    return out;
  }

  return { DESIGNER_START, DESIGNER_END, metaHeader, colorBlock, designerCss, designerBlock, serialize, splitTop, varsCss, appThemeVar, prefixSelector, BASE_ROLES, derivePalette, rederive, hexRgb, luminance };
});
