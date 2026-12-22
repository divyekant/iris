// The app shell shows the Iris name and the navigation to each view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, render } from "./render.mjs";

const { MORE } = await load("/src/route.ts");

test("the app shows the Iris name and the views", async () => {
  const html = await render("/src/App.svelte");
  assert.match(html, /<a class="name[^"]*" href="#\/brief">[\s\S]*?Iris\s*<\/a>/);
  // The top row has the four main views. More has each other view, with one line that says what it holds.
  const row = html.match(/<nav aria-label="Views"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
  assert.deepEqual([...row.matchAll(/<a[^>]*>([^<]+)<\/a>/g)].map((m) => m[1]), ["Brief", "Matters", "Ask", "Review"]);
  assert.match(row, /<button[^>]*popovertarget="more"[^>]*>\s*More/);
  for (const [link, label, hint] of MORE.flatMap((g) => g.views)) assert.ok(html.includes(`href="${link}"`) && html.includes(label) && html.includes(hint), label);
});

test("the app shows the access problem above each view", async () => {
  const { access } = await load("/src/access.svelte.ts");
  // The views start API calls while they render. Keep them pending, so they do not change the state.
  const saved = globalThis.fetch;
  globalThis.fetch = () => new Promise(() => {});
  access.problem = "Open the sign-in address that iris serve printed.";
  try {
    const html = await render("/src/App.svelte");
    assert.match(html, /<p class="say warning[^"]*" role="alert"[^>]*>Open the sign-in address that iris serve printed\.<\/p>/);
    access.problem = "";
    assert.doesNotMatch(await render("/src/App.svelte"), /class="say warning/);
  } finally {
    globalThis.fetch = saved;
    access.problem = "";
  }
});

// Card R6-05: on a phone, the first four views are tabs, and More opens the others.
// test/phone.test.mjs checks the layout in a browser.
test("the app has the phone tabs and a More popover with the other views", async () => {
  const html = await render("/src/App.svelte");
  const tabs = html.match(/<nav class="tabs[^"]*" aria-label="Main views">([\s\S]*?)<\/nav>/)?.[1] ?? "";
  assert.deepEqual([...tabs.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ["#/brief", "#/matters", "#/ask", "#/review"]);
  assert.match(tabs, /<button[^>]*popovertarget="more"[^>]*>[\s\S]*More/);
  const more = html.match(/<div id="more" popover[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
  assert.deepEqual([...more.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ["#/write", "#/outbox", "#/jobs", "#/history", "#/commitments", "#/conversations", "#/records", "#/feed", "#/signals", "#/rules", "#/accounts", "#/measures"]);
});

// Card R6-06: the Mac app sets data-shell="mac". The window buttons sit at the left of the top bar,
// and the empty part of the bar drags the window.
test("the top bar makes room for the window buttons of the Mac app", async () => {
  const html = await render("/src/App.svelte");
  assert.match(html, /<header[^>]*data-tauri-drag-region/);
  assert.match(html, /<nav aria-label="Views"[^>]*data-tauri-drag-region/);
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/App.svelte", import.meta.url), "utf8");
  assert.match(source, /:global\(:root\[data-shell="mac"\]\) header \{\s*padding-left: calc\(var\(--space-16\) \+ var\(--space-8\)\);/);
  assert.match(source, /:global\(:root\[data-shell="mac"\]\) \.name \{\s*display: none;/);
});
