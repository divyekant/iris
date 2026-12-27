// The stranger gate of the preview server (spec 1 section 6.7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, mount } from "./mount.mjs";

const fx = await load("/dev/fixtures.ts");

test("the dev fixtures apply each answer to the gate and the brief", () => {
  const ids = (page) => page.senders.map((s) => s.id);
  const owe = () => fx.answer("brief").you_owe.items.map((i) => i.id);
  assert.deepEqual(ids(fx.answer("gate")), ["p-71", "p-72", "p-73"]);
  assert.ok(!owe().includes("c-401"));
  fx.answerSender("p-71", "accept");
  assert.deepEqual(ids(fx.answer("gate")), ["p-72", "p-73"]);
  assert.ok(owe().includes("c-401"), "Maria's ask is under You owe");
  assert.ok(fx.answer("brief/conversations").items.some((i) => i.id === "v-402"));
  assert.ok(!fx.answer("brief").strangers.items.some((i) => i.id === "c-401"));
  fx.answerSender("p-72", "decline");
  assert.deepEqual(ids(fx.answer("gate/declined")), ["p-72", "p-74"]);
  assert.equal(fx.answer("brief").declined, 2);
  // Undo of each answer.
  fx.answerSender("p-71", "reopen");
  fx.answerSender("p-72", "reopen");
  assert.deepEqual(ids(fx.answer("gate")), ["p-71", "p-72", "p-73"]);
  assert.ok(!owe().includes("c-401"));
  assert.equal(fx.answer("brief").declined, 1);
});
