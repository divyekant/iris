// `?look=new` starts the new look, and the browser keeps the choice (docs/specs/2026-12-25-new-look.md, "Side by side").
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { look } = await load("/src/look.ts");
const store = (value = null) => ({ value, getItem: () => value, setItem(_, next) { this.value = value = next; } });

test("the old look is the default, and the address changes the kept look", () => {
  const kept = store();
  assert.equal(look("", () => kept), "old");
  assert.equal(look("?look=new", () => kept), "new");
  assert.equal(look("", () => kept), "new", "The next load without the parameter keeps the look.");
  assert.equal(look("?look=other", () => kept), "new", "An unknown value changes nothing.");
  assert.equal(look("?look=old", () => kept), "old");
  assert.equal(look("", () => kept), "old");
});

test("the address decides when the browser blocks its storage", () => {
  const blocked = () => { throw new Error("SecurityError"); };
  assert.equal(look("?look=new", blocked), "new");
  assert.equal(look("?look=old", blocked), "old");
  assert.equal(look("", blocked), "old");
  const full = { getItem: () => null, setItem: blocked };
  assert.equal(look("?look=new", () => full), "new");
});
