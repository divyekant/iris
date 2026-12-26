// The new look is the default. `?look=old` starts the old one, and the browser keeps the choice
// (docs/specs/2026-12-25-new-look.md, "Side by side until the old look goes").
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { look } = await load("/src/look.ts");
const store = (kept = {}) => ({ kept, getItem: (key) => kept[key] ?? null, setItem: (key, value) => void (kept[key] = value) });

test("the new look is the default, and the address changes the kept look", () => {
  const kept = store();
  assert.equal(look("", () => kept), "new");
  assert.equal(look("?look=old", () => kept), "old");
  assert.equal(look("", () => kept), "old", "The next load without the parameter keeps the look.");
  assert.equal(look("?look=other", () => kept), "old", "An unknown value changes nothing.");
  assert.equal(look("?look=new", () => kept), "new");
  assert.equal(look("", () => kept), "new");
});

test("a choice from the time when the old look was the default does not hide the new look", () => {
  assert.equal(look("", () => store({ "iris.look": "old" })), "new");
});

test("the address decides when the browser blocks its storage", () => {
  const blocked = () => { throw new Error("SecurityError"); };
  assert.equal(look("?look=new", blocked), "new");
  assert.equal(look("?look=old", blocked), "old");
  assert.equal(look("", blocked), "new");
  const full = { getItem: () => null, setItem: blocked };
  assert.equal(look("?look=old", () => full), "old");
});
