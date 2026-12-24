/* T3 Theme Studio — app shell: browser-style tab strip over a home screen that works as a small file
 * manager for themes. Each file tab is an iframe of the designer (same origin, mounted at /d/<n>/).
 * Icons: Tabler Icons (MIT). Menus/dialogs follow Radix primitives' keyboard behaviour. */
(() => {
  "use strict";
  const CFG = window.__T3_SHELL__;
  const ICONS = window.T3Icons || {};
  const M = window.T3Model;
  if (CFG.shell) document.documentElement.classList.add("shell-app", "shell-" + CFG.shell);

  // ================================================================ helpers
  const $ = (s, r = document) => r.querySelector(s);
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  }
  function ic(name, size = 16) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", size); s.setAttribute("height", size);
    s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "1.75");
    s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round"); s.setAttribute("aria-hidden", "true");
    s.classList.add("ic");
    s.innerHTML = ICONS[name] || "";
    return s;
  }
  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json", "X-Token": CFG.token }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }
  const toasts = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
  function toast(text, kind) {
    const t = h("div", { class: "toast" + (kind === "err" ? " err" : "") }, text);
    toasts.append(t);
    setTimeout(() => t.remove(), kind === "err" ? 6000 : 3200);
  }
  const fail = (e) => toast(e.message || String(e), "err");
  function ago(ms) {
    if (!ms) return "";
    const s = (Date.now() - ms) / 1000;
    if (s < 60) return "방금";
    if (s < 3600) return `${Math.floor(s / 60)}분 전`;
    if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
    if (s < 172800) return "어제";
    if (s < 604800) return `${Math.floor(s / 86400)}일 전`;
    const d = new Date(ms);
    return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
  }
  const store = {
    get: (k, d) => { try { const v = localStorage.getItem("t3shell:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem("t3shell:" + k, JSON.stringify(v)); } catch {} },
  };

  // ================================================================ state
  const S = {
    home: null,                                   // last /api/home
    section: store.get("section", "recent"),      // recent | work | installed
    view: store.get("view", "grid"),              // grid | list
    query: "",
    tabs: [],                                     // { n, file, url, name, canvas, accent, live, status, tabEl, viewEl, frame }
    current: "home",
  };
  const tabById = (n) => S.tabs.find((t) => t.n === n);
  const tabByFile = (f) => S.tabs.find((t) => sameFile(t.file, f));
  const sameFile = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const tilde = (p) => (S.home && S.home.homeDir && p && p.toLowerCase().startsWith(S.home.homeDir.toLowerCase()) ? "~" + p.slice(S.home.homeDir.length) : p || "");

  // ================================================================ layout
  const tablist = h("div", { class: "tablist", role: "tablist", "aria-label": "열린 테마" });
  const homeTab = h("div", { class: "ftab home", role: "tab", id: "tab-home", "aria-controls": "view-home", tabindex: "0", title: "홈 (Ctrl+1)",
    onclick: () => select("home") }, ic("home", 15), h("span", {}, "홈"));
  tablist.append(homeTab);
  // WebView2 drags the window by CSS (app-region); WebKit (macOS, Linux) needs Tauri's drag-region attribute
  const strip = h("header", { class: "strip", "data-tauri-drag-region": "" },
    Object.assign(h("div", { class: "logo", "aria-hidden": "true", "data-tauri-drag-region": "" }), { innerHTML: CFG.logoSvg || "" }),
    tablist,
    h("button", { type: "button", class: "newtab", title: "새 테마 (Ctrl+N)", "aria-label": "새 테마", onclick: () => newThemeDialog() }, ic("plus", 16)),
    h("div", { class: "drag", "data-tauri-drag-region": "" }));
  // desktop app (Tauri, no system title bar): our own window buttons. #win-max is also where Windows 11
  // shows its snap layouts (tauri-plugin-snap-layout puts a native hit-test area over it).
  const TW = CFG.shell && CFG.shell !== "mac" && window.__TAURI__ && window.__TAURI__.window;
  if (TW) {
    const win = TW.getCurrentWindow();
    const svg = (d) => `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><path d="${d}"/></svg>`;
    const btn = (id, label, d, fn) => Object.assign(h("button", { type: "button", class: "winbtn", id, title: label, "aria-label": label, onclick: fn }), { innerHTML: svg(d) });
    const max = btn("win-max", "최대화", "M1.5 1.5h7v7h-7z", () => win.toggleMaximize());
    const sync = async () => {
      const m = await win.isMaximized().catch(() => false);
      max.innerHTML = svg(m ? "M3.5 1.5h5v5M1.5 3.5h5v5h-5z" : "M1.5 1.5h7v7h-7z");
      max.title = m ? "이전 크기로" : "최대화";
      max.setAttribute("aria-label", max.title);
    };
    win.onResized(sync).catch(() => {});
    sync();
    strip.append(h("div", { class: "winctl" },
      btn("win-min", "최소화", "M1 5.5h8", () => win.minimize()),
      max,
      btn("win-close", "닫기", "M1.5 1.5l7 7M8.5 1.5l-7 7", () => win.close())));
  }
  const homeView = h("section", { class: "view on", id: "view-home", role: "tabpanel", "aria-labelledby": "tab-home" });
  const views = h("main", { class: "views" }, homeView);
  document.body.append(h("div", { class: "shell" }, strip, views), toasts);
  tablist.addEventListener("keydown", (e) => {
    const all = [homeTab, ...S.tabs.map((t) => t.tabEl)];
    const i = all.indexOf(document.activeElement);
    if (i < 0) return;
    let j = null;
    if (e.key === "ArrowRight") j = (i + 1) % all.length;
    else if (e.key === "ArrowLeft") j = (i - 1 + all.length) % all.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = all.length - 1;
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); all[i].click(); return; }
    else if (e.key === "Delete" && i > 0) { e.preventDefault(); closeTab(S.tabs[i - 1].n); return; }
    if (j == null) return;
    e.preventDefault();
    all[j].focus();
  });

  // ================================================================ tabs
  function select(id) {
    S.current = id;
    homeTab.setAttribute("aria-selected", String(id === "home"));
    homeView.classList.toggle("on", id === "home");
    for (const t of S.tabs) {
      const on = t.n === id;
      t.tabEl.setAttribute("aria-selected", String(on));
      t.tabEl.tabIndex = on ? 0 : -1;
      t.viewEl.classList.toggle("on", on);
    }
    homeTab.tabIndex = id === "home" ? 0 : -1;
    const t = tabById(id);
    document.title = t ? `${t.name} - T3 Theme Studio` : "T3 Theme Studio";
    store.set("current", t ? t.file : null);
    if (id === "home") refreshHome();
    else if (t) { const sel = t.tabEl; sel.scrollIntoView({ block: "nearest", inline: "nearest" }); try { t.frame.focus(); } catch {} }
  }
  function renderTab(t) {
    const el = t.tabEl;
    el.className = "ftab" + (t.status === "err" ? " err" : "");
    el.title = `${t.name}\n${t.file}`;
    el.innerHTML = "";
    el.append(...[
      h("span", { class: "chip", style: { "--c": t.canvas || "#333", "--a": t.accent || "#0d99ff" }, "aria-hidden": "true" }),
      h("span", { class: "nm" }, t.name),
      t.live ? h("span", { class: "live", title: "T3 Code가 지금 이 테마를 써요", "aria-label": "T3 Code에 실시간 반영 중" }) : null,
      h("button", { type: "button", class: "x", tabindex: "-1", "aria-label": `${t.name} 닫기`, title: "닫기 (Ctrl+W)",
        onclick: (e) => { e.stopPropagation(); closeTab(t.n); } }, ic("x", 13))].filter(Boolean));
  }
  function addTab(info) {
    let t = tabById(info.n);
    if (t) return t;
    t = { n: info.n, file: info.file, url: info.url, name: info.name || info.fileName, canvas: info.swatch && info.swatch.canvas, accent: info.swatch && info.swatch.accent, live: false, status: "busy" };
    t.tabEl = h("div", { role: "tab", id: `tab-${t.n}`, "aria-controls": `view-${t.n}`, tabindex: "-1", "aria-selected": "false",
      onclick: () => select(t.n),
      onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.n); } },
      oncontextmenu: (e) => { e.preventDefault(); tabMenu(t, e.clientX, e.clientY); } });
    t.frame = h("iframe", { title: `${t.name} 디자이너`, src: t.url });
    t.frame.addEventListener("load", () => { try { t.frame.contentWindow.addEventListener("keydown", onKey, true); } catch {} });
    t.viewEl = h("section", { class: "view", id: `view-${t.n}`, role: "tabpanel", "aria-labelledby": `tab-${t.n}` }, t.frame);
    S.tabs.push(t);
    tablist.append(t.tabEl);
    views.append(t.viewEl);
    renderTab(t);
    if (info.warning) toast(info.warning, "err");
    return t;
  }
  // The desktop app asks before its window goes (src-tauri/src/app.rs): every tab and its panel windows save first.
  let closingApp = false;
  async function closeApp() {
    const quit = () => window.__TAURI__.window.getCurrentWindow().destroy();
    // pressed again while a save hangs: let the user decide instead of waiting forever
    if (closingApp) return confirmQuit("저장이 아직 끝나지 않았습니다.", quit);
    closingApp = true;
    const failed = [];
    await Promise.all(S.tabs.map(async (t) => {
      try { await t.frame.contentWindow.__t3studio?.flush(); } catch { failed.push(t.name); }
    }));
    closingApp = false;
    if (failed.length) confirmQuit(`저장하지 못한 변경 사항이 있습니다: ${failed.join(", ")}`, quit);
    else await quit();
  }
  window.__t3shellClose = closeApp;
  let quitDialog = null;
  function confirmQuit(text, quit) {
    if (quitDialog) return;
    quitDialog = dialog("저장하지 않고 닫으시겠습니까?", (close) => [
      h("p", {}, text),
      h("div", { class: "foot" },
        h("button", { type: "button", class: "btn ghost", autofocus: true, onclick: () => close() }, "취소"),
        h("button", { type: "button", class: "btn danger", onclick: quit }, "저장하지 않고 닫기")),
    ], { onClose: () => { quitDialog = null; } });
  }
  async function closeTab(n) {
    const t = tabById(n);
    if (!t || t.closing) return false;
    t.closing = true;
    try {
      await t.frame.contentWindow.__t3studio?.flush();
      await api("POST", "/api/close", { n });
    }
    catch (e) {
      t.closing = false;
      toast(`${t.name} 탭을 닫지 않았습니다. ${e.message}`, "err");
      return false;
    }
    const i = S.tabs.indexOf(t);
    if (i < 0) return false;
    S.tabs.splice(i, 1);
    t.tabEl.remove();
    t.viewEl.style.display = "none";
    if (S.current === n) select(S.tabs[i] ? S.tabs[i].n : S.tabs[i - 1] ? S.tabs[i - 1].n : "home");
    t.viewEl.remove();
    return true;
  }
  async function trashFile(x) {
    const t = tabByFile(x.file);
    if (t && !(await closeTab(t.n))) return;
    if (tabByFile(x.file)) return;
    try { await api("POST", "/api/trash", { file: x.file }); toast(`'${x.name}'을(를) 휴지통으로 보냈습니다`); } catch (e) { fail(e); }
    refreshHome(true);
  }
  function tabMenu(t, x, y) {
    openMenu(x, y, [
      ["x", "닫기", () => closeTab(t.n)],
      ["x", "다른 탭 모두 닫기", () => S.tabs.filter((o) => o !== t).forEach((o) => closeTab(o.n)), S.tabs.length < 2],
      "-",
      S.home && S.home.desktop.reveal ? ["folder-search", "폴더에서 보기", () => api("POST", "/api/reveal", { file: t.file }).catch(fail)] : null,
    ]);
  }
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || !e.data || e.data.source !== "t3-theme-studio" || e.data.type !== "tab") return;
    const t = S.tabs.find((x) => { try { return x.frame.contentWindow === e.source; } catch { return false; } });
    if (!t) return;
    const d = e.data;
    t.name = d.name || t.name; t.canvas = d.canvas; t.accent = d.accent; t.live = !!d.live; t.status = d.status;
    if (d.live && S.home) S.home.active = d.id;
    renderTab(t);
    if (S.current === t.n) document.title = `${t.name} - T3 Theme Studio`;
  });

  async function openFile(file, { focus = true } = {}) {
    const have = tabByFile(file);
    if (have) { if (focus) select(have.n); return have; }
    try {
      const info = await api("POST", "/api/open", { file });
      const t = addTab(info);
      if (focus) select(t.n);
      return t;
    } catch (e) { fail(e); return null; }
  }
  async function afterOpen(promise) {
    try {
      const info = await promise;
      if (!info || info.canceled) return;
      const t = addTab(info);
      select(t.n);
    } catch (e) { fail(e); }
  }
  async function pickFile() {
    if (S.home && !S.home.desktop.pick) return pathDialog();
    afterOpen(api("POST", "/api/pick", {}));
  }

  // ================================================================ home (file manager)
  let homeAt = 0;
  async function refreshHome(force) {
    if (!force && Date.now() - homeAt < 1500 && S.home) return renderHome();
    homeAt = Date.now();
    try { S.home = await api("GET", "/api/home"); } catch (e) { fail(e); }
    renderHome();
  }
  const SECTIONS = [
    { id: "recent", icon: "clock", label: "최근 파일", title: "최근 파일" },
    { id: "work", icon: "folder", label: "내 테마 폴더", title: "내 테마 폴더" },
    { id: "installed", icon: "palette", label: "T3 Code 테마", title: "T3 Code에 설치된 테마" },
  ];
  function items(section) {
    const H = S.home;
    if (!H) return [];
    if (section === "installed") return H.installed.map((x) => ({ ...x, kind: "installed" }));
    if (section === "work") return H.work.files.map((x) => ({ ...x, kind: "file" }));
    return H.recent.map((x) => ({ ...x, kind: "file" }));
  }
  function filtered() {
    const q = S.query.trim().toLowerCase();
    const list = items(S.section);
    return q ? list.filter((x) => [x.name, x.id, x.file, x.fileName].some((v) => v && String(v).toLowerCase().includes(q))) : list;
  }
  function renderHome() {
    const H = S.home;
    homeView.innerHTML = "";
    const side = h("nav", { class: "side", "aria-label": "위치" },
      h("div", { class: "act" },
        h("button", { type: "button", class: "btn primary", onclick: () => newThemeDialog() }, ic("file-plus", 16), "새 테마", h("kbd", {}, "Ctrl+N")),
        h("button", { type: "button", class: "btn", onclick: () => pickFile() }, ic("folder-open", 16), "파일 열기", h("kbd", {}, "Ctrl+O")),
        CFG.shell === "linux" ? h("button", { type: "button", class: "btn", onclick: pathDialog }, ic("folder-open", 16), "경로로 열기") : null),
      h("div", { class: "nav" }, SECTIONS.map((s) => h("button", { type: "button", "aria-current": String(S.section === s.id),
        onclick: () => { S.section = s.id; store.set("section", s.id); renderHome(); } },
        ic(s.icon, 16), h("span", { class: "lab" }, s.label), h("span", { class: "n" }, H ? items(s.id).length : "")))),
      h("div", { class: "grow" }),
      nowBlock());
    const sec = SECTIONS.find((s) => s.id === S.section) || SECTIONS[0];
    let where = null;
    if (H && S.section === "work") where = h("div", { class: "where" }, h("span", { title: H.work.dir }, tilde(H.work.dir)),
      H.desktop.openPath ? h("button", { type: "button", class: "linkbtn", onclick: () => api("POST", "/api/open-folder", { which: "work" }).catch(fail) }, "폴더 열기") : null);
    else if (H && S.section === "installed") where = h("div", { class: "where" }, h("span", { title: H.themesDir }, tilde(H.themesDir)),
      H.desktop.openPath ? h("button", { type: "button", class: "linkbtn", onclick: () => api("POST", "/api/open-folder", { which: "themes" }).catch(fail) }, "폴더 열기") : null);
    else if (H) where = h("div", { class: "where" }, h("span", {}, "이 앱에서 열었던 테마 파일"));
    const search = h("input", { type: "search", placeholder: "이름이나 경로로 찾기", "aria-label": "테마 찾기", value: S.query,
      oninput: (e) => { S.query = e.target.value; renderBody(); } });
    const viewBtn = (v, icon, label) => h("button", { type: "button", "aria-pressed": String(S.view === v), "aria-label": label, title: label,
      onclick: () => { S.view = v; store.set("view", v); renderHome(); } }, ic(icon, 15));
    const body = h("div", { class: "body", id: "homeBody" });
    const main = h("div", { class: "main" },
      h("div", { class: "head" },
        h("div", { class: "t" }, h("h1", {}, sec.title), where),
        h("div", { style: { flex: "1" } }),
        h("label", { class: "search" }, ic("search", 14), search),
        h("div", { class: "seg", role: "group", "aria-label": "보기" }, viewBtn("grid", "layout-grid", "카드로 보기"), viewBtn("list", "list", "목록으로 보기"))),
      body);
    homeView.append(h("div", { class: "fm" }, side, main));
    renderBody();
  }
  function nowBlock() {
    const H = S.home;
    if (!H) return null;
    if (CFG.isolated) return h("div", { class: "now" }, "격리 테스트 · T3 Code 적용 꺼짐");
    const id = H.active;
    const t = id && H.installed.find((x) => x.id === id);
    return h("div", { class: "now" },
      h("span", { class: "k" }, "T3 Code가 지금 쓰는 테마"),
      h("div", { class: "v" },
        t ? h("span", { class: "chip", style: { "--c": t.swatch.canvas, "--a": t.swatch.accent }, "aria-hidden": "true" }) : null,
        h("b", {}, t ? t.name : id || (id === null ? "기본 테마" : "확인하는 중"))));
  }
  function badges(x) {
    const H = S.home, out = [];
    if (x.id && H && H.active === x.id) out.push(h("span", { class: "badge" }, h("i"), "사용 중"));
    if (x.kind === "file" && tabByFile(x.file)) out.push(h("span", { class: "badge open" }, h("i"), "열려 있음"));
    if (x.kind === "file" && !x.exists) out.push(h("span", { class: "badge warn" }, h("i"), "파일 없음"));
    if (x.broken) out.push(h("span", { class: "badge warn" }, h("i"), "읽을 수 없음"));
    return out.length ? h("div", { class: "badges" }, out) : null;
  }
  function thumb(sw, cls = "") {
    const vars = {};
    for (const [k, v] of Object.entries(sw || {})) if (v) vars["--" + k] = v;
    return h("div", { class: "thumb " + cls, style: vars, "aria-hidden": "true" },
      h("div", { class: "sb" }, h("i", { class: "s" }), h("i"), h("i", { class: "w" }), h("i")),
      h("div", { class: "mn" }, h("div", { class: "bub" }), h("div", { class: "ln", style: { width: "82%" } }), h("div", { class: "ln m", style: { width: "64%" } }),
        h("div", { class: "cd" }), h("div", { class: "ln m", style: { width: "40%" } }), h("div", { class: "cp" })));
  }
  function subText(x) {
    if (x.kind === "installed") return `${x.id}.json · ${ago(x.mtime)}`;
    const folder = (x.dir || "").split(/[\\/]/).filter(Boolean).pop() || x.dir;
    if (!x.exists) return `${folder} · 파일 없음`;
    return `${ago(S.section === "recent" ? x.openedAt || x.mtime : x.mtime)} · ${folder}`;
  }
  function renderBody() {
    const body = $("#homeBody");
    if (!body) return;
    body.innerHTML = "";
    if (!S.home) { body.append(h("p", { class: "note" }, "불러오는 중…")); return; }
    const list = filtered();
    if (!list.length) { body.append(emptyState()); return; }
    if (S.section === "installed") body.append(h("p", { class: "note" }, "T3 Code에 들어 있는 테마예요. 고치려면 카드를 누르세요. 편집용 파일(.t3theme.css)을 내 테마 폴더에 만들어 열어요."));
    if (S.view === "list") {
      body.append(h("div", { class: "list", role: "list" },
        h("div", { class: "row hdr", "aria-hidden": "true" }, h("span"), h("span", {}, "이름"), h("span", {}, S.section === "installed" ? "id" : "위치"), h("span", {}, S.section === "recent" ? "연 시각" : "수정"), h("span", {}, "모드"), h("span")),
        list.map((x) => {
          const row = h("div", { class: "row", role: "listitem", tabindex: "0", "aria-label": x.name },
            thumb(x.swatch, "mini"),
            h("b", {}, x.name, x.id && S.home.active === x.id ? h("span", { class: "live", title: "사용 중" }) : null),
            h("span", { class: "c", title: x.kind === "installed" ? x.file : x.file }, x.kind === "installed" ? x.id : tilde(x.dir)),
            h("span", { class: "c" }, ago(S.section === "recent" ? x.openedAt || x.mtime : x.mtime)),
            h("span", { class: "c" }, (x.modes || [x.appearance]).filter(Boolean).map((m) => (m === "dark" ? "다크" : "라이트")).join("·")),
            moreBtn(x));
          wireItem(row, x);
          return row;
        })));
    } else {
      body.append(h("div", { class: "grid", role: "list" }, list.map((x) => {
        const card = h("div", { class: "card" + (x.kind === "file" && !x.exists ? " missing" : ""), role: "listitem", tabindex: "0", "aria-label": `${x.name}, ${subText(x)}` },
          h("div", { style: { position: "relative" } }, thumb(x.swatch), badges(x)),
          h("div", { class: "info" }, h("b", { title: x.name }, x.name), h("span", { class: "sub", title: x.file }, subText(x)), moreBtn(x)));
        wireItem(card, x);
        return card;
      })));
    }
  }
  function moreBtn(x) {
    return h("button", { type: "button", class: "more", "aria-label": `${x.name} 메뉴`, "aria-haspopup": "menu",
      onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); itemMenu(x, r.right - 200, r.bottom + 4, e.currentTarget); } }, ic("dots", 16));
  }
  function wireItem(el, x) {
    el.addEventListener("click", () => activate(x));
    el.addEventListener("keydown", (e) => {
      if (e.target !== el) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(x); }
      else if (e.key === "Delete" && x.kind === "file" && S.section === "recent") { e.preventDefault(); forget(x); }
      else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); const r = el.getBoundingClientRect(); itemMenu(x, r.left + 12, r.top + 24, el); }
      else if (/^Arrow/.test(e.key)) {
        const all = [...el.parentElement.children].filter((c) => c.tabIndex === 0);
        const i = all.indexOf(el);
        let j = i;
        if (S.view === "grid") {
          const cols = Math.max(1, Math.round(el.parentElement.clientWidth / (el.offsetWidth + 16)));
          j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "ArrowDown" ? i + cols : i - cols;
        } else j = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : i;
        if (all[j]) { e.preventDefault(); all[j].focus(); }
      }
    });
    el.addEventListener("contextmenu", (e) => { e.preventDefault(); itemMenu(x, e.clientX, e.clientY, el); });
  }
  function activate(x) {
    if (x.kind === "installed") return editInstalled(x);
    if (!x.exists) { toast("파일을 찾을 수 없습니다. 옮기거나 지웠다면 메뉴에서 최근 목록에서 빼 주세요.", "err"); return; }
    openFile(x.file);
  }
  function editInstalled(x) {
    if (x.source) return openFile(x.source);
    afterOpen(api("POST", "/api/import", { id: x.id }).then((r) => { toast(`'${x.name}'을(를) 편집용 파일로 만들어 열었습니다`); return r; }));
  }
  async function forget(x) {
    await api("POST", "/api/forget", { file: x.file }).catch(fail);
    refreshHome(true);
  }
  function itemMenu(x, px, py, returnFocus) {
    const D = S.home.desktop;
    if (x.kind === "installed") {
      return openMenu(px, py, [
        ["pencil", x.source ? "열기" : "가져와서 편집", () => editInstalled(x)],
        !CFG.isolated && x.id !== S.home.active ? ["rocket", "T3 Code에 적용", () => applyTheme(x)] : null,
        D.reveal ? "-" : null,
        D.reveal ? ["folder-search", "폴더에서 보기", () => api("POST", "/api/reveal", { file: x.file }).catch(fail)] : null,
      ], returnFocus);
    }
    openMenu(px, py, [
      ["folder-open", "열기", () => activate(x), !x.exists],
      ["copy", "복제", () => api("POST", "/api/duplicate", { file: x.file }).then((c) => { toast(`'${c.name}'을(를) 만들었습니다`); refreshHome(true); }).catch(fail), !x.exists || !!x.broken],
      D.reveal ? ["folder-search", "폴더에서 보기", () => api("POST", "/api/reveal", { file: x.file }).catch(fail), !x.exists] : null,
      "-",
      S.section === "recent" ? ["x", "최근 목록에서 빼기", () => forget(x)] : null,
      D.trash ? ["trash", "휴지통으로 보내기", () => trashDialog(x), !x.exists, true] : null,
    ], returnFocus);
  }
  async function applyTheme(x) {
    try {
      await api("POST", "/api/apply", { id: x.id });
      toast(`T3 Code 테마를 '${x.name}'(으)로 바꿨습니다`);
      refreshHome(true);
    } catch (e) { fail(e); }
  }
  function emptyState() {
    const H = S.home;
    if (S.query) return h("div", { class: "empty" }, h("h2", {}, "찾는 테마가 없어요"), h("p", {}, `'${S.query}'와 맞는 이름이나 경로가 없어요.`));
    const art = h("div", { class: "art" }, thumb((CFG.presets.dark[1] && derive(CFG.presets.dark[1], "dark")) || {}));
    if (S.section === "installed") return h("div", { class: "empty" }, art, h("h2", {}, "T3 Code에 설치된 테마가 없어요"), h("p", {}, `테마 폴더(${tilde(H.themesDir)})가 비어 있어요. 새 테마를 만들어 적용하면 여기에 나와요.`),
      h("div", { class: "row2" }, h("button", { type: "button", class: "btn primary", onclick: () => newThemeDialog() }, ic("file-plus", 16), "새 테마")));
    if (S.section === "work") return h("div", { class: "empty" }, art, h("h2", {}, "아직 이 폴더에 테마가 없어요"), h("p", {}, `새 테마는 ${tilde(H.work.dir)}에 만들어져요.`),
      h("div", { class: "row2" }, h("button", { type: "button", class: "btn primary", onclick: () => newThemeDialog() }, ic("file-plus", 16), "새 테마")));
    return h("div", { class: "empty" }, art, h("h2", {}, "아직 연 테마가 없어요"),
      h("p", {}, "새 테마를 만들거나, 갖고 있는 .t3theme.css 파일을 열거나, T3 Code에 이미 있는 테마를 가져와서 시작하세요."),
      h("div", { class: "row2" },
        h("button", { type: "button", class: "btn primary", onclick: () => newThemeDialog() }, ic("file-plus", 16), "새 테마"),
        h("button", { type: "button", class: "btn", onclick: () => pickFile() }, ic("folder-open", 16), "파일 열기"),
        H.installed.length ? h("button", { type: "button", class: "btn", onclick: () => { S.section = "installed"; store.set("section", "installed"); renderHome(); } }, ic("palette", 16), "T3 Code 테마 가져오기") : null));
  }

  // ================================================================ menu (Radix DropdownMenu-style keyboard)
  let menuEl = null, menuReturn = null;
  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove(); menuEl = null;
    document.removeEventListener("pointerdown", outside, true);
    if (menuReturn && menuReturn.isConnected) menuReturn.focus();
    menuReturn = null;
  }
  function outside(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
  /** entries: [icon, label, fn, disabled?, danger?] | "-" | null */
  function openMenu(x, y, entries, returnFocus) {
    closeMenu();
    const list = entries.filter(Boolean);
    while (list[list.length - 1] === "-") list.pop();
    menuReturn = returnFocus || document.activeElement;
    menuEl = h("div", { class: "menu", role: "menu" }, list.map((e) => e === "-" ? h("hr", { role: "separator" })
      : h("button", { type: "button", role: "menuitem", class: e[4] ? "danger" : "", disabled: e[3] ? true : null, tabindex: "-1",
        onclick: () => { closeMenu(); e[2](); } }, ic(e[0], 15), e[1])));
    document.body.append(menuEl);
    const r = menuEl.getBoundingClientRect();
    menuEl.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + "px";
    menuEl.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + "px";
    const items = () => [...menuEl.querySelectorAll("[role=menuitem]:not(:disabled)")];
    menuEl.addEventListener("keydown", (e) => {
      const all = items(), i = all.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); all[(i + 1) % all.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); all[(i - 1 + all.length) % all.length].focus(); }
      else if (e.key === "Home") { e.preventDefault(); all[0].focus(); }
      else if (e.key === "End") { e.preventDefault(); all[all.length - 1].focus(); }
      else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenu(); }
    });
    (items()[0] || menuEl).focus();
    setTimeout(() => document.addEventListener("pointerdown", outside, true));
  }

  // ================================================================ dialogs
  function dialog(title, build, { onClose } = {}) {
    const prev = document.activeElement;
    const box = h("div", { class: "dialog", role: "dialog", "aria-modal": "true", "aria-label": title });
    const scrim = h("div", { class: "scrim", onpointerdown: (e) => { if (e.target === scrim) close(); } }, box);
    function close() { scrim.remove(); if (onClose) onClose(); if (prev && prev.isConnected) prev.focus(); }
    box.append(h("h2", {}, title), ...build(close));
    scrim.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); close(); }
      if (e.key === "Tab") { // keep focus inside
        const f = [...box.querySelectorAll("button:not(:disabled), input, [tabindex='0']")];
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    });
    document.body.append(scrim);
    (box.querySelector("[autofocus]") || box.querySelector("input, button")).focus();
    return close;
  }
  const deriveCache = new Map();
  function derive(p, mode) {
    const k = mode + JSON.stringify(p);
    if (!deriveCache.has(k)) deriveCache.set(k, M && M.derivePalette(p, (CFG.stock || {})[mode]) || { canvas: p.canvas, sidebar: p.canvas, text: p.text, textMuted: p.text, accent: p.accent, messageSurface: p.canvas, border: p.text, codeBackground: p.canvas, sidebarRowSelected: p.canvas });
    return deriveCache.get(k);
  }
  function newThemeDialog() {
    if ($(".scrim")) return;
    const st = { appearance: "dark", preset: 0 };
    let creating = false;
    const name = h("input", { class: "in", type: "text", placeholder: "예: 밤바다", maxlength: "80", autofocus: true, "aria-label": "테마 이름" });
    const grid = h("div", { class: "presets", role: "radiogroup", "aria-label": "시작 색" });
    const segBtn = (m, icon, label) => h("button", { type: "button", "aria-pressed": String(st.appearance === m), onclick: () => { st.appearance = m; st.preset = 0; drawSeg(); drawPresets(); } }, ic(icon, 15), label);
    const seg = h("div", { class: "seg", role: "group", "aria-label": "기본 모드" });
    function drawSeg() { seg.innerHTML = ""; seg.append(segBtn("dark", "moon", "다크"), segBtn("light", "sun", "라이트")); }
    function drawPresets() {
      grid.innerHTML = "";
      CFG.presets[st.appearance].forEach((p, i) => {
        const b = h("button", { type: "button", role: "radio", "aria-checked": String(st.preset === i), tabindex: st.preset === i ? "0" : "-1",
          onclick: () => { st.preset = i; drawPresets(); grid.querySelector("[aria-checked=true]").focus(); } },
          thumb(derive(p, st.appearance)), h("span", {}, p.name));
        b.addEventListener("keydown", (e) => {
          const n = CFG.presets[st.appearance].length;
          const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
          if (!d) return;
          e.preventDefault(); st.preset = (st.preset + d + n) % n; drawPresets(); grid.querySelector("[aria-checked=true]").focus();
        });
        grid.append(b);
      });
    }
    drawSeg(); drawPresets();
    const where = S.home ? tilde(S.home.work.dir) : "~/T3Themes";
    const create = async () => {
      if (creating) return;
      creating = true;
      go.disabled = true;
      try {
        const info = await api("POST", "/api/new", { name: name.value.trim(), appearance: st.appearance, preset: st.preset });
        close();
        const t = addTab(info);
        select(t.n);
      } catch (e) { fail(e); creating = false; go.disabled = false; }
    };
    const go = h("button", { type: "button", class: "btn primary", onclick: create }, "만들기");
    name.addEventListener("keydown", (e) => { if (e.key === "Enter") create(); });
    const close = dialog("새 테마", () => [
      h("label", { class: "f" }, "이름", name),
      h("div", { class: "f", style: { display: "grid", gap: "6px" } }, h("span", { style: { color: "var(--text-2)" } }, "기본 모드"), h("div", {}, seg)),
      h("div", { style: { display: "grid", gap: "8px" } }, h("span", { style: { color: "var(--text-2)" } }, "시작 색"), grid,
        h("span", { class: "hint" }, "나머지 색은 고른 배경·강조·글자 색에서 자동으로 만들어져요. 나중에 얼마든지 바꿀 수 있어요.")),
      h("div", { class: "foot" }, h("span", { class: "hint", style: { marginRight: "auto", alignSelf: "center" } }, `${where}에 저장돼요`),
        h("button", { type: "button", class: "btn ghost", onclick: () => close() }, "취소"), go),
    ]);
  }
  function pathDialog() {
    const input = h("input", { class: "in", type: "text", placeholder: CFG.shell === "linux" ? "/home/user/Themes/my-theme.t3theme.css" : "C:\\Users\\나\\T3Themes\\my-theme.t3theme.css", autofocus: true, "aria-label": "파일 경로" });
    const go = async () => { const t = await openFile(input.value.trim().replace(/^"|"$/g, "")); if (t) close(); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    const close = dialog("파일 열기", () => [
      h("p", {}, "열려는 .t3theme.css 파일의 전체 경로를 붙여 넣어 주세요."),
      input,
      h("div", { class: "foot" }, h("button", { type: "button", class: "btn ghost", onclick: () => close() }, "취소"), h("button", { type: "button", class: "btn primary", onclick: go }, "열기")),
    ]);
  }
  function trashDialog(x) {
    const close = dialog("휴지통으로 보내시겠습니까?", () => [
      h("p", {}, `'${x.name}' 파일을 휴지통으로 보냅니다. T3 Code에 설치된 테마는 그대로 남습니다. 휴지통에서 되살릴 수 있습니다.`),
      h("p", { style: { color: "var(--text-3)", wordBreak: "break-all" } }, x.file),
      h("div", { class: "foot" },
        h("button", { type: "button", class: "btn ghost", autofocus: true, onclick: () => close() }, "취소"),
        h("button", { type: "button", class: "btn danger", onclick: async () => {
          close();
          await trashFile(x);
        } }, ic("trash", 15), "휴지통으로 보내기")),
    ]);
  }

  // ================================================================ keyboard (also bound inside each tab's iframe)
  function onKey(e) {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    const k = e.key.toLowerCase();
    const order = ["home", ...S.tabs.map((t) => t.n)];
    const i = order.indexOf(S.current);
    let handled = true;
    if (k === "n" || k === "t") newThemeDialog();
    else if (k === "o") pickFile();
    else if (k === "w") { if (S.current !== "home") closeTab(S.current); }
    else if (k === "tab" || k === "pagedown" || k === "pageup") {
      const back = k === "pageup" || (k === "tab" && e.shiftKey);
      select(order[(i + (back ? -1 : 1) + order.length) % order.length]);
    } else if (/^[1-9]$/.test(k) && !e.shiftKey) select(k === "9" ? order[order.length - 1] : order[+k - 1] ?? S.current);
    else if (k === "f" && S.current === "home" && !e.shiftKey) { const s = $(".search input"); if (s) s.focus(); }
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("focus", () => { if (S.current === "home") refreshHome(); });

  // the desktop app forwards files opened from Explorer while the app is running
  window.__shell = { openFile: (f) => openFile(f) };

  // ================================================================ start
  (async () => {
    renderHome();
    try { S.home = await api("GET", "/api/home"); homeAt = Date.now(); } catch (e) { fail(e); }
    // tabs that survived a reload of this page
    for (const d of (S.home && S.home.open) || []) addTab(d);
    const last = store.get("current", null);
    const back = last && tabByFile(last);
    for (const f of CFG.openOnStart || []) await openFile(f, { focus: false });
    const start = (CFG.openOnStart || []).length ? tabByFile(CFG.openOnStart[CFG.openOnStart.length - 1]) : back;
    select(start ? start.n : "home");
  })();
})();
