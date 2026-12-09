// T3 Theme Studio — live T3 Code theme editing for Windsurf / VS Code / Antigravity.
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");
const T = require("./lib/theme");
const D = require("./lib/data");
const preview = require("./lib/preview");
const H = require("./lib/host");
const page = require("./lib/page");

const EXT = ".t3theme.css";
let diagnostics, statusItem, output, previewPanel;
const timers = new Map();
const lastGood = new Map();    // doc uri -> built theme

// ---------- paths / settings ----------
function cfg() { return vscode.workspace.getConfiguration("t3ThemeStudio"); }
function t3Home() { return process.env.T3CODE_HOME || path.join(os.homedir(), ".t3"); }
function themesDir() { return cfg().get("themesDir") || path.join(t3Home(), "userdata", "themes"); }
function cliPath() {
  const p = cfg().get("cliPath") || path.join(t3Home(), "bin", process.platform === "win32" ? "t3.cmd" : "t3");
  return fs.existsSync(p) ? p : null;
}
function isThemeDoc(doc) { return doc && doc.uri.scheme === "file" && doc.fileName.toLowerCase().endsWith(EXT); }
function log(msg) { output.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`); }

// ---------- sync ----------
const publishers = new Map(); // doc uri -> Publisher (tracks @id renames per document)
const designers = new Map();  // doc uri -> Set<{ panel, state }>
let warnedCount = false;

function toRange(doc, d) {
  const start = d.start || 0;
  return new vscode.Range(doc.positionAt(start), doc.positionAt(Math.max(d.end || 0, start + 1)));
}
function publisherFor(doc) {
  const key = doc.uri.toString();
  let p = publishers.get(key);
  if (!p || p.themesDir !== themesDir()) { p = new H.Publisher({ themesDir: themesDir() }); publishers.set(key, p); }
  return p;
}
function builtMsg(r) {
  return { type: "built", diagnostics: r.diagnostics.map(({ severity, message }) => ({ severity, message })), stats: r.built.stats, published: r.published, message: r.message };
}
function postDesigners(doc, msg) {
  for (const d of designers.get(doc.uri.toString()) || []) d.panel.webview.postMessage(msg);
}

/** Parse + inline assets + publish into the T3 themes folder. */
function sync(doc, reason) {
  if (!isThemeDoc(doc)) return null;
  const text = doc.getText();
  const baseDir = path.dirname(doc.fileName);
  const live = cfg().get("liveSync", true) || reason === "save" || reason === "force";
  let r;
  try {
    r = live ? publisherFor(doc).publish(text, baseDir) : { ...H.analyze(text, baseDir), published: false, message: "저장 시 반영 (liveSync 꺼짐)" };
  } catch (e) {
    setStatus("$(error) T3: 쓰기 실패", String(e));
    log("sync failed: " + e);
    return null;
  }
  const id = r.parsed.meta.id;
  diagnostics.set(doc.uri, r.diagnostics.map((d) => {
    const x = new vscode.Diagnostic(toRange(doc, d), d.message, d.severity === "error" ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
    x.source = "T3 Theme";
    return x;
  }));
  postDesigners(doc, builtMsg(r));
  if (!r.ok) {
    setStatus(`$(error) T3 ${id || "?"}: 오류 — 반영 안 됨`, r.message + "\n문제 패널을 확인하세요", "workbench.actions.view.problems");
    return r;
  }
  lastGood.set(doc.uri.toString(), r.built.theme);
  postPreview(r.built.theme);
  if (!live) { setStatus(`$(circle-outline) T3 ${id}: 저장 시 반영`, "liveSync 꺼짐"); return r; }
  const st = r.built.stats;
  setStatus(`$(sync) T3 ${id} 동기화됨`, `${path.join(themesDir(), id + ".json")}\nCSS ${st.cssChars.toLocaleString()} / ${st.limit.toLocaleString()}자 (에셋 ${st.assetChars.toLocaleString()}자)\n클릭: T3 Code에 적용`, "t3ThemeStudio.apply");
  if (r.published) {
    log(`wrote ${id}.json (${reason}, css ${st.cssChars} chars, ${st.assets.length} assets)`);
    if (r.count > D.LIMITS.maxThemes - 2 && !warnedCount) {
      warnedCount = true;
      vscode.window.showWarningMessage(`T3 Code 테마 폴더에 테마가 ${r.count}개예요. 최대 ${D.LIMITS.maxThemes}개까지만 로드돼요 — 안 쓰는 테마를 지우세요.`, "폴더 열기").then((a) => a && vscode.commands.executeCommand("t3ThemeStudio.openThemesFolder"));
    }
  }
  return r;
}

function schedule(doc, reason) {
  const key = doc.uri.toString();
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => sync(doc, reason), cfg().get("debounceMs", 200)));
}

function setStatus(text, tooltip, command) {
  statusItem.text = text;
  statusItem.tooltip = tooltip;
  statusItem.command = command;
  statusItem.show();
}

// ---------- designer (custom editor) ----------
function bgUri(webview, id) {
  const f = H.bgFile(themesDir(), id);
  return f ? `${webview.asWebviewUri(vscode.Uri.file(f))}?v=${fs.statSync(f).mtimeMs | 0}` : null;
}

const designerProvider = {
  async resolveCustomTextEditor(doc, panel) {
    const key = doc.uri.toString();
    const baseDir = path.dirname(doc.fileName);
    const webview = panel.webview;
    webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.file(baseDir), vscode.Uri.file(themesDir())] };
    // T3 Code's own stylesheet for the preview, fonts inlined (the preview iframe can't load webview resources)
    let t3CssText = null;
    try {
      const A = require("./lib/t3assets");
      const t3 = A.ensureT3Css();
      if (t3) t3CssText = A.inlinedT3Css(t3);
    } catch {}
    const nonce = require("crypto").randomBytes(16).toString("base64");
    const src = webview.cspSource;
    const csp = `default-src 'none'; img-src ${src} data: blob:; font-src ${src} data: blob:; style-src ${src} 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-src ${src} data: blob: about:;`;
    webview.html = page.designerHtml({ mode: "vscode", csp, nonce, cfg: {} });

    const state = { expect: null, undo: [], redo: [] }; // designer history (webview focus swallows VS Code's undo)
    const entry = { panel, state };
    if (!designers.has(key)) designers.set(key, new Set());
    designers.get(key).add(entry);
    const assetBase = webview.asWebviewUri(vscode.Uri.file(baseDir)).toString().replace(/\/?$/, "/");
    const current = () => sync(doc, "designer") || H.analyze(doc.getText(), baseDir);
    const assetsMsg = (r, extra) => ({ type: "assets", assets: H.listAssets(baseDir, r.built.stats), built: builtMsg(r), ...extra });

    async function replaceText(text) {
      if (text === doc.getText()) return;
      state.expect = text;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
      await vscode.workspace.applyEdit(edit);
    }

    const sub1 = webview.onDidReceiveMessage(async (m) => {
      const reply = (msg) => webview.postMessage({ ...msg, reqId: m.reqId });
      try {
        switch (m.type) {
          case "ready": {
            const r = current();
            reply({ type: "init", model: r.model, built: builtMsg(r), assets: H.listAssets(baseDir, r.built.stats), bgUrl: bgUri(webview, r.parsed.meta.id), assetBase, fileName: doc.fileName, t3CssText, t3Prefs: H.t3Prefs() });
            break;
          }
          case "update": {
            const before = doc.getText();
            const next = T.serialize(H.cleanModel(m.model));
            if (next !== before) { state.undo.push(before); if (state.undo.length > 200) state.undo.shift(); state.redo.length = 0; }
            await replaceText(next);
            clearTimeout(timers.get(key));
            sync(doc, "designer");
            break;
          }
          case "addAsset": {
            const added = H.addAsset(baseDir, m.name, Buffer.from(String(m.data || ""), "base64"));
            reply(assetsMsg(current(), { added }));
            break;
          }
          case "deleteAsset":
            H.deleteAsset(baseDir, m.name);
            reply(assetsMsg(current()));
            break;
          case "setBackground": {
            const id = T.parse(doc.getText()).meta.id;
            H.setBackground(themesDir(), id, m.name, Buffer.from(String(m.data || ""), "base64"));
            reply({ type: "bg", bgUrl: bgUri(webview, id) });
            break;
          }
          case "removeBackground":
            H.removeBackground(themesDir(), T.parse(doc.getText()).meta.id);
            reply({ type: "bg", bgUrl: null });
            break;
          case "apply": {
            const r = sync(doc, "force");
            if (!r || !r.ok) { reply({ type: "toast", kind: "err", text: "오류를 먼저 고쳐야 적용할 수 있어요" }); break; }
            await runCli(["theme", "set", r.parsed.meta.id]);
            webview.postMessage({ type: "active", active: r.parsed.meta.id });
            reply({ type: "toast", text: `T3 Code 테마를 '${r.parsed.meta.name || r.parsed.meta.id}'(으)로 바꿨어요` });
            break;
          }
          case "active":
            reply({ type: "active", active: await H.activeTheme(cliPath() || undefined), t3Prefs: H.t3Prefs() });
            break;
          case "undo":
          case "redo": {
            const from = m.type === "undo" ? state.undo : state.redo, to = m.type === "undo" ? state.redo : state.undo;
            if (!from.length) { reply({ type: "toast", text: m.type === "undo" ? "더 되돌릴 게 없어요" : "다시 실행할 게 없어요" }); break; }
            to.push(doc.getText());
            await replaceText(from.pop());
            const r = sync(doc, "designer") || H.analyze(doc.getText(), baseDir);
            webview.postMessage({ type: "model", model: r.model, assets: H.listAssets(baseDir, r.built.stats), built: builtMsg(r) });
            break;
          }
          case "openText":
            await vscode.commands.executeCommand("vscode.openWith", doc.uri, "default", vscode.ViewColumn.Beside);
            break;
        }
      } catch (e) {
        reply({ type: "toast", kind: "err", text: e.message || String(e) });
      }
    });

    // text changed by something other than this designer (text editor, undo, AI edit, disk) → push the new model
    let extTimer;
    const sub2 = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== key || !e.contentChanges.length) return;
      if (state.expect !== null && e.document.getText() === state.expect) { state.expect = null; return; }
      state.undo.length = 0; state.redo.length = 0; // edited elsewhere: VS Code's own undo takes over
      clearTimeout(extTimer);
      extTimer = setTimeout(() => {
        const r = H.analyze(doc.getText(), baseDir);
        webview.postMessage({ type: "model", model: r.model, assets: H.listAssets(baseDir, r.built.stats), built: builtMsg(r) });
      }, 150);
    });

    // assets folder changes → re-inline and refresh the list
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(baseDir), "assets/*"));
    let assetTimer;
    const onAssets = () => { clearTimeout(assetTimer); assetTimer = setTimeout(() => { const r = current(); webview.postMessage(assetsMsg(r)); }, 200); };
    const sub3 = watcher.onDidCreate(onAssets), sub4 = watcher.onDidChange(onAssets), sub5 = watcher.onDidDelete(onAssets);

    panel.onDidDispose(() => {
      [sub1, sub2, sub3, sub4, sub5, watcher].forEach((d) => d.dispose());
      clearTimeout(extTimer); clearTimeout(assetTimer);
      designers.get(key)?.delete(entry);
    });
  },
};

async function openDesigner(uri) {
  const target = uri instanceof vscode.Uri ? uri : activeThemeDoc()?.uri;
  if (!target) return vscode.window.showWarningMessage("열려 있는 .t3theme.css 파일이 없어요.");
  await vscode.commands.executeCommand("vscode.openWith", target, "t3ThemeStudio.designer");
}
// ---------- T3 CLI ----------
async function runCli(args) {
  try {
    const out = await H.runCli(args, cliPath());
    log(`t3 ${args.join(" ")} -> ${out}`);
    return out;
  } catch (e) {
    log(`t3 ${args.join(" ")} failed: ${e.message}`);
    if (/찾지 못했어요/.test(e.message)) e.message += " (설정 t3ThemeStudio.cliPath로 지정 가능)";
    throw e;
  }
}

function activeThemeDoc() {
  const ed = vscode.window.activeTextEditor;
  if (ed && isThemeDoc(ed.document)) return ed.document;
  return vscode.workspace.textDocuments.find(isThemeDoc);
}

// ---------- commands ----------
async function cmdNew() {
  const name = await vscode.window.showInputBox({ prompt: "테마 이름", value: "My Theme" });
  if (!name) return;
  const suggested = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "my-theme";
  const id = await vscode.window.showInputBox({
    prompt: "테마 id (파일명, 소문자/숫자/하이픈)", value: suggested,
    validateInput: (v) => !T.ID_RE.test(v) ? "소문자/숫자/하이픈만" : D.RESERVED_IDS.has(v) ? "내장 테마 이름이에요" : null,
  });
  if (!id) return;
  const base = await vscode.window.showQuickPick([
    { label: "다크 기반", appearance: "dark", full: true, detail: "61개 색 역할 전부 + 라이트 변형 (세밀하게 마개조)" },
    { label: "라이트 기반", appearance: "light", full: true, detail: "61개 색 역할 전부 + 다크 변형" },
    { label: "다크 · 핵심 색만", appearance: "dark", full: false, detail: "canvas/accent 등 8개만 — 나머지는 앱이 자동 파생" },
    { label: "라이트 · 핵심 색만", appearance: "light", full: false, detail: "8개만" },
  ], { placeHolder: "시작 팔레트 (T3 Code 기본 테마 값)" });
  if (!base) return;
  const dir = await pickFolder();
  if (!dir) return;
  const file = path.join(dir, id + EXT);
  if (fs.existsSync(file) && (await vscode.window.showWarningMessage(`${file} 이 이미 있어요. 덮어쓸까요?`, { modal: true }, "덮어쓰기")) !== "덮어쓰기") return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, T.template({ id, name, appearance: base.appearance, full: base.full }), "utf8");
  writeGuide(dir);
  await openAndPreview(file);
  offerApply(id);
}

async function pickFolder() {
  const ws = vscode.workspace.workspaceFolders || [];
  const home = path.join(os.homedir(), "T3Themes");
  const items = [...ws.map((f) => ({ label: f.name, description: f.uri.fsPath, dir: f.uri.fsPath })),
    { label: "~/T3Themes", description: home, dir: home },
    { label: "다른 폴더 선택…", dir: null }];
  const pick = items.length === 2 ? items[0] : await vscode.window.showQuickPick(items, { placeHolder: "테마 소스(.t3theme.css)를 저장할 폴더" });
  if (!pick) return null;
  if (pick.dir) return pick.dir;
  const r = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false });
  return r && r[0] ? r[0].fsPath : null;
}

async function openAndPreview(file) {
  const doc = await vscode.workspace.openTextDocument(file);
  sync(doc, "open");
  if (cfg().get("openIn", "designer") === "designer") return openDesigner(doc.uri);
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  if (cfg().get("openPreview", true)) openPreview();
}

async function offerApply(id) {
  const a = await vscode.window.showInformationMessage(`"${id}" 가 T3 Code 테마 폴더에 생성됐어요. 지금 T3 Code에 적용할까요?`, "적용", "나중에");
  if (a === "적용") await applyId(id);
}

async function cmdApply() {
  const doc = activeThemeDoc();
  if (!doc) return vscode.window.showWarningMessage("열려 있는 .t3theme.css 파일이 없어요.");
  const r = sync(doc, "force");
  if (!r || !r.ok) return vscode.window.showErrorMessage("테마에 오류가 있어 적용할 수 없어요. 문제 패널을 확인하세요.");
  await applyId(r.parsed.meta.id);
}

async function applyId(id) {
  try {
    await runCli(["theme", "set", id]);
    vscode.window.showInformationMessage(`T3 Code 테마를 "${id}"로 바꿨어요. 이제 타이핑하는 대로 앱에 실시간 반영돼요.`);
  } catch (e) {
    vscode.window.showErrorMessage("적용 실패: " + e.message);
  }
}

async function cmdReset() {
  const pick = await vscode.window.showQuickPick([
    { label: "기본값으로 (테마 해제)", description: "t3 theme clear", clear: true },
    { label: "t3-chat" }, { label: "grove" }, { label: "ocean" }, { label: "ember" }, { label: "iris" },
  ], { placeHolder: "T3 Code를 어떤 테마로 되돌릴까요?" });
  if (!pick) return;
  try {
    await runCli(pick.clear ? ["theme", "clear"] : ["theme", "set", pick.label]);
    vscode.window.showInformationMessage(pick.clear
      ? "환경 테마를 해제했어요. 앱이 계속 이전 테마면 T3 Code 설정 > 외관에서 기본 테마를 고르세요."
      : `T3 Code 테마를 "${pick.label}"로 바꿨어요.`);
  } catch (e) { vscode.window.showErrorMessage("실패: " + e.message); }
}

async function cmdImport() {
  const dir = themesDir();
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  const items = [...files.map((f) => ({ label: f.slice(0, -5), description: "T3 Code에 게시된 테마", file: path.join(dir, f) })),
    { label: "JSON 파일 선택…", description: "T3 Code 설정 > 외관에서 내보낸 테마 등", file: null }];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: "가져올 테마" });
  if (!pick) return;
  let file = pick.file;
  if (!file) {
    const r = await vscode.window.showOpenDialog({ filters: { "Theme JSON": ["json"] } });
    if (!r || !r[0]) return;
    file = r[0].fsPath;
  }
  let src;
  try { src = T.fromJson(fs.readFileSync(file, "utf8"), path.basename(file, ".json")); }
  catch (e) { return vscode.window.showErrorMessage("테마 JSON을 읽지 못했어요: " + e.message); }
  const id = T.parse(src).meta.id;
  const out = await pickFolder();
  if (!out) return;
  const target = path.join(out, id + EXT);
  if (fs.existsSync(target) && (await vscode.window.showWarningMessage(`${target} 이 이미 있어요. 덮어쓸까요?`, { modal: true }, "덮어쓰기")) !== "덮어쓰기") return;
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(target, src, "utf8");
  writeGuide(out);
  await openAndPreview(target);
}

async function cmdBackground() {
  const doc = activeThemeDoc();
  if (!doc) return vscode.window.showWarningMessage("열려 있는 .t3theme.css 파일이 없어요.");
  const id = T.parse(doc.getText()).meta.id;
  if (!id || !T.ID_RE.test(id)) return vscode.window.showErrorMessage("먼저 올바른 @id를 지정하세요.");
  const choice = await vscode.window.showQuickPick([{ label: "이미지 선택…" }, { label: "배경 이미지 제거" }]);
  if (!choice) return;
  const dir = themesDir();
  const existing = ["jpg", "jpeg", "png", "webp"].map((e) => path.join(dir, `${id}.${e}`)).filter((f) => fs.existsSync(f));
  if (choice.label === "배경 이미지 제거") {
    existing.forEach((f) => fs.unlinkSync(f));
    return vscode.window.showInformationMessage("배경 이미지를 제거했어요.");
  }
  const r = await vscode.window.showOpenDialog({ filters: { Images: ["jpg", "jpeg", "png", "webp"] } });
  if (!r || !r[0]) return;
  const src = r[0].fsPath;
  if (fs.statSync(src).size > D.LIMITS.imageBytes) return vscode.window.showErrorMessage("이미지는 16MB 이하여야 해요.");
  existing.forEach((f) => fs.unlinkSync(f));
  const ext = path.extname(src).toLowerCase().replace(".jpeg", ".jpg");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src, path.join(dir, id + ext));
  const text = doc.getText();
  if (!text.includes("var(--theme-background-image)") || /\/\*\s*\[data-workspace-area="conversation"\][\s\S]*?theme-background-image[\s\S]*?\*\//.test(text)) {
    const ed = await vscode.window.showTextDocument(doc);
    await ed.edit((e) => e.insert(doc.positionAt(text.length),
      `\n\n/* 배경 이미지 */\n[data-workspace-area="conversation"] {\n  background: var(--theme-background-image) center / cover no-repeat !important;\n}\n`));
  }
  vscode.window.showInformationMessage(`배경 이미지를 ${id}${ext}로 복사했어요. CSS에서 var(--theme-background-image)로 써요.`);
}

function writeGuide(dir) {
  const file = path.join(dir, "T3-THEME-GUIDE.md");
  if (fs.existsSync(file)) return;
  const roles = D.GROUPS.map((g) => `### ${g.title}\n` + g.roles.map(([r, l]) => `- \`--${r}\` — ${l}`).join("\n")).join("\n\n");
  const sels = D.SELECTORS.map(([s, l]) => `- \`${s}\` — ${l}`).join("\n");
  const vars = Object.entries(D.APP_VARS).map(([v, r]) => `\`var(--${v})\`→${r}`).join(", ");
  fs.writeFileSync(file, `# T3 Code 테마 가이드 (T3 Theme Studio)

AI 어시스턴트(Windsurf Cascade 등)에게 이 파일을 참고시키면 테마 작업이 쉬워요.

## 파일 형식 (\`<id>.t3theme.css\`)
- 헤더 주석: \`@id\` (소문자/숫자/하이픈, 내장 이름 불가), \`@name\`, \`@appearance\` (light|dark = 주 모드)
- \`.t3-colors-dark { --role: <색>; }\` / \`.t3-colors-light { ... }\` — 색 역할. 리터럴 색만 (#hex, rgb(), oklch()…), var() 불가.
  - \`canvas\` + \`accent\`만 줘도 앱이 전체 팔레트를 파생해요. 나머지는 개별 덮어쓰기.
- 그 외 모든 CSS → 테마의 \`css\` (앱 스타일 뒤에 적용, 최대 100,000자). 한쪽 모드만: \`.dark\` / \`:root:not(.dark)\`.
- 금지: \`@import\`, \`image-set()\`, \`src()\`, data:/#id가 아닌 \`url()\` → 무시/거부됨.
- 안 먹히면 \`!important\`. 터미널 글자·파일 트리·diff 내부는 CSS로 못 바꿔요 → 색 역할 사용.
- 이미지·폰트 에셋: 이 폴더의 \`assets/\`에 넣고 \`url("./assets/파일명")\` → 반영할 때 data: URI로 자동 내장 (CSS 전체 100,000자 이내).
- 배경 이미지(큰 사진): 명령 "T3 Theme: 배경 이미지 설정" 또는 디자이너 에셋 탭 → \`var(--theme-background-image)\`.
- \`@designer-start\` ~ \`@designer-end\` 사이는 GUI 디자이너가 관리 (단순 \`셀렉터 { 속성: 값 }\` 규칙만). 그 아래 CSS는 그대로 보존돼요.
- 편집 즉시 \`${themesDir()}\\<id>.json\` 로 저장되고 T3 Code가 실시간 반영해요 (적용: "T3 Theme: T3 Code에 적용").

## 색 역할 (61)
${roles}

## 안정 셀렉터 (이외 클래스명은 릴리스마다 바뀜)
${sels}

## 앱 CSS 변수
${vars}, \`var(--theme-background-image)\`
`, "utf8");
}

// ---------- preview ----------
function openPreview() {
  if (previewPanel) { previewPanel.reveal(vscode.ViewColumn.Two, true); return; }
  previewPanel = vscode.window.createWebviewPanel("t3ThemePreview", "T3 테마 미리보기", { viewColumn: vscode.ViewColumn.Two, preserveFocus: true }, { enableScripts: true, retainContextWhenHidden: true });
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  previewPanel.webview.html = preview.html(nonce, previewPanel.webview.cspSource);
  previewPanel.webview.onDidReceiveMessage((m) => {
    if (m.type === "ready") { const d = activeThemeDoc(); if (d) { const t = lastGood.get(d.uri.toString()); if (t) postPreview(t); else sync(d, "open"); } }
  });
  previewPanel.onDidDispose(() => (previewPanel = undefined));
}
function postPreview(theme) { if (previewPanel) previewPanel.webview.postMessage({ type: "theme", theme }); }

// ---------- completions / hovers ----------
function inColorBlock(doc, pos) {
  const before = doc.getText(new vscode.Range(new vscode.Position(0, 0), pos));
  const open = before.lastIndexOf("{"), close = before.lastIndexOf("}");
  if (open < 0 || close > open) return null;
  const m = /\.t3-colors-(light|dark)\s*$/.exec(before.slice(0, open));
  return m ? m[1] : null;
}

const completionProvider = {
  provideCompletionItems(doc, pos) {
    if (!isThemeDoc(doc)) return;
    const items = [];
    const mode = inColorBlock(doc, pos);
    const line = doc.lineAt(pos.line).text.slice(0, pos.character);
    if (mode) {
      for (const r of D.ROLES) {
        const it = new vscode.CompletionItem(`--${r}`, vscode.CompletionItemKind.Color);
        it.detail = D.ROLE_LABEL[r];
        it.documentation = `기본값(${mode}): ${D.STOCK[mode][r]}`;
        it.insertText = new vscode.SnippetString(`--${r}: \${1:${D.STOCK[mode][r]}};`);
        it.filterText = `--${r} ${r}`;
        it.range = doc.getWordRangeAtPosition(pos, /-{0,2}[A-Za-z0-9]*/);
        items.push(it);
      }
      return items;
    }
    if (/var\(\s*-{0,2}[\w-]*$/.test(line)) {
      for (const [v, role] of Object.entries(D.APP_VARS)) {
        const it = new vscode.CompletionItem(`--${v}`, vscode.CompletionItemKind.Variable);
        it.detail = `역할 ${role} — ${D.ROLE_LABEL[role]}`;
        it.insertText = `--${v}`;
        it.range = doc.getWordRangeAtPosition(pos, /-{0,2}[\w-]*/);
        items.push(it);
      }
      const bg = new vscode.CompletionItem("--theme-background-image", vscode.CompletionItemKind.Variable);
      bg.detail = "배경 이미지 (명령으로 설정)";
      items.push(bg);
      return items;
    }
    for (const [s, label] of D.SELECTORS) {
      const it = new vscode.CompletionItem({ label: s, description: label }, vscode.CompletionItemKind.Reference);
      it.insertText = new vscode.SnippetString(`${s.replace(/\$/g, "\\$")} {\n\t$0\n}`);
      it.detail = "T3 안정 셀렉터 — " + label;
      it.sortText = "0" + s;
      items.push(it);
    }
    for (const mode of ["dark", "light"]) {
      const it = new vscode.CompletionItem(`.t3-colors-${mode}`, vscode.CompletionItemKind.Module);
      it.insertText = new vscode.SnippetString(`.t3-colors-${mode} {\n\t--canvas: \${1:${D.STOCK[mode].canvas}};\n\t--accent: \${2:${D.STOCK[mode].accent}};\n}`);
      it.detail = `${mode} 모드 색 블록`;
      items.push(it);
    }
    return items;
  },
};

const hoverProvider = {
  provideHover(doc, pos) {
    if (!isThemeDoc(doc)) return;
    const range = doc.getWordRangeAtPosition(pos, /--[A-Za-z][\w-]*/);
    if (!range) return;
    const name = doc.getText(range).slice(2);
    if (D.ROLE_LABEL[name] && D.ROLES.includes(name)) {
      return new vscode.Hover(`**색 역할 \`${name}\`** — ${D.ROLE_LABEL[name]}\n\n기본값: dark \`${D.STOCK.dark[name]}\` · light \`${D.STOCK.light[name]}\``, range);
    }
    if (D.APP_VARS[name]) return new vscode.Hover(`**앱 변수 \`--${name}\`** = 역할 \`${D.APP_VARS[name]}\` (${D.ROLE_LABEL[D.APP_VARS[name]]})`, range);
  },
};

// ---------- activate ----------
function activate(context) {
  output = vscode.window.createOutputChannel("T3 Theme Studio");
  diagnostics = vscode.languages.createDiagnosticCollection("t3theme");
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  const sel = { scheme: "file", pattern: "**/*" + EXT };
  context.subscriptions.push(
    output, diagnostics, statusItem,
    vscode.commands.registerCommand("t3ThemeStudio.newTheme", cmdNew),
    vscode.commands.registerCommand("t3ThemeStudio.apply", cmdApply),
    vscode.commands.registerCommand("t3ThemeStudio.reset", cmdReset),
    vscode.commands.registerCommand("t3ThemeStudio.import", cmdImport),
    vscode.commands.registerCommand("t3ThemeStudio.background", cmdBackground),
    vscode.commands.registerCommand("t3ThemeStudio.preview", () => { openPreview(); const d = activeThemeDoc(); if (d) sync(d, "open"); }),
    vscode.commands.registerCommand("t3ThemeStudio.openDesigner", openDesigner),
    vscode.commands.registerCommand("t3ThemeStudio.openText", async (uri) => {
      const target = uri instanceof vscode.Uri ? uri : activeThemeDoc()?.uri;
      if (target) await vscode.commands.executeCommand("vscode.openWith", target, "default");
    }),
    vscode.window.registerCustomEditorProvider("t3ThemeStudio.designer", designerProvider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand("t3ThemeStudio.openThemesFolder", () => vscode.env.openExternal(vscode.Uri.file(themesDir()))),
    vscode.languages.registerCompletionItemProvider(sel, completionProvider, "-", "[", ".", "("),
    vscode.languages.registerHoverProvider(sel, hoverProvider),
    vscode.workspace.onDidChangeTextDocument((e) => isThemeDoc(e.document) && e.contentChanges.length && schedule(e.document, "edit")),
    vscode.workspace.onDidSaveTextDocument((d) => isThemeDoc(d) && sync(d, "save")),
    vscode.workspace.onDidOpenTextDocument((d) => isThemeDoc(d) && sync(d, "open")),
    vscode.workspace.onDidCloseTextDocument((d) => diagnostics.delete(d.uri)),
    vscode.window.onDidChangeActiveTextEditor((ed) => {
      if (ed && isThemeDoc(ed.document)) sync(ed.document, "focus");
      else if (!vscode.workspace.textDocuments.some(isThemeDoc)) statusItem.hide();
    }),
  );
  vscode.workspace.textDocuments.filter(isThemeDoc).forEach((d) => sync(d, "open"));
  log("activated; themes dir = " + themesDir());
}

function deactivate() {}
module.exports = { activate, deactivate };
