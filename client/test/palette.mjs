// Helpers for the tests of the design tokens: read a palette, and the WCAG contrast.
import { readFileSync } from "node:fs";

export const kalos = readFileSync(new URL("../../.kalos.yaml", import.meta.url), "utf8");

// Get the `--color-*` values that follow the `/* palette: <name> */` comment.
export function cssPalette(css, name) {
  const block = css.split(`/* palette: ${name} */`)[1].split("/* palette:")[0];
  const colors = {};
  for (const [, key, value] of block.matchAll(/--color-([\w-]+):\s*([^;]+);/g)) {
    colors[key.replaceAll("-", "_")] = value.trim().toLowerCase();
  }
  return colors;
}

// shortcut: reads only `key: "value"` lines under brands.palettes.<name>.colors
// in .kalos.yaml; use a YAML parser if the file gets other layouts.
export function kalosPalette(name) {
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
export const blend = (a, b, part) =>
  `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * part + parseInt(b.slice(i, i + 2), 16) * (1 - part)).toString(16).padStart(2, "0")).join("")}`;
