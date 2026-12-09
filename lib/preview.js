// Webview HTML: a mock of the T3 Code window built with the app's stable selectors,
// so both role colors and custom CSS can be previewed side by side.
const { APP_VARS, STOCK } = require("./data");

function html(nonce, cspSource) {
  return /* html */ `<!doctype html>
<html class="dark"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} data: blob:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style id="base">
  :root { color-scheme: dark; }
  :root:not(.dark) { color-scheme: light; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: #181818; }
  #viewport { position: absolute; top: 33px; left: 0; right: 0; bottom: 0; overflow: hidden; display: flex; justify-content: center; align-items: flex-start; padding: 8px; }
  #viewport.actual { overflow: auto; justify-content: flex-start; }
  #stage { width: 1000px; height: 700px; flex: none; font: 13px/1.5 "Segoe UI", system-ui, sans-serif; background: var(--background); color: var(--foreground); border-radius: 8px; overflow: hidden; box-shadow: 0 6px 30px rgba(0,0,0,.45); position: relative; }
  .bar { position:fixed; left:0; right:0; height:33px; display:flex; white-space:nowrap; overflow:hidden; gap:8px; align-items:center; padding:6px 10px; font: 12px system-ui; background:#1e1e1e; color:#ccc; border-bottom:1px solid #333; top:0; z-index:9; box-sizing:border-box }
  .bar button { background:#333; color:#ddd; border:1px solid #444; border-radius:4px; padding:2px 8px; cursor:pointer }
  .bar button.on { background:#0e639c; border-color:#0e639c; color:#fff }
  .bar .note { margin-left:auto; opacity:.7; overflow:hidden; text-overflow:ellipsis; min-width:0 }
  .app { display:flex; height: 100%; background: var(--t3r-chrome); }
  [data-slot="sidebar"] { width: 230px; flex: none; border-right: 1px solid var(--sidebar-border); background: var(--sidebar); color: var(--sidebar-foreground); display:flex; flex-direction:column }
  [data-slot="sidebar-inner"] { padding: 10px 8px; display:flex; flex-direction:column; gap:2px; flex:1 }
  .side-title { font-weight:600; padding:4px 8px 10px; }
  .search { margin:0 4px 8px; padding:5px 8px; border-radius:8px; background: var(--sidebar-control-surface); color: var(--sidebar-muted-foreground); }
  .proj { display:flex; align-items:center; gap:8px; padding:6px 8px; color: var(--sidebar-muted-foreground); font-size:12px }
  [data-slot="project-monogram"] { width:18px; height:18px; border-radius:5px; background: var(--accent); color: var(--accent-foreground); display:grid; place-items:center; font-size:10px; font-weight:700 }
  [data-thread-item] { padding:6px 10px; border-radius:8px; cursor:default; color: var(--sidebar-foreground) }
  [data-thread-item]:hover { background: var(--sidebar-row-hover) }
  [data-thread-item][data-active] { background: var(--sidebar-row-selected) }
  [data-thread-item] small { display:block; color: var(--sidebar-muted-foreground) }
  .main { flex:1; display:flex; flex-direction:column; min-width:0 }
  [data-chat-header] { height:42px; display:flex; align-items:center; gap:8px; padding:0 16px; border-bottom:1px solid var(--t3r-toolbarBorder); background: var(--t3r-toolbar); color: var(--t3r-toolbarForeground) }
  [data-chat-header] .crumb { color: var(--muted-foreground) }
  [data-chat-header] [data-slot="button"] { margin-left:auto }
  [data-workspace-area="conversation"] { flex:1; display:flex; flex-direction:column; min-height:0; background: var(--background) }
  .messages-timeline-scroll { flex:1; overflow:auto; padding: 18px 0 }
  .col { max-width: 720px; margin: 0 auto; padding: 0 20px; display:flex; flex-direction:column; gap:14px }
  [data-message-role="user"] { display:flex; justify-content:flex-end }
  [data-user-message-bubble] { background: var(--message); color: var(--message-foreground); padding: 8px 12px; border-radius: 16px; max-width: 75% }
  .chat-markdown { color: var(--foreground) }
  .chat-markdown p { margin: 0 0 8px }
  .chat-markdown code { background: var(--t3r-codeBackground); color: var(--t3r-codeForeground); padding: 1px 5px; border-radius: 4px; font-family: Consolas, monospace; font-size: 12px }
  .chat-markdown-codeblock { background: var(--t3r-codeBackground); color: var(--t3r-codeForeground); border:1px solid var(--border); border-radius:8px; padding:10px 12px; font: 12px/1.5 Consolas, monospace; white-space: pre; overflow:auto }
  .chat-markdown a { color: var(--t3r-accent) }
  mark.m { background: var(--t3r-searchMatchBackground); color: var(--t3r-searchMatchForeground); }
  mark.ma { background: var(--t3r-searchMatchActiveBackground); color: var(--t3r-searchMatchActiveForeground); }
  [data-timeline-row-kind="work"] { color: var(--muted-foreground); font-size:12px; display:flex; gap:6px; align-items:center }
  [data-thread-details-card] { border:1px solid var(--border); background: var(--card); color: var(--card-foreground); border-radius:10px; padding:10px 12px; display:flex; flex-direction:column; gap:6px }
  .chips { display:flex; gap:6px; flex-wrap:wrap }
  .chip { padding:2px 8px; border-radius:999px; font-size:11px }
  .err { background: var(--error-surface); color: var(--error-foreground) }
  .warn { background: var(--warning-surface); color: var(--warning-foreground) }
  .upd { background: var(--update-surface); color: var(--update-foreground) }
  .acc { background: var(--accent); color: var(--accent-foreground) }
  .sec { background: var(--secondary); color: var(--secondary-foreground) }
  [data-chat-composer-form] { padding: 10px 20px 16px }
  [data-slot="composer-host"] { max-width: 720px; margin:0 auto; border:1px solid var(--input); background: var(--surface-raised); border-radius:16px; padding:10px 12px; display:flex; flex-direction:column; gap:8px }
  .composer-tiptap { color: var(--placeholder); min-height:22px }
  .composer-row { display:flex; align-items:center; gap:8px; color: var(--icon-muted); font-size:12px }
  .composer-row .send { margin-left:auto; width:28px; height:28px; border-radius:999px; border:0; background: var(--primary); color: var(--primary-foreground); display:grid; place-items:center }
  .composer-row .send:hover { background: var(--message-action-hover) }
  [data-slot="button"] { border:1px solid var(--border); background: var(--secondary); color: var(--secondary-foreground); border-radius:8px; padding:3px 10px; font: inherit; font-size:12px }
  [data-slot="input"] { border:1px solid var(--input); background: transparent; color: var(--foreground); border-radius:8px; padding:3px 8px; font: inherit; font-size:12px }
  [data-slot="switch"] { width:30px; height:17px; border-radius:999px; background: var(--accent); position:relative; display:inline-block }
  [data-slot="switch"]::after { content:""; position:absolute; right:2px; top:2px; width:13px; height:13px; border-radius:999px; background: var(--accent-foreground) }
  [data-slot="popover-popup"] { margin: 8px 4px 0; background: var(--popover); color: var(--popover-foreground); border:1px solid var(--border); border-radius:10px; padding:6px; box-shadow: 0 8px 24px rgba(0,0,0,.25) }
  .menu-item { padding:5px 8px; border-radius:6px } .menu-item.hl { background: var(--accent-surface, var(--t3r-accentSurface)); color: var(--t3r-accentSurfaceForeground) }
  [data-slot="tooltip-popup"] { display:inline-block; white-space:nowrap; background: var(--foreground); color: var(--background); font-size:11px; padding:2px 6px; border-radius:5px }
  [data-thread-terminal-drawer] { height: 92px; flex:none; border-top:1px solid var(--border); background: var(--t3r-terminalBackground); color: var(--t3r-terminalForeground); font: 12px/1.5 Consolas, monospace; padding: 8px 14px }
  [data-thread-terminal-drawer] .sel { background: var(--t3r-terminalSelection) }
  [data-thread-terminal-drawer] .cur { background: var(--t3r-terminalCursor); color: var(--t3r-terminalBackground) }
  svg.lucide { width:14px; height:14px; fill:none; stroke: currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; vertical-align:-2px }
  .focusdemo { outline: 2px solid var(--ring); outline-offset: 1px }
</style>
<style id="vars"></style>
<style id="user"></style>
</head><body>
<div class="bar">
  <span>미리보기</span>
  <button id="b-dark">다크</button><button id="b-light">라이트</button><button id="b-zoom">실제 크기</button>
  <span class="note" id="note">대기 중…</span>
</div>
<div id="viewport"><div id="stage"><div class="app">
  <aside data-slot="sidebar"><div data-slot="sidebar-inner">
    <div class="side-title">T3 Code</div>
    <div class="search">⌕ 검색</div>
    <div class="proj"><span data-slot="project-monogram">RB</span> ras-bot</div>
    <div data-thread-item data-active>테마 마개조 작업<small>방금</small></div>
    <div data-thread-item>API 에러 핸들링<small>2시간 전</small></div>
    <div data-thread-item>디스코드 테스트<small>어제</small></div>
    <div style="flex:1"></div>
    <div data-slot="popover-popup"><div class="menu-item">설정</div><div class="menu-item hl">테마 (popover)</div><div class="menu-item">로그아웃</div></div>
  </div></aside>
  <section class="main">
    <header data-chat-header>
      <span class="crumb">ras-bot /</span><b>테마 마개조 작업</b>
      <button data-slot="button">공유</button>
    </header>
    <div data-workspace-area="conversation">
      <div class="messages-timeline-scroll"><div class="col">
        <div data-timeline-row-kind="message" data-message-role="user"><div data-user-message-bubble>사이드바 좀 더 어둡게, 말풍선은 둥글게 해줘</div></div>
        <div data-timeline-row-kind="work"><svg class="lucide" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg> theme.t3theme.css 수정함</div>
        <div data-timeline-row-kind="message" data-message-role="assistant"><div class="chat-markdown">
          <p>좋아요. <code>[data-user-message-bubble]</code> 의 <a>border-radius</a>를 키웠어요. 검색 결과 <mark class="m">하이라이트</mark>, <mark class="ma">현재 결과</mark>.</p>
          <div class="chat-markdown-codeblock">[data-user-message-bubble] {
  border-radius: 20px !important;
}</div>
        </div></div>
        <div data-thread-details-card>
          <b>스레드 상세</b>
          <div class="chips"><span class="chip acc">accent</span><span class="chip sec">secondary</span><span class="chip err">error</span><span class="chip warn">warning</span><span class="chip upd">update</span></div>
          <div style="display:flex;gap:8px;align-items:center"><input data-slot="input" value="텍스트 입력"><span data-slot="switch"></span><button data-slot="button" class="focusdemo">focus</button><span data-slot="tooltip-popup">툴팁</span></div>
        </div>
      </div></div>
      <form data-chat-composer-form onsubmit="return false"><div data-slot="composer-host">
        <div class="composer-tiptap">무엇이든 물어보세요…</div>
        <div class="composer-row"><svg class="lucide" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg> 모델 · 4 Neon High<button class="send"><svg class="lucide" viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg></button></div>
      </div></form>
      <div data-thread-terminal-drawer>PS C:\\ras-bot&gt; npm run <span class="sel">dev</span><span class="cur">&nbsp;</span><br><span style="opacity:.7">ready in 312ms</span></div>
    </div>
  </section>
</div></div></div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const APP_VARS = ${JSON.stringify(APP_VARS)};
  const STOCK = ${JSON.stringify(STOCK)};
  let state = vscode.getState() || { mode: null };
  let last = null;
  function render() {
    if (!last) return;
    const mode = state.mode || last.appearance;
    const own = mode === last.appearance ? last.colors : (last.variants && last.variants[mode]) || {};
    const pal = { ...STOCK[mode], ...own };
    let v = ":root{";
    for (const [k, val] of Object.entries(pal)) v += "--t3r-" + k + ":" + val + ";";
    for (const [k, role] of Object.entries(APP_VARS)) v += "--" + k + ":var(--t3r-" + role + ");";
    document.getElementById("vars").textContent = v + "}";
    document.getElementById("user").textContent = last.css || "";
    document.documentElement.classList.toggle("dark", mode === "dark");
    document.getElementById("b-dark").classList.toggle("on", mode === "dark");
    document.getElementById("b-light").classList.toggle("on", mode === "light");
    const n = Object.keys(own).length;
    document.getElementById("note").textContent = last.name + " · " + mode + " · 지정 " + n + "/61";
  }
  window.addEventListener("message", (e) => { if (e.data && e.data.type === "theme") { last = e.data.theme; render(); } });
  for (const m of ["dark", "light"]) document.getElementById("b-" + m).onclick = () => { state.mode = m; vscode.setState(state); render(); };
  const vp = document.getElementById("viewport"), stage = document.getElementById("stage");
  function fit() {
    const actual = !!state.actual;
    vp.classList.toggle("actual", actual);
    document.getElementById("b-zoom").classList.toggle("on", actual);
    const W = 1000, k = actual ? 1 : Math.max(0.25, Math.min(1.25, (vp.clientWidth - 16) / W));
    stage.style.zoom = String(k);
    stage.style.height = Math.max(560, (vp.clientHeight - 16) / k) + "px";
  }
  document.getElementById("b-zoom").onclick = () => { state.actual = !state.actual; vscode.setState(state); fit(); };
  new ResizeObserver(fit).observe(vp); fit();
  vscode.postMessage({ type: "ready" });
</script>
</body></html>`;
}

module.exports = { html };
