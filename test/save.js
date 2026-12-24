"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../media/designer.js"), "utf8");
const shell = fs.readFileSync(require.resolve("../media/shell.js"), "utf8");

// Exercise the actual editor transport and tab close handler with controlled HTTP responses.
async function test() {
  const calls = [];
  const bridge = vm.runInNewContext(
    source.slice(source.indexOf("  function httpBridge"), source.indexOf("  function request(")) + "\nhttpBridge()",
    {
      CFG: { token: "test" }, CLIENT: "test", EventSource: class {}, emit() {}, structuredClone,
      fetch(url, options) {
        return new Promise(resolve => calls.push({
          url, body: JSON.parse(options.body),
          respond: ok => resolve({ ok, json: async () => ok ? { type: "built" } : { error: "write failed" } }),
        }));
      },
    }
  );
  const model = { name: "one" };
  const first = bridge.send({ type: "update", model });
  model.name = "two";
  bridge.send({ type: "update", model });
  model.name = "three";
  assert.equal(calls.length, 1);
  calls[0].respond(true);
  await first;
  assert.equal(calls[1].body.model.name, "two");

  const errors = [], closed = [];
  const tab = {
    name: "Demo", frame: { contentWindow: { __t3studio: { flush: () => bridge.drain() } } },
    tabEl: { remove() {} }, viewEl: { style: {}, remove() {} },
  };
  const S = { tabs: [tab], current: "home" };
  const { closeTab: close, trashFile } = vm.runInNewContext(
    shell.slice(shell.indexOf("  async function closeTab"), shell.indexOf("  function tabMenu")) + "\n({closeTab, trashFile})",
    { S, tabById: () => S.tabs[0], tabByFile: () => S.tabs[0], refreshHome() {}, toast: msg => errors.push(msg), fail: assert.fail,
      api: async (_, url) => closed.push(url) }
  );
  tab.n = 1;
  const closing = trashFile(tab);
  await close(1);
  assert.equal(S.tabs.length, 1);
  calls[1].respond(false);
  await closing;
  assert.match(errors[0], /Demo/);
  assert.equal(S.tabs.length, 1);
  assert.deepEqual(closed, []);
  const retry = trashFile(tab);
  assert.deepEqual(calls[2].body, calls[1].body);
  calls[2].respond(true);
  await retry;
  assert.deepEqual(closed, ["/api/close", "/api/trash"]);
  assert.equal(S.tabs.length, 0);

  // Closing the app window waits for every tab, and keeps the window when one can't save.
  const quits = [], prompts = [];
  let ok = false;
  const appTabs = [{ name: "One", frame: { contentWindow: { __t3studio: { flush: async () => {} } } } },
    { name: "Two", frame: { contentWindow: { __t3studio: { flush: async () => { if (!ok) throw new Error("disk full"); } } } } },
    { name: "Loading", frame: { contentWindow: {} } }];
  const appWindow = { __TAURI__: { window: { getCurrentWindow: () => ({ destroy: () => quits.push("quit") }) } } };
  vm.runInNewContext(shell.slice(shell.indexOf("  let closingApp"), shell.indexOf("  async function closeTab")),
    { S: { tabs: appTabs }, window: appWindow, h: (tag, attrs, ...kids) => ({ attrs, kids }), dialog: (title, build, o) => { prompts.push([build(() => o.onClose()), o]); return () => {}; } });
  await appWindow.__t3shellClose();
  assert.equal(quits.length, 0);
  assert.equal(prompts[0][0][0].kids[0], "저장하지 못한 변경 사항이 있습니다: Two");
  prompts[0][1].onClose();
  ok = true;
  const slow = appWindow.__t3shellClose();
  appWindow.__t3shellClose();
  assert.equal(prompts.length, 2);
  assert.equal(quits.length, 0);
  await slow;
  assert.equal(quits.length, 1);

  // Reconnecting, and other pages' edits that arrive while ours is unsaved.
  const streams = [], got = [], gets = [], posts = [];
  const page = { CFG: { token: "test" }, CLIENT: "me", structuredClone, dirty: false, emit: m => got.push(m),
    EventSource: class { constructor() { streams.push(this); } },
    fetch: (url, options) => new Promise(resolve => {
      const answer = (body, good = true) => resolve({ ok: good, json: async () => body });
      (options.method === "GET" ? gets : posts).push(answer);
    }) };
  const link = vm.runInNewContext(source.slice(source.indexOf("  function httpBridge"), source.indexOf("  function request(")) + "\nhttpBridge()", page);
  const settle = () => new Promise(setImmediate);
  const push = m => streams[0].onmessage({ data: JSON.stringify(m) });
  streams[0].onopen();
  assert.equal(gets.length, 0);
  streams[0].onopen();
  gets[0]({ type: "init", text: "missed" });
  await settle();
  assert.deepEqual(got.map(m => [m.type, m.text]), [["model", "missed"]]);
  // a push during the read makes that answer too old
  streams[0].onopen();
  push({ type: "text", from: "other", text: "newer" });
  gets[1]({ type: "init", text: "old" });
  await settle();
  gets[2]({ type: "init", text: "newer" });
  await settle();
  assert.deepEqual(got.slice(1).map(m => m.text), ["newer"]);
  // our edit is on its way, then fails: the other page's text waits until ours is saved
  got.length = 0;
  const mine = link.send({ type: "text", text: "mine" });
  push({ type: "text", from: "other", text: "theirs" });
  push({ type: "text", from: "me", text: "mine" });
  posts[0]({ error: "disk full" }, false);
  await mine; await settle();
  assert.deepEqual(got.map(m => [m.type, m.text, m.unsaved]), [["text", "mine", undefined], ["toast", "disk full", true]]);
  assert.equal(link.failed(), true);
  streams[0].onopen();
  await settle();
  assert.equal(gets.length, 3);
  const saved = link.drain();
  posts[1]({ type: "model", text: "mine" });
  await saved; await settle();
  assert.equal(link.failed(), false);
  gets[3]({ type: "init", text: "mine" });
  await settle();
  assert.equal(got.at(-1).text, "mine");
  // typing that starts during the read is kept too
  got.length = 0;
  streams[0].onopen();
  page.dirty = true;
  gets[4]({ type: "init", text: "old" });
  await settle();
  assert.deepEqual(got, []);

  // A drag writes the preview's styles once per change and redraws the overlays once per frame.
  const els = { vars: { textContent: "" }, user: { textContent: "" } }, frames = [], timers = [];
  const canvas = { S: { model: { raw: "" } }, DATA: {}, mode: () => "dark", palette: () => ({}), promptProofingCss: () => "", promptLayoutCss: () => "",
    fdoc: { documentElement: { classList: { toggle() {} } }, getElementById: id => els[id] }, css: "a{}", paintSyntaxSample() {}, drawOverlays: () => frames.push("drawn"),
    requestAnimationFrame: f => frames.push(f), clearTimeout() {}, setTimeout: f => timers.push(f), bakeGrain() {}, grainKey: null, grainTimer: 0 };
  canvas.grainStyle = { ownerDocument: canvas.fdoc };
  canvas.M = { varsCss: () => ":root{}", designerCss: () => canvas.css };
  const draw = vm.runInNewContext(source.slice(source.indexOf("  function renderFrameCss"), source.indexOf("  /**\n   * T3 Code's film grain".replace("\n", source.includes("\r\n") ? "\r\n" : "\n"))) + "\nrenderFrameCss", canvas);
  for (const css of ["a{}", "b{}", "c{}"]) { canvas.css = css; draw(); assert.ok(els.user.textContent.startsWith(css)); }
  assert.equal(frames.length, 1);
  assert.equal(timers.length, 1);
  frames[0]();
  canvas.css = ":root{--surface-grain:none}"; draw();
  assert.equal(timers.length, 2);
  assert.equal(frames.length, 3);

  const messages = [];
  const panels = vm.runInNewContext(
    source.slice(source.indexOf("  const panelSaves"), source.indexOf("  const matchOf =")) +
      "\n({ savePanels, panelSaves })",
    { DOCK_TABS: [["code"], ["layers"], ["design"]], CLIENT: "test", reqSeq: 0,
      S: { place: { code: "window", layers: "left", design: "window" } },
      chan: { post: m => messages.push(m) }, setTimeout, clearTimeout }
  );
  const saving = panels.savePanels();
  const reply = panels.panelSaves.get(messages[0].id);
  reply({ tab: "code" });
  reply({ tab: "code" });
  assert.equal(panels.panelSaves.size, 1);
  reply({ tab: "design", error: "disk full" });
  await assert.rejects(saving, /disk full/);
  assert.equal(panels.panelSaves.size, 0);
  const again = panels.savePanels();
  const confirm = panels.panelSaves.get(messages[1].id);
  confirm({ tab: "design" });
  confirm({ tab: "code" });
  await again;
  assert.equal(panels.panelSaves.size, 0);

  const window = {}, events = [];
  let rejectSave;
  const context = {
    window, PANEL: "code", chan: { post: m => events.push(m.type) },
    closeSelf: () => events.push("closed"), toast: msg => events.push(msg),
    saveLocal: () => new Promise((_, reject) => { rejectSave = reject; }),
  };
  const start = source.indexOf("    let closingPanel = false;");
  vm.runInNewContext(source.slice(start, source.indexOf("\n  }", start)), context);
  const pending = window.__t3panelClose();
  await window.__t3panelClose();
  assert.deepEqual(events, []);
  rejectSave(new Error("disk full"));
  await pending;
  assert.deepEqual(events, ["disk full"]);
  context.saveLocal = async () => {};
  await window.__t3panelClose();
  assert.deepEqual(events, ["disk full", "gone", "closed"]);
}

const timeout = setTimeout(() => assert.fail("save did not settle"), 5000);
test().then(() => console.log("save tests passed")).finally(() => clearTimeout(timeout));
