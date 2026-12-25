// The answers of the person (client/src/ui/answer.svelte.ts): what stays in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./mount.mjs";

const { answer, steps, takeBack } = await load("/src/ui/answer.svelte.ts");
const { KEEP, Live } = await load("/src/ui/load.svelte.ts");

test("old answers do not stay in memory, and a step that runs does", async () => {
  const doc = () => new Live("x", async () => ({}));
  const settled = async (page) => {
    for (let i = 0; i < 50 && steps.get(page)?.now; i++) await new Promise((go) => setTimeout(go, 1));
  };
  let end;
  answer("s-0", "Done", doc(), () => new Promise((go) => (end = go)));
  for (let i = 1; i <= KEEP * 2; i++) {
    answer(`s-${i}`, "Done", doc(), async () => ({}));
    await settled(`s-${i}`);
    assert.equal(steps.get(`s-${i}`).now, "");
    assert.ok(steps.size <= KEEP, `${steps.size} after ${i}`);
  }
  assert.equal(steps.get("s-0").now, "goes");
  assert.equal(steps.has("s-1"), false);
  end({});
  await settled("s-0");
  // The newest one counts from its last step: a way back puts it at the end again.
  const last = [...steps.keys()].find((page) => page !== "s-0");
  takeBack(last, doc(), async () => ({}));
  await settled(last);
  assert.equal([...steps.keys()].at(-1), last);
});
