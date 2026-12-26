// The watches of the dev server (card R5-07).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const fx = await load("/dev/fixtures.ts");

test("the fixture gives each new watch its own ID", () => {
  const [, a] = fx.watchPost("/watches", { text: "one" });
  fx.watchPost(`/watches/${a.id}/remove`, {});
  fx.watchPost("/watches/w-1/remove", {});
  const [, b] = fx.watchPost("/watches", { text: "two" });
  const [, c] = fx.watchPost("/watches", { text: "three" });
  assert.equal(new Set([a.id, b.id, c.id]).size, 3);
});
