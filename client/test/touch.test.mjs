// A size for touch must hold on each device with a touch screen, also a laptop with a touch
// screen and a mouse (issue #528). Such a device matches `(any-pointer: coarse)`, but not
// `(pointer: coarse)` and not `(hover: none)`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../src/", import.meta.url);

test("each rule for touch matches any touch screen, also next to a mouse", () => {
  let found = 0;
  for (const f of readdirSync(dir, { recursive: true }).filter((f) => /\.(svelte|css)$/.test(f))) {
    const text = readFileSync(new URL(f, dir), "utf8");
    found += text.match(/@media[^{]*\(any-pointer:\s*coarse\)/g)?.length ?? 0;
    assert.doesNotMatch(text, /[^-]pointer:\s*coarse|\(hover:\s*none\)/, `${f}: use (any-pointer: coarse)`);
  }
  assert.ok(found >= 2);
});
