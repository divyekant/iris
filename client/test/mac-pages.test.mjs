// The start pages and the icon of the Mac app (apps/mac) in a browser, with the content rules (CSP) of the app.
// The app builds on macOS only, so this is their test on Linux.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { chromium } from "playwright-core";
import { cssPalette } from "./palette.mjs";

const mac = (path) => readFileSync(new URL(`../../apps/mac/${path}`, import.meta.url));
const font = "hedvig-letters-serif-latin-400-normal.woff2";
let browser, page;

before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
  const { csp } = JSON.parse(mac("tauri.conf.json")).app.security;
  const types = { ".html": "text/html", ".woff2": "font/woff2", ".png": "image/png" };
  await page.route("http://mac.test/**", (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    let body;
    try {
      body = mac(path);
    } catch {
      return route.fulfill({ status: 404 });
    }
    return route.fulfill({ body, contentType: types[extname(path)], headers: { "content-security-policy": csp } });
  });
});
after(() => browser.close());

for (const name of ["index", "missing"])
  test(`the title of ${name}.html has the voice font from the app`, async () => {
    await page.goto(`http://mac.test/ui/${name}.html`);
    const loaded = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].map((face) => [face.family.replace(/['"]/g, ""), face.status]);
    });
    assert.deepEqual(loaded, [["Hedvig Letters Serif", "loaded"]]);
    assert.match(await page.locator("h1").evaluate((title) => getComputedStyle(title).fontFamily), /^"Hedvig Letters Serif"/);
  });

test("the voice font of the Mac app is the font of the client", () => {
  assert.ok(mac(`ui/${font}`).equals(readFileSync(new URL(`../src/fonts/${font}`, import.meta.url))));
});

test("the icon of the Mac app has the colors of Iris", async () => {
  await page.goto("http://mac.test/ui/index.html");
  const most = await page.evaluate(async () => {
    const icon = new Image();
    icon.src = "/icons/icon@2x.png";
    await icon.decode();
    const at = Object.assign(document.createElement("canvas"), { width: icon.width, height: icon.height }).getContext("2d");
    at.drawImage(icon, 0, 0);
    const count = {};
    const { data } = at.getImageData(0, 0, icon.width, icon.height);
    for (let i = 0; i < data.length; i += 4)
      if (data[i + 3] === 255) {
        const color = `#${[data[i], data[i + 1], data[i + 2]].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
        count[color] = (count[color] ?? 0) + 1;
      }
    return Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([color]) => color);
  });
  const dark = cssPalette(readFileSync(new URL("../src/ui/tokens.css", import.meta.url), "utf8"), "dark");
  assert.deepEqual(most, [dark.page, dark.primary], "The ground of the icon, then the mark.");
});
