// The 5 seconds before a step that the engine cannot take back (client/src/ui/hold.svelte.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./mount.mjs";

const { hold, held, unhold } = await load("/src/ui/hold.svelte.ts");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const words = (e) => e.message;

test("each step goes out one time after its hold, or never after Undo, also with many at the same time", async () => {
  // Property: for any order of holds, second presses and undos, a step goes out exactly when nobody took it back.
  let seed = 7;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 25; round++) {
    const sent = {};
    const ends = [];
    const back = new Set();
    for (let i = 0; i < 6; i++) {
      const key = `d-${round}-${i}`;
      const work = async () => (await wait(any(4)), (sent[key] = (sent[key] ?? 0) + 1));
      ends.push([key, hold(key, work, words, 5 + any(10))]);
      if (any(2)) void hold(key, work, words, 1);
      if (any(2)) setTimeout(() => {
        const { state } = held(key);
        unhold(key);
        if (state === "waits") back.add(key);
        // Undo has no effect on a step that went out.
        else assert.equal(held(key).state, state);
      }, any(16));
    }
    for (const [key, end] of ends) {
      assert.equal(await end, !back.has(key), key);
      // A press on an old page of a thing, after its step went out.
      if (!back.has(key)) assert.equal(await hold(key, async () => void sent[key]++, words, 1), true, key);
      assert.equal(sent[key], back.has(key) ? undefined : 1, key);
      assert.equal(held(key)?.state, back.has(key) ? undefined : "done", key);
    }
  }
});

test("a step says that it waits, runs and is done, and the thing can take another step after it", async () => {
  let go;
  const first = hold("j-1", () => new Promise((resolve) => (go = resolve)), words, 1);
  assert.equal(held("j-1").state, "waits");
  await wait(10);
  assert.equal(held("j-1").state, "runs");
  go();
  assert.equal(await first, true);
  assert.equal(held("j-1").state, "done");
  // An undo that comes late takes nothing back.
  unhold("j-1");
  assert.equal(held("j-1").state, "done");
  // The next step has its own key.
  const next = hold("j-1.2", async () => {}, words, 5);
  assert.equal(held("j-1.2").state, "waits");
  unhold("j-1.2");
  assert.equal(await next, false);
  assert.equal(held("j-1.2"), undefined);
});

test("a step that fails says why, and the person can try it again", async () => {
  assert.equal(await hold("d-1", async () => { throw new Error("The engine answered 500."); }, words, 1), false);
  assert.deepEqual([held("d-1").state, held("d-1").why], ["failed", "The engine answered 500."]);
  // A fault before the request starts is a failure too.
  assert.equal(await hold("d-1", () => { throw new Error("No key."); }, words, 1), false);
  assert.equal(held("d-1").why, "No key.");
  // A failure that the page has no words for ends the step too.
  assert.equal(await hold("d-1", () => Promise.reject(null), words, 1), false);
  assert.equal(held("d-1").state, "failed");
  assert.ok(held("d-1").why);
  assert.equal(await hold("d-1", async () => {}, words, 1), true);
  assert.deepEqual([held("d-1").state, held("d-1").why], ["done", ""]);
});
