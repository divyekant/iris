// Checks the design tokens in src/tokens.css against .kalos.yaml, and checks
// WCAG AA contrast (4.5) for each text color on each background color.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");
const kalos = readFileSync(new URL("../../.kalos.yaml", import.meta.url), "utf8");

const MIN_CONTRAST = 4.5;
const TEXT = ["text", "text_muted", "text_faint"];
const BACKGROUNDS = ["background", "background_elevated", "background_surface"];

// Get the `--color-*` values that follow the `/* palette: <name> */` comment.
function cssPalette(name) {
  const block = css.split(`/* palette: ${name} */`)[1].split("/* palette:")[0];
  const colors = {};
  for (const [, key, value] of block.matchAll(/--color-([\w-]+):\s*([^;]+);/g)) {
    colors[key.replaceAll("-", "_")] = value.trim().toLowerCase();
  }
  return colors;
}

// shortcut: reads only `key: "value"` lines under brands.palettes.<name>.colors
// in .kalos.yaml; use a YAML parser if the file gets other layouts.
function kalosPalette(name) {
  const block = kalos.split(`\n    ${name}:\n      colors:\n`)[1];
  const colors = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^ {8}(\w+): "([^"]+)"$/);
    if (!m) break;
    colors[m[1]] = m[2].toLowerCase();
  }
  return colors;
}

export function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// `part` of the color `a` over the color `b`, as color-mix with transparent gives it.
const blend = (a, b, part) =>
  `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * part + parseInt(b.slice(i, i + 2), 16) * (1 - part)).toString(16).padStart(2, "0")).join("")}`;

test("contrast gives the WCAG values for black and white", () => {
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.equal(contrast("#777777", "#777777"), 1);
  assert.ok(contrast("#767676", "#ffffff") >= 4.5);
  assert.ok(contrast("#777777", "#ffffff") < 4.5);
});

for (const name of ["dark", "light"]) {
  test(`${name} palette in tokens.css agrees with .kalos.yaml`, () => {
    const fromKalos = kalosPalette(name);
    delete fromKalos.neutral; // a palette name for Tailwind, not a color
    const fromCss = cssPalette(name);
    for (const [key, value] of Object.entries(fromKalos)) {
      assert.equal(fromCss[key], value, `--color-${key.replaceAll("_", "-")}`);
    }
  });

  test(`${name} palette text meets WCAG AA contrast`, () => {
    const colors = cssPalette(name);
    for (const text of TEXT) {
      for (const bg of BACKGROUNDS) {
        const ratio = contrast(colors[text], colors[bg]);
        assert.ok(
          ratio >= MIN_CONTRAST,
          `${text} ${colors[text]} on ${bg} ${colors[bg]}: ${ratio.toFixed(2)}`,
        );
      }
    }
  });

  // success is a text color (Setup). primary may be a link color. Each needs 4.5.
  // warning, error and info mark lines and dots, not text: WCAG 1.4.11 asks 3.
  test(`${name} palette accent and semantic colors meet WCAG AA contrast`, () => {
    const colors = cssPalette(name);
    const need = { primary: MIN_CONTRAST, success: MIN_CONTRAST, warning: 3, error: 3, info: 3 };
    for (const [key, min] of Object.entries(need)) {
      assert.ok(colors[key], `--color-${key} is in the ${name} palette`);
      for (const bg of BACKGROUNDS) {
        const ratio = contrast(colors[key], colors[bg]);
        assert.ok(ratio >= min, `${key} ${colors[key]} on ${bg} ${colors[bg]}: ${ratio.toFixed(2)}`);
      }
    }
  });

  // A tint is a part of a color over a background, so its own contrast is not in the palette. Text, muted
  // text and primary words go on each tint. Faint text goes only on the light tints of text and primary.
  test(`${name} palette text on each tint meets WCAG AA contrast`, () => {
    const colors = cssPalette(name);
    const tints = [...css.matchAll(/--tint-([\w-]+): color-mix\(in srgb, var\(--color-(\w+)\) (\d+)%, transparent\);/g)];
    assert.equal(tints.length, 6);
    for (const [, tint, color, part] of tints) {
      const on = ["text", "primary"].includes(tint) ? ["text", "text_muted", "primary", "text_faint"] : ["text", "text_muted", "primary"];
      for (const bg of ["background", "background_elevated"]) {
        const mixed = blend(colors[color], colors[bg], part / 100);
        for (const text of on) {
          const ratio = contrast(colors[text], mixed);
          assert.ok(ratio >= MIN_CONTRAST, `${text} on tint-${tint} over ${bg}: ${ratio.toFixed(2)}`);
        }
      }
    }
  });

  test(`${name} palette has at most 12 unique colors`, () => {
    const unique = new Set(Object.values(cssPalette(name)));
    assert.ok(unique.size <= 12, `${unique.size} colors: ${[...unique].join(" ")}`);
  });

  test(`${name} palette text on the primary color meets WCAG AA contrast`, () => {
    const colors = cssPalette(name);
    const ratio = contrast(colors.on_primary, colors.primary);
    assert.ok(ratio >= MIN_CONTRAST, `on-primary on primary: ${ratio.toFixed(2)}`);
    // on-primary reuses a color of the palette, so the count of colors stays the same.
    assert.ok(Object.entries(colors).some(([k, v]) => k !== "on_primary" && v === colors.on_primary));
  });
}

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
    /^(title|opening|headline|part\.title|group\.title|g\.day)$/, // Fixed titles, and the words of the brief and of Review with their counts. phone.test.mjs checks what they show.
    /(\.count|\.length|\.actions|b\.count, 0\))$/, // A count.
    /^\w+(\.\w+)* === 1 \? "[^"]*" : "[^"]*"$/, // One or many: two fixed words.
    /^(who|account\.address)$/, // A name inside a sentence of Iris.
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
      for (const [, value] of inner.matchAll(/\{([^{}#:/@][^{}]*)\}/g)) {
        assert.ok(OF_IRIS.some((r) => r.test(value)), `${f}: ${all}\nIf these are not fixed words of Iris, add the class "theirs".`);
      }
    }
  }
  assert.ok(theirs >= 6, `${theirs} titles from a mail, a model or a person`);
});

test("spacing tokens are the .kalos.yaml scale times the 4px base", () => {
  const scale = JSON.parse(kalos.match(/^ {4}scale: (\[.*\])$/m)[1]);
  for (const n of scale) {
    const m = css.match(new RegExp(`--space-${n}: (\\d+)(px)?;`));
    assert.ok(m, `--space-${n}`);
    assert.equal(Number(m[1]), n * 4, `--space-${n}`);
  }
});

test("type scale is 1.2 from a 16px base", () => {
  for (let step = -2; step <= 4; step++) {
    const m = css.match(new RegExp(`--font-size-${step}: ([\\d.]+)rem;`));
    assert.ok(m, `--font-size-${step}`);
    assert.ok(Math.abs(Number(m[1]) - 1.2 ** step) < 0.0001, `--font-size-${step}`);
  }
});

// npm test builds into .test-build, so a parallel cargo build never reads a
// half-written client/dist.
test("the build shows the Iris name", () => {
  const html = readFileSync(new URL("../.test-build/index.html", import.meta.url), "utf8");
  assert.match(html, /<title>Iris<\/title>/);
});
