// Each function of the old look has a place and a test in the new look: the table "Functions of the old look" of
// docs/specs/2026-12-25-new-look.md. Card R6-47 deletes the old look, and this test with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { load } from "./render.mjs";

const at = (path) => new URL(path, import.meta.url);
const spec = readFileSync(at("../../docs/specs/2026-12-25-new-look.md"), "utf8");
const table = spec.split("## Functions of the old look")[1].split("\n## ")[0];
const rows = table.split("\n").filter((line) => line.startsWith("| ")).slice(1).map((line) => line.split(" | ").map((cell) => cell.replace(/^\| | \|$/g, "")));

test("each view of the old look has a row, and each row has a place and a test that is there", async () => {
  const views = readdirSync(at("../src/views/")).filter((name) => name.endsWith(".svelte")).map((name) => name.replace(".svelte", ""));
  const named = new Set(rows.flatMap(([view]) => view.split(", ")));
  assert.deepEqual([...views, "App"].filter((view) => !named.has(view)), []);
  assert.deepEqual([...named].filter((view) => !views.includes(view) && view !== "App"), []);
  // Two pages are not there yet (issue 1397). Their cards can stand in place of a test only as long as the old look is the default.
  const { look } = await load("/src/look.ts");
  const old = look("", () => ({ getItem: () => null, setItem() {} })) === "old";
  const later = old ? { Measures: "Card R6-40", Setup: "Card R6-43" } : {};
  for (const [view, does, place, proof] of rows) {
    if (proof === later[view]) continue;
    const [, file, name] = proof.match(/^`([a-z-]+)`: (.+)$/) ?? [];
    assert.ok(does && place && file, `${view}: ${does}`);
    const path = at(`ui-${file}.test.mjs`);
    // A name ends its text. A longer name with the same start is another test.
    const source = existsSync(path) ? readFileSync(path, "utf8") : "";
    assert.ok(source.includes(`${name}", async`) || source.includes(`${name}\`, async`) || source.includes(`${name}", ()`), proof);
  }
});
