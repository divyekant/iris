// Checks the design tokens of Iris (src/ui/tokens.css) against .kalos.yaml, the
// contrast of each text on each surface, and the sizes in the CSS of Iris.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { contrast, blend, cssPalette, kalosPalette } from "./palette.mjs";

const css = readFileSync(new URL("../src/ui/tokens.css", import.meta.url), "utf8");
const AA = 4.5;

for (const name of ["dark", "light"]) {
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

// The project site and the start pages of the Mac app do not load the client, so each one has a copy of the values.
test("the project site and the Mac app have the colors of the client", () => {
  const [dark, light] = ["dark", "light"].map((name) => cssPalette(css, name));
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const values = (text) => Object.fromEntries([...text.matchAll(/--([\w-]+):\s*(#\w+);/g)].map(([, key, value]) => [key.replace(/^color-/, "").replaceAll("-", "_"), value]));
  assert.deepEqual(values(read("docs/site.css")), { bg: dark.page, text: dark.text, muted: dark.text_muted, link: dark.primary });
  for (const page of ["index", "missing"]) {
    const [first, second] = read(`apps/mac/ui/${page}.html`).split("@media (prefers-color-scheme: light)");
    for (const [text, palette] of [[first, dark], [second, light]]) {
      const { primary, on_primary, page, text: ink, text_muted } = palette;
      assert.deepEqual(values(text), { primary, on_primary, page, text: ink, text_muted });
    }
  }
});

test("the bar of the browser has the color of the list, and the mark in the tab has the colors of Iris", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const [dark, light] = ["dark", "light"].map((name) => cssPalette(css, name));
  assert.deepEqual([...html.matchAll(/name="theme-color" content="(#\w+)"( media="[^"]+")?/g)].map((m) => [m[1], !!m[2]]), [[light.list, true], [dark.list, false]]);
  assert.deepEqual([...new Set([...html.matchAll(/'%23(\w+)'/g)].map((m) => `#${m[1]}`))].sort(), [dark.page, dark.primary].sort());
});

const dir = new URL("../src/ui/", import.meta.url);
const files = readdirSync(dir, { recursive: true }).filter((f) => /\.(svelte|css)$/.test(f));
const styles = (f) => {
  const text = readFileSync(new URL(f, dir), "utf8");
  return (f.endsWith(".css") ? text : (text.match(/<style>([\s\S]*)<\/style>/)?.[1] ?? "")).replace(/\/\*[\s\S]*?\*\//g, "");
};

test("each size in the CSS of Iris is on the grid", () => {
  assert.ok(files.length > 3);
  for (const f of files)
    for (const [text, size] of styles(f).matchAll(/(?<![\w.#-])(\d*\.?\d+)px/g)) {
      // A line has 1 to 3px. The radial corner needs a half pixel for a smooth edge. -6px makes a 32px button a 44px target.
      const fine = Number(size) % 4 === 0 || [1, 1.5, 2, 3, 6, 11.5, 15.5].includes(Number(size)) || text === "9999px";
      assert.ok(fine, `${f}: ${text}`);
    }
});

test("each token that the client uses exists, and each font size is from the scale", () => {
  const known = new Set([...css.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
  for (const f of files) {
    const own = new Set([...styles(f).matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
    for (const [, name] of styles(f).matchAll(/var\((--[\w-]+)/g)) assert.ok(known.has(name) || own.has(name), `${f}: ${name}`);
    if (f !== "tokens.css") for (const [text] of styles(f).matchAll(/font-size: [^;]+/g)) assert.match(text, /var\(--font-size-/, f);
  }
});
