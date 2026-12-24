/* T3 Theme Studio — Figma-style designer (runs in a VS Code webview or a browser window).
 * Icons: Tabler Icons (MIT). Interaction patterns follow Radix primitives (tree, tabs, radio group,
 * dropdown menu, popover, tooltip), the budget block follows Tremor's CategoryBar/BarList. */
(() => {
  "use strict";
  const CFG = window.__T3_CFG__;
  const DATA = CFG.data;
  const M = window.T3Model;
  const ICONS = window.T3Icons || {};
  const W = 1100, H = 720;
  const MIN_K = 0.05, MAX_K = 8;
  // desktop app (Electron): the top bar doubles as the window title bar
  const QS = new URLSearchParams(location.search);
  const SHELL = QS.get("shell");
  if (SHELL) document.documentElement.classList.add("shell-app", "shell-" + SHELL);
  // a tab inside the app's tab strip (lib/hub.js): the strip is the title bar, the tab bar tells it our name/state
  const EMBED = QS.get("embed") === "1" && window.parent !== window;
  if (EMBED) document.documentElement.classList.add("embedded");
  const STATE_KEY = "t3ts" + (QS.get("k") ? ":" + QS.get("k") : "");
  // every panel tab sits in a dock: the left or right panel, the drawer under the canvas, or a window of its own
  const DOCK_TABS = [["layers", "레이어"], ["assets", "에셋"], ["design", "디자인"], ["roles", "색 역할"], ["syntax", "구문 강조"], ["code", "코드"], ["problems", "문제"]];
  const TAB_NAME = Object.fromEntries(DOCK_TABS);
  const HOME = { layers: "left", assets: "left", design: "right", roles: "right", syntax: "right", code: "bottom", problems: "bottom" };
  const PLACES = ["left", "right", "bottom"];
  const PLACE_NAME = { left: "왼쪽 패널", right: "오른쪽 패널", bottom: "아래 패널", window: "새 창" };
  // one tab popped out into its own window (see "docks" below)
  const PANEL = TAB_NAME[QS.get("panel")] ? QS.get("panel") : null;
  if (PANEL) document.documentElement.classList.add("panel-window");

  // ================================================================ bridge
  const listeners = [];
  const emit = (m) => listeners.forEach((f) => f(m));
  const CLIENT = Math.random().toString(36).slice(2, 10);
  let reqSeq = 0;
  const pending = new Map();
  const bridge = httpBridge();
  function httpBridge() {
    const HD = { "Content-Type": "application/json", "X-Token": CFG.token };
    const call = async (method, url, body) => {
      const r = await fetch(url, { method, headers: HD, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.statusText);
      return j;
    };
    const es = new EventSource(`api/events?t=${encodeURIComponent(CFG.token)}`);
    // Another page's edit must not replace input that isn't saved yet. It is left out then, and like anything
    // missed while the connection was down, recovered by reading the whole state once nothing is waiting here.
    let opened = false, missed = false, syncing = false, sent = 0;
    const unsaved = () => tail || failed || dirty;
    es.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if ((m.type === "model" || m.type === "text") && m.from !== CLIENT && (syncing || unsaved())) { missed = true; return; }
      emit(m);
    };
    es.onopen = () => { if (opened) resync(); opened = true; };
    async function resync() {
      missed = true;
      if (syncing) return;
      syncing = true;
      try {
        while (missed && !unsaved()) {
          missed = false;
          const at = sent;
          const state = await call("GET", "api/state");
          if (at !== sent || unsaved()) missed = true; // edited meanwhile: this answer may be older
          else if (!missed) emit({ ...state, type: "model" });
        }
      } catch { missed = true; } finally { syncing = false; }
    }
    // edits carry this page's id: the server's broadcast of the change names it, so the other pages of the file
    // (the designer, its panel windows) take the new model and this one doesn't apply its own edit twice
    const routes = {
      ready: () => call("GET", "api/state"),
      update: (m) => call("POST", "api/update", { model: m.model, client: CLIENT }),
      text: (m) => call("POST", "api/text", { text: m.text, client: CLIENT }),
      addAsset: (m) => call("POST", "api/asset", m),
      deleteAsset: (m) => call("POST", "api/asset-delete", m),
      setBackground: (m) => call("POST", "api/bg", m),
      removeBackground: () => call("POST", "api/bg-delete", {}),
      live: m => call("POST", "api/live", { live: m.live }),
      apply: () => call("POST", "api/apply", {}),
      active: () => call("POST", "api/active", {}),
      undo: () => call("POST", "api/undo", { client: CLIENT }),
      redo: () => call("POST", "api/redo", { client: CLIENT }),
    };
    let tail = null, failed = null, revision = 0;
    function send(m) {
      const f = routes[m.type];
      if (!f) return;
      const edit = m.type === "update" || m.type === "text";
      const ordered = edit || m.type === "undo" || m.type === "redo" || m.type === "apply";
      const version = edit ? ++revision : revision;
      if (ordered) sent++;
      if (m.type === "update") m = { ...m, model: structuredClone(m.model) };
      const run = async () => {
        try {
          if (!edit && ordered && failed) throw new Error("먼저 변경 사항을 저장해 주세요.");
          const res = await f(m);
          // Resolve Monaco's request without replacing a newer local edit with this response.
          if (edit && version !== revision) {
            if (m.reqId) emit({ type: "superseded", reqId: m.reqId });
            return;
          }
          if (edit) failed = null;
          if (res && res.type) emit({ ...res, reqId: m.reqId });
        } catch (e) {
          if (edit && version === revision) failed = m;
          emit({ type: "toast", kind: "err", text: e.message, reqId: m.reqId, unsaved: failed === m });
        }
      };
      if (!ordered) return run();
      const task = tail ? tail.then(run) : run();
      tail = task;
      const clear = () => { if (tail === task) { tail = null; if (missed) resync(); } };
      task.then(clear, clear);
      return task;
    }
    return {
      send,
      failed: () => !!failed,
      async drain() {
        if (!tail && failed) send({ ...failed, reqId: undefined });
        while (tail) await tail;
        if (failed) throw new Error("변경 사항을 저장하지 못했습니다.");
      },
      fonts: () => call("GET", "api/fonts"),
      getState: () => { try { return JSON.parse(localStorage.getItem(STATE_KEY) || localStorage.getItem("t3ts") || "{}"); } catch { return {}; } },
      setState: (s) => { try { localStorage.setItem(STATE_KEY, JSON.stringify(s)); } catch {} },
    };
  }
  function request(msg) {
    return new Promise((resolve) => { const id = ++reqSeq; pending.set(id, resolve); bridge.send({ ...msg, reqId: id }); });
  }

  // ================================================================ state
  const saved = bridge.getState();
  const S = {
    model: null, assets: [], built: null, bgUrl: null, assetBase: CFG.assetBase || "", fileName: "",
    sel: saved.sel || null, selMode: saved.selMode || "all", preview: PANEL ? saved.preview || null : null,
    // which dock each tab sits in (left | right | bottom | window), the open tab of each dock, the panels' widths
    place: Object.fromEntries(DOCK_TABS.map(([t]) => [t, PLACES.includes((saved.place || {})[t]) ? saved.place[t] : HOME[t]])), home: {},
    dockTab: { left: (saved.dockTab || {}).left || saved.leftTab || "layers", right: (saved.dockTab || {}).right || saved.rightTab || "design",
      bottom: (saved.dockTab || {}).bottom || saved.drawerTab || "code", window: PANEL },
    // the tabs' order (a dock shows its tabs in this order; dragging a tab along a tab row changes it)
    order: [...new Set([...(saved.order || []).filter((t) => TAB_NAME[t]), ...DOCK_TABS.map(([t]) => t)])],
    dockW: { left: (saved.dockW || {}).left || 240, right: (saved.dockW || {}).right || 280 },
    drawerOpen: saved.drawerOpen === true || !!PANEL, drawerH: saved.drawerH || 0, text: "",
    collapsed: new Set(saved.collapsed || []), roleOpen: new Set(saved.roleOpen || ["기본 (Foundation)"]),
    advOpen: !!saved.advOpen, showAbsent: !!saved.showAbsent, tool: "move", layerFilter: "", roleFilter: "", active: undefined,
    status: { kind: "busy", text: "불러오는 중" },
  };
  // the selection (and which of its matches was clicked) and the preview mode travel between the designer and
  // its panel windows; a panel window shares the designer's saved state (same key) but never writes it
  const selNote = () => ({ sel: S.sel, mode: S.selMode, preview: S.preview, idx: selPicked ? selElements().indexOf(selPicked) : -1 });
  const persist = () => {
    if (PANEL) { chan.post({ type: "pick", ...selNote() }); return; }
    chan.post({ type: "sel", ...selNote() });
    bridge.setState({
      sel: S.sel, selMode: S.selMode, preview: S.preview, dockTab: { left: S.dockTab.left, right: S.dockTab.right, bottom: S.dockTab.bottom },
      place: Object.fromEntries(DOCK_TABS.map(([t]) => [t, S.place[t] === "window" ? S.home[t] || HOME[t] : S.place[t]])), dockW: S.dockW,
      order: S.order, drawerOpen: S.drawerOpen, drawerH: S.drawerH, collapsed: [...S.collapsed], roleOpen: [...S.roleOpen], advOpen: S.advOpen, showAbsent: S.showAbsent,
    });
  };
  const mode = () => S.preview || S.model.meta.appearance;
  const modeName = (m) => (m === "dark" ? "다크" : "라이트");

  // ================================================================ targets
  // T3 renders user message text with .chat-markdown too, so the bare class picks both messages at once
  const ASSIST_TEXT = '[data-message-role="assistant"] .chat-markdown';
  const PROMPT_HINT = '[data-slot="composer-host"] .text-placeholder';
  const PROMPT_TEXT = ".composer-tiptap";
  const promptMarks = ["spelling-error", "grammar-error"].map(mark => `.composer-tiptap :where(*)::${mark}, .composer-tiptap::${mark}`);
  const controls = {
    '[data-slot="composer-host"] button[type="submit"]': "전송 버튼",
    '[data-slot="composer-host"] button[aria-label="Attach files"]': "파일 첨부 버튼",
    '[data-slot="composer-host"] [data-chat-provider-model-picker]': "모델 선택 버튼",
    '[data-slot="composer-host"] button[aria-label="Start voice input"]': "음성 입력 버튼",
    '[data-slot="composer-host"] button[aria-label="More composer controls"]': "더보기 버튼",
  };
  const PROMPT_DEFAULT = ':where([data-slot="composer-host"]) .text-placeholder';
  // T3 sets the bubble text's own size, line height and color on .chat-markdown,
  // so the bubble's text settings are written there.
  const USER_TEXT = '[data-user-message-bubble] .chat-markdown';
  const TEXT_IN = { "[data-user-message-bubble]": USER_TEXT };
  /** A rule the designer writes on behalf of the selected element (its text, its placeholder). */
  const linkedRule = (sel, r) => r.sel === TEXT_IN[sel] || (sel === PROMPT_TEXT && r.sel === PROMPT_DEFAULT);
  const GROUPS = [
    ["레이아웃", "layout", ["body", '[data-slot="sidebar"]', '[data-slot="sidebar-inner"]', "[data-chat-header]", '[data-workspace-area="conversation"]', ".messages-timeline-scroll", "[data-thread-terminal-drawer]", "[data-settings-page-scroll]"]],
    ["사이드바", "layout-sidebar", ["[data-thread-item]", '[data-slot="project-monogram"]']],
    ["채팅", "message-circle", ["[data-timeline-row-kind]", '[data-message-role="user"]', "[data-user-message-bubble]", '[data-message-role="assistant"]', ASSIST_TEXT, ".chat-markdown-codeblock", "[data-thread-details-card]"]],
    ["입력창", "keyboard", ["[data-chat-composer-form]", '[data-slot="composer-host"]', PROMPT_TEXT, ...Object.keys(controls)]],
    ["컴포넌트", "components", ['[data-slot="button"]', '[data-slot="input"]', '[data-slot="switch"]', '[data-slot="select-trigger"]', '[data-slot="dialog-popup"]', '[data-slot="popover-popup"]', '[data-slot="menu-popup"]', '[data-slot="tooltip-popup"]']],
    ["스크롤바와 아이콘", "icons", ['[data-slot="scroll-area-scrollbar"]', '[data-slot="scroll-area-thumb"]', "svg.lucide", "::-webkit-scrollbar", "::-webkit-scrollbar-thumb"]],
  ];
  const LABEL = Object.fromEntries(DATA.SELECTORS.map(([s, l]) => [s, l]));
  LABEL.body = "앱 전체 (글꼴, 기본 글자색)";
  LABEL[PROMPT_HINT] = "입력창 안내 문구 (placeholder)";
  Object.assign(LABEL, controls);
  LABEL[ASSIST_TEXT] = LABEL[".chat-markdown"] || "어시스턴트 텍스트";
  LABEL[".chat-markdown"] = "메시지 글자 (사용자와 어시스턴트 모두)";
  const PICKABLE = GROUPS.flatMap(([, , s]) => s).filter((s) => s !== "body" && !s.startsWith("::")).concat(PROMPT_HINT);
  const CHAT_BG = '[data-workspace-area="conversation"]';
  const RELATED = {

    body: ["canvas", "text", "accent"], '[data-slot="sidebar"]': ["sidebar", "sidebarForeground", "sidebarBorder", "sidebarMutedForeground"],
    '[data-slot="sidebar-inner"]': ["sidebar", "sidebarControlSurface"], "[data-thread-item]": ["sidebarForeground", "sidebarRowHover", "sidebarRowSelected", "sidebarRowActive"],
    '[data-slot="project-monogram"]': ["accent", "accentForeground"], "[data-chat-header]": ["toolbar", "toolbarForeground", "toolbarBorder"],
    [CHAT_BG]: ["canvas", "text"], "[data-user-message-bubble]": ["messageSurface", "messageForeground"],
    [ASSIST_TEXT]: ["text", "accent"], ".chat-markdown": ["text", "accent"], ".chat-markdown-codeblock": ["codeBackground", "codeForeground", "border"],
    "[data-thread-details-card]": ["surface", "border"], '[data-slot="composer-host"]': ["surfaceRaised", "input", "placeholder", "messageAction"],
    "[data-thread-terminal-drawer]": ["terminalBackground", "terminalForeground", "terminalCursor", "terminalSelection"],
    '[data-slot="button"]': ["secondary", "secondaryForeground", "border"], '[data-slot="input"]': ["input", "text"],
    '[data-slot="switch"]': ["accent", "accentForeground"], '[data-slot="popover-popup"]': ["surfaceOverlay", "border", "accentSurface"],
    '[data-slot="menu-popup"]': ["surfaceOverlay", "border", "accentSurface"], '[data-slot="tooltip-popup"]': ["text", "canvas"],
    '[data-slot="dialog-popup"]': ["surfaceOverlay", "border"], "svg.lucide": ["iconMuted"],
  };
  const QUICK_ROLES = ["accent", "canvas", "surface", "sidebar", "messageSurface", "codeBackground", "text", "border"];

  // ================================================================ dom helpers
  const $ = (s, r = document) => r.querySelector(s);
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith("--")) el.style.setProperty(sk, sv); else el.style[sk] = sv; } }
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
    return el;
  }
  function ic(name, size = 16) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": 1.75, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "ic" })) s.setAttribute(k, v);
    s.innerHTML = ICONS[name] || "";
    return s;
  }
  function iconBtn(icon, label, onclick, o = {}) {
    return h("button", { type: "button", class: "iconbtn" + (o.cls ? " " + o.cls : ""), "aria-label": label, "data-tip": label, "data-kbd": o.kbd, "aria-pressed": o.pressed == null ? null : String(o.pressed), "data-fk": o.fk, disabled: o.disabled, onclick }, ic(icon, o.size || 16));
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const kb = (n) => (n < 1024 ? `${n}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const isTyping = (t) => t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);

  /** Re-render while keeping keyboard focus on the element with the same data-fk. */
  function keepFocus(fn) {
    const fk = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.fk;
    fn();
    if (fk) { const el = document.querySelector(`[data-fk="${CSS.escape(fk)}"]`); if (el) el.focus({ preventScroll: false }); }
  }

  // ---------------------------------------------------------------- roving focus (radix-style)
  function roving(container, itemSel, o = {}) {
    container.addEventListener("keydown", (e) => {
      const items = [...container.querySelectorAll(itemSel)].filter((x) => !x.disabled);
      const i = items.indexOf(document.activeElement);
      if (i < 0) return;
      const keys = o.vertical ? { ArrowDown: 1, ArrowUp: -1 } : { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 };
      let j = null;
      if (e.key in keys) j = (i + keys[e.key] + items.length) % items.length;
      else if (e.key === "Home") j = 0;
      else if (e.key === "End") j = items.length - 1;
      if (j == null) return;
      e.preventDefault();
      items[j].focus();
      if (o.onMove) o.onMove(items[j]);
    });
  }
  function tabs(name, items, current, onChange, o = {}) {
    const tl = h("div", { class: "tabs", role: "tablist", "aria-label": o.label || name });
    for (const [id, label, extra] of items) {
      tl.append(h("button", {
        type: "button", class: "tab", role: "tab", id: `tab-${name}-${id}`, "aria-selected": String(id === current), "aria-controls": `panel-${name}`,
        tabindex: id === current ? "0" : "-1", "data-fk": `tab-${name}-${id}`, onclick: () => { if (id !== current) keepFocus(() => onChange(id)); },
      }, label, extra || null));
    }
    roving(tl, "[role=tab]", { onMove: (el) => el.click() });
    return tl;
  }
  function radios(label, opts, current, onChange, o = {}) {
    const g = h("div", { class: "seg" + (o.full ? " full" : ""), role: "radiogroup", "aria-label": label });
    for (const [v, l, icon, extra, tip] of opts) {
      g.append(h("button", {
        type: "button", role: "radio", "aria-checked": String(v === current), tabindex: v === current ? "0" : "-1",
        "data-fk": `radio-${label}-${v}`, "aria-label": o.iconOnly ? l : null, "data-tip": o.iconOnly ? l : tip || null,
        onclick: () => { if (v !== current) keepFocus(() => onChange(v)); },
      }, icon ? ic(icon, 14) : null, o.iconOnly ? null : l, extra || null));
    }
    roving(g, "[role=radio]", { onMove: (el) => el.click() });
    return g;
  }

  // ---------------------------------------------------------------- tooltip (delay, skip-delay, Esc)
  const tipEl = h("div", { class: "tip", role: "tooltip", hidden: true });
  let tipTimer = null, tipTarget = null, tipLast = 0, tipWatch = null;
  function showTip(t) {
    if (!t.isConnected) return;
    tipTarget = t;
    tipEl.textContent = t.dataset.tip;
    if (t.dataset.kbd) tipEl.append(h("kbd", {}, t.dataset.kbd));
    tipEl.hidden = false;
    const r = t.getBoundingClientRect(), tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    let top = r.bottom + 6;
    if (top + th > innerHeight - 4) top = r.top - th - 6;
    tipEl.style.left = clamp(r.left + r.width / 2 - tw / 2, 4, innerWidth - tw - 4) + "px";
    tipEl.style.top = top + "px";
    // backstop: a tooltip whose button is gone, or no longer under the pointer or focused, closes itself
    clearInterval(tipWatch);
    tipWatch = setInterval(() => { if (!t.isConnected || (!t.matches(":hover") && document.activeElement !== t)) hideTip(); }, 250);
  }
  function hideTip() { clearTimeout(tipTimer); clearInterval(tipWatch); if (!tipEl.hidden) tipLast = Date.now(); tipEl.hidden = true; tipTarget = null; }
  document.addEventListener("pointerover", (e) => {
    const t = e.target.closest && e.target.closest("[data-tip]");
    if (t === tipTarget) return;
    hideTip();
    if (t) { tipTarget = t; tipTimer = setTimeout(() => showTip(t), Date.now() - tipLast < 500 ? 0 : 300); }
  });
  document.addEventListener("focusin", (e) => { const t = e.target.closest && e.target.closest("[data-tip]"); hideTip(); if (t && t.matches(":focus-visible")) showTip(t); });
  document.addEventListener("focusout", hideTip);
  // leaving for the canvas preview (another document) or out of the window fires no pointerover here
  document.addEventListener("pointerout", (e) => { if (tipTarget && !(e.relatedTarget && tipTarget.contains(e.relatedTarget))) hideTip(); });
  window.addEventListener("blur", hideTip);
  document.addEventListener("pointerdown", hideTip, true);

  // ---------------------------------------------------------------- toasts + live region
  const toastsEl = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
  const liveEl = h("div", { class: "sr-only", role: "status", "aria-live": "polite" });
  function toast(text, kind) {
    const t = h("div", { class: "toast" + (kind === "err" ? " err" : ""), role: kind === "err" ? "alert" : null }, ic(kind === "err" ? "alert-circle" : "circle-check", 16), text);
    toastsEl.append(t);
    while (toastsEl.children.length > 3) toastsEl.firstChild.remove();
    setTimeout(() => t.remove(), kind === "err" ? 6000 : 3200);
  }

  // ---------------------------------------------------------------- colors
  const cctx = document.createElement("canvas").getContext("2d");
  function parseColor(v) {
    if (!v || /var\(|gradient|url\(/.test(v)) return null;
    cctx.fillStyle = "#010203"; cctx.fillStyle = v;
    const out = cctx.fillStyle;
    if (out === "#010203" && !/^#?010203$/i.test(String(v).trim())) return null;
    if (out.startsWith("#")) return { hex: out, a: 1 };
    const m = out.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
    if (!m) return null;
    return { hex: "#" + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, "0")).join(""), a: m[4] == null ? 1 : +m[4] };
  }
  const withAlpha = (hex, a) => (a >= 1 ? hex : hex + Math.round(clamp(a, 0, 1) * 255).toString(16).padStart(2, "0"));
  // what T3 Code will show: every role is written out (missing → stock); a mode with no colors of its own
  // isn't written at all, and then T3 Code keeps using the theme's main palette
  const palette = () => {
    const m = mode(), own = S.model.colors[m] || {}, main = S.model.meta.appearance;
    if (m !== main && !Object.keys(own).length) return { ...DATA.STOCK[main], ...(S.model.colors[main] || {}) };
    return { ...DATA.STOCK[m], ...own };
  };
  /** CSS value as it should look inside the designer page (resolve ./assets and the theme bg variable). */
  function previewCss(v) {
    return String(v || "").replace(/url\((["']?)\.\/assets\//g, (_, q) => `url(${q}${S.assetBase}assets/`)
      .replace(/var\(--theme-background-image\)/g, S.bgUrl ? `url("${S.bgUrl}")` : "none");
  }

  // ================================================================ model ops
  function rule(sel = S.sel, m = S.selMode, create) {
    let r = S.model.rules.find((x) => x.sel === sel && x.mode === m);
    if (!r && create) { r = { sel, mode: m, props: [] }; S.model.rules.push(r); }
    return r;
  }
  function getPropOn(sel, m, p) { const r = rule(sel, m); const e = r && r.props.find((x) => x[0] === p); return e ? e[1] : ""; }
  function setPropOn(sel, m, p, v, commit) {
    const prompt = sel === PROMPT_TEXT && !rule(sel, m)?.target;
    if (prompt && ["font-size", "font-family", "font-weight", "line-height", "letter-spacing"].includes(p)) {
      setPropOn(PROMPT_DEFAULT, m, p, v, false);
    }
    const r = rule(sel, m, true);
    const i = r.props.findIndex((x) => x[0] === p);
    v = v == null ? "" : String(v).trim();
    if (!v) { if (i >= 0) { r.props.splice(i, 1); r.priority?.splice(i, 1); } } else if (i >= 0) r.props[i][1] = v; else r.props.push([p, v]);
    if (!r.props.length && !r.target) S.model.rules.splice(S.model.rules.indexOf(r), 1);
    changed(commit);
  }
  const getProp = (p) => getPropOn(S.sel, S.selMode, p);
  const setProp = (p, v, commit) => setPropOn(S.sel, S.selMode, p, v, commit);
  function setRole(m, role, v, commit) {
    if (v) S.model.colors[m][role] = v; else delete S.model.colors[m][role];
    changed(commit);
  }

  // ================================================================ sync
  let sendTimer = null, dirty = false;
  function promptProofingCss() {
    return S.model.rules.filter(r => r.sel === PROMPT_TEXT && !r.target &&
      r.props.some(([p]) => p === "--studio-text-gradient")).map(r =>
      [PROMPT_TEXT + " p", ...promptMarks].map(sel =>
        M.prefixSelector(sel, r.mode) + " { color: transparent !important; caret-color: var(--foreground, CanvasText); }"
      ).join("\n")).join("\n");
  }
  // The placeholder shares the prompt text's grid cell. T3 gives the text -m-1 p-1 and the
  // placeholder neither, so the placeholder first gets the text's box (once, for every mode) and
  // then the text's position, width and spacing, mode by mode. Heights stay out: T3's min-height
  // keeps the text box tall, and a placeholder squeezed below its own text would lose the part a
  // text gradient paints. The text is a block in a block, so its auto margins never act
  // vertically and only act sideways once it has a width; the placeholder is a grid item, so its
  // copy turns vertical auto into 0 and keeps the full width.
  // theme.rs build() writes the same rules for T3 Code.
  const PROMPT_SHARED = /^(?:translate|transform|scale|rotate|position|top|right|bottom|left|inset(?:-.+)?|(?:min-|max-)?width|margin(?:-.+)?|padding(?:-.+)?|box-sizing)$/;
  const PROMPT_V_MARGIN = /^margin-(?:top|bottom|block(?:-start|-end)?)$/;
  const PROMPT_H_MARGIN = /^margin(?:-(?:left|right|inline(?:-start|-end)?))?$/;
  function promptLayoutCss() {
    const copies = S.model.rules.filter(r => r.sel === PROMPT_TEXT && !r.target).map(r => {
      const shared = r.props.map(([p, v]) => [p, String(v ?? "").trim().replace(/\s*!important\s*$/i, "")])
        .filter(([p, v]) => PROMPT_SHARED.test(p) && v)
        .map(([p, v]) => [p, v === "auto" && PROMPT_V_MARGIN.test(p) ? "0px" : v]);
      if (shared.some(([p, v]) => PROMPT_H_MARGIN.test(p) && /\bauto\b/.test(v)) && !shared.some(([p]) => p === "width")) shared.push(["width", "100%"]);
      return [r.mode, shared];
    }).filter(([, shared]) => shared.length);
    if (!copies.length) return "";
    return [PROMPT_DEFAULT + " { margin: calc(var(--spacing) * -1); padding: var(--spacing); }", ...copies.map(([mode, shared]) =>
      M.prefixSelector(PROMPT_DEFAULT, mode) + " {" + shared.map(([p, v]) => ` ${p}: ${v};`).join("") + " }")].join("\n");
  }
  function changed(commit) {
    if (previewingStyle) { renderFrameCss(); return; }
    dirty = true;
    renderFrameCss();
    // a drag edits one value over and over; the tree only shows which elements have styles
    if (layersKey !== styledKey()) refreshTab("layers");
    setStatus("busy", "반영 중");
    clearTimeout(sendTimer);
    sendTimer = setTimeout(flush, commit ? 30 : 220);
  }
  function flush() {
    clearTimeout(sendTimer);
    if (!dirty) return;
    dirty = false;
    bridge.send({ type: "update", model: S.model });
  }
  function setStatus(kind, text) {
    S.status = { kind, text };
    const el = $("#status");
    if (el) { el.className = "status " + kind; el.lastChild.textContent = text; }
    if (kind !== "busy") liveEl.textContent = text;
    notifyShell();
  }
  /** Tell the app's tab strip what this tab shows (name, colors, live/error state). */
  let lastNote = "";
  function notifyShell() {
    if (!EMBED || !S.model) return;
    const m = S.model.meta, pal = { ...DATA.STOCK[m.appearance], ...(S.model.colors[m.appearance] || {}) };
    const note = { source: "t3-theme-studio", type: "tab", name: m.name || m.id || "이름 없는 테마", id: m.id, file: S.fileName,
      live: isLive(), status: S.status.kind, canvas: pal.canvas, accent: pal.accent };
    const key = JSON.stringify(note);
    if (key === lastNote) return;
    lastNote = key;
    try { window.parent.postMessage(note, location.origin); } catch {}
  }
  async function saveLocal() {
    do {
      flush();
      if (codeEd) codeEd.flush();
      await bridge.drain();
    } while (dirty || codeEd?.hasPending());
  }
  /** Ctrl+S: send what is waiting, and try a failed save again (its error is shown as a toast). */
  function saveNow() { saveLocal().catch(() => {}); }
  if (EMBED) window.__t3studio = { flush: async () => {
    await saveLocal();
    await savePanels();
    await saveLocal();
  } };
  function applyBuilt(b) {
    if (!b) return;
    const wasPaused = S.built?.live === false;
    S.built = b;
    if (wasPaused !== (b.live === false)) renderTop();
    const errs = (b.diagnostics || []).filter((d) => d.severity === "error");
    if (errs.length) setStatus("err", `오류 ${errs.length}개, 반영 안 됨`);
    else if (b.ok === false) setStatus("err", b.message);
    else if (!dirty && !bridge.failed()) setStatus("ok", b.live === false ? "작업 파일만 저장" : CFG.isolated ? "테스트 폴더에 저장됨" : "T3 Code와 동기화됨");
    refreshTab("assets");
    refreshTab("problems");
    if (codeEd) codeEd.setDiagnostics(b.diagnostics);
    renderDockTabs();
  }

  const FILE_TEXT = new Set(["init", "model", "text"]);
  listeners.push((m) => {
    if (m.reqId && pending.has(m.reqId)) { pending.get(m.reqId)(m); pending.delete(m.reqId); }
    // only these carry the file's text; a toast's "text" is its message and once ended up in the code tab
    if (FILE_TEXT.has(m.type) && typeof m.text === "string") { S.text = m.text; if (codeEd) codeEd.setText(m.text); }
    switch (m.type) {
      case "init":
        S.model = m.model; S.assets = m.assets || []; S.bgUrl = m.bgUrl || null; S.assetBase = m.assetBase || S.assetBase; S.fileName = m.fileName || ""; S.t3CssUrl = m.t3CssUrl || null; S.t3Prefs = m.t3Prefs || null;
        // A preview override belongs to the open editor. Detached panels follow that editor.
        if (!S.preview) S.preview = S.model.meta.appearance;
        if (!PANEL) persist();
        if ("active" in m) S.active = m.active;
        if (!PANEL) mountCanvas(); else if (PANEL === "layers" || PANEL === "design") mountShadowPreview();
        renderAll(); applyBuilt(m.built);
        if (!("active" in m) || m.active === undefined) bridge.send({ type: "active" });
        break;
      case "active":
        S.active = m.active || null; renderTop(); renderBanner();
        if (m.t3Prefs && JSON.stringify(m.t3Prefs) !== JSON.stringify(S.t3Prefs)) { S.t3Prefs = m.t3Prefs; applyT3Prefs(); scheduleOverlays(); }
        break;
      case "model":
        if (dirty) return;
        acceptModel(m.model);
        if (m.assets) S.assets = m.assets;
        if ("bgUrl" in m) S.bgUrl = m.bgUrl;
        closePop();
        renderFrameCss(); renderAll(); applyBuilt(m.built);
        break;
      case "text":
        // another page of this file changed it (a panel window, the code tab elsewhere, its undo)
        if (m.from === CLIENT || !m.model || dirty) break;
        acceptModel(m.model);
        closePop();
        renderFrameCss(); renderAll(); applyBuilt(m.built);
        break;
      case "built": applyBuilt(m); break;
      case "assets":
        S.assets = m.assets || [];
        renderDockTabs(); refreshTab("assets"); renderFrameCss(); if (m.built) applyBuilt(m.built);
        break;
      case "bg": S.bgUrl = m.bgUrl || null; renderFrameCss(); refreshTab("assets"); break;
      case "toast":
        toast(m.text, m.kind);
        if (m.unsaved) setStatus("err", "저장 실패, Ctrl+S로 다시 시도");
        break;
    }
  });

  // ================================================================ canvas (infinite, Figma-style)
  const cam = { x: 0, y: 0, k: 1, auto: true };
  let viewport, stage, frame, frameShadow, overlays, catcher, fdoc = null, hoverEl = null, hoverSel = null, dropEl = null, pan = null;

  function mountCanvas() {
    const host = $("#canvasHost");
    host.innerHTML = "";
    frame = h("iframe", { class: "frame", title: "T3 Code 미리보기", width: W, height: H });
    stage = h("div", { class: "stage" }, frame);
    // the drop shadow lives outside the scaled stage: inside it, its blur would grow with the zoom and get re-rastered
    frameShadow = h("div", { class: "frame-shadow", "aria-hidden": "true" });
    overlays = h("div", { class: "overlays" });
    catcher = h("div", { class: "catcher", "aria-hidden": "true" });
    viewport = h("div", { class: "viewport", id: "viewport", role: "region", "aria-label": "캔버스. Ctrl+휠로 확대, Space+드래그로 이동" }, frameShadow, stage, overlays, catcher, h("div", { id: "banner" }), h("div", { id: "toolbar" }));
    host.append(viewport);
    frame.srcdoc = previewSrcdoc();
    frame.addEventListener("load", () => { fdoc = frame.contentDocument; applyT3Prefs(); wireFrame(); renderFrameCss(); fit(); renderLeftBody(); });

    viewport.addEventListener("wheel", (e) => { const r = viewport.getBoundingClientRect(); onWheel(e, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
    catcher.addEventListener("pointerdown", (e) => { if (e.button === 0 || e.button === 1) { catcher.setPointerCapture(e.pointerId); startPan(e); } });
    catcher.addEventListener("pointermove", (e) => movePan(e));
    catcher.addEventListener("pointerup", endPan);
    viewport.addEventListener("pointerdown", (e) => {
      if (e.button === 1) { e.preventDefault(); viewport.setPointerCapture(e.pointerId); startPan(e); }
      else if (e.button === 0 && e.target === viewport) select(null);
    });
    viewport.addEventListener("pointermove", (e) => movePan(e));
    viewport.addEventListener("pointerup", endPan);
    new ResizeObserver(() => { if (cam.auto) fit(); else drawOverlays(); }).observe(viewport);
    renderToolbar();
  }
  /**
   * A panel window showing the layers or the design tab has no canvas, but those tabs read the preview (which
   * elements exist, the selected element's parents and layout). It gets the same preview, laid out off screen.
   */
  function mountShadowPreview() {
    if (frame) return;
    frame = h("iframe", { class: "frame", title: "", "aria-hidden": "true", tabindex: "-1", width: W, height: H });
    document.body.append(h("div", { class: "shadow-preview", "aria-hidden": "true" }, frame));
    frame.srcdoc = previewSrcdoc();
    frame.addEventListener("load", () => { fdoc = frame.contentDocument; applyT3Prefs(); renderFrameCss(); renderLeftBody(); renderRight(); });
  }
  function previewSrcdoc() {
    const real = !!(S.t3CssUrl && CFG.t3Preview);
    S.realPreview = real;
    if (real) {
      // T3 Code's own stylesheet (read from the local install) + a snapshot of its real markup
      const P = CFG.t3Preview;
      const attrs = Object.entries(P.htmlAttrs || {}).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
      const styleTag = (s) => `<style>${s.replace(/<\/style/gi, "<\\/style")}</style>`;
      const t3css = `<link rel="stylesheet" href="${esc(S.t3CssUrl)}">`;
      // index.html's own <style> sits before the app stylesheet (whose body{font-family:var(--font-sans)} must
      // win, or a custom interface font never shows); styles the app injects at runtime come after it
      const boot = (s) => /^html,body,#root\{/.test(s);
      const before = (P.styles || []).filter(boot).map(styleTag).join("");
      const inline = (P.styles || []).filter((s) => !boot(s)).map(styleTag).join("");
      return `<!doctype html><html class="dark" data-theme-id="t3-theme-studio-preview"${attrs}><head><meta charset="utf-8"><base href="${esc(S.assetBase)}">${before}${t3css}${inline}<style id="preview-fix">html,body{overflow:hidden}
        .messages-timeline-scroll{mask-image:none!important;padding-top:16px}
        .legend-list-content-container>div:has(>div>.messages-timeline-row-frame){height:auto!important}
        .legend-list-content-container>div>div:has(>.messages-timeline-row-frame){position:relative!important;top:auto!important;contain:none!important}
      </style><style id="vars"></style><style id="user"></style></head><body>${P.body}</body></html>`;
    }
    const [css, body] = CFG.mockHtml.split("<!--BODY-->");
    return `<!doctype html><html class="dark"><head><meta charset="utf-8"><base href="${esc(S.assetBase)}">${css}<style id="vars"></style><style id="user"></style></head><body>${body}</body></html>`;
  }

  // Camera writes are batched: input handlers only change `cam`, and the DOM is updated once per frame.
  // While the camera moves the stage keeps will-change (Chromium scales the cached raster instead of
  // re-rasterizing the whole T3 preview every frame); once it settles, dropping it re-rasters once, crisply.
  let settleTimer = null, camRaf = 0, zoomAnim = null, lastFlush = 0;
  function applyCam() { if (!camRaf) camRaf = requestAnimationFrame(flushCam); }
  function flushCam(now) {
    camRaf = 0;
    if (zoomAnim) stepZoom(now);
    lastFlush = now;
    stage.classList.add("moving");
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => stage.classList.remove("moving"), 260);
    stage.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})`;
    overlays.style.transform = `translate(${cam.x}px, ${cam.y}px)`;
    frameShadow.style.transform = `translate(${cam.x}px, ${cam.y}px)`;
    frameShadow.style.width = W * cam.k + "px";
    frameShadow.style.height = H * cam.k + "px";
    const z = $("#zoomval");
    if (z) z.firstChild.textContent = Math.round(cam.k * 100) + "%";
    placeOverlays();
  }
  function setZoom(k, x, y) {
    const wx = (x - cam.x) / cam.k, wy = (y - cam.y) / cam.k;
    cam.k = k; cam.x = x - wx * k; cam.y = y - wy * k; cam.auto = false;
  }
  /** Eases toward the wheel's target zoom (in log space, so in and out feel the same), about 100ms per notch. */
  function stepZoom(now) {
    const a = zoomAnim, dt = Math.min(64, Math.max(1, now - (lastFlush || now - 16)));
    const lk = Math.log(cam.k), lt = Math.log(a.k);
    const done = Math.abs(lt - lk) < 0.004;
    setZoom(done ? a.k : Math.exp(lk + (lt - lk) * (1 - Math.pow(0.66, dt / 16.7))), a.x, a.y);
    if (done) zoomAnim = null; else camRaf = requestAnimationFrame(flushCam);
  }
  function animateZoom(k, x, y) {
    zoomAnim = { k: clamp(k, MIN_K, MAX_K), x, y };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setZoom(zoomAnim.k, x, y); zoomAnim = null; }
    applyCam();
  }
  function fit() {
    if (!viewport) return;
    zoomAnim = null;
    const vw = viewport.clientWidth, vh = viewport.clientHeight;
    cam.k = clamp(Math.min((vw - 96) / W, (vh - 150) / H), MIN_K, 4);
    cam.x = (vw - W * cam.k) / 2;
    cam.y = Math.max(36, (vh - H * cam.k) / 2 - 18);
    cam.auto = true;
    applyCam();
  }
  function zoomAt(k, x, y) {
    zoomAnim = null;
    setZoom(clamp(k, MIN_K, MAX_K), x, y);
    applyCam();
  }
  const zk = () => (zoomAnim ? zoomAnim.k : cam.k); // where the zoom is heading, so repeated +/- presses compound
  const zoomCenter = (k) => { if (viewport) animateZoom(k, viewport.clientWidth / 2, viewport.clientHeight / 2); };
  function zoomToSelection() {
    if (!viewport) { chan.post({ type: "zoomsel" }); return; } // a panel window: the designer's canvas zooms
    const el = selElements()[0];
    if (!el) return fit();
    zoomAnim = null;
    const r = el.getBoundingClientRect(), vw = viewport.clientWidth, vh = viewport.clientHeight;
    cam.k = clamp(Math.min((vw - 160) / r.width, (vh - 200) / r.height), MIN_K, 4);
    cam.x = vw / 2 - (r.left + r.width / 2) * cam.k;
    cam.y = vh / 2 - (r.top + r.height / 2) * cam.k - 10;
    cam.auto = false;
    applyCam();
  }
  function onWheel(e, x, y) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      // a mouse wheel notch (big, discrete delta) eases to the next zoom; a trackpad pinch (many small deltas) follows directly
      if (Math.abs(d) >= 50) animateZoom((zoomAnim ? zoomAnim.k : cam.k) * Math.pow(2, -d / 250), x, y);
      else if (zoomAnim) { zoomAnim.k = clamp(zoomAnim.k * Math.pow(2, -d / 250), MIN_K, MAX_K); zoomAnim.x = x; zoomAnim.y = y; applyCam(); }
      else zoomAt(cam.k * Math.pow(2, -d / 250), x, y);
    } else {
      zoomAnim = null;
      const sw = e.shiftKey && !e.deltaX;
      cam.x -= sw ? e.deltaY : e.deltaX;
      cam.y -= sw ? 0 : e.deltaY;
      cam.auto = false;
      applyCam();
    }
  }
  function startPan(e) { zoomAnim = null; pan = { sx: e.screenX, sy: e.screenY, x: cam.x, y: cam.y }; viewport.classList.add("panning"); hideTip(); }
  function movePan(e) {
    if (!pan) return;
    cam.x = pan.x + (e.screenX - pan.sx); cam.y = pan.y + (e.screenY - pan.sy); cam.auto = false;
    applyCam();
  }
  function endPan() { pan = null; if (viewport) viewport.classList.remove("panning"); }
  function setTool(t) { if (!viewport) return; S.tool = t; viewport.classList.toggle("tool-hand", t === "hand"); renderToolbar(); }

  /** The user's T3 Code font settings on the preview's <html>, as T3 Code itself sets them. */
  function applyT3Prefs() {
    if (!fdoc || !S.realPreview || !S.t3Prefs) return;
    grainKey = null;
    const root = fdoc.documentElement, p = S.t3Prefs;
    for (const [k, v] of Object.entries(p.style || {})) v ? root.style.setProperty(k, v) : root.style.removeProperty(k);
    for (const [k, v] of Object.entries(p.attrs || {})) root.setAttribute(k, v);
    try { // list markers line up with the interface font (T3 Code measures "0. " the same way)
      const c = fdoc.createElement("canvas").getContext("2d");
      c.font = `16px ${p.sans}`;
      root.style.setProperty("--list-marker-sans", (c.measureText("0. ").width / 16).toFixed(3) + "em");
    } catch {}
  }
  function renderFrameCss() {
    if (!fdoc || !S.model) return;
    const m = mode();
    fdoc.documentElement.classList.toggle("dark", m === "dark");
    setCss("vars", M.varsCss(palette(), DATA, S.bgUrl, S.realPreview));
    // generated rules go last, in the same order theme.rs build() appends them for T3 Code
    const user = M.designerCss(S.model) + "\n" + (S.model.raw || "") + "\n" + promptProofingCss() + "\n" + promptLayoutCss();
    setCss("user", user);
    paintSyntaxSample();
    // Reading the grain recalculates every style in the preview twice, so only when it can have changed, not on
    // every step of a drag.
    const key = m + (user.includes("--surface-grain") ? user : "");
    if (key !== grainKey || grainStyle?.ownerDocument !== fdoc) { grainKey = key; clearTimeout(grainTimer); grainTimer = setTimeout(bakeGrain, 60); }
    scheduleOverlays();
  }
  // Writing a style element's text reparses it and restyles the page, even when the text is the same.
  function setCss(id, css) {
    const el = fdoc.getElementById(id);
    if (el.textContent !== css) el.textContent = css;
  }
  // Measures and rebuilds the boxes, so at most once per frame however many edits or scroll events arrive.
  let overlayRaf = 0;
  function scheduleOverlays() { if (!overlayRaf) overlayRaf = requestAnimationFrame(() => { overlayRaf = 0; drawOverlays(); }); }
  /**
   * T3 Code's film grain (--surface-grain) is an SVG feTurbulence tile. The GPU re-renders that filter at every
   * new zoom level, which at 400-800% stalls the canvas for seconds. The preview swaps it for the same tile
   * rendered once into a bitmap (supersampled), which scales for free and looks the same at normal zoom.
   */
  const grainCache = new Map();
  let grainStyle = null, grainKey = null, grainTimer = 0;
  async function bakeGrain() {
    if (!fdoc) return;
    const doc = fdoc, asked = grainKey;
    if (!grainStyle || grainStyle.ownerDocument !== doc) {
      grainStyle = doc.createElement("style");
      grainStyle.id = "grain";
      doc.head.append(grainStyle);
    }
    grainStyle.disabled = true; // read the grain the T3 + theme CSS asks for
    const cs = doc.defaultView.getComputedStyle(doc.documentElement);
    const src = cs.getPropertyValue("--surface-grain").trim();
    const size = parseFloat(cs.getPropertyValue("--surface-grain-size")) || 256;
    grainStyle.disabled = false;
    // url("data:image/svg+xml,…") — the SVG itself uses single quotes, so match up to the closing outer quote
    const m = /^url\(\s*(["']?)(data:image\/svg\+xml[\s\S]*?)\1\s*\)$/i.exec(src);
    let svg = "";
    try { svg = m ? decodeURIComponent(m[2].replace(/^data:image\/svg\+xml(;charset=[^,;]*)?,/i, "")) : ""; } catch {}
    if (!/feTurbulence/i.test(svg)) { grainStyle.textContent = ""; return; }
    const key = size + "|" + svg;
    let url = grainCache.get(key);
    if (!url) {
      try {
        const px = Math.round(size * Math.min(3, 2 * (window.devicePixelRatio || 1)));
        const img = new Image();
        img.src = "data:image/svg+xml," + encodeURIComponent(svg.replace(/<svg\b/i, `<svg width="${px}" height="${px}" preserveAspectRatio="none"`));
        await img.decode();
        const c = document.createElement("canvas");
        c.width = c.height = px;
        c.getContext("2d").drawImage(img, 0, 0, px, px);
        const blob = await new Promise((r) => c.toBlob(r, "image/png"));
        if (!blob) return;
        url = URL.createObjectURL(blob);
        grainCache.set(key, url);
      } catch { return; } // keep T3's own SVG grain if the bitmap can't be made
    }
    if (doc === fdoc && asked === grainKey) grainStyle.textContent = `:root,html[data-theme-id]{--surface-grain:url("${url}")!important}`;
  }
  function findTarget(el) {
    const control = el?.closest?.("button");
    if (control) for (const sel of Object.keys(controls)) if (control.matches(sel)) return { sel, el: control };
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      for (const s of PICKABLE) {
        let hit = false;
        try { hit = n.matches(s); } catch {}
        if (!hit) continue;
        return { sel: s, el: n };
      }
    }
    return { sel: "body", el: fdoc.body };
  }
  /** Pickable elements around the selected one, nearest parent first: [{ sel, el }]. */
  function ancestry(sel) {
    if (!fdoc || !sel || sel.startsWith("::")) return [];
    const el = pickedEl(sel);
    const out = [];
    if (!el || sel === "body") return out;
    for (let n = el.parentElement; n && n !== fdoc.documentElement; n = n.parentElement) {
      const t = findTarget(n);
      if (t.el === n && t.sel !== sel && !out.some((x) => x.sel === t.sel)) out.push(t);
    }
    if (!out.some((x) => x.sel === "body")) out.push({ sel: "body", el: fdoc.body });
    return out;
  }
  /** The selected element the user clicked, else the first match of the selector. */
  function pickedEl(sel = S.sel) {
    let ok = false;
    try { ok = !!(selPicked && selPicked.isConnected && selPicked.matches(sel)); } catch {}
    return ok ? selPicked : selElements()[0];
  }
  function selElements() {
    if (!fdoc || !S.sel || S.sel.startsWith("::")) return [];
    try { return [...fdoc.querySelectorAll(S.sel)]; } catch { return []; }
  }
  function wireFrame() {
    const toView = (e) => ({ x: cam.x + e.clientX * cam.k, y: cam.y + e.clientY * cam.k });
    fdoc.addEventListener("wheel", (e) => { const p = toView(e); onWheel(e, p.x, p.y); }, { passive: false });
    fdoc.addEventListener("mousemove", (e) => {
      if (pan) return movePan(e);
      const t = findTarget(e.target);
      if (t.el !== hoverEl) { hoverEl = t.el; hoverSel = t.sel; drawOverlays(); }
    });
    fdoc.addEventListener("mouseleave", () => { hoverEl = null; drawOverlays(); });
    fdoc.addEventListener("mousedown", (e) => {
      if (e.button === 1) { e.preventDefault(); startPan(e); return; }
      if (e.target.closest("input,button,textarea")) e.preventDefault();
    });
    fdoc.addEventListener("mouseup", endPan);
    window.addEventListener("mouseup", endPan);
    window.addEventListener("mousemove", (e) => { if (pan) movePan(e); });
    fdoc.addEventListener("click", (e) => { e.preventDefault(); if (S.tool === "move") { const t = findTarget(e.target); select(t.sel, t.el); } });
    // double-click: go one level up from what's selected (Figma's "select parent")
    fdoc.addEventListener("dblclick", (e) => { e.preventDefault(); if (S.tool !== "move") return; const up = ancestry(S.sel)[0]; if (up) select(up.sel, up.el); });
    fdoc.addEventListener("submit", (e) => e.preventDefault(), true);
    fdoc.addEventListener("scroll", scheduleOverlays, true);
    fdoc.addEventListener("pointerdown", () => closeMenu(false), true);
    fdoc.addEventListener("keydown", onKey);
    fdoc.addEventListener("keyup", onKeyUp);
    fdoc.addEventListener("dragover", (e) => { e.preventDefault(); const t = findTarget(e.target); if (t.el !== dropEl) { dropEl = t.el; hoverSel = t.sel; drawOverlays(); } });
    fdoc.addEventListener("dragleave", (e) => { if (!e.relatedTarget) { dropEl = null; drawOverlays(); } });
    fdoc.addEventListener("drop", (e) => {
      e.preventDefault();
      const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
      const t = findTarget(e.target);
      dropEl = null; drawOverlays();
      if (!files.length) return;
      uploadFiles(files).then((names) => {
        const img = names.find((n) => /\.(png|jpe?g|webp|gif|avif|svg)$/i.test(n));
        if (!img) return;
        select(t.sel);
        setProp("background", `url("./assets/${img}") center / cover no-repeat`, true);
        renderRight();
        toast(`${img}을(를) ${LABEL[t.sel] || t.sel} 배경으로 넣었습니다`);
      });
    });
  }

  // ---------------------------------------------------------------- overlays
  // Boxes keep their rect in preview coordinates, which a camera move doesn't change: panning and zooming
  // only reposition them (placeOverlays) instead of re-measuring and rebuilding them every frame.
  let ovBoxes = [];
  function placeBox(d, r, k) {
    d.style.left = r.left * k + "px"; d.style.top = r.top * k + "px";
    d.style.width = r.width * k + "px"; d.style.height = r.height * k + "px";
  }
  function placeOverlays() { for (const b of ovBoxes) placeBox(b.d, b.r, cam.k); }
  function box(el, cls) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const d = h("div", { class: "ov " + cls });
    placeBox(d, r, cam.k);
    overlays.append(d);
    const b = { d, r };
    ovBoxes.push(b);
    return b;
  }
  function drawOverlays() {
    if (!overlays) return;
    overlays.innerHTML = "";
    ovBoxes = [];
    const lbl = h("button", { type: "button", class: "flabel" + (!S.sel ? " sel" : ""), style: { left: "0px", top: "-4px" }, onclick: () => select(null) }, `T3 Code ${modeName(mode())}`);
    overlays.append(lbl);
    if (!fdoc) return;
    if (dropEl) box(dropEl, "drop");
    const els = selElements();
    // the element that was clicked gets the label and the handles, the other matches a lighter outline
    const pi = selPicked ? els.indexOf(selPicked) : -1;
    if (pi > 0) els.unshift(...els.splice(pi, 1));
    els.slice(0, 40).forEach((el, i) => {
      const b = box(el, i === 0 ? "sel" : "sel2");
      if (!b || i) return;
      b.d.append(h("span", { class: "tag" }, `${LABEL[S.sel] || S.sel}${els.length > 1 ? `  ${els.length}개` : ""}`),
        h("span", { class: "dims" }, `${Math.round(b.r.width)} × ${Math.round(b.r.height)}`),
        ...["t", "r", "b", "l"].map((c) => h("i", { class: "edge " + c, onpointerdown: (e) => startResize(e, c, el) })),
        ...["tl", "tr", "bl", "br"].map((c) => h("i", { class: "h " + c, onpointerdown: (e) => startResize(e, c, el) })));
    });
    if (hoverEl && hoverSel !== S.sel && !dropEl && S.tool === "move") {
      const b = box(hoverEl, "hover");
      if (b) b.d.append(h("span", { class: "tag" }, LABEL[hoverSel] || hoverSel));
    }
    if (snapEls.length) overlays.append(...snapEls);
  }
  /**
   * Drag a selection handle to set width/height on the selected rule (like Figma). The size is in CSS px of the
   * preview, so the mouse delta is divided by the zoom. Shift on a corner keeps the aspect ratio. The dragged edge
   * snaps to the edges and middles of nearby elements (red guide); Ctrl turns snapping off. A full-window
   * shield holds the pointer while dragging: the overlay boxes are redrawn on every change, and the preview
   * iframe would otherwise swallow the moves.
   */
  function startResize(e, dir, el) {
    if (e.button !== 0 || !S.sel) return;
    e.preventDefault(); e.stopPropagation();
    const r = el.getBoundingClientRect();
    const cs = fdoc.defaultView.getComputedStyle(el);
    const n = (p) => parseFloat(cs[p]) || 0;
    // width/height apply to the content box unless box-sizing is border-box
    const extraW = cs.boxSizing === "border-box" ? 0 : n("paddingLeft") + n("paddingRight") + n("borderLeftWidth") + n("borderRightWidth");
    const extraH = cs.boxSizing === "border-box" ? 0 : n("paddingTop") + n("paddingBottom") + n("borderTopWidth") + n("borderBottomWidth");
    const sx = e.clientX, sy = e.clientY, w0 = r.width, h0 = r.height;
    const doW = /[lr]/.test(dir), doH = /[tb]/.test(dir);
    const before = { width: getProp("width"), height: getProp("height"), translate: getProp("translate") };
    const movable = (!before.translate || /^-?[\d.]+px(?:\s+-?[\d.]+px)?$/.test(before.translate))
      && (before.translate || cs.translate === "none");
    let [offsetX, offsetY = 0] = (before.translate || "0").split(/\s+/).map(parseFloat);
    const cursor = getComputedStyle(e.currentTarget).cursor;
    const shield = h("div", { style: { position: "fixed", inset: "0", zIndex: "9999", cursor } });
    document.body.append(shield);
    shield.setPointerCapture(e.pointerId);
    let last = null, lastEv = null, ctrl = false;
    const wrap = cursorWrap(e);
    const lines = snapLines(el);
    // the dragged edge sits at this x (or y) for a width (height)
    const edgeX = (w) => (dir.includes("l") ? r.right - w : r.left + w), edgeY = (hh) => (dir.includes("t") ? r.bottom - hh : r.top + hh);
    const sizeX = (x) => (dir.includes("l") ? r.right - x : x - r.left), sizeY = (y) => (dir.includes("t") ? r.bottom - y : y - r.top);
    const move = (ev) => {
      if (ev !== lastEv && wrap.skip(ev)) return;
      lastEv = ev;
      let dx = (ev.clientX + wrap.x - sx) / cam.k, dy = (ev.clientY + wrap.y - sy) / cam.k;
      if (dir.includes("l")) dx = -dx;
      if (dir.includes("t")) dy = -dy;
      let w = Math.max(1, w0 + dx), hh = Math.max(1, h0 + dy);
      const ratio = ev.shiftKey && doW && doH && w0 > 0 && h0 > 0;
      if (ratio) { const k = Math.max(w / w0, hh / h0); w = w0 * k; hh = h0 * k; }
      // snap the dragged edge to a nearby edge or middle of the elements around it (Ctrl: no snapping, like Figma)
      let gx = null, gy = null;
      if (!ctrl) {
        const thr = 5 / cam.k;
        const sx2 = doW ? nearest(lines.x, edgeX(w), thr) : null, sy2 = doH ? nearest(lines.y, edgeY(hh), thr) : null;
        if (ratio) {
          // one axis leads, the other follows the ratio
          if (sx2 && (!sy2 || sx2.d <= sy2.d)) { w = sizeX(sx2.v); hh = h0 * (w / w0); gx = sx2; }
          else if (sy2) { hh = sizeY(sy2.v); w = w0 * (hh / h0); gy = sy2; }
        } else {
          if (sx2) { w = sizeX(sx2.v); gx = sx2; }
          if (sy2) { hh = sizeY(sy2.v); gy = sy2; }
        }
      }
      w = Math.max(1, Math.round(w)); hh = Math.max(1, Math.round(hh));
      const nr = { left: doW ? edgeX(w) : r.left, right: doW ? edgeX(w) : r.right, top: doH ? edgeY(hh) : r.top, bottom: doH ? edgeY(hh) : r.bottom };
      if (dir.includes("l")) nr.right = r.right; else if (doW) nr.left = r.left;
      if (dir.includes("t")) nr.bottom = r.bottom; else if (doH) nr.top = r.top;
      showSnap(gx, gy, nr);
      const next = [doW ? w : null, doH ? hh : null];
      if (last && next[0] === last[0] && next[1] === last[1]) return;
      last = next;
      if (doW) setPropOn(S.sel, S.selMode, "width", Math.max(0, w - extraW) + "px", false);
      if (doH) setPropOn(S.sel, S.selMode, "height", Math.max(0, hh - extraH) + "px", false);
      // Flex alignment can move either edge. Keep the opposite edge under its original coordinate.
      if (movable) {
        const actual = el.getBoundingClientRect();
        const x = doW ? (dir.includes("l") ? r.right - actual.right : r.left - actual.left) : 0;
        const y = doH ? (dir.includes("t") ? r.bottom - actual.bottom : r.top - actual.top) : 0;
        if (Math.abs(x) >= .5 || Math.abs(y) >= .5) {
          offsetX += Math.round(x); offsetY += Math.round(y);
          setProp("translate", offsetX || offsetY ? offsetX + "px " + offsetY + "px" : "", false);
        }
      }
    };
    const end = (ev, cancel) => {
      shield.remove();
      showSnap(null, null);
      window.removeEventListener("keydown", onEsc, true);
      window.removeEventListener("keyup", onCtrl, true);
      if (fdoc) { fdoc.removeEventListener("keydown", onEsc, true); fdoc.removeEventListener("keyup", onCtrl, true); }
      if (cancel) {
        if (movable) setProp("translate", before.translate, false);
        setPropOn(S.sel, S.selMode, "width", before.width, false);
        setPropOn(S.sel, S.selMode, "height", before.height, true);
      } else if (last) changed(true);
      renderRight();
    };
    // Ctrl pressed or let go mid-drag switches snapping at once, without waiting for the mouse to move
    const onCtrl = (ev) => { if (ev.key === "Control") { ctrl = ev.type === "keydown"; if (lastEv) move(lastEv); } };
    const onEsc = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); end(ev, true); } else onCtrl(ev); };
    ctrl = e.ctrlKey;
    shield.addEventListener("pointermove", move);
    shield.addEventListener("pointerup", (ev) => end(ev, false));
    shield.addEventListener("lostpointercapture", () => { if (shield.isConnected) end(null, false); });
    // Esc cancels; focus may be in the preview iframe, so listen there too
    window.addEventListener("keydown", onEsc, true);
    fdoc.addEventListener("keydown", onEsc, true);
    window.addEventListener("keyup", onCtrl, true);
    fdoc.addEventListener("keyup", onCtrl, true);
  }
  /**
   * Lines a resized edge snaps to: the left/right/middle (x) and top/bottom/middle (y) of the elements around
   * the one being resized (its ancestors a few levels up and their children), each with its box for the guide.
   */
  function snapLines(el) {
    const x = [], y = [], seen = new Set();
    const add = (o) => {
      if (!o || seen.has(o) || o === el || el.contains(o) || o === fdoc.documentElement) return;
      seen.add(o);
      const b = o.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0) return;
      x.push({ v: b.left, b }, { v: b.right, b }, { v: b.left + b.width / 2, b });
      y.push({ v: b.top, b }, { v: b.bottom, b }, { v: b.top + b.height / 2, b });
    };
    let p = el.parentElement;
    for (let i = 0; p && p !== fdoc.body && i < 4 && seen.size < 400; i++, p = p.parentElement) {
      add(p);
      for (const c of p.children) add(c);
    }
    return { x, y };
  }
  function nearest(list, v, thr) {
    let best = null;
    for (const l of list) { const d = Math.abs(l.v - v); if (d <= thr && (!best || d < best.d)) best = { ...l, d }; }
    return best;
  }
  // the red snap guides (Figma style); drawOverlays clears the layer, so it puts these back
  let snapEls = [];
  function showSnap(gx, gy, nr) {
    for (const g of snapEls) g.remove();
    snapEls = [];
    if (!overlays) return;
    const k = cam.k;
    if (gx) {
      const t = Math.min(nr.top, gx.b.top), b = Math.max(nr.bottom, gx.b.bottom);
      snapEls.push(h("i", { class: "snapline v", style: { left: gx.v * k + "px", top: t * k + "px", height: (b - t) * k + "px" } }));
    }
    if (gy) {
      const l = Math.min(nr.left, gy.b.left), rr = Math.max(nr.right, gy.b.right);
      snapEls.push(h("i", { class: "snapline h", style: { top: gy.v * k + "px", left: l * k + "px", width: (rr - l) * k + "px" } }));
    }
    overlays.append(...snapEls);
  }
  function beam() {
    if (!overlays || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const b = h("div", { class: "beam", style: { left: "-3px", top: "-3px", width: W * cam.k + 6 + "px", height: H * cam.k + 6 + "px" } });
    overlays.append(b);
    setTimeout(() => b.remove(), 1600);
  }
  let selPicked = null; // the exact element clicked (a selector can match many)
  function select(sel, el) {
    if (sel === PROMPT_HINT) { sel = PROMPT_TEXT; el = fdoc?.querySelector(sel); }
    if (el !== undefined) selPicked = el;
    if (sel === S.sel) return;
    S.sel = sel;
    for (const k in sidesOpen) delete sidesOpen[k];
    // picking an element brings its properties up when the color roles share their dock
    const dw = S.place.design;
    if (sel && !PANEL && dw !== "window" && S.dockTab[dw] === "roles") { S.dockTab[dw] = "design"; dockHead(dw); }
    persist(); closePop();
    drawOverlays(); renderLeftBody(); renderRight();
  }

  // ---------------------------------------------------------------- floating toolbar + zoom menu
  function renderToolbar() {
    const t = $("#toolbar");
    if (!t) return;
    const bar = h("div", { class: "toolbar", role: "toolbar", "aria-label": "캔버스 도구" },
      iconBtn("focus-2", "이동 및 선택", () => setTool("move"), { kbd: "V", pressed: S.tool === "move", fk: "tool-move" }),
      iconBtn("hand-stop", "손 도구", () => setTool("hand"), { kbd: "H", pressed: S.tool === "hand", fk: "tool-hand" }),
      h("span", { class: "sep" }),
      h("span", { class: "preview-source", "data-tip": S.realPreview ? "설치된 T3 Code의 스타일과 예제 데이터를 사용해요" : "T3 Code 스타일을 찾지 못해 기본 예제를 표시해요" }, S.realPreview ? "T3 스타일" : "모의 화면"),
      radios("미리보기 모드", [["dark", "다크", "moon"], ["light", "라이트", "sun"]], mode(), setPreview, { iconOnly: true }),
      h("span", { class: "sep" }),
      iconBtn("minus", "축소", () => zoomCenter(zk() / 1.25), { kbd: "-" }),
      h("button", { type: "button", class: "zoomval", id: "zoomval", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": "확대 비율", onclick: (e) => openZoomMenu(e.currentTarget) },
        Math.round(cam.k * 100) + "%", ic("chevron-down", 12)),
      iconBtn("plus", "확대", () => zoomCenter(zk() * 1.25), { kbd: "+" }));
    roving(bar, "button:not([role=radio]), [role=radio][tabindex='0']");
    t.replaceWith(Object.assign(bar, { id: "toolbar" }));
  }
  let menuEl = null;
  function closeMenu(refocus) { if (!menuEl) return; const a = menuEl._anchor; menuEl.remove(); menuEl = null; a.setAttribute("aria-expanded", "false"); if (refocus) a.focus(); }
  function openZoomMenu(anchor) {
    if (menuEl) return closeMenu(true);
    const item = (label, kbd, fn) => h("button", { type: "button", role: "menuitem", tabindex: "-1", onclick: () => { closeMenu(true); fn(); } }, label, kbd ? h("kbd", {}, kbd) : null);
    menuEl = h("div", { class: "menu", role: "menu", "aria-label": "확대 비율" },
      item("확대", "+", () => zoomCenter(zk() * 1.25)), item("축소", "-", () => zoomCenter(zk() / 1.25)),
      h("hr"), item("화면에 맞추기", "Shift+1", fit), item("선택한 요소로", "Shift+2", zoomToSelection),
      h("hr"), item("50%", null, () => zoomCenter(0.5)), item("100%", "Shift+0", () => zoomCenter(1)), item("200%", null, () => zoomCenter(2)));
    menuEl._anchor = anchor;
    document.body.append(menuEl);
    const r = anchor.getBoundingClientRect();
    menuEl.style.left = clamp(r.left + r.width / 2 - menuEl.offsetWidth / 2, 8, innerWidth - menuEl.offsetWidth - 8) + "px";
    menuEl.style.top = Math.max(8, r.top - menuEl.offsetHeight - 8) + "px";
    anchor.setAttribute("aria-expanded", "true");
    roving(menuEl, "[role=menuitem]", { vertical: true });
    menuEl.addEventListener("keydown", (e) => { if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenu(true); } });
    menuEl.querySelector("[role=menuitem]").focus();
    setTimeout(() => document.addEventListener("pointerdown", function out(e) { if (menuEl && !menuEl.contains(e.target)) { closeMenu(false); } document.removeEventListener("pointerdown", out, true); }, true));
  }
  function acceptModel(model) {
    const previous = S.model?.meta.appearance;
    S.model = model;
    if (previous !== model.meta.appearance) {
      S.preview = model.meta.appearance;
      if (!PANEL) persist();
    }
  }
  function setPreview(m) { S.preview = m; persist(); renderFrameCss(); renderToolbar(); renderRight(); drawOverlays(); }

  // ================================================================ top bar
  const COMPOSER = '[data-slot="composer-host"]';
  const COMPOSER_EDGE = ':is([data-slot="composer-host"], [data-chat-composer-main-surface])::after';
  const COMPOSER_INNER = '[data-slot="composer-host"] :is([data-chat-composer-main-surface], [data-chat-composer-surface])';
  // The glass background moves from the shell to the host with a context row.
  const COMPOSER_GLASS = ':is([data-slot="composer-shell"], [data-slot="composer-host"])::before';
  const COMPOSER_SPACE = '[data-slot="composer-host"] [data-chat-composer-main-surface]';
  const composerParts = [COMPOSER_EDGE, COMPOSER_INNER, COMPOSER_GLASS, COMPOSER_SPACE];
  const strokeLayer = sel => `:is(${sel})::after`;
  const strokeMask = "linear-gradient(#fff 0 0) padding-box, linear-gradient(#fff 0 0)";
  const layoutProps = /^(?:translate|transform|scale|rotate|position|top|right|bottom|left|inset(?:-.+)?|(?:min-|max-)?(?:width|height)|margin(?:-.+)?|padding(?:-.+)?|gap|row-gap|column-gap|flex(?:-.+)?|align-self|justify-self|order|z-index|box-sizing|overflow(?:-.+)?)$/;
  function resetDesign(scope) {
    const messages = {
      element: "선택한 요소의 현재 모드 스타일을 초기화하시겠습니까?",
      layout: "모든 모드의 디자이너 위치·크기·여백과 배치 속성을 초기화하시겠습니까? 색상과 테두리는 유지됩니다.",
      all: "디자이너 스타일, 색 역할, 구문 강조를 기본값으로 초기화하시겠습니까? 테마 정보, 직접 작성한 CSS와 이미지 파일은 유지됩니다."
    };
    if (!confirm(messages[scope] + "\n실행 취소로 되돌릴 수 있습니다.")) return;
    if (scope === "all") {
      S.model.rules = [];
      for (const m of ["dark", "light"]) {
        if (m === S.model.meta.appearance || Object.keys(S.model.colors[m] || {}).length) S.model.colors[m] = { ...DATA.STOCK[m] };
      }
      delete S.model.syntax;
      S.model.important = false;
    } else if (scope === "element") {
      const current = rule();
      S.model.rules = S.model.rules.filter(r => r !== current &&
        !(r.sel === strokeLayer(S.sel) && r.mode === S.selMode && r.props.some(([p]) => p === "--studio-stroke-gradient")) &&
        !(linkedRule(S.sel, r) && r.mode === S.selMode) &&
        !(S.sel === COMPOSER && composerParts.includes(r.sel) && r.mode === S.selMode));
    } else {
      for (const r of S.model.rules) {
        for (let i = r.props.length - 1; i >= 0; i--) {
          if (r.props.some(([p]) => p === "--studio-stroke-gradient") && ["position", "inset", "box-sizing"].includes(r.props[i][0])) continue;
          if (!layoutProps.test(r.props[i][0])) continue;
          if (r.sel === COMPOSER_SPACE && r.props[i][0] === "padding" && r.props.some(([p]) => p === "--studio-edge-space")) continue;
          if (r.sel === COMPOSER_EDGE && r.props[i][0] === "inset" && r.props.some(([p]) => p === "--studio-stroke-position")) continue;
          r.props.splice(i, 1);
          r.priority?.splice(i, 1);
        }
      }
      S.model.rules = S.model.rules.filter(r => r.props.length || r.target);
    }
    changed(true); renderAll();
  }
  async function toggleLive() {
    const live = S.built?.live === false;
    const result = await request({ type: "live", live });
    if (result?.type === "built" && !result.ok && live) return toast(result.message, "err");
    if (result?.type === "built") toast(live ? "실시간 반영을 켰습니다." : "작업 파일만 저장합니다. T3 Code에는 마지막으로 반영한 테마가 유지됩니다.");
  }
  function openFileMenu(anchor) {
    if (menuEl) return closeMenu(true);
    const item = (label, fn, disabled = false) => h("button", { type: "button", role: "menuitem", tabindex: "-1", disabled,
      onclick: () => { closeMenu(true); fn(); } }, label);
    const history = type => { flush(); bridge.send({ type }); };
    const menu = menuEl = h("div", { class: "menu", role: "menu", "aria-label": "파일" },
      item("실행 취소", () => history("undo")), item("다시 실행", () => history("redo")), h("hr"),
      item(CFG.isolated ? (S.built?.live === false ? "테스트 JSON 저장 켜기" : "테스트 JSON 저장 끄기") : S.built?.live === false ? "실시간 반영 켜기" : "실시간 반영 끄기", toggleLive), h("hr"),
      item("선택한 요소 초기화…", () => resetDesign("element"), !S.sel || (!rule() && !(S.sel === COMPOSER && composerParts.some(p => rule(p))) &&
        !S.model.rules.some(r => r.mode === S.selMode && linkedRule(S.sel, r)))),
      item("전체 배치 초기화…", () => resetDesign("layout")),
      item("디자이너 전체 초기화…", () => resetDesign("all")),
      item("화면에 맞추기", fit));
    menu._anchor = anchor;
    document.body.append(menu);
    const rect = anchor.getBoundingClientRect();
    menu.style.maxHeight = Math.max(0, innerHeight - rect.bottom - 12) + "px";
    menu.style.left = Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = rect.bottom + 4 + "px";
    anchor.setAttribute("aria-expanded", "true");
    roving(menu, "[role=menuitem]", { vertical: true });
    menu.addEventListener("keydown", e => {
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
    });
    menu.firstChild.focus();
    document.addEventListener("pointerdown", e => {
      if (menuEl === menu && !menu.contains(e.target) && !anchor.contains(e.target)) closeMenu(false);
    }, { once: true, capture: true });
  }

  let applyBusy = false;
  function renderTop() {
    const t = $("#top");
    if (!t) return;
    t.innerHTML = "";
    const live = isLive();
    const apply = CFG.isolated ? h("span", { class: "btn", "data-tip": "테스트 폴더에만 저장하며 실제 T3 Code에 적용하지 않아요." }, "격리 테스트") : live
      ? h("button", { type: "button", class: "btn live", id: "applyBtn", "data-tip": "T3 Code가 지금 이 테마를 쓰고 있어요. 고치는 대로 앱이 바로 바뀌어요", onclick: () => doApply(apply) }, ic("circle-check", 16), "T3 Code에 실시간 반영 중")
      : h("button", { type: "button", class: "btn primary", id: "applyBtn", "data-tip": "이 테마를 T3 Code의 현재 테마로 바꿔요. 그다음부터는 고치는 대로 바로 반영돼요", onclick: () => doApply(apply) }, ic("rocket", 16), "T3 Code에 적용");
    t.append(...[
      h("button", { type: "button", class: "btn ghost", "aria-haspopup": "menu", "aria-expanded": "false", onclick: e => openFileMenu(e.currentTarget) }, "파일", ic("chevron-down", 12)),
      Object.assign(h("div", { class: "logo", "aria-hidden": "true" }), { innerHTML: CFG.logoSvg || "" }),
      h("div", { class: "doc" }, h("b", {}, S.model.meta.name || S.model.meta.id || "이름 없는 테마"), h("span", {}, S.model.meta.id ? `${S.model.meta.id}.json` : "id를 정해 주세요")),
      h("div", { class: "spacer" }),
      iconBtn("arrow-back-up", "실행 취소", () => { flush(); bridge.send({ type: "undo" }); }, { kbd: "Ctrl+Z" }),
      iconBtn("arrow-forward-up", "다시 실행", () => { flush(); bridge.send({ type: "redo" }); }, { kbd: "Ctrl+Shift+Z" }),
      h("button", { type: "button", id: "status", class: "status " + S.status.kind, "data-tip": "문제 목록 열기", onclick: () => showTab("problems") },
        h("i", { "aria-hidden": "true" }), h("span", {}, S.status.text)),
      h("button", { type: "button", class: "btn ghost", "data-tip": "테마 파일 전체를 코드로 보고 고쳐요", "aria-pressed": String(isShown("code") || S.place.code === "window"), onclick: () => { if (S.place.code === "bottom" && isShown("code")) { S.drawerOpen = false; persist(); renderDocks(); renderTop(); } else openCode(); } }, ic("code", 16), "코드"),
      S.built?.live === false ? h("button", { class: "btn", onclick: toggleLive, "data-tip": "현재 작업을 T3 Code 테마 폴더에 반영하고 자동 갱신을 다시 시작해요" }, "실시간 반영 켜기") : apply].filter(Boolean));
    renderBanner();
    notifyShell();
  }
  async function doApply(btn) {
    if (CFG.isolated || applyBusy) return;
    applyBusy = true; flush();
    btn.disabled = true;
    const res = await request({ type: "apply" });
    btn.disabled = false; applyBusy = false;
    if (res && res.type === "toast" && res.kind !== "err") {
      S.active = S.model.meta.id;
      beam();
      renderTop(); renderBanner();
    }
  }
  const isLive = () => S.built?.live !== false && !!(S.model && S.active && S.active === S.model.meta.id);

  // "your edits aren't visible in T3 Code yet" — the most common confusion
  let bannerDismissed = false;
  function renderBanner() {
    const host = $("#banner");
    if (!host) return;
    host.innerHTML = "";
    if (CFG.isolated || S.built?.live === false || bannerDismissed || S.active === undefined || isLive() || !S.model) return;
    const msg = S.active
      ? h("span", {}, "지금 T3 Code는 ", h("b", {}, S.active), " 테마를 쓰고 있어서, 여기서 고친 내용이 앱에는 보이지 않습니다.")
      : h("span", {}, "이 테마를 T3 Code에 적용하면 고치는 대로 앱에 바로 보입니다.");
    host.append(h("div", { class: "banner", role: "status" }, ic("alert-circle", 16), msg,
      h("button", { type: "button", class: "btn primary small", onclick: (e) => doApply(e.currentTarget) }, ic("rocket", 14), "이 테마 적용"),
      iconBtn("x", "닫기", () => { bannerDismissed = true; renderBanner(); }, { size: 14 })));
  }

  // ================================================================ layers and assets
  /** Re-draw the layers and assets tabs wherever they are on screen. */
  function renderLeftBody() { refreshTab("layers"); refreshTab("assets"); }

  // ---------------------------------------------------------------- layers tree
  let layersKey = null;
  const styledKey = () => JSON.stringify(S.model.rules.map((r) => [r.sel, r.props.length > 0]));
  function renderLayers(p) {
    layersKey = styledKey();
    const q = S.layerFilter.trim().toLowerCase();
    const search = h("input", { type: "search", placeholder: "레이어 찾기", "aria-label": "레이어 찾기", value: S.layerFilter, "data-fk": "layer-search" });
    search.addEventListener("input", () => { S.layerFilter = search.value; renderLeftBody(); });
    search.addEventListener("keydown", (e) => { if (e.key === "ArrowDown") { e.preventDefault(); const f = p.querySelector("[role=treeitem]"); if (f) f.focus(); } });
    p.append(h("label", { class: "search" }, ic("search", 14), search));

    const tree = h("div", { class: "tree", role: "tree", "aria-label": "레이어" });
    const items = [];
    const styled = (s) => S.model.rules.some((r) => (r.sel === s || r.sel === TEXT_IN[s]) && r.props.length);
    let hiddenCount = 0;
    items.push({ key: "__theme", level: 1, label: "테마 (색, 프리셋)", icon: "palette", sel: null });
    for (const [g, icon, sels] of GROUPS) {
      const kids = sels.filter((s) => !q || s.toLowerCase().includes(q) || (LABEL[s] || "").toLowerCase().includes(q));
      if (q && !kids.length && !g.includes(q)) continue;
      const open = q ? true : !S.collapsed.has(g);
      items.push({ key: "g:" + g, level: 1, label: g, icon, group: g, open });
      if (!open) continue;
      for (const s of (q ? kids : sels)) {
        let absent = false;
        if (fdoc && s !== "body" && !s.startsWith("::")) { try { absent = !fdoc.querySelector(s); } catch {} }
        // elements the preview doesn't show only clutter the list; keep them when styled or searched for
        if (absent && !q && !S.showAbsent && !styled(s) && s !== S.sel) { hiddenCount++; continue; }
        items.push({ key: "s:" + s, level: 2, label: LABEL[s] || s, icon: s === "body" ? "typography" : "box", sel: s, absent, styled: styled(s), parent: "g:" + g });
      }
    }
    const current = S.sel ? "s:" + (S.sel === PROMPT_HINT ? PROMPT_TEXT : S.sel) : "__theme";
    const focusKey = items.some((i) => i.key === current) ? current : items[0].key;
    for (const it of items) {
      const isSel = it.key === current;
      const el = h("div", {
        class: `ti${it.group ? " group" : ""}${it.absent ? " absent" : ""}`, role: "treeitem", "aria-level": it.level,
        "aria-selected": it.group ? null : String(isSel), "aria-expanded": it.group ? String(it.open) : null,
        tabindex: it.key === focusKey ? "0" : "-1", "data-fk": "tree-" + it.key, "data-key": it.key, style: { "--depth": it.level - 1 },
        "data-tip": it.absent ? "미리보기에는 없지만 실제 앱에는 적용돼요" : null,
      },
      h("span", { class: "tw" }, it.group ? ic(it.open ? "chevron-down" : "chevron-right", 12) : ic(it.icon, 14)),
      it.group ? ic(it.icon, 14) : null,
      h("span", { class: "nm" }, it.label),
      it.meta ? h("span", { class: "muted" }, it.meta) : null,
      it.styled ? h("span", { class: "dot", "aria-label": "스타일 있음", role: "img" }) : null);
      el._item = it;
      el.addEventListener("click", () => activate(it));
      tree.append(el);
    }
    function activate(it) {
      if (it.group) { it.open ? S.collapsed.add(it.group) : S.collapsed.delete(it.group); persist(); renderLeftBody(); }
      else select(it.sel, null);
    }
    tree.addEventListener("keydown", (e) => {
      const all = [...tree.querySelectorAll("[role=treeitem]")];
      const i = all.indexOf(document.activeElement);
      if (i < 0) return;
      const it = all[i]._item;
      const go = (el) => { if (el) { e.preventDefault(); all.forEach((x) => x.setAttribute("tabindex", "-1")); el.setAttribute("tabindex", "0"); el.focus(); } };
      switch (e.key) {
        case "ArrowDown": go(all[i + 1]); break;
        case "ArrowUp": i === 0 ? (e.preventDefault(), search.focus()) : go(all[i - 1]); break;
        case "Home": go(all[0]); break;
        case "End": go(all[all.length - 1]); break;
        case "ArrowRight": e.preventDefault(); if (it.group && !it.open) activate(it); else if (it.group) go(all[i + 1]); break;
        case "ArrowLeft": e.preventDefault(); if (it.group && it.open) activate(it); else if (it.parent) go(tree.querySelector(`[data-key="${CSS.escape(it.parent)}"]`)); break;
        case "Enter": case " ": e.preventDefault(); activate(it); break;
      }
    });
    p.append(tree);
    if (hiddenCount || S.showAbsent) {
      p.append(h("button", { type: "button", class: "linkbtn", "data-fk": "show-absent", onclick: () => { S.showAbsent = !S.showAbsent; persist(); renderLeftBody(); } },
        S.showAbsent ? "미리보기에 없는 요소 숨기기" : `미리보기에 없는 요소 ${hiddenCount}개 더 보기`));
      if (S.showAbsent) p.append(h("p", { class: "hint", style: { padding: "0 12px" } }, "흐린 항목은 미리보기 화면에 없지만, 스타일을 주면 실제 앱에는 적용돼요."));
    }
  }

  // ---------------------------------------------------------------- assets
  function readB64(file) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(file); });
  }
  const rasterImage = /\.(png|jpe?g|webp|avif)$/i;
  async function optimizeImage(file, background = false) {
    if (!file) return;
    if (!rasterImage.test(file.name) || file.size > 32 * 1024 * 1024) {
      toast("32MB 이하의 PNG, JPG, WebP, AVIF 이미지를 선택해 주세요.", "err");
      return;
    }
    const source = new Image();
    source.src = URL.createObjectURL(file);
    try { await source.decode(); }
    catch { toast("이미지를 읽지 못했습니다.", "err"); return; }
    finally { URL.revokeObjectURL(source.src); }
    const width = source.naturalWidth, height = source.naturalHeight;
    const max = Math.max(width, height);
    const limit = (background ? 16 : 8) * 1024 * 1024;
    const result = h("img", { alt: "최적화 결과" });
    source.alt = "원본";
    const info = h("div", { class: "hint", role: "status" });
    const edge = h("input", { type: "number", min: 1, max, value: Math.min(max, background ? 2560 : 1024) });
    const quality = h("input", { type: "range", min: 1, max: 100, value: 82 });
    const percent = h("output", {}, "82%");
    const format = h("select", {}, ...["WebP", "PNG", "JPEG"].map(x => h("option", {}, x)));
    const dialog = h("dialog", { class: "optimize-image", "aria-label": "이미지 최적화" });
    let timer, revision = 0, output, url;
    const close = () => dialog.close();
    const save = h("button", { class: "btn primary", disabled: true, onclick: async () => {
      if (!output) return;
      const selected = output;
      close();
      if (background) await saveBackground(selected);
      else await uploadFiles([selected]);
    } }, background ? "배경으로 저장" : "새 에셋으로 추가");
    const summary = h("figcaption");
    function schedule() {
      const id = ++revision;
      clearTimeout(timer);
      save.disabled = true;
      output = null;
      quality.disabled = format.value === "PNG";
      percent.textContent = quality.disabled ? "무손실" : quality.value + "%";
      if (!edge.value || !edge.validity.valid) {
        info.textContent = "긴 변을 1~" + max + "px 사이로 입력해 주세요.";
        return;
      }
      info.textContent = "이미지를 변환하고 있습니다.";
      timer = setTimeout(async () => {
        const ratio = Number(edge.value) / max;
        const w = Math.max(1, Math.round(width * ratio)), hgt = Math.max(1, Math.round(height * ratio));
        const mime = "image/" + format.value.toLowerCase();
        try {
          if (w * hgt > 24000000 || Math.max(w, hgt) > 16383) throw Error("해상도가 너무 큽니다. 긴 변을 줄여 주세요.");
          const canvas = document.createElement("canvas");
          canvas.width = w; canvas.height = hgt;
          const ctx = canvas.getContext("2d");
          if (mime === "image/jpeg") { ctx.fillStyle = "white"; ctx.fillRect(0, 0, w, hgt); }
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(source, 0, 0, w, hgt);
          const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, +quality.value / 100));
          if (id !== revision) return;
          if (!blob || blob.type !== mime) throw Error("이 환경에서는 해당 형식으로 변환할 수 없습니다. 다른 형식을 선택해 주세요.");
          if (url) URL.revokeObjectURL(url);
          result.src = url = URL.createObjectURL(blob);
          const ext = mime === "image/jpeg" ? "jpg" : mime.slice(6);
          output = new File([blob], file.name.replace(rasterImage, "-optimized." + ext), { type: mime });
          const change = Math.round((1 - blob.size / file.size) * 100);
          summary.textContent = w + " × " + hgt + " · " + kb(blob.size) + " · " + Math.abs(change) + "% " + (change >= 0 ? "감소" : "증가");
          const stats = S.built?.stats;
          const cost = 4 * Math.ceil(blob.size / 3) + 13 + mime.length;
          const remaining = (stats?.limit ?? 100000) - (stats?.cssChars || 0) - cost;
          info.textContent = background ? "별도 배경 파일은 CSS 용량에 포함되지 않아요." :
            "CSS에 한 번 넣으면 약 " + cost.toLocaleString() + "자 · " + Math.abs(remaining).toLocaleString() + (remaining < 0 ? "자 초과" : "자 남음");
          info.style.color = (!background && remaining < 0) || blob.size > limit ? "var(--warn)" : "";
          if (blob.size > limit) info.textContent += " 저장 한도를 초과했습니다. 크기를 줄여 주세요.";
          save.disabled = blob.size > limit;
        } catch (err) {
          if (id === revision) info.textContent = err.message;
        }
      }, 120);
    }
    dialog.append(h("div", { class: "row" }, h("strong", {}, "이미지 최적화"), h("span", { class: "spacer" }), iconBtn("x", "닫기", close)),
      h("div", { class: "grid2" },
        h("figure", {}, source, h("figcaption", {}, "원본 " + width + " × " + height + " · " + kb(file.size))),
        h("figure", {}, result, summary)),
      h("div", { class: "grid2" }, h("label", {}, "형식", format), h("label", {}, "긴 변 (px)", edge)),
      h("label", {}, "품질", quality, percent), info,
      h("p", { class: "hint" }, "원본 파일은 유지돼요. 애니메이션은 정지 이미지로, JPEG의 투명한 부분은 흰색으로 저장돼요." +
        (background ? " 저장하면 현재 테마 배경을 교체해요." : " 추가한 뒤 사용할 요소에 지정해 주세요.")),
      h("div", { class: "row" }, h("span", { class: "spacer" }),
        h("button", { class: "btn ghost", onclick: close }, "취소"), save));
    dialog.oninput = schedule;
    dialog.onkeydown = e => e.stopPropagation();
    dialog.onclose = () => {
      ++revision; clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
      dialog.remove();
    };
    document.body.append(dialog);
    dialog.showModal();
    schedule();
  }
  async function saveBackground(file) {
    bridge.send({ type: "setBackground", name: file.name, data: await readB64(file) });
  }
  async function uploadFiles(files) {
    const names = [];
    for (const f of files) {
      if (f.size > 8 * 1024 * 1024) { toast(`${f.name}은(는) 8MB가 넘습니다. 큰 사진은 테마 배경 이미지로 넣어 주세요`, "err"); continue; }
      const res = await request({ type: "addAsset", name: f.name, data: await readB64(f) });
      if (res && res.added) names.push(res.added);
    }
    if (names.length) toast(`에셋 ${names.length}개를 추가했습니다`);
    return names;
  }
  function pickFiles(accept, onFiles, multiple = true) {
    const i = h("input", { type: "file", accept, multiple, style: { display: "none" } });
    i.addEventListener("change", () => { onFiles([...i.files]); i.remove(); });
    document.body.append(i);
    i.click();
  }
  const usedChars = (name) => ((S.built && S.built.stats && S.built.stats.assets || []).find((x) => x.path.replace(/^\.\//, "") === "assets/" + name) || {}).chars || 0;
  const assetUrl = (a) => S.assetBase + "assets/" + encodeURIComponent(a.name);
  const uiFonts = new Set();
  function ensureUiFont(a) {
    if (uiFonts.has(a.name)) return;
    uiFonts.add(a.name);
    document.head.append(h("style", {}, `@font-face{font-family:"__asset_${a.name}";src:url("${assetUrl(a)}")}`));
  }
  function renderAssets(p) {
    const drop = h("button", { type: "button", class: "drop", "data-fk": "asset-drop", onclick: () => pickFiles(".png,.jpg,.jpeg,.webp,.gif,.avif,.svg,.woff2,.woff,.ttf,.otf", uploadFiles) },
      ic("upload", 20), h("span", {}, "이미지나 폰트를 끌어다 놓거나 클릭해서 추가"), h("small", { class: "muted" }, "png jpg jpeg webp gif avif svg · woff2 woff ttf otf"));
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); uploadFiles([...e.dataTransfer.files]); });
    const optimize = background => pickFiles(".jpg,.jpeg,.png,.webp,.avif", ([file]) => optimizeImage(file, background), false);
    p.append(drop, h("button", { class: "btn optimize-add", onclick: () => optimize(false) }, "이미지 최적화 후 추가…"));

    // CSS budget (Tremor CategoryBar)
    const st = (S.built && S.built.stats) || { cssChars: 0, limit: 100000, assetChars: 0 };
    const pa = st.assetChars / st.limit * 100, pc = Math.max(0, st.cssChars - st.assetChars) / st.limit * 100;
    const left = Math.max(0, st.limit - st.cssChars);
    p.append(h("div", { class: "budget", role: "group", "aria-label": "CSS 사용량" },
      h("div", { class: "head" }, h("span", { class: "muted" }, "CSS 사용량"), h("span", {}, h("b", {}, st.cssChars.toLocaleString()), h("span", { class: "muted" }, ` / ${st.limit.toLocaleString()}자`))),
      h("div", { class: "catbar", role: "meter", "aria-valuemin": "0", "aria-valuemax": String(st.limit), "aria-valuenow": String(st.cssChars), "aria-label": "CSS 사용량" },
        pa > 0 ? h("i", { class: "a", style: { width: Math.min(100, pa) + "%" } }) : null,
        pc > 0 ? h("i", { class: "c", style: { width: Math.min(100 - pa, pc) + "%" } }) : null,
        h("i", { class: "r" })),
      h("div", { class: "legend" },
        h("span", { style: { "--c": "var(--purple)" } }, `에셋 ${st.assetChars.toLocaleString()}`),
        h("span", { style: { "--c": "var(--blue)" } }, `스타일 ${Math.max(0, st.cssChars - st.assetChars).toLocaleString()}`),
        h("span", { style: { "--c": "#4a4a4a" } }, `남음 ${left.toLocaleString()}`)),
      st.cssChars > st.limit * 0.8 ? h("p", { class: "hint", style: { color: "var(--warn)" } }, "한도에 가깝습니다. 큰 이미지는 WebP로 줄이거나 테마 배경 이미지로 옮겨 주세요.") : null));

    // assets (Tremor BarList)
    const list = S.assets.map((a) => ({ ...a, used: usedChars(a.name) })).sort((x, y) => (y.used - x.used) || (y.size - x.size));
    if (!list.length) p.append(h("p", { class: "empty" }, "아직 에셋이 없어요. 캔버스의 요소 위에 이미지를 바로 끌어다 놓아도 돼요."));
    const max = Math.max(1, ...list.map((a) => a.used || a.estChars));
    const bl = h("div", { class: "barlist", role: "list", "aria-label": "에셋" });
    for (const a of list) {
      if (a.kind === "font") ensureUiFont(a);
      const fam = S.model.fonts.find((f) => f.src === a.rel);
      const acts = [];
      if (a.kind === "image" && rasterImage.test(a.name)) acts.push(iconBtn("adjustments-horizontal", "이미지 최적화", async () => {
        try {
          const response = await fetch(assetUrl(a));
          if (!response.ok) throw Error();
          const blob = await response.blob();
          await optimizeImage(new File([blob], a.name, { type: blob.type }));
        } catch { toast("원본 에셋을 읽지 못했습니다.", "err"); }
      }, { size: 14 }));
      if (a.kind === "image") acts.push(iconBtn("brush", S.sel ? "선택한 요소의 채우기로 쓰기" : "요소를 먼저 선택해 주세요", () => { setProp("background", `url("${a.rel}") center / cover no-repeat`, true); renderRight(); }, { disabled: !S.sel, size: 14 }));
      if (a.kind === "font") acts.push(fam
        ? iconBtn("letter-case", S.sel ? `${fam.family} 글꼴 적용` : "요소를 먼저 선택해 주세요", () => { setProp("font-family", `"${fam.family}", system-ui, sans-serif`, true); renderRight(); }, { disabled: !S.sel, size: 14 })
        : iconBtn("file-typography", "글꼴로 등록", () => { S.model.fonts.push({ family: a.name.replace(/\.[^.]+$/, ""), src: a.rel }); changed(true); renderLeftBody(); renderRight(); }, { size: 14 }));
      acts.push(iconBtn("trash", "에셋 삭제", () => {
        if (a.used && !confirm(`${a.name}은(는) 테마에서 쓰는 중입니다. 지우면 그 부분이 비게 됩니다. 지우시겠습니까?`)) return;
        if (fam) { S.model.fonts = S.model.fonts.filter((f) => f.src !== a.rel); changed(true); }
        bridge.send({ type: "deleteAsset", name: a.name });
      }, { size: 14 }));
      bl.append(h("div", { class: "bl", role: "listitem" },
        h("i", { class: "fillbar", style: { width: `calc(${((a.used || a.estChars) / max) * 100}% - 8px)`, opacity: a.used ? 1 : 0.4 } }),
        a.kind === "image" ? h("span", { class: "thumb", style: { backgroundImage: `url("${assetUrl(a)}")` }, role: "img", "aria-label": a.name }) : h("span", { class: "thumb", style: { fontFamily: `"__asset_${a.name}"` }, "aria-hidden": "true" }, "Aa"),
        h("span", { class: "info" }, h("b", { title: a.name }, a.name), h("small", {}, `${kb(a.size)}, ${a.used ? "사용 중" : "안 씀"}`)),
        h("span", { class: "v" }, a.used ? `${a.used.toLocaleString()}자` : `약 ${a.estChars.toLocaleString()}자`),
        h("span", { class: "acts" }, acts)));
    }
    p.append(bl);

    // theme background image: pick it, or drop an image file on the box
    const paused = S.built?.live === false;
    const BG_EXT = /\.(jpe?g|png|webp)$/i;
    const setBg = async (f) => {
      if (!f) return;
      if (paused) return toast("배경 이미지를 변경하려면 실시간 반영을 켜 주세요.");
      if (!BG_EXT.test(f.name)) { toast("배경 이미지는 JPG, PNG, WebP만 쓸 수 있습니다", "err"); return; }
      if (f.size > 16 * 1024 * 1024) { toast("배경 이미지는 16MB까지 쓸 수 있습니다", "err"); return; }
      await saveBackground(f);
    };
    const pickBg = () => pickFiles(".jpg,.jpeg,.png,.webp", ([f]) => setBg(f), false);
    const bgbox = h("button", { type: "button", disabled: paused, class: "bgbox" + (S.bgUrl ? " has" : ""), title: "이미지를 끌어다 놓거나 눌러서 고르세요", style: S.bgUrl ? { backgroundImage: `url("${S.bgUrl}")`, margin: 0 } : { margin: 0 }, onclick: pickBg },
      h("span", {}, S.bgUrl ? "끌어다 놓아 바꾸기" : "이미지를 여기에 끌어다 놓기"));
    bgbox.addEventListener("dragover", (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; bgbox.classList.add("over"); });
    bgbox.addEventListener("dragleave", () => bgbox.classList.remove("over"));
    bgbox.addEventListener("drop", (e) => { e.preventDefault(); bgbox.classList.remove("over"); const fs = [...((e.dataTransfer && e.dataTransfer.files) || [])]; setBg(fs.find((f) => BG_EXT.test(f.name)) || fs[0]); });
    p.append(h("div", { class: "sec", style: { borderTop: "1px solid var(--line)", borderBottom: "0" } },
      h("div", { class: "sec-h" }, h("h3", {}, "테마 배경 이미지"), h("span", { class: "muted" }, "16MB까지")),
      bgbox,
      h("button", { class: "btn small", disabled: paused, onclick: () => optimize(true) }, "최적화 후 배경으로 저장…"),
      h("div", { class: "row" },
        h("button", { type: "button", class: "btn small", disabled: paused, onclick: pickBg }, ic("upload", 14), S.bgUrl ? "바꾸기" : "올리기"),
        S.bgUrl ? h("button", { type: "button", class: "btn small", disabled: !S.sel, onclick: () => { setProp("background", "var(--theme-background-image) center / cover no-repeat", true); renderRight(); } }, "선택한 요소에 깔기") : null,
        S.bgUrl ? iconBtn("trash", "배경 이미지 지우기", () => bridge.send({ type: "removeBackground" }), { size: 14, disabled: paused }) : null),
      h("p", { class: "hint" }, paused ? "배경 파일은 T3 Code에 직접 저장돼요. 변경하려면 실시간 반영을 켜 주세요." : "CSS에 넣지 않고 테마 옆에 파일로 저장돼요. 용량 한도와 상관없이 큰 사진을 쓸 수 있어요.")));
  }

  // ================================================================ controls
  const num = (v) => { const m = String(v == null ? "" : v).match(/^\s*(-?[\d.]+)/); return m ? m[1] : ""; };
  const px = (v) => { const s = String(v == null ? "" : v).trim(); return s === "" ? "" : /^-?[\d.]+$/.test(s) ? `${s}px` : s; };
  const LENGTH = /^-?[\d.]+(px)?$/;
  /** "8 12" → "8px 12px"; anything with other words or units stays as typed. */
  const pxList = (v) => (/^[-\d.\s]+$/.test(v) ? v.trim().split(/\s+/).map(px).join(" ") : v);
  /** A 1-4 value shorthand (padding, border-radius) as [top, right, bottom, left] numbers; null unless every part is a plain length. */
  function sides(v) {
    const p = String(v || "").trim().split(/\s+/).filter(Boolean);
    if (!p.length) return ["", "", "", ""];
    if (p.length > 4 || !p.every((x) => LENGTH.test(x))) return null;
    const [a, b = a, c = a, d = b] = p.map(num);
    return [a, b, c, d];
  }
  /** Back to the shortest shorthand; an empty side counts as 0 while another side has a value. */
  function joinSides(s) {
    if (s.every((x) => x === "")) return "";
    const [a, b, c, d] = s.map((x) => px(x === "" ? "0" : x));
    return d !== b ? `${a} ${b} ${c} ${d}` : c !== a ? `${a} ${b} ${c}` : b !== a ? `${a} ${b}` : a;
  }
  /** Which side groups the user opened or closed (otherwise they open when the sides differ). */
  const sidesOpen = {};
  /**
   * One value for every side, or each side on its own (Figma's "Independent corners" / "Independent paddings").
   * o.get() gives [top, right, bottom, left] (corners: top-left, top-right, bottom-right, bottom-left) or null when the
   * value is something the fields can't show (then null comes back and the caller shows a text field).
   * o.mains: the summary fields, each covering o.mains[].idx; o.parts: one field per side, in grid order.
   */
  function sidesBox(key, o) {
    const s = o.get();
    if (!s) return null;
    const same = (idx) => idx.every((i) => s[i] === s[idx[0]]);
    const open = sidesOpen[key] ?? !same([0, 1, 2, 3]);
    // a typed value with another unit (50%, 1em) shows as typed; plain lengths show as numbers next to "px"
    const show = (x) => (LENGTH.test(x) ? num(x) : x);
    const field = (spec, value, ph, set) => numField("", value, set, { icon: spec.icon, tip: spec.tip, unit: "px", step: 1, min: o.min, placeholder: ph });
    const mains = o.mains.map((m) => field(m, same(m.idx) ? show(s[m.idx[0]]) : "", same(m.idx) ? o.placeholder : "혼합", (v, c) => {
      // a whole shorthand typed into the all-sides field ("6 12") fills the sides in CSS order
      const t = v.trim(), all = m.idx.length === 4 && /\s/.test(t) && sides(t);
      if (all) all.forEach((x, i) => { s[i] = x; }); else for (const i of m.idx) s[i] = t;
      o.put(s, c); sync();
    }));
    const parts = open ? o.parts.map((p) => field(p, show(s[p.i]), o.placeholder, (v, c) => { s[p.i] = v.trim(); o.put(s, c); sync(); })) : [];
    // typing in one field updates the others in place (redrawing the panel would move the focus)
    function sync() {
      o.mains.forEach((m, k) => {
        const input = mains[k].querySelector("input");
        if (input === document.activeElement) return;
        input.value = same(m.idx) ? show(s[m.idx[0]]) : "";
        input.placeholder = same(m.idx) ? o.placeholder : "혼합";
      });
      o.parts.forEach((p, k) => { const input = parts[k] && parts[k].querySelector("input"); if (input && input !== document.activeElement) input.value = show(s[p.i]); });
    }
    const toggle = iconBtn("border-corners", o.toggleTip, () => { sidesOpen[key] = !open; renderRight(); }, { pressed: open, size: 14, cls: "sides-tog", fk: "sides-" + key });
    if (o.inline) mains[mains.length - 1].append(toggle);
    const grid = open ? h("div", { class: "grid2 sides" }, ...parts) : null;
    return {
      mains, parts: grid,
      block: () => [h("div", { class: "sub-h" }, h("span", {}, o.title), toggle), h("div", { class: "grid2" }, ...mains), grid],
    };
  }
  const decimals = (step) => (step >= 1 ? 0 : String(step).split(".")[1].length);

  /** Drag the label left/right to change the number (Shift ×10, Alt ×0.1). Arrow keys in the input do the same. */
  /**
   * Unity-style endless drag: when the cursor reaches the edge of the monitor it jumps to the opposite edge and the
   * drag goes on. Only the desktop app can move the cursor (the designer is a frame of the app's page, so it asks
   * the top page's window API). x/y: how far the cursor was carried, in CSS px; the caller adds them to clientX/Y.
   * skip(ev): true for moves to ignore while a jump is under way (they would count the jump as a drag).
   * Tests can set window.__wrapTest = { window, dpi } to fake the jump (the real Tauri objects are frozen).
   */
  function cursorWrap(start) {
    let tw = null, dpi = null;
    try { const T = window.__wrapTest || window.top.__TAURI__ || window.__TAURI__; tw = T && T.window; dpi = T && T.dpi; } catch {}
    const w = { x: 0, y: 0, skip: () => false };
    if (!tw || !dpi) return w;
    const bounds = () => { const L = screen.availLeft ?? 0, T = screen.availTop ?? 0; return { L, T, R: L + screen.availWidth - 1, B: T + screen.availHeight - 1 }; };
    // Only when the drag starts on this monitor (a test window parked off-screen never moves the cursor). Past that,
    // a pointer beyond the edge (a fast move onto the next monitor) counts as reaching it.
    { const b = bounds(); if (start.screenX < b.L || start.screenX > b.R || start.screenY < b.T || start.screenY > b.B) return w; }
    let wait = null;   // { x, y, until }: the spot the cursor is jumping to
    let owe = null;    // offset of the jump, added once the cursor has left the edge
    w.skip = (ev) => {
      if (wait) {
        // moves still at the old spot arrive before the jump lands
        if (Date.now() < wait.until && (Math.abs(ev.screenX - wait.x) > 40 || Math.abs(ev.screenY - wait.y) > 40)) return true;
        wait = null;
      }
      if (owe) { w.x += owe.x; w.y += owe.y; owe = null; }
      const { L, T, R, B } = bounds();
      let tx = ev.screenX, ty = ev.screenY;
      if (ev.screenX <= L + 1) tx = R - 3; else if (ev.screenX >= R - 1) tx = L + 3;
      if (ev.screenY <= T + 1) ty = B - 3; else if (ev.screenY >= B - 1) ty = T + 3;
      if (tx === ev.screenX && ty === ev.screenY) return false;
      // the window's client area in screen px: this frame's origin less where the frame sits in the top page
      let fx = 0, fy = 0;
      try { let f = window; while (f !== window.top && f.frameElement) { const r = f.frameElement.getBoundingClientRect(); fx += r.left; fy += r.top; f = f.parent; } } catch {}
      const ox = ev.screenX - ev.clientX - fx, oy = ev.screenY - ev.clientY - fy;
      owe = { x: ev.screenX - tx, y: ev.screenY - ty };   // this move still counts from the edge
      wait = { x: tx, y: ty, until: Date.now() + 300 };
      tw.getCurrentWindow().setCursorPosition(new dpi.LogicalPosition(tx - ox, ty - oy)).catch(() => {});
      return false;
    };
    return w;
  }
  function scrub(lab, input, o) {
    lab.classList.add("scrub");
    lab.setAttribute("data-tip", o.tip || "드래그해서 조절 (Shift 크게, Alt 미세)");
    const step = o.step || 1, min = o.min ?? -Infinity, max = o.max ?? Infinity;
    const fmt = (v, s) => String(+v.toFixed(Math.max(decimals(step), decimals(s))));
    lab.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      let v = parseFloat(num(input.value));
      if (isNaN(v)) v = o.base ?? 0;
      let moved = false;
      const wrap = cursorWrap(e);
      let lastX = e.clientX;
      lab.setPointerCapture(e.pointerId);
      lab.classList.add("active");
      document.body.classList.add("scrubbing");
      const mv = (ev) => {
        if (wrap.skip(ev)) return;
        const s = step * (ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1);
        // the distance from the last move (not movementX: a cursor jump at the monitor edge would count as one)
        const x = ev.clientX + wrap.x, dx = x - lastX;
        lastX = x;
        if (!dx) return;
        v = clamp(v + dx * s / 2, min, max);
        moved = true;
        input.value = fmt(v, s);
        o.set(input.value, false);
      };
      const up = () => {
        lab.removeEventListener("pointermove", mv); lab.removeEventListener("pointerup", up); lab.removeEventListener("pointercancel", up);
        lab.classList.remove("active"); document.body.classList.remove("scrubbing");
        if (moved) o.set(input.value, true); else input.focus();
      };
      lab.addEventListener("pointermove", mv); lab.addEventListener("pointerup", up); lab.addEventListener("pointercancel", up);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      let v = parseFloat(num(input.value)); if (isNaN(v)) v = o.base ?? 0;
      const s = step * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
      input.value = fmt(clamp(v + (e.key === "ArrowUp" ? s : -s), min, max), s);
      o.set(input.value, true);
    });
  }
  /** Number field: icon/text label that scrubs, value input, optional unit. */
  function fieldReset(input, o, onChange) {
    const name = input.getAttribute("aria-label") + " 초기화";
    return h("button", { type: "button", class: "unit reset-value", "aria-label": name, "data-tip": name,
      onmousedown: e => e.preventDefault(), onclick: () => {
        input.value = o.resetValue ?? "";
        onChange(input.value, true);
      } }, h("span", {}, o.unit || "×"));
  }
  function numField(label, value, onChange, o = {}) {
    const input = h("input", { class: "num", value: value ?? "", inputmode: "decimal", spellcheck: "false", placeholder: o.placeholder || "", "aria-label": o.aria || o.tip || (typeof label === "string" ? label : "") });
    input.addEventListener("input", () => onChange(input.value, false));
    input.addEventListener("change", () => onChange(input.value, true));
    const lab = h("span", { class: "lab", "aria-hidden": "true" }, o.icon ? ic(o.icon, 14) : label);
    scrub(lab, input, { ...o, set: onChange, tip: o.tip ? `${o.tip}: 드래그해서 조절` : undefined });
    return h("div", { class: "fld" + (o.cls ? " " + o.cls : "") }, lab, input, fieldReset(input, o, onChange));
  }
  function textField(label, value, onChange, o = {}) {
    const input = h("input", { value: value ?? "", spellcheck: "false", placeholder: o.placeholder || "", class: o.code ? "code" : "", "aria-label": o.aria || label, "data-fk": o.fk });
    input.addEventListener("input", () => onChange(input.value, false));
    input.addEventListener("change", () => onChange(input.value, true));
    return h("div", { class: "fld" + (o.cls ? " " + o.cls : "") }, label ? h("span", { class: "lab", "aria-hidden": "true" }, o.icon ? ic(o.icon, 14) : label) : null, input,
      o.code && o.aria !== "속성 이름" ? fieldReset(input, o, onChange) : null);
  }
  function selectField(aria, value, options, onChange, o = {}) {
    return h("div", { class: "fld" + (o.cls ? " " + o.cls : "") }, o.icon ? h("span", { class: "lab", "aria-hidden": "true" }, ic(o.icon, 14)) : null, dropdown(aria, value, options, onChange, o));
  }
  /**
   * A drop-down list drawn like the app's menus (a native <select> opens the system's own light list).
   * options: [value, label, { sub, sep }]. o.items() rebuilds the list right before it opens. o.action: a list of
   * actions that keeps no value; the button always shows o.placeholder.
   */
  function dropdown(aria, value, options, onChange, o = {}) {
    const labelOf = (v) => { const k = options.find((p) => p[0] === v); return o.action ? o.placeholder : k ? k[1] : v || o.placeholder || ""; };
    const val = h("span", { class: "dd-val" + (o.action ? " ph" : "") }, labelOf(value));
    const b = h("button", { type: "button", class: "dd", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": aria, "data-fk": o.fk || "dd-" + aria, onclick: () => openList() },
      val, ic("chevron-down", 14));
    b.addEventListener("keydown", (e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); openList(); } });
    function openList() {
      if (menuEl) { const mine = menuEl._anchor === b; closeMenu(mine); if (mine) return; }
      const opts = o.items ? o.items() : options;
      const list = opts.map(([v, l, x = {}]) => x.sep ? h("hr")
        : h("button", { type: "button", role: "option", tabindex: "-1", class: x.sub ? "sub" : null, "aria-selected": String(!o.action && v === value),
            onclick: () => {
              closeMenu(true);
              if (!o.action && v === value) return;
              // the panel may not redraw after the change, so the button shows the new value itself
              if (!o.action) { value = v; val.textContent = labelOf(v); }
              onChange(v, true);
            } },
          o.action ? null : h("span", { class: "tick" }, v === value ? ic("check", 14) : null), h("span", { class: "l" }, l)));
      menuEl = h("div", { class: "menu dd-list", role: "listbox", "aria-label": aria }, ...(list.length ? list : [h("div", { class: "dd-empty" }, o.empty || "고를 항목이 없어요")]));
      menuEl._anchor = b;
      document.body.append(menuEl);
      const r = b.closest(".fld")?.getBoundingClientRect() || b.getBoundingClientRect();
      menuEl.style.minWidth = Math.max(r.width, 160) + "px";
      const below = innerHeight - r.bottom - 12, above = r.top - 12, down = below >= Math.min(menuEl.scrollHeight, 240) || below >= above;
      menuEl.style.maxHeight = Math.max(120, down ? below : above) + "px";
      const mw = menuEl.offsetWidth, mh = menuEl.offsetHeight;
      menuEl.style.left = clamp(r.left, 8, innerWidth - mw - 8) + "px";
      menuEl.style.top = (down ? r.bottom + 4 : r.top - mh - 4) + "px";
      b.setAttribute("aria-expanded", "true");
      roving(menuEl, "[role=option]", { vertical: true });
      menuEl.addEventListener("keydown", (e) => { if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenu(true); } });
      const first = menuEl.querySelector("[role=option][aria-selected=true]") || menuEl.querySelector("[role=option]");
      if (first) { first.focus(); first.scrollIntoView({ block: "nearest" }); }
      const mine = menuEl;
      const out = (e) => { if (menuEl === mine && !mine.contains(e.target) && !b.contains(e.target)) closeMenu(false); };
      const scrolled = (e) => { if (menuEl === mine && !mine.contains(e.target)) closeMenu(false); };
      setTimeout(() => {
        document.addEventListener("pointerdown", function once(e) { out(e); document.removeEventListener("pointerdown", once, true); }, true);
        document.addEventListener("scroll", function gone(e) { scrolled(e); if (menuEl !== mine) document.removeEventListener("scroll", gone, true); }, true);
      });
    }
    return b;
  }
  /** Swatch + hex + alpha% (alpha label scrubs). */
  let previewingStyle = false;
  function colorField(value, onChange, o = {}) {
    const name = o.label || "색";
    const fill = h("i");
    const pick = h("button", { type: "button", class: "sw", "aria-label": name + " 고르기", "aria-haspopup": "dialog" }, fill);
    const txt = h("input", { class: "code", value: value || "", placeholder: o.placeholder || "", spellcheck: "false", "aria-label": `${name} 값`, "data-fk": o.fk });
    const alpha = h("input", { class: "num", inputmode: "decimal", "aria-label": `${name} 불투명도` });
    const show = (v) => {
      const c = parseColor(v || o.placeholder || "");
      fill.style.background = v || o.placeholder || "transparent";
      alpha.value = c ? Math.round(c.a * 100) : "";
    };
    show(value);
    const fromAlpha = (commit) => {
      const c = parseColor(txt.value || o.placeholder || "");
      if (!c) return;
      const v = withAlpha(c.hex, clamp(parseFloat(alpha.value) || 0, 0, 100) / 100);
      txt.value = v; fill.style.background = v; onChange(v, commit);
    };
    pick.onclick = () => {
      const original = txt.value;
      const c = parseColor(original || o.placeholder) || { hex: "#000000", a: 1 };
      // Render on a temporary model so dragging never queues a theme write.
      function preview(v) {
        const model = S.model;
        try {
          S.model = structuredClone(model);
          previewingStyle = true;
          onChange(v, false);
        } finally {
          previewingStyle = false;
          S.model = model;
        }
      }
      const paint = v => { txt.value = v; show(v); preview(v); };
      openPicker(pick, name, withAlpha(c.hex, c.a), paint,
        v => { txt.value = v; show(v); onChange(v, true); },
        () => { paint(original); renderFrameCss(); }, o.noAlpha);
    };
    txt.addEventListener("input", () => { show(txt.value); onChange(txt.value, false); });
    txt.addEventListener("change", () => onChange(txt.value, true));
    const wrap = h("div", { class: "colorrow" }, h("div", { class: "fld" }, pick, txt));
    if (!o.noAlpha) {
      const lab = h("span", { class: "lab", "aria-hidden": "true" }, ic("droplet", 14));
      alpha.addEventListener("input", () => fromAlpha(false));
      alpha.addEventListener("change", () => fromAlpha(true));
      scrub(lab, alpha, { step: 1, min: 0, max: 100, base: 100, tip: "불투명도: 드래그해서 조절", set: (v, c) => { alpha.value = v; fromAlpha(c); } });
      wrap.append(h("div", { class: "fld alpha" }, lab, alpha,
        fieldReset(alpha, { unit: "%", resetValue: 100 }, () => fromAlpha(true))));
    }
    return wrap;
  }
  const foldedSections = new Set();
  function section(title, o = {}, ...kids) {
    const foldable = !o.empty && typeof title === "string" && kids.some(Boolean);
    const heading = h("h3", {}, title);
    const sec = h("section", { class: "sec" + (o.empty ? " is-empty" : "") + (o.cls ? " " + o.cls : ""), "aria-label": title },
      h("div", { class: "sec-h" }, heading, o.acts ? h("div", { class: "acts" }, o.acts) : null), ...kids);
    if (foldable) {
      const button = h("button", { class: "fold", type: "button" }, ic("chevron-down", 12), title);
      function show() {
        sec.classList.toggle("folded", foldedSections.has(title));
        button.setAttribute("aria-expanded", String(!foldedSections.has(title)));
      }
      button.onclick = () => {
        if (foldedSections.has(title)) foldedSections.delete(title); else foldedSections.add(title);
        show();
      };
      heading.replaceChildren(button);
      show();
    }
    return sec;
  }

  // ================================================================ fill: values, popover, gradient editor
  // Color interpolation: "in oklch", "in oklch longer hue". It can sit before or after the
  // direction or shape. g.space "" is the CSS default (sRGB for these stops) and is written
  // without a keyword, so gradients made before this stay byte-identical.
  const GRADIENT_SPACE = /(?:^|\s)in\s+([a-z][\w-]*(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?)(?=\s|$)/i;
  function parseGradient(v) {
    const m = String(v || "").trim().match(/^(linear|radial)-gradient\(([\s\S]*)\)$/);
    if (!m) return null;
    const parts = M.splitTop(m[2], ",").map((x) => x.trim()).filter(Boolean);
    const g = { type: m[1], angle: 180, space: "", stops: [] };
    const cim = parts.length ? parts[0].match(GRADIENT_SPACE) : null;
    if (cim) {
      const rest = (parts[0].slice(0, cim.index) + " " + parts[0].slice(cim.index + cim[0].length)).trim().replace(/\s+/g, " ");
      if (!rest || (m[1] === "linear" ? /^(-?[\d.]+deg|to .+)$/.test(rest) : /(circle|ellipse|at\s)/.test(rest))) {
        g.space = cim[1].toLowerCase().replace(/\s+/g, " ");
        if (g.space === "srgb") g.space = "";
        if (rest) parts[0] = rest; else parts.shift();
      }
    }
    if (parts.length && m[1] === "linear" && /^-?[\d.]+deg$/.test(parts[0])) g.angle = parseFloat(parts.shift());
    else if (parts.length && m[1] === "linear" && /^to /.test(parts[0])) { const map = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270 }; g.angle = map[parts.shift()] ?? 180; }
    else if (parts.length && m[1] === "radial" && /(circle|ellipse|at\s)/.test(parts[0]) && !parseColor(parts[0].split(/\s+/)[0])) parts.shift();
    for (const p of parts) {
      const s = p.match(/^([\s\S]*?)\s+(-?[\d.]+)%$/);
      g.stops.push(s ? { c: s[1].trim(), p: +s[2] } : { c: p, p: null });
    }
    if (g.stops.length < 2 || g.stops.some((s) => !parseColor(s.c))) return null;
    g.stops.forEach((s, i) => { if (s.p == null) s.p = (i / (g.stops.length - 1)) * 100; });
    return g;
  }
  const stopsCss = (g) => [...g.stops].sort((a, b) => a.p - b.p).map((s) => `${s.c} ${Math.round(s.p * 10) / 10}%`).join(", ");
  const gradientCss = (g) => {
    const cim = g.space ? ` in ${g.space}` : "";
    return g.type === "radial" ? `radial-gradient(circle at center${cim}, ${stopsCss(g)})` : `linear-gradient(${Math.round(g.angle)}deg${cim}, ${stopsCss(g)})`;
  };
  function fillInfo(bg) {
    if (!bg) return { kind: "none" };
    if (/^var\(--theme-background-image\)/.test(bg)) return { kind: "image", src: "themebg", ...imgOpts(bg) };
    if (/url\(/.test(bg)) { const u = bg.match(/url\(["']?([^"')]+)["']?\)/); return { kind: "image", src: u ? u[1] : "", ...imgOpts(bg) }; }
    if (/gradient\(/.test(bg)) { const g = parseGradient(bg); return g ? { kind: "gradient", g } : { kind: "css" }; }
    return parseColor(bg) ? { kind: "solid" } : { kind: "css" };
  }
  function imgOpts(bg) {
    return {
      size: /\bcontain\b/.test(bg) ? "contain" : /(^|\s)repeat(\s|$)/.test(bg) ? "tile" : /\bcover\b/.test(bg) ? "cover" : "auto",
      pos: (bg.match(/\b(top|bottom|left|right)\b/) || [])[1] || "center",
    };
  }
  function imageCss(src, size, pos) {
    const head = src === "themebg" ? "var(--theme-background-image)" : `url("${src}")`;
    return size === "tile" ? `${head} repeat` : size === "auto" ? `${head} ${pos} no-repeat` : `${head} ${pos} / ${size} no-repeat`;
  }
  function fillSummary(bg) {
    const f = fillInfo(bg);
    if (f.kind === "solid") { const c = parseColor(bg); return c ? c.hex.toUpperCase().slice(1) + (c.a < 1 ? ` ${Math.round(c.a * 100)}%` : "") : bg; }
    if (f.kind === "gradient") return f.g.type === "radial" ? "원형 그라데이션" : "선형 그라데이션";
    if (f.kind === "image") return f.src === "themebg" ? "테마 배경 이미지" : f.src.replace(/^\.\/assets\//, "");
    return bg;
  }

  /** Fill section bound to get()/set(v, commit). */
  function fillSection(title, get, set) {
    const bg = get();
    const add = iconBtn("plus", "채우기 추가", () => { set("#3a3a4a", true); renderRight(); });
    const sec = section(title, { empty: !bg, acts: bg ? null : add });
    if (!bg) return sec;
    sec.append(fillRow(title, get, set));
    return sec;
  }
  function fillRow(title, get, set, text = false, stroke = false) {
    const swFill = h("i");
    const val = h("button", { type: "button", class: "val", "aria-haspopup": "dialog" });
    const sw = h("button", { type: "button", class: "sw", "aria-hidden": "true", tabindex: "-1" }, swFill);
    const refresh = () => {
      const v = get(), summary = fillSummary(v) || "기본";
      swFill.style.background = previewCss(v);
      val.textContent = text && parseGradient(v) ? summary : (text || stroke ? title + " · " : "") + summary;
      val.setAttribute("aria-label", title + " 편집: " + summary);
    };
    refresh();
    const open = () => openFillPopover(val, { title, text, stroke, get, set: (v, c) => { set(v, c); refresh(); } });
    val.addEventListener("click", open); sw.addEventListener("click", open);
    return h("div", { class: "fillrow" }, h("div", { class: "fld" }, sw, val), iconBtn("minus", `${title} 지우기`, () => { set("", true); renderRight(); }));
  }

  let pop = null;
  // A click that dismisses a color picker closes only that picker, not the
  // fill popover underneath it.
  const pickerDismissals = new WeakSet();
  function closePop(refocus) {
    if (!pop) return;
    const a = pop.anchor;
    pop.el.remove();
    pop.sized?.disconnect();
    document.removeEventListener("pointerdown", pop.outside, true);
    pop = null;
    if (refocus && a && a.isConnected) a.focus();
  }
  function openFillPopover(anchor, api) {
    closePop();
    const el = h("div", { class: "pop", role: "dialog", "aria-label": `${api.title} 편집` });
    const st = { tab: null, stop: 0 };
    const f0 = fillInfo(api.get());
    st.tab = f0.kind === "gradient" ? "gradient" : f0.kind === "image" ? "image" : f0.kind === "css" ? "css" : "solid";
    const head = h("div", { class: "pop-h" });
    const body = h("div", { class: "pop-b", role: "tabpanel", id: "panel-fill" });
    el.append(head, body);
    function renderHead() {
      head.innerHTML = "";
      const items = [["solid", "단색"], ["gradient", "그라데이션"]];
      if (!api.text && !api.stroke) items.push(["image", "이미지"]);
      if (st.tab === "css") items.push(["css", "CSS"]);
      head.append(tabs("fill", items, st.tab, (t) => { if (t === st.tab) return;
        if (api.text && t === "gradient" && !api.text("--studio-text-gradient") && ["background", "background-image", "background-clip", "-webkit-text-fill-color"].some(api.text)) {
          toast("같은 요소의 배경 설정과 겹칩니다. 텍스트 요소를 따로 선택해 주세요.");
          return;
        }
        st.tab = t; convert(t); renderHead(); renderBody(); }), iconBtn("x", "닫기", () => closePop(true), { size: 14 }));
    }
    function convert(t) {
      const cur = api.get(), f = fillInfo(cur);
      if (t === "solid" && f.kind !== "solid") api.set(api.text ? api.text("color") : f.kind === "gradient" ? f.g.stops[0].c : "#3a3a4a", true);
      if (t === "gradient" && f.kind !== "gradient") {
        const base = f.kind === "solid" ? cur : api.text ? palette().text : palette().accent || "#0d99ff";
        const c = parseColor(base) || { hex: "#0d99ff", a: 1 };
        api.set(gradientCss({ type: "linear", angle: 135, space: "oklch", stops: [{ c: withAlpha(c.hex, c.a), p: 0 }, { c: api.text ? palette().accent : palette().canvas || "#111111", p: 100 }] }), true);
      }
      if (t === "image" && f.kind !== "image") {
        const img = S.assets.find((a) => a.kind === "image");
        if (img) api.set(imageCss(img.rel, "cover", "center"), true);
        else if (S.bgUrl) api.set(imageCss("themebg", "cover", "center"), true);
      }
      st.stop = 0;
    }
    function renderBody() {
      body.innerHTML = "";
      const cur = api.get(), f = fillInfo(cur);
      if (st.tab === "solid") {
        body.append(colorField(f.kind === "solid" ? cur : "", (v, c) => api.set(v, c), { label: api.text || api.stroke ? api.title : "채우기 색", fk: "fill-solid" }),
          h("p", { class: "hint", style: { margin: "12px 0 6px" } }, "지금 테마의 색"),
          h("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap" } }, QUICK_ROLES.map((r) => {
            const c = palette()[r];
            return h("button", { type: "button", class: "sw", style: { width: "22px", height: "22px", margin: 0 }, "aria-label": `${DATA.ROLE_LABEL[r] || r} ${c}`, "data-tip": `${DATA.ROLE_LABEL[r] || r}  ${c}`, onclick: () => { api.set(c, true); renderBody(); } }, h("i", { style: { background: c } }));
          })));
      } else if (st.tab === "gradient") {
        renderGradient(f.kind === "gradient" ? f.g : null);
      } else if (st.tab === "image") {
        const imgs = S.assets.filter((a) => a.kind === "image");
        const grid = h("div", { class: "imggrid", role: "group", "aria-label": "이미지 고르기" });
        const choose = (src) => { api.set(imageCss(src, f.size || "cover", f.pos || "center"), true); renderBody(); };
        if (S.bgUrl) grid.append(h("button", { type: "button", "aria-pressed": String(f.src === "themebg"), "aria-label": "테마 배경 이미지", "data-tip": "테마 배경 이미지", style: { backgroundImage: `url("${S.bgUrl}")` }, onclick: () => choose("themebg") }));
        for (const a of imgs) grid.append(h("button", { type: "button", "aria-pressed": String(f.src === a.rel), "aria-label": a.name, "data-tip": a.name, style: { backgroundImage: `url("${assetUrl(a)}")` }, onclick: () => choose(a.rel) }));
        grid.append(h("button", { type: "button", "aria-label": "이미지 올리기", "data-tip": "이미지 올리기", onclick: () => pickFiles(".png,.jpg,.jpeg,.webp,.gif,.avif,.svg", async (fs) => { const n = await uploadFiles(fs); if (n[0]) choose(`./assets/${n[0]}`); }) }, ic("upload", 18)));
        body.append(grid);
        if (f.kind === "image") {
          body.append(h("div", { class: "grid2", style: { marginTop: "12px" } },
            selectField("크기", f.size, [["cover", "채우기"], ["contain", "맞추기"], ["tile", "바둑판"], ["auto", "원래 크기"]], (v) => { api.set(imageCss(f.src, v, f.pos), true); renderBody(); }, { icon: "maximize" }),
            selectField("위치", f.pos, [["center", "가운데"], ["top", "위"], ["bottom", "아래"], ["left", "왼쪽"], ["right", "오른쪽"]], (v) => { api.set(imageCss(f.src, f.size, v), true); renderBody(); }, { icon: "focus-2" })));
        } else if (!imgs.length && !S.bgUrl) body.append(h("p", { class: "hint" }, "에셋 탭에 이미지를 추가하면 여기서 고를 수 있어요."));
      } else {
        body.append(textField("", cur, (v, c) => api.set(v, c), { code: true, aria: "background 값" }),
          h("p", { class: "hint" }, "GUI로 다루기 어려운 값이라 그대로 보여 줘요. 직접 고치거나 다른 탭을 눌러 새로 만들 수 있어요."));
      }
    }
    function renderGradient(g) {
      if (!g) { body.append(h("p", { class: "hint" }, "그라데이션을 읽지 못했습니다.")); return; }
      st.stop = clamp(st.stop, 0, g.stops.length - 1);
      const commit = (c) => api.set(gradientCss(g), c);
      const preview = () => { bar.style.setProperty("--g", gradientCss({ type: "linear", angle: 90, space: g.space, stops: g.stops })); };
      const spaces = [["oklch", "OKLCH", null, null, "중간색이 탁해지지 않고 또렷하게 섞여요"],
        ["", "sRGB", null, null, "CSS 기본 방식이에요. 먼 색끼리는 중간이 탁해질 수 있어요"]];
      // a method written by hand (oklab, hsl, longer hue...) stays selectable and is kept as is
      if (g.space && g.space !== "oklch") spaces.push([g.space, "기타", null, null, `직접 쓴 방식이에요: in ${g.space}`]);
      body.append(h("div", { class: "row", style: { marginTop: 0 } },
        radios("그라데이션 종류", [["linear", "선형"], ["radial", "원형"]], g.type, (t) => { g.type = t; commit(true); renderBody(); }),
        g.type === "linear" ? numField("", g.angle, (v, c) => { const n = parseFloat(v); if (!isNaN(n)) { g.angle = n; commit(c); } }, { icon: "refresh", tip: "각도", resetValue: 180, unit: "°", step: 1, min: -360, max: 360 }) : null,
        iconBtn("arrows-exchange", "방향 뒤집기", () => { g.stops.forEach((s) => { s.p = 100 - s.p; }); commit(true); renderBody(); }, { size: 14 })),
        h("div", { class: "row" }, "색 섞기", h("span", { class: "spacer" }),
          radios("색 섞는 방식", spaces, g.space, (v) => { g.space = v; commit(true); renderBody(); })));
      const bar = h("div", { class: "gbar", "data-tip": "클릭해서 색 지점 추가" });
      preview();
      g.stops.forEach((s, i) => {
        const b = h("button", { type: "button", class: "gstop", role: "slider", "aria-label": `색 지점 ${i + 1}`, "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(s.p)), "aria-selected": String(i === st.stop), "data-fk": `gstop-${i}`, style: { left: s.p + "%", background: s.c } });
        b.addEventListener("pointerdown", (e) => {
          e.stopPropagation(); e.preventDefault();
          st.stop = i; b.focus();
          bar.querySelectorAll(".gstop").forEach((x, j) => x.setAttribute("aria-selected", String(j === i)));
          b.setPointerCapture(e.pointerId);
          const r = bar.getBoundingClientRect();
          const mv = (ev) => { s.p = clamp((ev.clientX - r.left) / r.width * 100, 0, 100); b.style.left = s.p + "%"; b.setAttribute("aria-valuenow", String(Math.round(s.p))); preview(); commit(false); };
          const up = () => { b.removeEventListener("pointermove", mv); b.removeEventListener("pointerup", up); commit(true); keepFocus(renderBody); };
          b.addEventListener("pointermove", mv); b.addEventListener("pointerup", up);
        });
        b.addEventListener("keydown", (e) => {
          const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
          if (d) { e.preventDefault(); s.p = clamp(s.p + d * (e.shiftKey ? 10 : 1), 0, 100); st.stop = i; commit(true); keepFocus(renderBody); }
          else if ((e.key === "Delete" || e.key === "Backspace") && g.stops.length > 2) { e.preventDefault(); g.stops.splice(i, 1); st.stop = 0; commit(true); renderBody(); }
        });
        bar.append(b);
      });
      bar.addEventListener("pointerdown", (e) => {
        if (e.target !== bar) return;
        const r = bar.getBoundingClientRect(), p = clamp((e.clientX - r.left) / r.width * 100, 0, 100);
        const near = [...g.stops].sort((a, b) => Math.abs(a.p - p) - Math.abs(b.p - p))[0];
        g.stops.push({ c: near.c, p }); st.stop = g.stops.length - 1; commit(true); renderBody();
      });
      body.append(bar);
      const s = g.stops[st.stop];
      body.append(h("div", { class: "row" },
        numField("", Math.round(s.p), (v, c) => { const n = parseFloat(v); if (!isNaN(n)) { s.p = clamp(n, 0, 100); preview(); commit(c); } }, { icon: "adjustments-horizontal", tip: "위치", resetValue: 0, unit: "%", step: 1, min: 0, max: 100, cls: "alpha" }),
        g.stops.length > 2 ? iconBtn("minus", "이 색 지점 지우기", () => { g.stops.splice(st.stop, 1); st.stop = 0; commit(true); renderBody(); }) : null),
        h("div", { class: "row" }, colorField(s.c, (v, c) => { if (!parseColor(v)) return; s.c = v; preview(); commit(c); if (c) keepFocus(renderBody); }, { label: `색 지점 ${st.stop + 1}` })),
        h("p", { class: "hint" }, "막대를 클릭하면 색 지점이 생겨요. 지점은 드래그하거나 화살표 키로 옮기고, Delete로 지워요."));
      savedGradients(g);
    }
    function savedGradients(g) {
      const key = "t3ts:savedGradients";
      let saved = [];
      try { saved = JSON.parse(localStorage.getItem(key) || "[]").filter(x => typeof x === "string" && parseGradient(x)).slice(0, 24); } catch {}
      const store = next => {
        try { localStorage.setItem(key, JSON.stringify(next)); } catch {}
        if (!next.length) st.removing = false;
        keepFocus(renderBody);
      };
      const current = gradientCss(g);
      const removing = st.removing && saved.length > 0;
      body.append(h("div", { class: "row" }, "저장한 그라데이션", h("span", { class: "spacer" }),
          saved.length ? h("button", { type: "button", class: "btn ghost small", onclick: () => { st.removing = !removing; keepFocus(renderBody); } }, removing ? "완료" : "삭제") : null,
          iconBtn("plus", "현재 그라데이션 저장", () => store([current, ...saved.filter(x => x !== current)].slice(0, 24)))),
        h("div", { class: "saved-chips gradients" + (removing ? " removing" : "") }, saved.map((x, i) =>
          h("button", { type: "button", title: "Shift+클릭으로 삭제", "aria-label": `저장한 그라데이션 ${i + 1}`, style: { background: previewCss(x) },
            onclick: e => {
              if (removing || e.shiftKey) return store(saved.filter(y => y !== x));
              st.stop = 0; api.set(x, true); renderBody();
            } }))));
    }
    renderHead(); renderBody();
    document.body.append(el);
    const ar = anchor.getBoundingClientRect();
    // beside the panel it came from: left of a panel on the right, right of one on the left
    const panel = (anchor.closest(".dock") || document.body).getBoundingClientRect();
    const onLeft = panel.left + panel.width / 2 < innerWidth / 2 && panel.right + el.offsetWidth + 8 <= innerWidth;
    el.style.left = (onLeft ? panel.right + 8 : Math.max(8, panel.left - el.offsetWidth - 8)) + "px";
    el.style.top = clamp(ar.top - 48, 8, innerHeight - el.offsetHeight - 8) + "px";
    el.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePop(true); } });
    const outside = (e) => { if (!pickerDismissals.has(e) && !e.target.closest(".floating-picker") && !el.contains(e.target) && !anchor.contains(e.target) && !(menuEl && menuEl.contains(e.target))) closePop(false); };
    // rows added later (a saved gradient, another tab) must not push the bottom off screen
    const sized = new ResizeObserver(() => {
      el.style.top = Math.max(8, Math.min(parseFloat(el.style.top) || 8, innerHeight - el.offsetHeight - 8)) + "px";
    });
    sized.observe(el);
    pop = { el, anchor, outside, sized };
    setTimeout(() => document.addEventListener("pointerdown", outside, true));
    const first = el.querySelector("[role=tab][aria-selected=true]");
    if (first) first.focus();
  }

  // ================================================================ design and color roles
  /** Re-draw the design and color role tabs wherever they are on screen. */
  function renderRight() { closePop(); refreshTab("design"); refreshTab("roles"); refreshTab("syntax"); }

  function renderThemePanel(b) {
    const meta = S.model.meta;
    b.append(baseColorsSection());
    b.append(presetsSection());
    b.append(section("CSS 기본 우선순위", {},
      radios("기본 선언", [["normal", "일반"], ["important", "!important"]], S.model.important ? "important" : "normal",
        v => { S.model.important = v === "important"; changed(true); renderRight(); }, { full: true }),
      h("p", { class: "hint" }, "속성마다 따로 지정한 값은 유지해요.")));
    b.append(fillSection("채팅 배경", () => getPropOn(CHAT_BG, "all", "background"), (v, c) => setPropOn(CHAT_BG, "all", "background", v, c)));
    b.lastChild.append(h("p", { class: "hint" }, "그라데이션이나 이미지를 대화 뒤에 깔 수 있어요."));
    b.append(section("테마 정보", {},
      h("div", { class: "grid2" },
        textField("이름", meta.name, (v, c) => { meta.name = v; changed(c); if (c) renderTop(); }, { cls: "span2", icon: "letter-case", aria: "테마 이름" }),
        textField("id", meta.id, (v, c) => { meta.id = v.trim(); changed(c); if (c) renderTop(); }, { cls: "span2", aria: "테마 id (파일 이름)" })),
      h("div", { class: "row" }, radios("기본 모드", [["dark", "다크 테마", "moon"], ["light", "라이트 테마", "sun"]], meta.appearance, (v) => { meta.appearance = v; S.preview = v; persist(); changed(true); renderToolbar(); renderTop(); renderRight(); }, { full: true })),
      h("p", { class: "hint" }, "기본 모드는 T3 Code를 그 모드로 쓸 때 보이는 색이에요. 반대 모드 색도 툴바에서 바꿔 가며 따로 꾸밀 수 있어요.")));
    b.append(h("section", { class: "sec howto", "aria-label": "조작법" },
      h("div", { class: "sec-h" }, h("h3", {}, "조작법")),
      h("ul", {},
        h("li", {}, h("b", {}, "클릭"), " 요소 고르기, ", h("b", {}, "Esc"), " 선택 풀기"),
        h("li", {}, h("b", {}, "Ctrl+휠"), " 확대, ", h("b", {}, "휠·Space+드래그"), " 이동, ", h("b", {}, "Shift+1"), " 화면 맞춤"),
        h("li", {}, "숫자 칸 왼쪽 아이콘을 ", h("b", {}, "좌우로 드래그"), "하면 값이 바뀌어요"),
        h("li", {}, "이미지를 캔버스 요소 위에 ", h("b", {}, "끌어다 놓으면"), " 그 요소 배경이 돼요"))));
  }

  // ---------------------------------------------------------------- base colors + presets
  const toHex = (v) => { const c = parseColor(v); return c ? c.hex : null; };
  function currentBase(m = mode()) {
    const pal = { ...DATA.STOCK[m], ...(S.model.colors[m] || {}) };
    return { canvas: toHex(pal.canvas), accent: toHex(pal.accent), text: toHex(pal.text) };
  }
  /** Change one base color; every role that still follows the old base colors follows the new ones. */
  function setBase(role, value, commit) {
    const m = mode();
    const hex = toHex(value);
    if (!hex) return;
    const prev = currentBase(m);
    const next = { ...prev, [role]: hex };
    const out = M.rederive(S.model.colors[m] || {}, prev, next, DATA.STOCK[m]);
    if (!out) return;
    S.model.colors[m] = out;
    changed(commit);
  }
  function applyPreset(p) {
    const m = mode();
    const pal = M.derivePalette(p, DATA.STOCK[m]);
    if (!pal) return;
    S.model.colors[m] = pal;
    changed(true);
    renderRight();
    toast(`'${p.name}' 색을 ${modeName(m)} 모드에 입혔습니다. Ctrl+Z로 되돌릴 수 있습니다`);
  }
  function baseColorsSection() {
    const m = mode();
    const base = currentBase(m);
    const row = (role, label, tip) => h("div", { class: "baserow" }, h("span", { class: "rl", "data-tip": tip }, label),
      colorField(base[role] || "", (v, c) => setBase(role, v, c), { noAlpha: true, label, fk: `base-${role}` }).firstChild);
    return section(`기본 색 (${modeName(m)})`, {
      acts: iconBtn("refresh", "나머지 색을 모두 이 세 색에 맞춰 다시 만들기 (직접 고친 색도 덮어써요)", () => {
        const pal = M.derivePalette(currentBase(m), DATA.STOCK[m]);
        if (pal) { S.model.colors[m] = pal; changed(true); renderRight(); toast("세 가지 기본 색으로 전체 색을 다시 맞췄습니다"); }
      }, { size: 14 }),
    },
    row("canvas", "배경", "앱 배경 (canvas)"),
    row("accent", "강조", "버튼, 링크, 선택 표시 (accent)"),
    row("text", "글자", "본문 글자색 (text)"),
    h("p", { class: "hint" }, "이 세 색만 바꿔도 사이드바, 카드, 테두리, 말풍선 같은 나머지 색이 따라와요. 색 역할 탭에서 직접 고친 색은 그대로 둬요."));
  }
  function presetsSection() {
    const m = mode();
    const cur = currentBase(m);
    const grid = h("div", { class: "presets", role: "list" });
    for (const p of (DATA.PRESETS && DATA.PRESETS[m]) || []) {
      const on = cur.canvas === p.canvas && cur.accent === p.accent;
      grid.append(h("button", {
        type: "button", class: "preset", role: "listitem", "aria-pressed": String(on), "aria-label": `${p.name} 프리셋 입히기`,
        style: { "--pc": p.canvas, "--pa": p.accent, "--pt": p.text }, onclick: () => applyPreset(p),
      }, h("span", { class: "pv", "aria-hidden": "true" }, h("i", { class: "s" }), h("i", { class: "l1" }), h("i", { class: "l2" }), h("i", { class: "dot" })), h("span", { class: "pn" }, p.name)));
    }
    return section(`프리셋 (${modeName(m)})`, { acts: h("span", { class: "muted" }, m === "dark" ? "라이트는 아래 툴바에서" : "다크는 아래 툴바에서") },
      grid, h("p", { class: "hint" }, "누르면 지금 보고 있는 모드의 색이 통째로 바뀌어요."));
  }

  // ---------------------------------------------------------------- roles
  function roleRow(m, role) {
    const own = S.model.colors[m];
    const set = own[role] != null;
    const row = h("div", { class: "role" + (set ? "" : " unset"), "data-role": role });
    const cf = colorField(own[role] || "", (v, c) => { setRole(m, role, v.trim(), c); row.classList.toggle("unset", !v.trim()); }, { placeholder: DATA.STOCK[m][role], noAlpha: true, label: DATA.ROLE_LABEL[role] || role, fk: `role-${m}-${role}` });
    row.append(h("span", { class: "rl", "data-tip": role }, DATA.ROLE_LABEL[role] || role), cf.firstChild,
      iconBtn("x", "기본값으로 되돌리기", () => { setRole(m, role, "", true); renderRight(); }, { cls: "x", size: 14 }));
    return row;
  }
  function renderRoles(b) {
    const m = mode();
    const own = S.model.colors[m];
    const sec = section(`${modeName(m)} 모드 색 역할`, { acts: h("span", { class: "muted" }, `${Object.keys(own).length}/61 지정`) });
    const search = h("input", { type: "search", placeholder: "역할 찾기 (예: sidebar, 말풍선)", "aria-label": "색 역할 찾기", value: S.roleFilter, "data-fk": "role-search" });
    const list = h("div");
    search.addEventListener("input", () => { S.roleFilter = search.value; renderList(); });
    sec.append(h("p", { class: "hint", style: { marginTop: 0 } }, "큰 틀은 디자인 탭의 기본 색(배경, 강조, 글자)과 프리셋으로 잡고, 여기서는 하나씩 다듬어요. 흐린 항목은 기본값이에요. 다른 모드는 아래 툴바에서 바꿔요."),
      h("label", { class: "search", style: { margin: "8px 0 0" } }, ic("search", 14), search), list);
    function renderList() {
      list.innerHTML = "";
      const q = S.roleFilter.trim().toLowerCase();
      for (const g of DATA.GROUPS) {
        const roles = g.roles.filter(([r, l]) => !q || r.toLowerCase().includes(q) || l.toLowerCase().includes(q));
        if (!roles.length) continue;
        const open = !!q || S.roleOpen.has(g.title);
        const id = "rg-" + DATA.GROUPS.indexOf(g);
        const wrap = h("div", { class: "rgroup" },
          h("button", { type: "button", "aria-expanded": String(open), "aria-controls": id, "data-fk": id + "-btn", onclick: () => { open ? S.roleOpen.delete(g.title) : S.roleOpen.add(g.title); persist(); keepFocus(renderList); } },
            ic(open ? "chevron-down" : "chevron-right", 12), g.title, h("span", { class: "muted" }, `${roles.filter(([r]) => own[r]).length}/${roles.length}`)));
        if (open) { const inner = h("div", { id }); for (const [r] of roles) inner.append(roleRow(m, r)); wrap.append(inner); }
        list.append(wrap);
      }
    }
    renderList();
    b.append(sec);
  }
  function focusRole(role) {
    const g = DATA.GROUPS.find((x) => x.roles.some(([r]) => r === role));
    if (g) S.roleOpen.add(g.title);
    S.roleFilter = "";
    // the color roles tab may be in another window: that one shows the role
    if (!hostsTab("roles")) { chan.post({ type: "role", role }); if (!PANEL) showTab("roles"); return; }
    if (!PANEL) { S.dockTab[S.place.roles] = "roles"; if (S.place.roles === "bottom") S.drawerOpen = true; persist(); renderDocks(); renderTop(); }
    renderRight();
    const row = document.querySelector(`.role[data-role="${role}"]`);
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    row.classList.add("flash");
    const inp = row.querySelector("input.code");
    if (inp) inp.focus();
  }

  // ---------------------------------------------------------------- inspector
  let installedFamilies;
  function systemFontPicker(fonts, getProp, setProp) {
    const current = getProp("font-family");
    const label = fonts.find(([v]) => v === current)?.[1] || current.split(",")[0].replaceAll('"', "");
    const button = h("button", { type: "button", class: "btn font-trigger", "aria-haspopup": "dialog", "aria-expanded": "false",
      onclick: () => openPicker(button, "글꼴", current, preview, value => {
        setProp("font-family", value, true);
        renderRight();
      }, renderFrameCss, false, fontPanel)
    }, ic("typography", 16), h("span", {}, label), ic("chevron-down", 14));
    function preview(value) {
      const model = S.model;
      try {
        S.model = structuredClone(model);
        previewingStyle = true;
        setProp("font-family", value, false);
      } finally {
        S.model = model;
        previewingStyle = false;
      }
    }
    function fontPanel(panel, initial, show, cancel, _, apply) {
      panel.classList.add("system-fonts");
      const search = h("input", { type: "search", placeholder: "글꼴 검색", "aria-label": "설치된 글꼴 검색" });
      const status = h("small", { role: "status" });
      const list = h("div", { class: "font-results" });
      panel.append(h("div", { class: "row" }, h("strong"), h("span", { class: "spacer" }), iconBtn("x", "닫기", cancel)),
        search, status, list, h("small", {}, "한글이 없는 글꼴은 한글만 다른 글꼴로 보여요."));
      let index = -1, rows = [];
      function highlight(i) {
        if (!rows[i] || i === index) return;
        rows[index]?.classList.remove("hot");
        index = i;
        rows[i].classList.add("hot");
        show(rows[i].value);
      }
      function draw() {
        index = -1;
        const query = search.value.trim().toLowerCase();
        const options = [...fonts, ...(installedFamilies || []).map(n => ['"' + n + '", system-ui, sans-serif', n])];
        rows = options.filter(([, n]) => n.toLowerCase().includes(query)).map(([value, name], i) => {
          const row = h("button", { class: "btn ghost", type: "button", value, title: name,
            "aria-pressed": String(value === initial), onpointermove: () => highlight(i),
            onclick: () => { highlight(i); apply(); } },
            h("span", {}, name), h("span", { style: { fontFamily: value || "system-ui" } }, "가나다 Aa"));
          return row;
        });
        list.replaceChildren(...rows);
        list.scrollTop = 0;
        status.textContent = installedFamilies ? (rows.length ? rows.length + "개 · 클릭해서 적용해요" : "일치하는 글꼴이 없어요.") : "글꼴을 불러오고 있어요.";
      }
      search.oninput = () => { show(initial); draw(); };
      search.onkeydown = e => {
        if (!["ArrowDown", "ArrowUp"].includes(e.key) || !rows.length) return;
        e.preventDefault();
        highlight(clamp(index + (e.key === "ArrowDown" ? 1 : -1), 0, rows.length - 1));
        rows[index].scrollIntoView({ block: "nearest" });
      };
      draw();
      if (!installedFamilies) bridge.fonts().then(({ families }) => {
        installedFamilies = families.sort((a, b) => a.localeCompare(b, "ko"));
        if (panel.isConnected) draw();
      }).catch(() => { status.textContent = "설치된 글꼴을 불러오지 못했습니다."; });
    }
    return button;
  }

  function selectorSection(base, current) {
    const boost = M.splitTop(base, ",").map(s => s.trim() + ":is(*,.t3-priority)").join(", ");
    const input = h("textarea", { rows: 2, class: "selector-input", "aria-label": "CSS 선택자", spellcheck: "false" });
    input.value = current?.target || base;
    const status = h("div", { class: "hint", role: "status" });
    const apply = h("button", { type: "button", class: "btn", onclick: () => commit(input.value) }, "적용");
    function inspect(highlight) {
      const sel = input.value.trim();
      if (highlight) drawOverlays();
      try {
        if (!fdoc || !sel || /[{};]|\/\*/.test(sel)) throw Error();
        const matches = fdoc.querySelectorAll(sel);
        const conflict = S.model.rules.some(r => r !== current && r.mode === S.selMode && (r.target || r.sel) === sel);
        status.textContent = conflict ? "같은 선택자가 이미 있어요." : sel.includes("::") ? "가상 요소는 개수를 셀 수 없어요." : "미리보기에서 " + matches.length + "개 일치";
        if (highlight && overlays) for (let i = 0; i < Math.min(matches.length, 40); i++) box(matches[i], "sel2");
        apply.disabled = conflict;
      } catch {
        status.textContent = "선택자 문법을 확인해 주세요.";
        apply.disabled = true;
      }
      return !apply.disabled;
    }
    function commit(value) {
      input.value = value.trim();
      if (!inspect(false)) return;
      const r = rule(base, S.selMode, true);
      if (input.value === base) {
        delete r.target;
        if (!r.props.length) S.model.rules.splice(S.model.rules.indexOf(r), 1);
      } else r.target = input.value;
      changed(true); renderRight();
    }
    input.addEventListener("input", () => inspect(true));
    input.addEventListener("focus", () => inspect(true));
    input.addEventListener("blur", () => drawOverlays());
    const saved = !current?.target ? "base" : current.target === boost ? "boost" : "custom";
    const cancel = h("button", { type: "button", class: "btn ghost", onclick: restore }, "취소");
    const controls = h("div", {});
    const sec = section("CSS 선택자", {}, controls, input,
      h("div", { class: "row" }, status, h("span", { class: "spacer" }), cancel, apply));
    function showMode(value) {
      input.readOnly = value !== "custom";
      apply.hidden = cancel.hidden = input.readOnly;
      controls.replaceChildren(radios("선택자 방식",
        [["base", "기본"], ["boost", "우선순위 강화"], ["custom", "사용자 지정"]], value,
        v => {
          if (v === "custom") {
            showMode(v);
            // Focus after the radio group's focus restoration.
            queueMicrotask(() => { if (input.isConnected && !input.readOnly) { input.focus(); input.select(); } });
          } else if (v === saved) restore();
          else commit(v === "base" ? base : boost);
        }, { full: true }));
      inspect(false);
    }
    function restore() {
      input.value = current?.target || base;
      showMode(saved);
      drawOverlays();
      controls.querySelector('[aria-checked="true"]').focus();
    }
    input.addEventListener("keydown", e => {
      if (input.readOnly || e.isComposing) return;
      if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault(); e.stopPropagation();
        if (e.key === "Escape") restore(); else commit(input.value);
      }
    });
    showMode(saved);
    if (current?.props.length) {
      const details = h("details", { class: "priority-list" }, h("summary", {}, "속성별 !important"));
      current.props.forEach(([name], i) => {
        const pinned = current.priority?.[i];
        details.append(h("div", { class: "grid2" }, h("span", { title: name }, name),
          selectField(name + " 우선순위", pinned == null ? "" : String(pinned),
            [["", "기본값"], ["true", "항상 사용"], ["false", "사용 안 함"]], value => {
              (current.priority ||= [])[i] = value === "" ? null : value === "true";
              changed(true);
            })));
      });
      sec.append(details);
    }
    return sec;
  }

  function renderInspector(b) {
    const s = S.sel;
    const cur = rule();
    const count = (m) => (S.model.rules.find((x) => x.sel === s && x.mode === m) || { props: [] }).props.length;
    const parents = ancestry(s);
    b.append(h("section", { class: "sec", "aria-label": "선택한 요소" },
      parents.length ? h("nav", { class: "crumbs", "aria-label": "상위 요소" },
        ...parents.slice(0, 4).reverse().flatMap((p) => [h("button", { type: "button", class: "crumb", "data-tip": "이 상위 요소 선택", onclick: () => select(p.sel, p.el) }, LABEL[p.sel] || p.sel), ic("chevron-right", 10)]),
        h("span", { class: "crumb here" }, LABEL[s] || s)) : null,
      h("div", { class: "sel-title" }, ic(s === "body" ? "typography" : "box", 14), LABEL[s] || s, h("span", { class: "spacer" }),
        parents.length ? iconBtn("chevron-up", `한 단계 위 선택: ${LABEL[parents[0].sel] || parents[0].sel}`, () => select(parents[0].sel, parents[0].el), { kbd: "Shift+Enter", size: 14 }) : null,
        iconBtn("focus-2", "선택한 요소로 확대", zoomToSelection, { kbd: "Shift+2", size: 14 }),
        iconBtn("code", cur ? "이 요소의 코드 보기" : "이 요소에 준 스타일이 아직 없어요", () => codeOfRule(cur), { disabled: !cur, size: 14 }),
        iconBtn("trash", "이 요소에 준 스타일 지우기", () => {
          S.model.rules = S.model.rules.filter((x) => x !== cur && !(x.mode === S.selMode && linkedRule(s, x)));
          changed(true); renderRight();
        }, { disabled: !cur && !S.model.rules.some(x => x.mode === S.selMode && linkedRule(s, x)), size: 14 })),
      h("div", { class: "sel-sel" }, s),
      radios("적용할 모드", [["all", "모든 모드"], ["dark", "다크만"], ["light", "라이트만"]].map(([v, l]) => [v, l, null, count(v) ? h("span", { class: "muted" }, ` ${count(v)}`) : null]), S.selMode, (v) => { S.selMode = v; persist(); renderRight(); }, { full: true })));

    b.append(selectorSection(s, cur));
    const composer = COMPOSER;
    if (s === "[data-chat-composer-form]" || s === PROMPT_TEXT || s === PROMPT_HINT) {
      b.append(section("입력창 외곽선", {}, h("button", { class: "btn", onclick: () => select(composer, fdoc?.querySelector(composer)) }, "입력창 카드의 테두리·둥글기 편집")));
    }
    const placement = "--studio-stroke-position";
    const positionControl = (label, current, change) => radios(label,
      [["inside", "내부"], ["center", "중간"], ["outside", "외부"]], current || "inside",
      value => { change(value); renderRight(); }, { full: true });
    if (s === composer) {
      const edge = COMPOSER_EDGE;
      const read = p => getPropOn(edge, S.selMode, p);
      const edgeColor = (value, commit) => {
        const gradient = !!parseGradient(value);
        if (gradient || read("mask") === strokeMask) {
          for (const [key, v] of [["background-image", value], ["mask", strokeMask], ["mask-composite", "exclude"]])
            setPropOn(edge, S.selMode, key, gradient ? v : "", false);
        }
        setPropOn(edge, S.selMode, "border-color", gradient ? "transparent" : value, commit);
      };
      // The absolute outline doesn't participate in layout. Reserve its inward
      // portion on the inner surface, preserving the host's own padding.
      const syncSpace = commit => {
        const pos = read(placement);
        const width = read("border-width");
        const space = width && pos !== "outside" && read("border-style") !== "none"
          ? `max(1px, calc(${width} * ${pos === "center" ? 0.5 : 1}))` : "";
        const auto = getPropOn(COMPOSER_SPACE, S.selMode, "--studio-edge-space");
        const padding = getPropOn(COMPOSER_SPACE, S.selMode, "padding");
        if (padding && padding !== "var(--studio-edge-space)") return;
        if (!space && !auto) return;
        setPropOn(COMPOSER_SPACE, S.selMode, "--studio-edge-space", space, false);
        setPropOn(COMPOSER_SPACE, S.selMode, "padding", space ? "var(--studio-edge-space)" : "", commit);
      };
      const write = (p, value, commit) => {
        setPropOn(edge, S.selMode, p, value, commit);
        if ([placement, "border-width", "border-style"].includes(p)) syncSpace(commit);
        if (p !== placement && (p !== "border-width" || !read(placement))) return;
        const pos = read(placement);
        const width = read("border-width") || "1px";
        setPropOn(edge, S.selMode, "inset", pos ? `calc(${width} * ${pos === "center" ? -0.5 : -1})` : "", commit);
      };
      b.append(section("입력창 외곽선", { cls: "stack", acts: iconBtn("refresh", "외곽선 초기화", () => {
        edgeColor("", true);
        for (const p of ["border-width", "border-style", placement]) write(p, "", true);
        renderRight();
      }) },
        fillRow("외곽선 색", () => read("background-image") || read("border-color"), edgeColor, false, true),
        h("div", { class: "grid2" },
          numField("W", num(read("border-width")), (v, c) => write("border-width", px(v), c), { tip: "외곽선 두께", min: 0, unit: "px", placeholder: "기본" }),
          selectField("외곽선 모양", read("border-style"), [["", "기본"], ["solid", "실선"], ["dashed", "점선"], ["none", "없음"]], v => write("border-style", v, true))),
        positionControl("외곽선 위치", read(placement), v => write(placement, v === "inside" ? "" : v, true)),
        read("border-width") && !read(placement) && !getPropOn(COMPOSER_SPACE, S.selMode, "padding")
          ? h("button", { class: "btn", onclick: () => { syncSpace(true); renderRight(); } }, "기존 외곽선에 맞춰 안쪽 여백 조정") : null,
        h("p", { class: "hint" }, "모서리 둥글기는 레이어에서 바꿔요.")));
    }


    // the element's colors first: that's what people come here to change
    const rel = RELATED[s];
    if (rel) {
      const m = mode();
      const rs = section(`이 요소의 색 (${modeName(m)})`, {}, h("p", { class: "hint", style: { margin: "0 0 6px" } }, "앱 전체 색 역할이라, 같은 색을 쓰는 다른 곳도 함께 바뀌어요. 이 요소만 바꾸려면 아래 채우기를 쓰세요."));
      for (const role of rel) rs.append(roleRow(m, role));
      b.append(rs);
    }

    // layer
    const hidden = getProp("display") === "none";
    const op = getProp("opacity");
    b.append(section("레이어", { acts: iconBtn(hidden ? "eye-off" : "eye", hidden ? "다시 보이기" : "숨기기", () => { setProp("display", hidden ? "" : "none", true); renderRight(); }, { pressed: hidden }) },
      ...layerFields(numField("", op === "" ? "" : Math.round(parseFloat(op) * 100), (v, c) => setProp("opacity", v === "" ? "" : String(clamp(parseFloat(v) || 0, 0, 100) / 100), c), { icon: "droplet", tip: "불투명도", unit: "%", step: 1, min: 0, max: 100, base: 100, placeholder: "100" }))));

    /** Opacity next to the corner radius; the radius opens into four corners like Figma's "Independent corners". */
    function layerFields(opacity) {
      const rad = getProp("border-radius");
      function radius(v, c) {
        if (s === COMPOSER && !rule()?.target) {
          for (const part of [COMPOSER_INNER, COMPOSER_GLASS]) setPropOn(part, S.selMode, "border-radius", v, false);
        }
        setProp("border-radius", v, c);
      }
      const g = sidesBox("radius", {
        get: () => sides(rad), put: (s, c) => radius(joinSides(s), c), min: 0, placeholder: "0",
        toggleTip: "모서리 따로 정하기", inline: true,
        mains: [{ icon: "border-radius", tip: "모서리 둥글기", idx: [0, 1, 2, 3] }],
        // CSS order is top-left, top-right, bottom-right, bottom-left; the grid shows them where they sit
        parts: [{ icon: "radius-top-left", tip: "왼쪽 위 모서리", i: 0 }, { icon: "radius-top-right", tip: "오른쪽 위 모서리", i: 1 },
          { icon: "radius-bottom-left", tip: "왼쪽 아래 모서리", i: 3 }, { icon: "radius-bottom-right", tip: "오른쪽 아래 모서리", i: 2 }],
      });
      if (!g) return [h("div", { class: "grid2" }, opacity, textField("", rad, (v, c) => radius(pxList(v), c), { icon: "border-radius", code: true, aria: "모서리 둥글기 (border-radius 값)" }))];
      return [h("div", { class: "grid2" }, opacity, ...g.mains), g.parts];
    }

    const move = getProp("translate").trim();
    const coords = move ? move.split(/\s+/) : ["", ""];
    const offsets = coords.length <= 2 && coords.every(v => !v || LENGTH.test(v))
      ? h("div", { class: "grid2" }, ...["X", "Y"].map((axis, i) =>
          numField(axis, num(coords[i] || ""), (v, c) => {
            coords[i] = v.trim();
            setProp("translate", coords.some(Boolean) ? [px(coords[0] || "0"), px(coords[1] || "0")].join(" ") : "", c);
          }, { tip: axis + " 위치 이동", step: 1, unit: "px", placeholder: "0" })))
      : textField("XY", move, (v, c) => setProp("translate", v, c), { aria: "위치 이동 CSS", code: true });
    b.append(section("위치 이동", { acts: iconBtn("refresh", "위치 초기화", () => { setProp("translate", "", true); renderRight(); }) },
      offsets, h("p", { class: "hint" }, "원래 자리를 유지한 채 이동해요. 다른 요소도 밀어내려면 바깥 여백을 조절하세요.")));
    // size & spacing
    const pad = getProp("padding");
    const SIDES = ["top", "right", "bottom", "left"];
    const SIDE_PARTS = (what) => [{ icon: "border-top", tip: `위 ${what}`, i: 0 }, { icon: "border-right", tip: `오른쪽 ${what}`, i: 1 },
      { icon: "border-bottom", tip: `아래 ${what}`, i: 2 }, { icon: "border-left", tip: `왼쪽 ${what}`, i: 3 }];
    const SIDE_MAINS = (what) => [{ icon: "arrow-autofit-width", tip: `가로 ${what} (왼쪽·오른쪽)`, idx: [1, 3] }, { icon: "arrow-autofit-height", tip: `세로 ${what} (위·아래)`, idx: [0, 2] }];
    const padBox = sidesBox("padding", {
      get: () => sides(pad), put: (s, c) => setProp("padding", joinSides(s), c), min: 0, placeholder: "기본",
      title: "안쪽 여백", toggleTip: "안쪽 여백을 변마다 따로 정하기", mains: SIDE_MAINS("안쪽 여백"), parts: SIDE_PARTS("안쪽 여백"),
    });
    // margins are longhands: the alignment buttons below write margin-left/right/top/bottom too (auto or 0px)
    const marBox = sidesBox("margin", {
      get: () => { const s = SIDES.map((d) => getProp("margin-" + d)); return s.every((x) => x === "" || x === "auto" || LENGTH.test(x)) ? s : null; },
      put: (s, c) => SIDES.forEach((d, i) => setProp("margin-" + d, px(s[i]), c && i === 3)), placeholder: "0",
      title: "바깥 여백", toggleTip: "바깥 여백을 변마다 따로 정하기", mains: SIDE_MAINS("바깥 여백"), parts: SIDE_PARTS("바깥 여백"),
    });
    b.append(section("크기와 여백", { acts: iconBtn("refresh", "이 요소의 크기와 여백 초기화", () => {
      for (const [p] of [...(rule()?.props || [])]) {
        if (/^((min-|max-)?(height|width)|margin(-.+)?|padding(-.+)?)$/.test(p)) setProp(p, "", true);
      }
      renderRight();
    }) },
      h("div", { class: "grid2" },
        numField("W", num(getProp("width")), (v, c) => setProp("width", px(v), c), { tip: "너비", step: 1, min: 0, unit: "px", placeholder: "자동" }),
        numField("H", num(getProp("height")), (v, c) => setProp("height", px(v), c), { tip: "높이", step: 1, min: 0, unit: "px", placeholder: "자동" })),
      ...(padBox ? padBox.block() : [h("div", { class: "row" }, textField("", pad, (v, c) => setProp("padding", pxList(v), c), { icon: "box-padding", code: true, aria: "안쪽 여백 (padding 값)" }))]),
      ...(marBox ? marBox.block() : []),
      alignRow()));

    /**
     * Where the element sits inside its parent. Done with auto margins: they work for block, flex and grid
     * children alike (horizontally; vertically only in flex/grid parents with spare height, so that row shows only then).
     * An element that fills its parent has no room to move, so this matters once it is narrower (W/H).
     */
    function alignRow() {
      const el = pickedEl();
      const parent = el && el.parentElement && fdoc.defaultView.getComputedStyle(el.parentElement).display;
      // vertical auto margins only move it in a flex/grid parent; a block parent stacks its children top to bottom
      const flexy = /flex|grid/.test(parent || "");
      const room = el && el.parentElement ? el.parentElement.clientHeight - el.getBoundingClientRect().height : 0;
      const pick = (a, b) => { const x = getProp(a) === "auto", y = getProp(b) === "auto"; return x && y ? "center" : x ? "end" : y ? "start" : ""; };
      const put = (a, b, v) => {
        setProp(a, v === "end" || v === "center" ? "auto" : v === "start" ? "0px" : "", false);
        setProp(b, v === "start" || v === "center" ? "auto" : v === "end" ? "0px" : "", true);
        renderRight();
      };
      const hz = pick("margin-left", "margin-right"), vt = pick("margin-top", "margin-bottom");
      const row = (label, cur, opts, a, b, off) => {
        const g = radios(label + " 정렬", opts, cur, (v) => put(a, b, v), { iconOnly: true, full: true });
        if (off) g.querySelectorAll("button").forEach((x) => { if (x.getAttribute("aria-checked") !== "true") x.disabled = true; });
        return h("div", { class: "row align-row" },
          h("span", { class: "muted lbl" }, label), g,
          h("span", { class: "clr" }, cur ? iconBtn("x", label + " 정렬 지우기", () => put(a, b, ""), { size: 14 }) : null));
      };
      return h("div", { class: "align-box" },
        row("가로", hz, [["start", "왼쪽", "align-el-left"], ["center", "가운데", "align-el-center"], ["end", "오른쪽", "align-el-right"]], "margin-left", "margin-right"),
        row("세로", vt, [["start", "위", "align-el-top"], ["center", "가운데", "align-el-middle"], ["end", "아래", "align-el-bottom"]], "margin-top", "margin-bottom", !flexy),
        el && !flexy ? h("p", { class: "hint" }, "위에서부터 쌓이는 배치예요. 위아래로 옮기려면 위치 이동의 Y 값을 바꿔 보세요.")
          : el && room <= 2 && !vt ? h("p", { class: "hint" }, "세로 정렬에 쓸 여유 공간이 없어요. 위치 이동의 Y 값으로 옮길 수 있어요.") : null);
    }

    // fill
    const gradientKey = "--studio-text-gradient";
    b.append(fillSection("채우기", () => getProp("background"), (v, c) => {
      if (v && getProp(gradientKey)) return toast("글자 그라데이션을 지우거나 상위 요소에 배경을 지정해 주세요.");
      setProp("background", v, c);
    }));

    // stroke
    const pos = getProp(placement);
    const bd = getProp(pos ? "outline" : "border");
    const ring = strokeLayer(s);
    const ringKey = "--studio-stroke-gradient";
    const readRing = () => getPropOn(ring, S.selMode, ringKey);
    function paintRing(value, width, position) {
      if (!value && !readRing()) return;
      // The containing block starts inside the transparent border for inside strokes.
      const node = pickedEl();
      const clipped = node && ["hidden", "clip"].includes(fdoc.defaultView.getComputedStyle(node).overflow);
      const offset = position === "center" ? -width / 2 : !clipped || position === "outside" ? -width : 0;
      if (value && !readRing() && node && fdoc.defaultView.getComputedStyle(node).position === "static" && !getProp("position")) {
        setProp("--studio-ring-anchor", "1", false);
        setProp("position", "relative", false);
      } else if (!value && getProp("--studio-ring-anchor")) {
        if (getProp("position") === "relative") setProp("position", "", false);
        setProp("--studio-ring-anchor", "", false);
      }
      const props = { [ringKey]: value, content: '""', position: "absolute", "pointer-events": "none",
        inset: offset + "px", "box-sizing": "border-box", "border-radius": "inherit",
        border: width + "px solid transparent", "background-image": "var(--studio-stroke-gradient)",
        mask: strokeMask, "mask-composite": "exclude" };
      for (const [p, v] of Object.entries(props)) setPropOn(ring, S.selMode, p, value ? v : "", false);
    }
    function writeStroke(value, position, commit) {
      const outer = value && position && position !== "inside";
      if (outer && !pos && ["outline", "outline-offset", "outline-width", "outline-style", "outline-color"].some(getProp)) {
        toast("기존 outline 설정을 지운 뒤 위치를 변경해 주세요.");
        return;
      }
      if (outer || pos) {
        setProp(placement, outer ? position : "", false);
        setProp("outline", outer ? value : "", false);
        setProp("outline-offset", outer ? (position === "center" ? -parseFloat(value) / 2 : 0) + "px" : "", false);
      }
      if (readRing()) paintRing(value ? readRing() : "", parseFloat(value) || 0, position);
      setProp("border", outer ? "0" : value, commit);
    }
    const bm = bd.match(/^([\d.]+)px\s+(solid|dashed|dotted|double)\s+(.+)$/);
    const stroke = section(s === COMPOSER ? "추가 테두리" : "테두리", { empty: !bd, cls: "stack", acts: bd ? null : iconBtn("plus", "테두리 추가", () => { setProp("border", "1px solid #ffffff26", true); renderRight(); }) });
    if (bd && bm) {
      let [, bw, bs, bc] = bm;
      const put = (c) => writeStroke(`${bw || 0}px ${bs} ${bc || "currentColor"}`, pos, c);
      const node = pickedEl();
      const canRing = readRing() || (s !== COMPOSER && !rule()?.target && node && !node.matches("input,img,textarea,select,svg") &&
        !s.includes("::") && !rule(ring) && ["none", "normal"].includes(fdoc.defaultView.getComputedStyle(node, "::after").content));
      const color = (v, c) => {
        const gradient = !!parseGradient(v);
        if (gradient || readRing()) paintRing(gradient ? v : "", +bw, pos);
        bc = gradient ? "transparent" : v;
        put(c);
      };
      stroke.append(canRing ? fillRow("테두리 색", () => readRing() || bc, color, false, true)
        : colorField(bc, color, { label: "테두리 색" }),
        h("div", { class: "row" },
          numField("", bw, (v, c) => { bw = num(v) || "0"; put(c); }, { icon: "border-corners", tip: "두께", unit: "px", step: 1, min: 0 }),
          selectField("선 모양", bs, [["solid", "실선"], ["dashed", "파선"], ["dotted", "점선"], ["double", "이중선"]], (v) => { bs = v; put(true); }),
          iconBtn("minus", "테두리 지우기", () => { writeStroke("", pos, true); renderRight(); })),
        positionControl("테두리 위치", pos, v => writeStroke(getProp(pos ? "outline" : "border"), v, true)));
    } else if (bd) stroke.append(h("div", { class: "row" }, textField("", bd, (v, c) => setProp("border", v, c), { code: true, aria: "border 값" }), iconBtn("minus", "테두리 지우기", () => { setProp("border", "", true); renderRight(); })));
    if (s !== COMPOSER || bd) b.append(stroke);
    {
      const priorityButton = (label, priority) =>
        h("button", { class: "btn", onclick: () => {
          let found = false;
          for (const sel of s === COMPOSER ? [s, ...composerParts] : [s]) {
            const r = rule(sel);
            if (!r) continue;
            r.props.forEach(([p], i) => {
              if (layoutProps.test(p) || /^(border|outline)/.test(p)) {
                (r.priority ||= [])[i] = priority;
                found = true;
              }
            });
          }
          if (!found) return toast("먼저 배치나 테두리 값을 입력해 주세요.");
          changed(true); renderRight();
        } }, label);
      b.append(section("배치·테두리 우선순위", {},
        h("div", { class: "row" }, priorityButton("!important 적용", true), priorityButton("기본값 복원", null)),
        h("p", { class: "hint" }, "상위 요소의 잘림이나 공간 제한은 해당 상위 요소에서 조정해요. 속성별 설정에서 해제할 수 있어요.")));
    }

    function textSection(target, from) {
      const hint = target === PROMPT_HINT;
      // Text values that older themes kept on the container still show here. The first
      // change moves all of them to the text element, where T3's own text classes can't win.
      const legacyKeys = from ? ["color", "font-family", "font-size", "font-weight", "line-height", "letter-spacing"] : [];
      const getProp = p => getPropOn(target, S.selMode, p) || (legacyKeys.includes(p) ? getPropOn(from, S.selMode, p) : "");
      const setProp = (p, v, commit) => {
        for (const key of legacyKeys) {
          const old = getPropOn(from, S.selMode, key);
          if (!old) continue;
          setPropOn(from, S.selMode, key, "", false);
          if (key !== p && !getPropOn(target, S.selMode, key)) setPropOn(target, S.selMode, key, old, false);
        }
        setPropOn(target, S.selMode, p, v, commit);
      };
      const reset = hint ? iconBtn("refresh", "안내 문구 스타일 초기화", () => {
        const keys = ["color", "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "opacity"];
        if (getProp(gradientKey)) keys.push(gradientKey, "background-image", "background-clip", "-webkit-text-fill-color");
        for (const key of keys) if (getProp(key)) setProp(key, "", true);
        renderRight();
      }) : null;
      // Keep the original solid color as the fallback when the gradient is removed.
      const textFill = fillRow(hint ? "안내 문구 색" : "글자색", () => getProp(gradientKey) || getProp("color"), (value, commit) => {
        if (parseGradient(value)) {
          if (!getProp(gradientKey)) {
            setProp("background-image", "var(--studio-text-gradient)", false);
            setProp("background-clip", "text", false);
            setProp("-webkit-text-fill-color", "transparent", false);
          }
          setProp(gradientKey, value, commit);
        } else if (getProp(gradientKey)) {
          for (const p of [gradientKey, "background-image", "background-clip"]) setProp(p, "", false);
          setProp("-webkit-text-fill-color", "", commit);
        } else {
          setProp("color", value, commit);
        }
      }, getProp);
      const fonts = [["", hint ? "입력한 글과 같은 글꼴" : "기본 글꼴"], ...S.model.fonts.map((f) => [`"${f.family}", system-ui, sans-serif`, `${f.family} (에셋)`]),
      ];
      b.append(section(hint ? "안내 문구" : target === PROMPT_TEXT ? "입력한 글" : "텍스트", { acts: reset, cls: "stack" },
        hint ? h("p", { class: "hint" }, "글꼴, 위치, 너비, 여백은 입력한 글을 따라가요.") : null,
        textFill,
        hint ? numField("", getProp("opacity") === "" ? "" : Math.round(Number(getProp("opacity")) * 100),
          (v, c) => setProp("opacity", v === "" ? "" : String(clamp(parseFloat(v) || 0, 0, 100) / 100), c),
          { icon: "droplet", tip: "안내 문구 불투명도", unit: "%", step: 1, min: 0, max: 100, base: 100, placeholder: "100" }) : null,
        systemFontPicker(fonts, getProp, setProp),
        h("div", { class: "grid2" },
          selectField("굵기", getProp("font-weight"), [["", hint ? "같은 굵기" : "기본 굵기"], ["300", "Light 300"], ["400", "Regular 400"], ["500", "Medium 500"], ["600", "Semibold 600"], ["700", "Bold 700"], ["800", "Extra 800"]], (v) => setProp("font-weight", v, true)),
          numField("", num(getProp("font-size")), (v, c) => setProp("font-size", px(v), c), { icon: "letter-case", tip: "글자 크기", unit: "px", step: 1, min: 6, placeholder: hint ? "동일" : "기본", base: 13 }),
          numField("", num(getProp("line-height")), (v, c) => setProp("line-height", v, c), { icon: "line-height", tip: "줄 간격", step: 0.05, min: 0.5, placeholder: hint ? "동일" : "기본", base: 1.5 }),
          numField("", num(getProp("letter-spacing")), (v, c) => setProp("letter-spacing", px(v), c), { icon: "letter-spacing", tip: "자간", unit: "px", step: 0.1, placeholder: hint ? "동일" : "0" }))));
    }
    textSection(TEXT_IN[s] || s, TEXT_IN[s] ? s : null);
    if (s === PROMPT_TEXT) textSection(PROMPT_HINT);

    // effects
    const sh = getProp("box-shadow");
    const shm = sh.match(/^(-?[\d.]+)px\s+(-?[\d.]+)px\s+([\d.]+)px(?:\s+(-?[\d.]+)px)?\s+(.+)$/);
    const blur = (getProp("backdrop-filter").match(/blur\(([\d.]+)px\)/) || [])[1] || "";
    const hasBlur = !!getProp("backdrop-filter");
    const fx = section("효과", {
      empty: !sh && !hasBlur, acts: h("span", { style: { display: "flex", gap: "2px" } },
        !sh ? iconBtn("shadow", "그림자 추가", () => { setProp("box-shadow", "0px 4px 16px 0px #00000066", true); renderRight(); }) : null,
        !hasBlur ? iconBtn("background", "배경 흐림 추가 (유리 효과)", () => { setProp("backdrop-filter", "blur(12px)", true); renderRight(); }) : null),
    });
    if (sh && shm) {
      let [, sx, sy, sb, ss, sc] = shm; ss = ss || "0";
      const put = (c) => setProp("box-shadow", `${sx}px ${sy}px ${sb}px ${ss}px ${sc}`, c);
      fx.append(h("div", { class: "sec-h", style: { margin: "4px 0 6px" } }, h("span", { style: { flex: 1 } }, "그림자"), iconBtn("minus", "그림자 지우기", () => { setProp("box-shadow", "", true); renderRight(); })),
        h("div", { class: "grid2" },
          numField("X", sx, (v, c) => { sx = num(v) || "0"; put(c); }, { tip: "가로 위치", step: 1 }),
          numField("Y", sy, (v, c) => { sy = num(v) || "0"; put(c); }, { tip: "세로 위치", step: 1 }),
          numField("B", sb, (v, c) => { sb = num(v) || "0"; put(c); }, { tip: "흐림", step: 1, min: 0 }),
          numField("S", ss, (v, c) => { ss = num(v) || "0"; put(c); }, { tip: "퍼짐", step: 1 })),
        h("div", { class: "row" }, colorField(sc, (v, c) => { sc = v; put(c); }, { label: "그림자 색" })));
    } else if (sh) fx.append(h("div", { class: "row" }, textField("", sh, (v, c) => setProp("box-shadow", v, c), { code: true, aria: "box-shadow 값" }), iconBtn("minus", "그림자 지우기", () => { setProp("box-shadow", "", true); renderRight(); })));
    if (hasBlur) {
      fx.append(h("div", { class: "row" },
        numField("", blur, (v, c) => setProp("backdrop-filter", num(v) ? `blur(${num(v)}px)` : "", c), { icon: "background", tip: "배경 흐림", unit: "px", step: 1, min: 0 }),
        iconBtn("minus", "배경 흐림 지우기", () => { setProp("backdrop-filter", "", true); renderRight(); })),
        h("p", { class: "hint" }, "반투명한 채우기와 함께 쓰면 유리처럼 보여요."));
    }
    b.append(fx);

    // advanced
    const KNOWN = new Set(["translate", "background", "border", "border-radius", "padding", "width", "height", "color", "font-family", "font-size", "font-weight", "letter-spacing", "line-height", "box-shadow", "backdrop-filter", "opacity", "display", "margin-left", "margin-right", "margin-top", "margin-bottom"]);
    // margins show here only when a value is something the 바깥 여백 fields can't show (calc(), %, var() ...)
    if (pos) for (const p of [placement, "outline", "outline-offset"]) KNOWN.add(p);
    if (getProp(gradientKey)) for (const p of [gradientKey, "background-image", "background-clip", "-webkit-text-fill-color"]) KNOWN.add(p);
    const other = ((cur && cur.props) || []).filter(([p]) => !KNOWN.has(p) || (/^margin-/.test(p) && !marBox));
    const adv = h("section", { class: "sec", "aria-label": "기타 CSS 속성" },
      h("div", { class: "sec-h" }, h("h3", {}, h("button", { type: "button", "aria-expanded": String(S.advOpen), "aria-controls": "adv-body", "data-fk": "adv-toggle", onclick: () => { S.advOpen = !S.advOpen; persist(); renderRight(); } },
        ic(S.advOpen ? "chevron-down" : "chevron-right", 12), "기타 CSS 속성", other.length ? h("span", { class: "muted" }, ` ${other.length}`) : null))));
    if (S.advOpen) {
      const inner = h("div", { id: "adv-body" });
      for (const pair of other) {
        inner.append(h("div", { class: "row" },
          textField("", pair[0], (v, c) => { if (!c) return; pair[0] = v.trim(); changed(true); renderRight(); }, { code: true, aria: "속성 이름" }),
          textField("", pair[1], (v, c) => setProp(pair[0], v, c), { code: true, aria: `${pair[0]} 값` }),
          iconBtn("minus", `${pair[0]} 지우기`, () => { setProp(pair[0], "", true); renderRight(); })));
      }
      let np = "", nv = "";
      const pIn = textField("", "", (v) => { np = v; }, { code: true, aria: "새 속성 이름", placeholder: "속성" });
      pIn.querySelector("input").setAttribute("list", "cssprops");
      inner.append(h("div", { class: "row" }, pIn, textField("", "", (v) => { nv = v; }, { code: true, aria: "새 속성 값", placeholder: "값" }),
        iconBtn("plus", "속성 추가", () => { if (np.trim() && nv.trim()) { setProp(np.trim(), nv, true); renderRight(); } })),
        h("p", { class: "hint" }, "예: transform, transition, filter, outline, text-shadow. 애니메이션의 @keyframes는 아래 직접 쓴 CSS에 넣어요."));
      adv.append(inner);
    }
    b.append(adv);
  }

  // ================================================================ docks
  // Every panel tab (layers, assets, design, color roles, code, problems) lives in a dock: the left or right
  // panel, the drawer under the canvas, or a window of its own (this same page with ?panel=<tab>). Tabs are
  // dragged between them or moved with the dock's menu; a tab dropped outside the window opens in a new window.
  // The windows talk over a BroadcastChannel (selection, preview mode, "show this"); the file itself syncs
  // through the server like any other client, so the undo history is shared.
  const tabsIn = (where) => S.order.filter((t) => (PANEL ? t === PANEL && where === "window" : S.place[t] === where));
  function curTab(where) { const ts = tabsIn(where); return ts.includes(S.dockTab[where]) ? S.dockTab[where] : ts[0] || null; }
  const placeOf = (t) => (PANEL ? (t === PANEL ? "window" : null) : S.place[t]);
  function isShown(t) {
    const w = placeOf(t);
    if (!w) return false;
    if (w === "window") return PANEL === t;
    return curTab(w) === t && (w !== "bottom" || S.drawerOpen);
  }
  /** Whether this window draws the tab: a panel window its own, the designer every tab not in a window. */
  const hostsTab = (t) => (PANEL ? PANEL === t : S.place[t] !== "window");
  const hostsCode = () => hostsTab("code");
  /** Bring a tab into view wherever it lives. */
  function showTab(t) {
    if (PANEL) { if (t !== PANEL) chan.post({ type: "show", tab: t }); return; }
    const w = S.place[t];
    if (w === "window") { chan.post({ type: "focus", tab: t }); return; }
    S.dockTab[w] = t;
    if (w === "bottom") S.drawerOpen = true;
    persist(); renderDocks(); renderTop();
  }
  /** Put a tab in the left or right panel, the bottom drawer or its own window. */
  function moveTab(t, where, at) {
    if (PANEL) { chan.post({ type: "dock", tab: t, where }); return; }
    if (where === "window") { popOut(t, at); return; }
    if (S.place[t] === where) { showTab(t); return; }
    if (S.place[t] === "window") { closedAt[t] = Date.now(); chan.post({ type: "close", tab: t }); }
    S.place[t] = where; S.dockTab[where] = t;
    if (where === "bottom") S.drawerOpen = true;
    persist(); renderDocks(); renderTop();
    if (t === "code") requestAnimationFrame(() => codeEditor().focus());
  }
  // a new window's size: the code wide, the panels narrow and tall
  const WIN_SIZE = { code: [860, 720], problems: [640, 420], layers: [320, 720], assets: [340, 640], design: [340, 800], roles: [380, 720], syntax: [390, 720] };
  function popOut(t, at) {
    if (S.place[t] === "window") { chan.post({ type: "focus", tab: t }); return; }
    flush(); if (t === "code" && codeEd) codeEd.flush();
    const u = new URL(location.href);
    u.searchParams.delete("embed"); u.searchParams.delete("shell"); u.searchParams.set("panel", t);
    const [sw, sh] = WIN_SIZE[t] || [640, 640];
    const w = Math.round(Math.min(sw, screen.availWidth - 40)), hh = Math.round(Math.min(sh, screen.availHeight - 40));
    const x = Math.round(at ? at.x - 160 : window.screenX + 120), y = Math.round(at ? at.y - 16 : window.screenY + 120);
    // the spot goes in the URL: the desktop app places the window from it (window.open's left/top break on a
    // monitor with negative coordinates), a browser popup moves itself there
    u.searchParams.set("at", `${x},${y}`);
    const win = window.open(u.href, `t3ts-${STATE_KEY}-${t}`, `popup=yes,width=${w},height=${hh}`);
    if (!win) { toast("새 창을 열지 못했습니다", "err"); return; }
    S.home[t] = S.place[t]; S.place[t] = "window"; seen[t] = Date.now();
    persist(); renderDocks(); renderTop();
  }

  const chan = (() => {
    let bc = null;
    try { bc = new BroadcastChannel("t3ts-dock:" + location.pathname + ":" + (QS.get("k") || "")); } catch {}
    const subs = [];
    if (bc) bc.onmessage = (e) => subs.forEach((f) => f(e.data || {}));
    return { post: (m) => { try { if (bc) bc.postMessage(m); } catch {} }, on: (f) => subs.push(f) };
  })();
  const seen = {}, closedAt = {};
  const panelSaves = new Map();
  function savePanels() {
    const waiting = new Set(DOCK_TABS.map(([t]) => t).filter(t => S.place[t] === "window"));
    if (!waiting.size) return;
    const id = CLIENT + "-" + (++reqSeq);
    return new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        panelSaves.delete(id);
        if (error) reject(new Error(error)); else resolve();
      };
      const timer = setTimeout(() => finish("분리 창의 저장을 확인하지 못했습니다."), 8000);
      panelSaves.set(id, m => {
        if (!waiting.delete(m.tab)) return;
        if (m.error || !waiting.size) finish(m.error);
      });
      chan.post({ type: "save", id });
    });
  }
  const matchOf = (sel, idx) => {
    if (!fdoc || !sel || sel.startsWith("::") || !(idx >= 0)) return null;
    try { return fdoc.querySelectorAll(sel)[idx] || null; } catch { return null; }
  };
  if (!PANEL) {
    // a panel window says it's alive every second; one that went quiet (closed, crashed) gives its tab back
    const back = (t) => { if (S.place[t] !== "window") return; S.place[t] = S.home[t] || HOME[t]; S.dockTab[S.place[t]] = t; persist(); renderDocks(); renderTop(); };
    chan.on((m) => {
      if (!S.model) return;
      if (m.type === "saved") panelSaves.get(m.id)?.(m);
      else if (m.type === "hb" && TAB_NAME[m.tab]) {
        seen[m.tab] = Date.now();
        if (S.place[m.tab] !== "window" && Date.now() - (closedAt[m.tab] || 0) > 3000) { S.home[m.tab] = S.place[m.tab]; S.place[m.tab] = "window"; persist(); renderDocks(); renderTop(); }
      } else if (m.type === "gone" && TAB_NAME[m.tab]) back(m.tab);
      else if (m.type === "dock" && TAB_NAME[m.tab]) moveTab(m.tab, PLACES.includes(m.where) ? m.where : HOME[m.tab]);
      else if (m.type === "show" && TAB_NAME[m.tab]) showTab(m.tab);
      else if (m.type === "reveal" && hostsCode()) openCode(m.offset);
      else if (m.type === "role" && hostsTab("roles")) focusRole(m.role);
      else if (m.type === "zoomsel") zoomToSelection();
      else if (m.type === "pick") {
        // a panel window picked something (a layer, a parent, the mode to style)
        if (m.preview && m.preview !== S.preview) setPreview(m.preview);
        if (m.sel !== S.sel) { S.selMode = m.mode || "all"; select(m.sel, matchOf(m.sel, m.idx)); }
        else if ((m.mode || "all") !== S.selMode) { S.selMode = m.mode || "all"; persist(); renderRight(); drawOverlays(); }
      }
    });
    // timers in a minimized window can slow to one a minute, so the backup timeout is longer than that
    setInterval(() => { chan.post({ type: "main" }); for (const [t] of DOCK_TABS) if (S.place[t] === "window" && Date.now() - (seen[t] || 0) > 65000) back(t); }, 1000);
    window.addEventListener("pagehide", () => chan.post({ type: "bye" }));
  } else {
    let byeTimer = null;
    // in the desktop app window.close() only drops the webview and leaves an empty window, so the window goes
    // (src-tauri/capabilities/panel.json)
    const closeSelf = () => {
      const tw = window.__TAURI__ && window.__TAURI__.window;
      if (tw) tw.getCurrentWindow().destroy().catch(() => window.close());
      else window.close();
    };
    chan.on((m) => {
      if (m.type === "main") { clearTimeout(byeTimer); byeTimer = null; }
      else if (m.type === "bye") { clearTimeout(byeTimer); byeTimer = setTimeout(closeSelf, 2500); }   // unless it was only a reload
      else if (m.type === "sel") {
        // the designer's selection and preview mode
        let redraw = false;
        if (m.preview && m.preview !== S.preview) { S.preview = m.preview; renderFrameCss(); redraw = true; }
        if (m.sel !== S.sel || (m.mode || "all") !== S.selMode) { S.sel = m.sel; S.selMode = m.mode || "all"; selPicked = matchOf(m.sel, m.idx); redraw = true; }
        if (redraw && S.model) { closePop(); renderLeftBody(); renderRight(); }
      }
      else if (m.type === "save") {
        const reply = error => chan.post({ type: "saved", id: m.id, tab: PANEL, error });
        saveLocal().then(() => reply(), e => reply(e.message));
      }
      else if (m.type === "close" && m.tab === PANEL) window.__t3panelClose();
      else if (m.type === "focus" && m.tab === PANEL) window.focus();
      else if (m.type === "reveal" && hostsCode()) openCode(m.offset);
      else if (m.type === "role" && hostsTab("roles") && S.model) focusRole(m.role);
    });
    const at = (QS.get("at") || "").split(",").map(Number);
    if (at.length === 2 && at.every(Number.isFinite)) try { window.moveTo(at[0], at[1]); } catch {}
    const hb = () => chan.post({ type: "hb", tab: PANEL });
    hb(); setInterval(hb, 1000);
    window.addEventListener("pagehide", () => { if (codeEd) codeEd.flush(); flush(); chan.post({ type: "gone", tab: PANEL }); });
    // the desktop app asks first when its close button is pressed (src-tauri/src/app.rs)
    let closingPanel = false;
    window.__t3panelClose = async () => {
      if (closingPanel) return;
      closingPanel = true;
      try { await saveLocal(); } catch (e) { closingPanel = false; toast(e.message, "err"); return; }
      chan.post({ type: "gone", tab: PANEL }); closeSelf();
    };
  }

  // ---------------------------------------------------------------- tab drag (HTML drag and drop, so it also works across windows)
  const DRAG_TYPE = "application/x-t3ts-tab";
  const dragKey = location.pathname + ":" + (QS.get("k") || "");
  let dragging = null, dropUi = null, dragOff = 0;
  function tabDraggable(el, t) {
    el.draggable = true;
    el.addEventListener("dragstart", (e) => {
      dragging = t;
      dragOff = e.clientX - el.getBoundingClientRect().left;   // where in the tab it was grabbed
      el.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ tab: t, key: dragKey }));
      e.dataTransfer.setData("text/plain", TAB_NAME[t]);
      // the drop zones wait until the tab leaves its row: along the row it only changes places
    });
    el.addEventListener("dragend", (e) => {
      el.classList.remove("dragging");
      hideDropZones();
      const was = dragging; dragging = null;
      if (PANEL || !was || e.dataTransfer.dropEffect !== "none") return;
      renderDocks();   // undo a live reorder that was not dropped
      // dropped outside this window (nobody took it): open it in a window of its own right there
      const out = e.clientX < 0 || e.clientY < 0 || e.clientX > window.innerWidth || e.clientY > window.innerHeight;
      if (out && (e.screenX || e.screenY)) moveTab(was, "window", { x: e.screenX, y: e.screenY });
    });
  }
  const isTabDrag = (e) => !!(e.dataTransfer && [...e.dataTransfer.types].includes(DRAG_TYPE));
  function showDropZones() {
    if (PANEL || dropUi) return;
    document.body.classList.add("tab-drag");
    const app = document.querySelector(".app"), top = $("#top");
    if (!app) return;
    // over everything under the top bar: a strip on each side and one along the bottom
    const a = app.getBoundingClientRect(), t0 = top ? top.getBoundingClientRect().bottom : a.top;
    const r = { left: a.left, top: t0, right: a.right, bottom: a.bottom, width: a.width, height: a.bottom - t0 };
    const zone = (where, label, icon, box) => {
      const z = h("div", { class: "dz", "data-where": where, style: { left: box[0] + "px", top: box[1] + "px", width: box[2] + "px", height: box[3] + "px" } }, ic(icon, 20), h("span", {}, label));
      z.addEventListener("dragover", (e) => { if (!isTabDrag(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; z.classList.add("over"); });
      z.addEventListener("dragleave", () => z.classList.remove("over"));
      z.addEventListener("drop", (e) => {
        e.preventDefault();
        let d = null;
        try { d = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)); } catch {}
        hideDropZones();
        if (!d || d.key !== dragKey || !TAB_NAME[d.tab]) { if (d) toast("다른 테마의 탭은 여기에 넣을 수 없습니다", "err"); return; }
        dragging = null;
        moveTab(d.tab, where, { x: e.screenX, y: e.screenY });
      });
      return z;
    };
    const g = 12, sw = clamp(Math.round(r.width * 0.2), 160, 300), bh = clamp(Math.round(r.height * 0.28), 110, 240);
    const sideH = r.height - bh - g * 3;
    dropUi = h("div", { class: "dock-drop" },
      zone("left", "왼쪽에 놓기", "layout-sidebar", [r.left + g, r.top + g, sw, sideH]),
      zone("right", "오른쪽에 놓기", "layout-sidebar-right", [r.right - sw - g, r.top + g, sw, sideH]),
      zone("bottom", "아래에 놓기", "layout-bottombar", [r.left + g, r.bottom - bh - g, r.width - g * 2, bh]),
      dragging ? zone("window", "새 창으로 열기", "external-link", [r.left + r.width / 2 - 90, r.top + g + sideH / 2 - 32, 180, 64]) : null);
    dropUi.addEventListener("dragleave", (e) => { if (!e.relatedTarget && !dragging) hideDropZones(); });
    document.body.append(dropUi);
  }
  function hideDropZones() { document.body.classList.remove("tab-drag"); if (dropUi) { dropUi.remove(); dropUi = null; } }
  /** A dock's tab row takes a dragged tab too: it goes before or after the tab under the pointer (in any dock, from any window). */
  function tabRowDrop(row, where) {
    if (PANEL || row._drop) return;
    row._drop = true;
    const idOf = (x) => x.id.replace(`tab-dock-${where}-`, "");
    const spot = (e) => {
      const ts = [...row.querySelectorAll("[role=tab]:not(.dragging)")];
      for (const x of ts) { const r = x.getBoundingClientRect(); if (e.clientX < r.left + r.width / 2) return { id: idOf(x), el: x, before: true }; }
      return ts.length ? { id: idOf(ts[ts.length - 1]), el: ts[ts.length - 1], before: false } : null;
    };
    // the dragged tab swaps with a neighbour once its own edge passes the neighbour's middle (the tab sits where the
    // pointer holds it), so going back takes the same distance as going there
    const slide = (own, x) => {
      // layout positions (offsetLeft), not on-screen ones: a neighbour still sliding must not count where it is drawn
      const base = own.getBoundingClientRect().left - own.offsetLeft;
      const left = x - dragOff - base, right = left + own.offsetWidth, mid = (t) => t.offsetLeft + t.offsetWidth / 2;
      const before = new Map([...row.querySelectorAll("[role=tab]")].map((t) => [t, t.offsetLeft]));
      let moved = false;
      for (let n = 0; n < 8; n++) {
        const p = own.previousElementSibling, q = own.nextElementSibling;
        if (p && p.matches("[role=tab]") && left < mid(p)) { p.before(own); moved = true; }
        else if (q && q.matches("[role=tab]") && right > mid(q)) { q.after(own); moved = true; }
        else break;
      }
      if (!moved) return;
      for (const [t, x0] of before) {
        const dx = x0 - t.offsetLeft;
        if (t !== own && dx && t.animate) t.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration: 140, easing: "ease-out" });
      }
    };
    const clear = () => { row.classList.remove("drop-on"); row.querySelectorAll(".ins-before, .ins-after").forEach((x) => x.classList.remove("ins-before", "ins-after")); };
    row.addEventListener("dragover", (e) => {
      if (!isTabDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const s = spot(e);
      clear();
      const own = row.querySelector("[role=tab].dragging");
      // a tab of this row moves along it as it is dragged (like browser tabs); one from elsewhere gets a marker
      if (own) { slide(own, e.clientX); return; }
      row.classList.add("drop-on");
      if (s) s.el.classList.add(s.before ? "ins-before" : "ins-after");
    });
    row.addEventListener("dragleave", (e) => {
      if (row.contains(e.relatedTarget)) return;
      clear();
      if (dragging) showDropZones();
    });
    row.addEventListener("drop", (e) => {
      if (!isTabDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const s = spot(e);
      clear();
      hideDropZones();
      let d = null;
      try { d = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)); } catch {}
      if (!d || d.key !== dragKey || !TAB_NAME[d.tab]) { if (d) toast("다른 테마의 탭은 여기에 넣을 수 없습니다", "err"); return; }
      dragging = null;
      const own = row.querySelector("[role=tab].dragging");
      if (own) {
        // reordered live: keep the row as it stands
        const ids = [...row.querySelectorAll("[role=tab]")].map(idOf);
        S.order = [...ids, ...S.order.filter((t) => !ids.includes(t))];
      } else if (s && s.id !== d.tab) {
        const o = S.order.filter((t) => t !== d.tab);
        o.splice(o.indexOf(s.id) + (s.before ? 0 : 1), 0, d.tab);
        S.order = o;
      }
      moveTab(d.tab, where);
    });
  }
  if (!PANEL) {
    // a tab dragged in from a panel window
    document.addEventListener("dragover", (e) => { if (isTabDrag(e) && !dropUi && !(e.target.closest && e.target.closest(".dock-head"))) showDropZones(); });
    document.addEventListener("drop", () => hideDropZones());
  }

  // ---------------------------------------------------------------- rendering
  /** A dock's head: its tabs, then the tab's own tools, the move menu and (drawer) the fold button. Same in every dock. */
  function dockHead(where) {
    const t = $(`#dockTabs-${where}`);
    if (!t || !S.model) return;
    const ts = tabsIn(where), cur = curTab(where);
    const n = ((S.built && S.built.diagnostics) || []).length;
    const extra = (id) => (id === "problems" && n ? h("span", { class: "badge", "aria-label": `${n}개` }, n)
      : id === "assets" && S.assets.length ? h("span", { class: "count" }, S.assets.length) : null);
    const open = where !== "bottom" || S.drawerOpen;
    const tl = tabs("dock-" + where, ts.map((id) => [id, TAB_NAME[id], extra(id)]), open ? cur : "", (id) => showTab(id), { label: where === "window" ? TAB_NAME[PANEL] : PLACE_NAME[where] });
    tl.querySelectorAll("[role=tab]").forEach((x) => {
      const id = x.id.replace(`tab-dock-${where}-`, "");
      x.setAttribute("aria-controls", `dockBody-${where}`);
      x.setAttribute("data-tip", "끌어서 다른 패널이나 창 밖으로 옮길 수 있어요");
      tabDraggable(x, id);
    });
    tabRowDrop(t, where);
    if (tl.firstChild && !tl.querySelector("[tabindex='0']")) tl.firstChild.setAttribute("tabindex", "0");
    const acts = [];
    if (cur === "code" && open && hostsCode()) acts.push(codeJumpMenu());
    if (cur && open) acts.push(moveMenuButton(cur, where));
    if (where === "bottom" && ts.length) acts.push(iconBtn(S.drawerOpen ? "chevron-down" : "chevron-up", S.drawerOpen ? "아래 패널 접기" : "아래 패널 펼치기", () => { S.drawerOpen = !S.drawerOpen; persist(); renderDocks(); renderTop(); }, { fk: "drawer-toggle" }));
    keepFocus(() => t.replaceChildren(tl, ...acts));
  }
  function moveMenuButton(tab, where) {
    const b = iconBtn("dots", `${TAB_NAME[tab]} 탭 옮기기`, () => openMoveMenu(b, tab, where), { fk: "dock-menu-" + where });
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-expanded", "false");
    return b;
  }
  function openMoveMenu(anchor, tab, where) {
    if (menuEl) return closeMenu(true);
    const item = (icon, label, fn) => h("button", { type: "button", role: "menuitem", tabindex: "-1", onclick: () => { closeMenu(false); fn(); } }, ic(icon, 14), label);
    const to = [["left", "layout-sidebar", "왼쪽 패널로 옮기기"], ["right", "layout-sidebar-right", "오른쪽 패널로 옮기기"], ["bottom", "layout-bottombar", "아래 패널로 옮기기"]].filter(([w]) => w !== where);
    menuEl = h("div", { class: "menu", role: "menu", "aria-label": `${TAB_NAME[tab]} 탭 옮기기` },
      ...to.map(([w, icon, label]) => item(icon, label, () => moveTab(tab, w))),
      where === "window" ? null : h("hr"),
      where === "window" ? null : item("external-link", "새 창으로 열기", () => moveTab(tab, "window")));
    menuEl._anchor = anchor;
    document.body.append(menuEl);
    const r = anchor.getBoundingClientRect(), mh = menuEl.offsetHeight, mw = menuEl.offsetWidth;
    menuEl.style.left = clamp(r.right - mw, 8, innerWidth - mw - 8) + "px";
    menuEl.style.top = (r.bottom + 4 + mh <= innerHeight - 8 ? r.bottom + 4 : Math.max(8, r.top - mh - 4)) + "px";
    anchor.setAttribute("aria-expanded", "true");
    roving(menuEl, "[role=menuitem]", { vertical: true });
    menuEl.addEventListener("keydown", (e) => { if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenu(true); } });
    menuEl.querySelector("[role=menuitem]").focus();
    setTimeout(() => document.addEventListener("pointerdown", function out(e) { if (menuEl && !menuEl.contains(e.target) && !anchor.contains(e.target)) closeMenu(false); document.removeEventListener("pointerdown", out, true); }, true));
  }
  /**
   * Places in the theme file to jump to: the two color blocks, every element the designer styled (by its
   * layer name), and the hand-written CSS at the end. The selected element comes first when it has a rule.
   */
  function codeJumps() {
    const t = S.text || "", out = [];
    const add = (label, i) => { if (i >= 0) out.push([label, i]); };
    add("다크 모드 색", t.search(/^\.t3-colors-dark\s*\{/m));
    add("라이트 모드 색", t.search(/^\.t3-colors-light\s*\{/m));
    const ds = t.indexOf(M.DESIGNER_START), de = t.indexOf(M.DESIGNER_END);
    if (ds >= 0) {
      add("디자이너가 고친 요소", ds);
      const mname = { all: "", dark: " (다크)", light: " (라이트)" };
      for (const r of (S.model && S.model.rules) || []) {
        const head = M.prefixSelector(r.target || r.sel, r.mode) + " {";
        const i = t.indexOf(head, ds);
        if (i >= 0 && (de < 0 || i < de)) out.push(["· " + (LABEL[r.sel] || r.sel) + (mname[r.mode] || ""), i, r.sel === S.sel && r.mode === S.selMode]);
      }
    }
    if (de >= 0) { const e = t.indexOf("*/", de); add("직접 쓴 CSS", e < 0 ? de : e + 2); }
    return out;
  }
  /** Open the code tab at a designer rule (after the pending edit reached the file). */
  function codeOfRule(r) {
    if (!r) return;
    flush();
    const go = (tries) => {
      const t = S.text || "", ds = t.indexOf(M.DESIGNER_START);
      const i = ds < 0 ? -1 : t.indexOf(M.prefixSelector(r.target || r.sel, r.mode) + " {", ds);
      if (i >= 0) openCode(i); else if (tries > 0) setTimeout(() => go(tries - 1), 150); else openCode();
    };
    go(8);
  }
  function codeJumpMenu() {
    // the list follows the file and the selection, so it is rebuilt right before it opens
    const items = () => {
      const all = codeJumps(), picked = all.find((x) => x[2]);
      return [...(picked ? [[String(picked[1]), "선택한 요소: " + picked[0].replace(/^· /, "")], ["", "", { sep: true }]] : []),
        ...all.map(([l, i]) => [String(i), l.replace(/^· /, ""), { sub: l.startsWith("· ") }])];
    };
    return h("div", { class: "fld jump" }, dropdown("코드에서 바로 가기", "", [], (v) => codeEditor().reveal(Number(v)), { action: true, placeholder: "바로 가기…", items, fk: "code-jump", empty: "바로 갈 곳이 없어요" }));
  }
  function renderDockTabs() { for (const w of PANEL ? ["window"] : PLACES) dockHead(w); }
  function renderDocks() {
    if (!S.model) return;
    if (PANEL) { dockHead("window"); dockBody("window"); document.title = `${TAB_NAME[PANEL]} · ${S.model.meta.name || S.model.meta.id || "이름 없는 테마"} · T3 Theme Studio`; return; }
    for (const w of PLACES) {
      const d = $(`#dock-${w}`);
      if (!d) continue;
      d.hidden = !tabsIn(w).length;
      if (w === "bottom") { d.classList.toggle("closed", !S.drawerOpen); if (S.drawerH) $("#dockBody-bottom").style.height = S.drawerH + "px"; }
      else d.style.width = S.dockW[w] + "px";
      dockHead(w); dockBody(w);
    }
  }
  /** Re-draw a tab's content if it is on screen. */
  function refreshTab(t) { if (isShown(t)) dockBody(placeOf(t)); }
  // the code panel (media/code.js, Monaco) is made once and kept: re-creating it would lose the cursor and undo history
  let codeEd = null;
  function codeEditor() {
    if (!codeEd) {
      codeEd = window.T3Code({ vsBase: S.assetBase + "monaco/vs", data: DATA, text: S.text, onChange: (text) => request({ type: "text", text }), onHistory: (kind) => { flush(); bridge.send({ type: kind }); }, onSave: saveNow });
      if (S.built) codeEd.setDiagnostics(S.built.diagnostics);
    }
    return codeEd;
  }
  function openCode(offset) {
    flush();
    if (!hostsCode()) { chan.post({ type: "reveal", offset }); if (!PANEL) showTab("code"); return; }
    if (!PANEL) showTab("code");
    if (offset != null) codeEditor().reveal(offset); else codeEditor().focus();
  }
  function renderProblems(b) {
    const list = h("div", { class: "problems", role: "list" });
    const ds = (S.built && S.built.diagnostics) || [];
    if (!ds.length) list.append(h("div", { class: "problem", role: "listitem" }, ic("circle-check", 16), "문제가 없습니다"));
    for (const x of ds) list.append(h("div", { class: "problem " + x.severity, role: "listitem" }, ic(x.severity === "error" ? "alert-circle" : "alert-triangle", 16), h("span", {}, h("span", { class: "sr-only" }, x.severity === "error" ? "오류: " : "경고: "), x.message),
      typeof x.start === "number" ? h("button", { type: "button", class: "btn ghost small", onclick: () => openCode(x.start) }, "코드에서 보기") : null));
    b.append(list);
  }
  // A fixed C# example, independent of the user's files or chat history.
  const syntaxExample = String.raw`// 센서 기록
enum State { Idle, Ready }
readonly record struct Point(int X, int Y);

interface ILog<T> {
    void Add(T item);
}

sealed class Log<T> : ILog<T> {
    readonly T[] data = new T[8];
    int count = 0;

    public void Add(T item) {
        if (count >= data.Length) return;
        this.data[count++] = item;
        var state = State.Ready;
        string label = "OK\n";
        if (count > 0 && label != null)
            System.Console.WriteLine(state);
    }
}`;
  const examples = {
    csharp: ["C#", syntaxExample],
    javascript: ["JavaScript", String.raw`// 최근 온도 기록
class Sensor {
  data = [];
  add(item) {
    if (item == null) return;
    this.data.push(item);
    console.log("OK\n", item);
  }
}
const sensor = new Sensor();
[18, 21].forEach(x => sensor.add(x));`],
    java: ["Java", String.raw`// 센서 버퍼
import java.util.*;
class Sensor<T> {
  private final List<T> data =
      new ArrayList<>();
  public void add(T item) {
    if (item == null) return;
    this.data.add(item);
    System.out.print("OK\n");
  }
  int size() { return data.size(); }
}`],
    typescript: ["TypeScript", String.raw`// 측정 결과
interface Reading {
  value: number;
}
class Sensor<T extends Reading> {
  data: T[] = [];
  add(item: T): boolean {
    if (item.value < 0) return false;
    this.data.push(item);
    console.log("OK\n");
    return true;
  }
}`],
    python: ["Python", String.raw`# 최근 측정값
class Sensor:
    def __init__(self):
        self.data = []

    def add(self, item: int):
        if item is None:
            return False
        self.data.append(item)
        print("OK\n", item)
        return True

sensor = Sensor()
sensor.add(42)`],
    c: ["C", String.raw`// 측정값 기록
#include <stdio.h>
typedef struct {
  int data[8];
  int count;
} Sensor;

void add(Sensor *sensor, int item) {
  if (!sensor || sensor->count >= 8)
    return;
  sensor->data[sensor->count++] = item;
  printf("OK\n");
}`],
    cpp: ["C++", String.raw`// 센서 버퍼
#include <vector>
#include <iostream>
template <typename T>
class Sensor {
  std::vector<T> data;
public:
  void add(const T& item) {
    if (data.size() >= 8) return;
    this->data.push_back(item);
    std::cout << "OK\n";
  }
};`]
  };
  let language = "csharp";
  try {
    const saved = localStorage.getItem("t3ts:language");
    if (Object.hasOwn(examples, saved)) language = saved;
  } catch {}
  const syntaxTokens = {
    comment: "주석", keyword: "키워드", variable: "변수 · 필드", type: "자료형",
    operator: "연산자", string: "문자열", function: "메서드", number: "숫자",
    "variable.language": "인스턴스 · 네임스페이스", "variable.parameter": "매개변수",
    punctuation: "괄호 · 구분자", constant: "상수", "string.escape": "이스케이프"
  };
  function exampleToken(t) {
    if (t.startsWith("//") || t.startsWith("# ")) return "comment";
    if (/^\s/.test(t)) return "";
    if (t === "\\n") return "string.escape";
    if (t.startsWith('"')) return "string";
    if (/^\d/.test(t)) return "number";
    if (/^(import|private|final|const|extends|def|is|typedef|template|typename|include|enum|readonly|record|struct|interface|void|sealed|class|new|public|var|if|return)$/.test(t)) return "keyword";
    if (t === "Length") return "variable";
    if (/^(Sensor|Reading|List|ArrayList|boolean|number|int|string|Log|ILog|T|State|Point|Console)$/.test(t)) return "type";
    if (/^(self|std|this|System)$/.test(t)) return "variable.language";
    if (/^(item|X|Y)$/.test(t)) return "variable.parameter";
    if (/^(__init__|append|add|push|push_back|print|printf|log|forEach|size|Add|WriteLine)$/.test(t)) return "function";
    if (/^(true|false|True|False|None|Idle|Ready|null)$/.test(t)) return "constant";
    if (/^[a-z]/i.test(t)) return "variable";
    return /^[=+!&<>]/.test(t) ? "operator" : "punctuation";
  }
  function drawSyntaxCode(el, m, styles) {
    const palette = CFG.syntaxColors[m];
    const doc = el.ownerDocument;
    el.replaceChildren();
    for (const t of examples[language][1].match(/# [^\n]*|\/\/[^\n]*|\s+|\\n|"\w*|\w+|./g)) {
      const token = exampleToken(t);
      const key = m === "light" && token === "punctuation" ? "variable.parameter" : token;
      if (!key) { el.append(t); continue; }
      const span = doc.createElement("span");
      span.dataset.token = key;
      span.textContent = t;
      const v = styles[key] || (m === "light" && key === "variable.parameter" && styles.punctuation) || {};
      span.style.color = v.color || palette[key];
      span.style.fontWeight = v.font_weight || "";
      span.style.fontStyle = v.font_style || "";
      el.append(span);
    }
  }
  function paintSyntaxSample() {
    const block = fdoc?.querySelector(".chat-markdown-codeblock");
    if (!block) return;
    const m = mode(), styles = S.model.syntax?.[m] || {};
    const stamp = language + m + JSON.stringify(styles);
    if (block._syntaxStamp === stamp) return;
    block._syntaxStamp = stamp;
    block.dataset.language = language;
    const label = block.querySelector(".chat-markdown-codeblock-header > span");
    if (label) label.textContent = examples[language][0];
    const code = block.querySelector("pre code") || block;
    drawSyntaxCode(code, m, styles);
  }

  let activePicker = null;
  function openPicker(anchor, name, initial, preview, commit, revert, noAlpha = false, build = colorPicker) {
    if (activePicker?.anchor === anchor) return activePicker.finish(true, true);
    activePicker?.finish(true);
    const panel = h("div", { class: "color-picker floating-picker", role: "dialog", "aria-label": name });
    const events = new AbortController();
    const capture = { capture: true, signal: events.signal };
    let draft, drag, position;
    function finish(apply, focus = false) {
      if (activePicker?.panel !== panel) return;
      activePicker = null;
      events.abort();
      observer.disconnect();
      size.disconnect();
      panel.remove();
      anchor.setAttribute("aria-expanded", "false");
      if (draft != null && anchor.isConnected) {
        if (apply) commit(draft);
        else revert();
      } else if (draft != null && S.model) renderFrameCss();
      if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
    }
    function place() {
      const r = (anchor.closest(".pop, .dock") || anchor).getBoundingClientRect();
      const left = r.left - panel.offsetWidth - 8;
      const x = position?.x ?? (left >= 8 ? left : r.right + 8);
      const y = position?.y ?? (anchor.getBoundingClientRect().top - 48);
      panel.style.left = Math.max(8, Math.min(x, innerWidth - panel.offsetWidth - 8)) + "px";
      panel.style.top = Math.max(8, Math.min(y, innerHeight - panel.offsetHeight - 8)) + "px";
    }
    const observer = new MutationObserver(() => { if (!anchor.isConnected) finish(false); });
    const size = new ResizeObserver(place);
    activePicker = { panel, anchor, finish };
    const font = build !== colorPicker;
    build(panel, initial, hex => {
      if (!panel.isConnected) return;
      draft = hex;
      preview(hex);
    }, () => finish(false, true), noAlpha, () => finish(true));
    const head = panel.firstChild;
    head.classList.add("picker-head");
    head.querySelector("strong").textContent = name;
    head.querySelector("button").setAttribute("data-tip", "변경 취소");
    head.onpointerdown = e => {
      if (e.button || e.target.closest("button")) return;
      head.setPointerCapture(e.pointerId);
      drag = [e.clientX - panel.offsetLeft, e.clientY - panel.offsetTop];
    };
    head.onpointermove = e => {
      if (!drag) return;
      position = { x: e.clientX - drag[0], y: e.clientY - drag[1] };
      place();
    };
    head.onlostpointercapture = () => { drag = null; };
    if (!font) panel.append(h("div", { class: "hint" }, "바깥 클릭 또는 Enter로 적용 · Esc로 취소"));
    document.body.append(panel);
    anchor.setAttribute("aria-expanded", "true");
    observer.observe(document.body, { childList: true, subtree: true });
    size.observe(panel);
    place();
    window.addEventListener("resize", place, capture);
    const outside = e => {
      if (panel.contains(e.target) || anchor.contains(e.target)) return;
      if (panel.contains(document.activeElement)) document.activeElement.blur();
      pickerDismissals.add(e);
      finish(!font);
    };
    window.addEventListener("pointerdown", outside, capture);
    if (fdoc) fdoc.addEventListener("pointerdown", () => finish(!font), capture);
    window.addEventListener("keydown", e => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z"
          && panel.contains(e.target) && !e.target.closest("input:not([type=range]),textarea,select")) {
        e.preventDefault();
        e.stopPropagation();
        finish(false, true);
        return;
      }
      if (e.key !== "Escape" && e.key !== "Enter") return;
      if (e.key === "Enter" && e.target.closest("button,select")) return;
      e.stopPropagation(); e.preventDefault();
      if (font && e.key === "Enter") { panel.querySelector(".hot, .font-results button:only-child")?.click(); return; }
      if (e.key === "Enter") document.activeElement.blur();
      finish(e.key === "Enter", true);
    }, capture);
    panel.querySelector(font ? "input" : ".sv-plane").focus({ preventScroll: true });
  }
  function colorPicker(panel, initial, onPreview, cancel, noAlpha = false) {
    let hue = 0, sat = 0, brightness = 1, alpha = 255, hex = initial;
    const dot = h("i");
    const plane = h("div", { class: "sv-plane", tabindex: "0", "aria-label": "채도와 밝기", role: "group" }, dot);
    const hueBar = h("input", { type: "range", min: 0, max: 360, class: "hue", "aria-label": "색상" });
    const opacity = h("input", { type: "range", min: 0, max: 255, "aria-label": "불투명도" });
    const percent = h("input", { "aria-label": "불투명도 퍼센트", inputmode: "numeric",
      onchange: () => { alpha = Math.round(clamp(Number(percent.value) || 0, 0, 100) * 255 / 100); draw(); } });
    const model = h("select", { "aria-label": "색상 형식" }, ...["HEX", "RGB", "HSB"].map(x => h("option", {}, x)));
    const fields = h("div", { class: "picker-values" });
    const byte = n => Math.round(n).toString(16).padStart(2, "0");
    function draw() {
      const rgb = [5, 3, 1].map(n => {
        const k = (n + hue / 60) % 6;
        return Math.round(255 * brightness * (1 - sat * clamp(Math.min(k, 4 - k), 0, 1)));
      });
      const solid = "#" + rgb.map(byte).join("");
      hex = solid + (alpha === 255 ? "" : byte(alpha));
      dot.style.left = sat * 100 + "%";
      dot.style.top = (1 - brightness) * 100 + "%";
      plane.style.backgroundColor = "hsl(" + hue + " 100% 50%)";
      hueBar.value = hue;
      opacity.value = alpha;
      opacity.style.backgroundImage = "linear-gradient(to right, transparent," + solid + ")";
      percent.value = Math.round(alpha * 100 / 255);
      const values = model.value === "HEX" ? [solid] : model.value === "RGB" ? rgb :
        [Math.round(hue), Math.round(sat * 100), Math.round(brightness * 100)];
      if (fields.childElementCount !== values.length) {
        fields.replaceChildren(...values.map(() => h("input", { spellcheck: "false" })));
      }
      values.forEach((value, i) => {
        const input = fields.children[i];
        input.setAttribute("aria-label", model.value === "HEX" ? "HEX" : model.value[i]);
        input.value = value;
        input.onchange = () => {
          const x = input.value.trim().replace(/^#/, "");
          if (model.value === "HEX") {
            if (/^[a-f0-9]{6}$/i.test(x)) set("#" + x + byte(alpha)); else draw();
          } else if (model.value === "RGB") {
            rgb[i] = clamp(Number(x) || 0, 0, 255);
            set("#" + rgb.map(byte).join("") + byte(alpha));
          } else {
            const n = Number(x) || 0;
            if (!i) hue = clamp(n, 0, 360);
            else if (i === 1) sat = clamp(n, 0, 100) / 100;
            else brightness = clamp(n, 0, 100) / 100;
            draw();
          }
        };
      });
      onPreview(hex);
    }
    function set(value) {
      const [r, g, b, a = 255] = value.slice(1).match(/../g).map(x => parseInt(x, 16));
      const max = Math.max(r, g, b), delta = max - Math.min(r, g, b);
      if (delta) hue = (360 + 60 * (max === r ? (g-b)/delta : max === g ? 2+(b-r)/delta : 4+(r-g)/delta)) % 360;
      sat = max ? delta / max : 0;
      brightness = max / 255;
      alpha = noAlpha ? 255 : a;
      draw();
    }
    function move(e) {
      const rect = plane.getBoundingClientRect();
      sat = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      brightness = 1 - clamp((e.clientY - rect.top) / rect.height, 0, 1);
      draw();
    }
    plane.onpointerdown = e => { if (!e.button) { plane.setPointerCapture(e.pointerId); move(e); } };
    plane.onpointermove = e => { if (plane.hasPointerCapture(e.pointerId)) move(e); };
    plane.onkeydown = e => {
      if (!/^Arrow(Up|Down|Left|Right)$/.test(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      sat = clamp(sat + (e.key === "ArrowRight" ? .01 : e.key === "ArrowLeft" ? -.01 : 0), 0, 1);
      brightness = clamp(brightness + (e.key === "ArrowUp" ? .01 : e.key === "ArrowDown" ? -.01 : 0), 0, 1);
      draw();
    };
    model.onchange = draw;
    hueBar.oninput = () => { hue = +hueBar.value; draw(); };
    opacity.oninput = () => { alpha = +opacity.value; draw(); };
    const pipette = ic("droplet");
    pipette.innerHTML = '<path d="M14 6l4-4a3 3 0 0 1 4 4l-4 4m-7-5 8 8m-6-6L3 17l-1 5 5-1 10-10"/>';
    const eye = h("button", { class: "btn ghost", disabled: !window.EyeDropper, "aria-label": "스포이드",
      title: window.EyeDropper ? "화면에서 색 고르기" : "이 환경에서는 스포이드를 지원하지 않아요",
      onclick: async () => {
        try {
          const result = await new EyeDropper().open();
          if (panel.isConnected && !panel.hidden) set(result.sRGBHex + byte(alpha));
        } catch (e) { if (e.name !== "AbortError") toast("화면에서 색을 가져오지 못했습니다.", "err"); }
      } }, pipette);
    const palette = h("div", { class: "saved-chips" });
    const storeKey = "t3ts:savedColors";
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem(storeKey) || "[]").filter(x => /^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(x)).slice(0, 24); } catch {}
    let removing = false;
    const manage = h("button", { class: "btn ghost small", onclick: () => {
      removing = !removing; manage.textContent = removing ? "완료" : "삭제"; swatches();
    } }, "삭제");
    function swatches() {
      if (!saved.length) { removing = false; manage.textContent = "삭제"; }
      manage.hidden = !saved.length;
      palette.classList.toggle("removing", removing);
      palette.replaceChildren(...saved.map(x => h("button", { title: x + " · Shift+클릭으로 삭제", "aria-label": x,
        style: { backgroundColor: x }, onclick: e => removing || e.shiftKey ? save(saved.filter(c => c !== x)) : set(x) })));
    }
    function save(next) {
      saved = next;
      try { localStorage.setItem(storeKey, JSON.stringify(saved)); } catch {}
      swatches();
    }
    panel.append(h("div", { class: "row" }, h("strong", {}, "단색"), h("span", { class: "spacer" }), iconBtn("x", "닫기", cancel)),
      plane, h("div", { class: "picker-bars" }, eye, hueBar, h("div", { class: "alpha-track" }, opacity)),
      h("div", { class: "picker-model" }, model, fields, percent,
        fieldReset(percent, { unit: "%", resetValue: 100 }, () => { alpha = 255; draw(); })),
      h("div", { class: "row" }, "저장한 색", h("span", { class: "spacer" }), manage, iconBtn("plus", "현재 색 저장", () => save([hex, ...saved.filter(c => c !== hex)].slice(0, 24)))), palette);
    if (noAlpha) {
      opacity.parentElement.remove();
      percent.nextSibling.remove();
      percent.remove();
      panel.classList.add("opaque");
    }
    swatches();
    set(initial);
    return set;
  }

  function syntaxResizeHandle(sample) {
    const storageKey = "t3ts:syntaxHeight";
    const min = 96, max = 1200, normal = 220;
    let height = normal, drag = null;
    const grip = h("div", { class: "syntax-grip", role: "separator", tabindex: "0",
      "aria-label": "코드 예제 높이", "aria-orientation": "horizontal",
      "aria-valuemin": min, "aria-valuemax": max,
      title: "위아래로 끌어 높이를 바꿔요. 두 번 누르면 기본 높이로 돌아가요." });
    function resize(value) {
      height = clamp(Math.round(value), min, max);
      sample.style.height = height + "px";
      grip.setAttribute("aria-valuenow", height);
      grip.setAttribute("aria-valuetext", height + "픽셀");
    }
    function save() {
      try { localStorage.setItem(storageKey, String(height)); } catch {}
    }
    let saved;
    try { saved = Number(localStorage.getItem(storageKey)); } catch {}
    resize(saved || normal);
    grip.onpointerdown = e => {
      if (e.button !== 0 || drag) return;
      grip.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, y: e.clientY, height };
    };
    grip.onpointermove = e => {
      if (drag?.id === e.pointerId) resize(drag.height + e.clientY - drag.y);
    };
    grip.onlostpointercapture = e => {
      if (drag?.id === e.pointerId) { drag = null; save(); }
    };
    grip.ondblclick = () => { resize(normal); save(); };
    grip.onkeydown = e => {
      const values = { ArrowUp: height - 20, ArrowDown: height + 20, Home: min, End: max, Enter: normal };
      if (!Object.hasOwn(values, e.key)) return;
      e.preventDefault(); e.stopPropagation();
      resize(values[e.key]); save();
    };
    return grip;
  }

  let syntaxSelection = "keyword", syntaxScroll = [0, 0];
  function renderSyntax(b) {
    const m = mode(), pal = palette();
    const tokens = { ...syntaxTokens };
    if (m === "light") {
      delete tokens.punctuation;
      tokens["variable.parameter"] = "매개변수 · 괄호";
    }
    const styles = S.model.syntax?.[m] || {};
    function update(key, patch, refresh = true) {
      if (m === "light" && key === "variable.parameter" && styles.punctuation) {
        styles[key] ||= styles.punctuation;
        delete styles.punctuation;
      }
      const next = { ...styles[key], ...patch };
      for (const k of Object.keys(next)) if (!next[k]) delete next[k];
      if (patch && Object.keys(next).length) styles[key] = next; else delete styles[key];
      const syntax = S.model.syntax ||= {};
      if (Object.keys(styles).length) syntax[m] = styles; else delete syntax[m];
      if (!Object.keys(syntax).length) delete S.model.syntax;
      changed(true); if (refresh) renderRight();
    }
    const sample = h("pre", { class: "syntax-example", style: { backgroundColor: pal.codeBackground || pal.canvas, color: pal.text } });
    drawSyntaxCode(sample, m, styles);
    if (!tokens[syntaxSelection]) syntaxSelection = "variable.parameter";
    const key = syntaxSelection;
    function choose(next) {
      syntaxSelection = next;
      refreshTab("syntax");
    }
    for (const span of sample.querySelectorAll("[data-token]")) {
      span.title = tokens[span.dataset.token];
      span.classList.toggle("selected", span.dataset.token === key);
    }
    sample.addEventListener("click", e => {
      if (e.target.dataset.token) choose(e.target.dataset.token);
    });
    sample.addEventListener("scroll", () => {
      if (sample.isConnected) syntaxScroll = [sample.scrollLeft, sample.scrollTop];
    });
    requestAnimationFrame(() => {
      if (sample.isConnected) sample.scrollTo(...syntaxScroll);
    });
    const sec = section("구문 강조 · " + modeName(m), { acts: selectField("예제 언어", language, Object.entries(examples).map(([id, [name]]) => [id, name]), id => {
      language = id; syntaxScroll = [0, 0];
      try { localStorage.setItem("t3ts:language", id); } catch {}
      paintSyntaxSample(); refreshTab("syntax");
    }) },
      sample, syntaxResizeHandle(sample), h("p", { class: "hint" }, "예제에서 단어를 눌러 색을 바꿀 수 있어요."));
    sec.classList.add("syntax-panel");
    const info = h("details", { class: "syntax-info" }, h("summary", {}, "어떤 부분이 함께 바뀌나요?"),
      h("p", {}, "채팅 코드 블록에서 기본색이 같은 부분은 함께 바뀌어요. 언어와 T3 Code 버전에 따라 결과가 달라질 수 있어요."),
      h("p", {}, "클래스·구조체·열거형·인터페이스·제네릭은 자료형으로, 배열 기호는 괄호로 표시해요."));
    {
      const v = styles[key] || (m === "light" && key === "variable.parameter" && styles.punctuation) || {};
      const base = CFG.syntaxColors[m][key];
      let initial = v.color || base;
      const color = h("input", { class: "code", value: initial, spellcheck: "false", "aria-label": tokens[key] + " 색상" });
      const chip = h("button", { type: "button", class: "syntax-chip", "aria-label": tokens[key] + " 색 선택",
        "aria-expanded": "false", "aria-haspopup": "dialog", style: { backgroundColor: initial },
        onclick: () => openPicker(chip, tokens[key], color.value, preview,
          hex => { initial = hex; update(key, { color: hex }, false); }, () => preview(initial)) });
      function preview(hex) {
        chip.style.backgroundColor = hex;
        color.value = hex;
        for (const el of sample.querySelectorAll(".selected")) el.style.color = hex;
        const block = fdoc?.querySelector(".chat-markdown-codeblock");
        if (block && sample.isConnected) {
          block._syntaxStamp = null;
          for (const el of block.querySelectorAll('[data-token="' + key + '"]')) el.style.color = hex;
        }
      }
      const valid = x => /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(x);
      color.oninput = () => { if (valid(color.value)) { const typed = color.value; preview(typed); color.value = typed; } };
      color.onchange = () => {
        const value = color.value.trim();
        if (value && !valid(value)) {
          toast("색상은 # 뒤에 6자리 또는 8자리로 입력해 주세요.", "err"); preview(initial); return;
        }
        update(key, { color: value });
      };
      sec.append(h("div", { class: "syntax-token" },
        h("div", { class: "row" }, selectField("구문 요소", key, Object.entries(tokens), choose),
          h("button", { type: "button", class: "btn ghost", onclick: () => update(key, null) }, "초기화")),
        h("div", { class: "fld" }, chip, color),
        h("div", { class: "grid2" },
          selectField("기울기", v.font_style || "", [["", "기본 기울기"], ["normal", "보통"], ["italic", "기울임"]], x => update(key, { font_style: x })),
          selectField("굵기", String(v.font_weight || ""), [["", "기본 굵기"], ["400", "보통"], ["700", "굵게"]], x => update(key, { font_weight: Number(x) })))));
    }
    sec.append(info);
    b.append(sec);
  }

  const TAB_DRAW = {
    syntax: renderSyntax,
    layers: (b) => renderLayers(b), assets: (b) => renderAssets(b), roles: (b) => renderRoles(b), problems: renderProblems,
    design: (b) => (S.sel ? renderInspector(b) : renderThemePanel(b)),
  };
  function dockBody(where) {
    const b = $(`#dockBody-${where}`);
    if (!b || !S.model) return;
    const tab = curTab(where);
    b.setAttribute("aria-labelledby", tab ? `tab-dock-${where}-${tab}` : "");
    if (!tab || (where === "bottom" && !S.drawerOpen)) { b.replaceChildren(); return; }
    if (tab === "code") { if (b.firstChild !== codeEditor().el || b.childNodes.length !== 1) b.replaceChildren(codeEd.el); return; }
    // the same tab re-drawn keeps its scroll position
    const old = b.firstChild;
    if (old?.dataset?.tab === "syntax") paintSyntaxSample();
    const top = old && old.dataset && old.dataset.tab === tab ? old.scrollTop : 0;
    keepFocus(() => {
      const sc = h("div", { class: "scroll", "data-tab": tab });
      TAB_DRAW[tab](sc);
      b.replaceChildren(sc);
      sc.scrollTop = top;
    });
  }

  // ================================================================ keyboard
  function onKey(e) {
    const typing = isTyping(e.target);
    if (e.key === "Escape") {
      if (pop) { closePop(true); return; }
      if (menuEl) { closeMenu(true); return; }
      hideTip();
      if (!typing && S.sel) { select(null); return; }
    }
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === " ") {
      // Space on a control activates it; anywhere else it is the temporary hand tool.
      if (e.target.closest && e.target.closest("button,a,summary,[role=tab],[role=radio],[role=treeitem],[role=menuitem],[role=slider],[tabindex]")) return;
      if (!e.repeat && viewport) viewport.classList.add("space");
      e.preventDefault();
      return;
    }
    if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); saveNow(); return; }
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); flush(); bridge.send({ type: e.shiftKey ? "redo" : "undo" }); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); flush(); bridge.send({ type: "redo" }); return; }
    if (mod || e.altKey) return;
    if (e.shiftKey && e.key === "Enter" && S.sel && !(e.target.closest && e.target.closest("button,[role=treeitem]"))) { e.preventDefault(); const up = ancestry(S.sel)[0]; if (up) select(up.sel, up.el); }
    else if (e.shiftKey && e.code === "Digit1") { e.preventDefault(); fit(); }
    else if (e.shiftKey && e.code === "Digit2") { e.preventDefault(); zoomToSelection(); }
    else if (e.shiftKey && e.code === "Digit0") { e.preventDefault(); zoomCenter(1); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomCenter(zk() * 1.25); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomCenter(zk() / 1.25); }
    else if (e.key === "h" || e.key === "H") setTool("hand");
    else if (e.key === "v" || e.key === "V") setTool("move");
  }
  function onKeyUp(e) { if (e.key === " " && viewport) viewport.classList.remove("space"); }
  document.addEventListener("keydown", onKey);
  document.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", () => { if (viewport) viewport.classList.remove("space"); endPan(); });

  /** Drag a dock's inner edge: the drawer's top edge sets its height, a side panel's edge toward the canvas its width. */
  const DOCK_W0 = { left: 240, right: 280 };
  function dockGrip(where) {
    const bottom = where === "bottom";
    const g = h("div", { class: "dock-grip " + where, role: "separator", "aria-orientation": bottom ? "horizontal" : "vertical", "aria-label": `${PLACE_NAME[where]} ${bottom ? "높이" : "너비"} 조절` });
    g.addEventListener("pointerdown", (e) => {
      if (bottom && !S.drawerOpen) return;
      e.preventDefault();
      g.setPointerCapture(e.pointerId);
      const el = bottom ? $("#dockBody-bottom") : $(`#dock-${where}`), p0 = bottom ? e.clientY : e.clientX;
      const r = el.getBoundingClientRect(), s0 = bottom ? r.height : r.width;
      const move = (ev) => {
        if (bottom) { S.drawerH = Math.round(Math.max(100, Math.min(window.innerHeight - 220, s0 + p0 - ev.clientY))); el.style.height = S.drawerH + "px"; return; }
        const d = where === "left" ? ev.clientX - p0 : p0 - ev.clientX;
        S.dockW[where] = Math.round(Math.max(200, Math.min(Math.max(200, window.innerWidth - 520), s0 + d)));
        el.style.width = S.dockW[where] + "px";
      };
      const up = () => { g.removeEventListener("pointermove", move); g.removeEventListener("pointerup", up); persist(); };
      g.addEventListener("pointermove", move);
      g.addEventListener("pointerup", up);
    });
    g.addEventListener("dblclick", () => {
      if (bottom) { S.drawerH = 0; $("#dockBody-bottom").style.height = ""; }
      else { S.dockW[where] = DOCK_W0[where]; $(`#dock-${where}`).style.width = DOCK_W0[where] + "px"; }
      persist();
    });
    return g;
  }

  // ================================================================ boot
  function renderAll() { if (PANEL) { renderDocks(); return; } renderTop(); renderDocks(); renderToolbar(); drawOverlays(); }
  document.body.innerHTML = "";
  const dockTabsEl = (where) => h("div", { class: "dock-head", id: `dockTabs-${where}` });
  const dockBodyEl = (where) => h("div", { class: "body", id: `dockBody-${where}`, role: "tabpanel" });
  const dockEl = (where, tag) => h(tag, { class: `dock dock-${where} ` + (where === "bottom" ? "drawer" + (S.drawerOpen ? "" : " closed") : "panel " + where), id: `dock-${where}`, "aria-label": PLACE_NAME[where], hidden: true },
    dockGrip(where), dockTabsEl(where), dockBodyEl(where));
  document.body.append(
    PANEL ? h("div", { class: "panel-app dock", id: "dock-window" }, dockTabsEl("window"), dockBodyEl("window")) :
    h("div", { class: "app" },
      h("header", { class: "top", id: "top" }),
      dockEl("left", "nav"),
      h("main", { class: "center" },
        h("div", { id: "canvasHost", style: { flex: "1", minWidth: "0", minHeight: "0", display: "flex", flexDirection: "column" } }),
        dockEl("bottom", "section")),
      dockEl("right", "aside")),
    h("datalist", { id: "cssprops" }, ...["transform", "transition", "filter", "outline", "text-shadow", "cursor", "animation", "margin", "gap", "text-transform", "font-style", "text-decoration", "mix-blend-mode", "clip-path", "background-blend-mode", "border-bottom", "border-left", "max-width", "min-height"].map((p) => h("option", { value: p }))),
    tipEl, toastsEl, liveEl);
  window.addEventListener("beforeunload", () => { flush(); if (codeEd) codeEd.flush(); });
  // the user may switch themes inside T3 Code; re-check when they come back to this window
  let activeAt = 0;
  window.addEventListener("focus", () => { if (S.model && Date.now() - activeAt > 3000) { activeAt = Date.now(); bridge.send({ type: "active" }); } });
  bridge.send({ type: "ready" });
})();
