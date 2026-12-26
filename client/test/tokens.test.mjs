// The rules for the colors and the voice font in each view (docs/DESIGN.md). `ui-tokens.test.mjs` checks the tokens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { contrast } from "./palette.mjs";

test("contrast gives the WCAG values for black and white", () => {
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.equal(contrast("#777777", "#777777"), 1);
  assert.ok(contrast("#767676", "#ffffff") >= 4.5);
  assert.ok(contrast("#777777", "#ffffff") < 4.5);
});

// Each color of a view comes from a token, so the palette is the only place to change it.
test("the views use no color literal", () => {
  const dir = new URL("../src/", import.meta.url);
  const files = readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".svelte"));
  assert.ok(files.length > 0);
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), "utf8");
    const hit = text.match(/#[0-9a-f]{3,8}\b|\b(rgb|hsl)a?\(/i);
    assert.equal(hit, null, `${f}: ${hit?.[0]}`);
  }
});

// The voice font is for the fixed words of the program (docs/DESIGN.md, "Type"). A heading or a
// `voice` element that shows a value is either a sentence of Iris, listed here, or it has `theirs`.
test("a mail, a model or a person never speaks in the voice font", () => {
  const OF_IRIS = [
    /^(title|headline|part\.title)$/, // Fixed titles, and the sentences of Iris at the top of a page.
    /(\.length|^count\.toLocaleString\("en-US"\))$/, // A count.
    /^\w+(\.\w+)* === 1 \? "[^"]*" : "[^"]*"$/, // One or many: two fixed words.
    /^needs\.title$/, // What an account needs from you: ui/accounts.ts has the two titles.
  ];
  const dir = new URL("../src/", import.meta.url);
  let theirs = 0;
  for (const f of readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".svelte"))) {
    const text = readFileSync(new URL(f, dir), "utf8").replace(/<(script|style)[\s\S]*?<\/\1>/g, "");
    const heads = [...text.matchAll(/<(h1|h2)\b([^>]*)>(.*?)<\/\1>/gs), ...text.matchAll(/<(\w+)\b([^>]*class="[^"]*\bvoice\b[^>]*)>(.*?)<\/\1>/gs)];
    for (const [all, , attributes, inner] of heads) {
      if (/\btheirs\b/.test(attributes)) {
        theirs++;
        continue;
      }
      // An attribute, such as `onclick`, shows no words.
      for (const [, value] of inner.replace(/\s[\w:-]+=\{[^{}]*\}/g, "").matchAll(/\{([^{}#:/@][^{}]*)\}/g)) {
        assert.ok(OF_IRIS.some((r) => r.test(value)), `${f}: ${all}\nIf these are not fixed words of Iris, add the class "theirs".`);
      }
    }
  }
  assert.ok(theirs >= 2, `${theirs} titles from a mail, a model or a person`);
});
