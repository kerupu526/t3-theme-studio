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
  const close = vm.runInNewContext(
    shell.slice(shell.indexOf("  async function closeTab"), shell.indexOf("  function tabMenu")) + "\ncloseTab",
    { S, tabById: () => S.tabs[0], toast: msg => errors.push(msg), fail: assert.fail,
      api: async (_, url) => closed.push(url) }
  );
  const closing = close(1);
  await close(1);
  assert.equal(S.tabs.length, 1);
  calls[1].respond(false);
  await closing;
  assert.match(errors[0], /Demo/);
  assert.equal(S.tabs.length, 1);
  assert.deepEqual(closed, []);
  const retry = close(1);
  assert.deepEqual(calls[2].body, calls[1].body);
  calls[2].respond(true);
  await retry;
  assert.deepEqual(closed, ["/api/close"]);
  assert.equal(S.tabs.length, 0);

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
}

const timeout = setTimeout(() => assert.fail("save did not settle"), 5000);
test().then(() => console.log("save tests passed")).finally(() => clearTimeout(timeout));
