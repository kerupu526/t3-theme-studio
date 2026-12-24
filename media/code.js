// Code panel: the whole .t3theme.css in Monaco (VS Code's editor), loaded the first time the panel opens.
// window.T3Code({ vsBase, data, text, onChange(text) → Promise, onHistory("undo"|"redo"), onSave() }) → { el, setText, setDiagnostics, focus }
(function () {
  "use strict";
  let loading = null;
  let registered = false;
  let DATA = null;

  function loadMonaco(vsBase) {
    if (window.monaco && window.monaco.editor) return Promise.resolve(window.monaco);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = vsBase + "/loader.js";
      s.onload = () => {
        const req = window.require;
        req.config({ paths: { vs: vsBase } });
        const fail = (e) => reject(e instanceof Error ? e : new Error("코드 에디터를 불러오지 못했습니다"));
        req(["vs/nls.messages.ko"], () => req(["vs/editor/editor.main"], () => resolve(window.monaco), fail), fail);
      };
      s.onerror = () => reject(new Error("코드 에디터를 불러오지 못했습니다"));
      document.head.append(s);
    });
    loading.catch(() => { loading = null; });
    return loading;
  }

  // ---------------------------------------------------------------- T3 theme hints (completion + hover)
  function register(monaco) {
    if (registered) return;
    registered = true;
    const L = monaco.languages;
    const range = (pos, startCol) => ({ startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: startCol, endColumn: pos.column });
    const textBefore = (model, pos) => model.getValueInRange({ startLineNumber: 1, startColumn: 1, endLineNumber: pos.lineNumber, endColumn: pos.column });

    L.registerCompletionItemProvider("css", {
      triggerCharacters: ["-", "[", ".", "("],
      provideCompletionItems(model, pos) {
        const before = textBefore(model, pos);
        const line = model.getLineContent(pos.lineNumber).slice(0, pos.column - 1);
        const open = before.lastIndexOf("{"), close = before.lastIndexOf("}");
        const inBlock = open > close;
        const suggestions = [];
        const color = inBlock && /\.t3-colors-(light|dark)\s*$/.exec(before.slice(0, open));
        if (color) {
          const mode = color[1];
          const w = /-{0,2}[A-Za-z0-9]*$/.exec(line)[0];
          for (const r of DATA.ROLES) {
            suggestions.push({
              label: `--${r}`, kind: L.CompletionItemKind.Color, detail: DATA.ROLE_LABEL[r],
              documentation: `기본값(${mode === "dark" ? "다크" : "라이트"}): ${DATA.STOCK[mode][r]}`,
              insertText: `--${r}: \${1:${DATA.STOCK[mode][r]}};`, insertTextRules: L.CompletionItemInsertTextRule.InsertAsSnippet,
              filterText: `--${r} ${r}`, range: range(pos, pos.column - w.length),
            });
          }
          return { suggestions };
        }
        const v = /var\(\s*(-{0,2}[\w-]*)$/.exec(line);
        if (v) {
          const rg = range(pos, pos.column - v[1].length);
          for (const [name, role] of Object.entries(DATA.APP_VARS)) {
            suggestions.push({ label: `--${name}`, kind: L.CompletionItemKind.Variable, detail: `색 역할 ${role}: ${DATA.ROLE_LABEL[role]}`, insertText: `--${name}`, range: rg });
          }
          suggestions.push({ label: "--theme-background-image", kind: L.CompletionItemKind.Variable, detail: "테마 배경 이미지", insertText: "--theme-background-image", range: rg });
          return { suggestions };
        }
        if (inBlock) return { suggestions };
        const w = /[^\s{}]*$/.exec(line)[0];
        const rg = range(pos, pos.column - w.length);
        for (const [s, label] of DATA.SELECTORS) {
          suggestions.push({
            label: { label: s, description: label }, kind: L.CompletionItemKind.Reference, detail: "T3 안정 셀렉터: " + label,
            insertText: `${s.replace(/\$/g, "\\$")} {\n\t$0\n}`, insertTextRules: L.CompletionItemInsertTextRule.InsertAsSnippet, sortText: "0" + s, range: rg,
          });
        }
        for (const mode of ["dark", "light"]) {
          suggestions.push({
            label: `.t3-colors-${mode}`, kind: L.CompletionItemKind.Module, detail: `${mode === "dark" ? "다크" : "라이트"} 모드 색 블록`,
            insertText: `.t3-colors-${mode} {\n\t--canvas: \${1:${DATA.STOCK[mode].canvas}};\n\t--accent: \${2:${DATA.STOCK[mode].accent}};\n}`,
            insertTextRules: L.CompletionItemInsertTextRule.InsertAsSnippet, range: rg,
          });
        }
        return { suggestions };
      },
    });

    L.registerHoverProvider("css", {
      provideHover(model, pos) {
        const line = model.getLineContent(pos.lineNumber);
        const re = /--[A-Za-z][\w-]*/g;
        let m;
        while ((m = re.exec(line))) {
          const start = m.index + 1, end = start + m[0].length;
          if (pos.column < start || pos.column > end) continue;
          const name = m[0].slice(2);
          const rg = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: start, endColumn: end };
          if (DATA.ROLES.includes(name)) {
            return { range: rg, contents: [{ value: `**색 역할 \`${name}\`**: ${DATA.ROLE_LABEL[name]}` }, { value: `기본값: 다크 \`${DATA.STOCK.dark[name]}\` · 라이트 \`${DATA.STOCK.light[name]}\`` }] };
          }
          if (DATA.APP_VARS[name]) {
            const role = DATA.APP_VARS[name];
            return { range: rg, contents: [{ value: `**앱 변수 \`--${name}\`** = 색 역할 \`${role}\` (${DATA.ROLE_LABEL[role]})` }] };
          }
          return null;
        }
        return null;
      },
    });
  }

  // ---------------------------------------------------------------- panel
  window.T3Code = function create(o) {
    DATA = o.data;
    const el = document.createElement("div");
    el.className = "code-editor";
    el.setAttribute("aria-label", "테마 파일 코드");
    const msg = document.createElement("div");
    msg.className = "code-msg";
    msg.textContent = "코드 에디터를 불러오는 중…";
    el.append(msg);

    let monaco = null, editor = null, model = null;
    let text = o.text || "", diags = [];
    let timer = null, inflight = 0, applying = false;

    function send() {
      clearTimeout(timer); timer = null;
      if (!model) return Promise.resolve();
      const t = model.getValue();
      if (t === text) return Promise.resolve();
      text = t;
      inflight++;
      return Promise.resolve(o.onChange(t)).catch(() => {}).finally(() => { inflight--; });
    }

    /**
     * Undo/redo go to the app's one history (the same one the designer uses) instead of Monaco's own stack:
     * two separate histories made Ctrl+Z outside the editor "undo" the editor's undo, and say there was
     * nothing left when the app's history was empty. Pending typing is sent first so it lands in that history.
     */
    function history(kind) {
      if (!o.onHistory) { editor.trigger("keyboard", kind, null); return; }
      send().then(() => o.onHistory(kind));
    }

    /** Replace only the changed middle so the cursor and undo history survive. */
    function setText(next) {
      if (typeof next !== "string") return;
      if (!model) { text = next; return; }
      if (timer || inflight) return; // our own edit is on its way; the server will echo it back
      const cur = model.getValue();
      text = next;
      if (cur === next) return;
      let a = 0;
      const max = Math.min(cur.length, next.length);
      while (a < max && cur.charCodeAt(a) === next.charCodeAt(a)) a++;
      let b = 0;
      while (b < max - a && cur.charCodeAt(cur.length - 1 - b) === next.charCodeAt(next.length - 1 - b)) b++;
      const s = model.getPositionAt(a), e = model.getPositionAt(cur.length - b);
      applying = true;
      try {
        editor.pushUndoStop();
        model.pushEditOperations([], [{ range: new monaco.Range(s.lineNumber, s.column, e.lineNumber, e.column), text: next.slice(a, next.length - b) }], () => null);
        editor.pushUndoStop();
      } finally { applying = false; }
      paintDiags();
    }

    function setDiagnostics(list) { diags = list || []; paintDiags(); }
    function paintDiags() {
      if (!model) return;
      const len = model.getValueLength();
      monaco.editor.setModelMarkers(model, "t3", diags.map((d) => {
        const s = model.getPositionAt(Math.min(d.start || 0, len)), e = model.getPositionAt(Math.min(Math.max(d.end || 0, (d.start || 0) + 1), len));
        return { startLineNumber: s.lineNumber, startColumn: s.column, endLineNumber: e.lineNumber, endColumn: e.column, message: d.message,
          severity: d.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning, source: "T3 테마" };
      }));
    }

    const ready = loadMonaco(o.vsBase).then((m) => {
      monaco = m;
      register(m);
      msg.remove();
      model = m.editor.createModel(text, "css");
      editor = m.editor.create(el, {
        model, theme: "vs-dark", automaticLayout: true, minimap: { enabled: false }, fontSize: 12, lineHeight: 19, tabSize: 2,
        wordWrap: "on", scrollBeyondLastLine: false, fixedOverflowWidgets: true, colorDecorators: true, renderLineHighlight: "line",
        padding: { top: 8 }, ariaLabel: "테마 파일 코드",
      });
      model.onDidChangeContent(() => { if (applying) return; clearTimeout(timer); timer = setTimeout(send, 200); });
      editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => { if (o.onSave) o.onSave(); else send(); });
      editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyZ, () => history("undo"));
      editor.addCommand(m.KeyMod.CtrlCmd | m.KeyMod.Shift | m.KeyCode.KeyZ, () => history("redo"));
      editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyY, () => history("redo"));
      paintDiags();
      return editor;
    }).catch((e) => { msg.textContent = e.message || "코드 에디터를 불러오지 못했습니다"; msg.classList.add("err"); });

    return {
      el, ready, setText, setDiagnostics,
      flush: send,
      hasPending: () => timer !== null,
      focus: () => ready.then(() => editor && editor.focus()),
      reveal: (offset) => ready.then(() => {
        if (!editor) return;
        const p = model.getPositionAt(offset || 0);
        editor.revealPositionInCenter(p); editor.setPosition(p); editor.focus();
      }),
    };
  };
})();
