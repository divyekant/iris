// Checks the design tokens of the new look (src/ui/tokens.css) against .kalos.yaml, the
// contrast of each text on each surface, and the sizes in the CSS of the new look.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { contrast, blend, cssPalette, kalosPalette } from "./palette.mjs";

const css = readFileSync(new URL("../src/ui/tokens.css", import.meta.url), "utf8");
const AA = 4.5;

for (const name of ["look_dark", "look_light"]) {
  const colors = cssPalette(css, name);

  test(`${name} in tokens.css agrees with .kalos.yaml`, () => {
    // Success and info are the primary color: they have no token of their own.
    const { success, info, ...own } = kalosPalette(name);
    assert.deepEqual(own, colors);
    assert.deepEqual([success, info], [colors.primary, colors.primary]);
  });

  test(`${name} has at most 12 colors`, () => {
    assert.ok(new Set(Object.values(colors)).size <= 12);
  });

  test(`${name} text meets WCAG AA contrast on each surface`, () => {
    for (const [text, on] of [
      ...["list", "page", "dock"].flatMap((on) => ["text", "text_muted", "primary"].map((text) => [text, on])),
      ["error", "page"], ["on_primary", "primary"], ["on_warning", "warning"], ["rail_text", "rail"],
    ]) assert.ok(contrast(colors[text], colors[on]) >= AA, `${text} on ${on}: ${contrast(colors[text], colors[on]).toFixed(2)}`);
    // The name of a place that is not open.
    const place = blend(colors.rail_text, colors.rail, 0.72);
    assert.ok(contrast(place, colors.rail) >= AA);
  });

  test(`${name} text meets WCAG AA contrast on each tint`, () => {
    const tint = (part) => Number(css.match(new RegExp(`--tint-${part}: color-mix\\(in srgb, var\\(--color-[\\w-]+\\) (\\d+)%`))[1]) / 100;
    for (const [text, color, part, on] of [
      ...["list", "page", "dock"].flatMap((on) => [["text", "text", "text", on], ["text_muted", "text", "text", on], ["text", "text", "text-strong", on], ["text", "text", "press", on]]),
      ["text", "warning", "warning", "page"], ["text", "error", "error", "page"], ["text", "primary", "mine", "page"], ["text", "primary", "mark", "page"],
      // The chips of a row, a button that waits, and a step with no way back.
      ["text", "warning", "warning", "list"], ["error", "error", "error", "list"], ["error", "error", "error", "page"], ["text_muted", "text", "text-strong", "page"],
    ]) {
      const ratio = contrast(colors[text], blend(colors[color], colors[on], tint(part)));
      assert.ok(ratio >= AA, `${text} on tint-${part} over ${on}: ${ratio.toFixed(2)}`);
    }
  });
}

const dir = new URL("../src/ui/", import.meta.url);
const files = readdirSync(dir, { recursive: true }).filter((f) => /\.(svelte|css)$/.test(f));
const styles = (f) => {
  const text = readFileSync(new URL(f, dir), "utf8");
  return (f.endsWith(".css") ? text : (text.match(/<style>([\s\S]*)<\/style>/)?.[1] ?? "")).replace(/\/\*[\s\S]*?\*\//g, "");
};

test("each size in the CSS of the new look is on the grid", () => {
  assert.ok(files.length > 3);
  for (const f of files)
    for (const [text, size] of styles(f).matchAll(/(?<![\w.#-])(\d*\.?\d+)px/g)) {
      // A line has 1 to 3px. The radial corner needs a half pixel for a smooth edge. -6px makes a 32px button a 44px target.
      const fine = Number(size) % 4 === 0 || [1, 1.5, 2, 3, 6, 11.5, 15.5].includes(Number(size)) || text === "9999px";
      assert.ok(fine, `${f}: ${text}`);
    }
});

test("each token that the new look uses exists, and each font size is from the scale", () => {
  const known = new Set([...css.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
  for (const f of files) {
    const own = new Set([...styles(f).matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
    for (const [, name] of styles(f).matchAll(/var\((--[\w-]+)/g)) assert.ok(known.has(name) || own.has(name), `${f}: ${name}`);
    if (f !== "tokens.css") for (const [text] of styles(f).matchAll(/font-size: [^;]+/g)) assert.match(text, /var\(--font-size-/, f);
  }
});

// The two looks have tokens with the same name. A build with both in one page would mix them.
test("the new look uses no CSS of the old look", () => {
  for (const f of readdirSync(dir, { recursive: true }).filter((f) => /\.(svelte|ts)$/.test(f)))
    for (const [, from] of readFileSync(new URL(f, dir), "utf8").matchAll(/(?:from|import) "((?:\.\.\/)+[^"]+)"/g))
      if (!new URL(from, new URL(f, dir)).href.startsWith(dir.href)) assert.doesNotMatch(from, /\.css$|views\/|\.svelte$/, `${f} loads ${from}`);
});
