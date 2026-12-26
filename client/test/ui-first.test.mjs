// The rules of the first start (client/src/ui/first.ts): when it shows, and which step is the one of now.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

const vite = await createServer({ root: new URL("..", import.meta.url).pathname, server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", cacheDir: "node_modules/.vite-ui-first" });
const { copied, due, halted, step } = await vite.ssrLoadModule("/src/ui/first.ts");
await vite.close();

const READY = "2026-11-16T08:00:00Z";
const box = (more = {}) => ({ id: 1, address: "you@example.com", provider: "gmail", state: null, mirror_ready_at: null, sync: null, last_sync: null, ...more });
const status = (accounts, more = {}) => ({ accounts, model: true, messages: { total: 100, fetched: 40, understood: 0, gone: 0 }, ...more });
const model = (price_in, budget_left) => ({ model: { provider: "anthropic", model: "m", price_in, budget_left } });
const KEPT = ["", "begun", "read", "done"];

test("without a mailbox, each browser shows the first step", () => {
  for (const kept of KEPT) {
    assert.equal(due(status([]), kept), true);
    assert.equal(step(status([]), { model: null }, kept), "connect");
  }
});

test("a mailbox that Iris removes is not there: no page calls it a copy", () => {
  const going = box({ state: "removing" });
  for (const kept of KEPT) {
    assert.equal(due(status([going]), kept), true);
    assert.equal(step(status([going]), { model: null }, kept), "connect");
  }
  assert.equal(copied(status([going])), 0);
  // Beside another mailbox, it changes nothing for that one.
  for (const at of [null, READY]) {
    const other = box({ id: 2, mirror_ready_at: at });
    for (const ask of [(s) => due(s, "read"), (s) => due({ ...s, model: false }, ""), (s) => step(s, { model: null }, "begun"), copied, halted]) assert.deepEqual(ask(status([going, other])), ask(status([other])));
  }
});

test("a mailbox that Iris has already never brings the first start to a new browser", () => {
  for (const model of [true, false]) assert.equal(due(status([box({ mirror_ready_at: READY })], { model }), ""), false);
  // The copy runs, and the AI has its setting: the brief grows and says so.
  assert.equal(due(status([box()]), ""), false);
  assert.equal(due(status([box()], { model: false }), ""), true);
});

test("a start that this browser began goes on to its end, also when the copy is complete", () => {
  for (const at of [null, READY]) {
    assert.equal(due(status([box({ mirror_ready_at: at })]), "begun"), true);
    assert.equal(due(status([box({ mirror_ready_at: at })], { model: false }), "read"), true);
    assert.equal(due(status([box({ mirror_ready_at: at })], { model: false }), "done"), false);
  }
});

test("before the first answer of the engine, only a browser that knows its place shows something", () => {
  assert.deepEqual(KEPT.map((kept) => due(undefined, kept)), [undefined, true, true, false]);
});

test("the step follows the engine: the copy, the AI, the money, then the brief", () => {
  const s = status([box()]);
  assert.equal(step(s, undefined, "begun"), "copy");
  assert.equal(step(s, undefined, "read"), undefined);
  assert.equal(step(s, { model: null }, "read"), "model");
  assert.equal(step(s, model("1", null), "read"), "cost");
  // With 0 USD, or with nothing left, the AI reads no mail.
  for (const left of ["0", "-0.01"]) assert.equal(step(s, model("1", left), "read"), "cost");
  assert.equal(step(s, model("1", "5"), "read"), "ready");
  // Your own server costs nothing.
  assert.equal(step(s, model(null, null), "read"), "ready");
});

test("the copy is complete only when each mailbox is complete", () => {
  assert.equal(copied(status([])), 0);
  assert.equal(copied(status([box()])), 0.4);
  assert.equal(copied(status([box()], { messages: { total: 0, fetched: 0 } })), 0);
  // New mail came in while the copy ran, so the count is higher than the total.
  assert.equal(copied(status([box({ mirror_ready_at: READY }), box({ id: 2 })], { messages: { total: 100, fetched: 104 } })), 0.99);
  assert.equal(copied(status([box({ mirror_ready_at: READY })])), 1);
});

test("a copy that stopped needs the person, also while another mailbox copies", () => {
  const ended = box({ state: "needs_sign_in" });
  assert.equal(halted(status([ended])), ended);
  assert.equal(halted(status([ended, box({ id: 2 })])), ended);
  assert.equal(halted(status([box({ state: "needs_sign_in", mirror_ready_at: READY })])), undefined);
  assert.equal(halted(status([box()])), undefined);
});
