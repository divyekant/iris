// The sign-in of a new account holds nothing of the client file (docs/specs/2026-12-27-sign-in-from-the-page.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { load } from "./render.mjs";

test("a sign-in keeps nothing of the client file after the engine took it", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc");
  const { Door } = await load("/src/ui/connect.svelte.ts");
  const saved = globalThis.fetch;
  let took = false;
  globalThis.fetch = async (_url, init) => {
    took ||= String(init?.body).includes("the-secret");
    return new Response('{"id":"s1","url":"https://provider.example/1"}');
  };
  try {
    const door = new Door();
    // The memory frees what nobody holds. So a file that is still there is in the door.
    const file = await (async () => {
      const ask = { provider: "gmail", client: "the-secret" };
      await door.start(ask);
      return new WeakRef(ask);
    })();
    await new Promise(setImmediate);
    gc();
    assert.ok(took);
    assert.equal(door.at.id, "s1");
    assert.equal(file.deref(), undefined);
  } finally {
    globalThis.fetch = saved;
  }
});
