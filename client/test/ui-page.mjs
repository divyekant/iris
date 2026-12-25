// The new look in headless Chromium, on the fixtures dev server: what the `ui-*` browser tests share.
import { after } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";

export const DESKTOP = { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" };
export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" };

/** Start a browser and a dev server for the test file `name`. `start` opens `path` in a new page. `mode` "apply": Iris follows the rules, where the fixtures only look. */
export async function serve(name) {
  const browser = await chromium.launch();
  after(() => browser.close());
  // A test can end while its page still asks the engine. The answer to that has no page any more, and that is no failure.
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (options) => {
    const page = await newPage(options);
    const close = page.close.bind(page);
    page.close = async () => (await page.unrouteAll({ behavior: "ignoreErrors" }), close());
    return page;
  };
  const vite = await createServer({
    root: new URL("..", import.meta.url).pathname,
    mode: "fixtures",
    // Its own cache: the other test files start Vite at the same time, and a shared dependency cache reloads the page.
    cacheDir: `node_modules/.vite-${name}`,
    server: { port: 0, hmr: false },
    logLevel: "error",
  });
  after(() => vite.close());
  await vite.listen();
  const base = vite.resolvedUrls.local[0];
  // Vite builds each module at its first request. On a busy machine that takes longer than a test waits, so load the client one time first.
  const first = await browser.newPage();
  await first.goto(`${base}?look=new`, { timeout: 60_000 });
  await first.locator("main").first().waitFor({ timeout: 60_000 });
  await first.close();
  async function start(options, hash = "", path = "?look=new", mode = "") {
    const page = await browser.newPage(options);
    page.setDefaultTimeout(5000);
    page.errors = [];
    page.on("pageerror", (e) => page.errors.push(String(e)));
    if (mode) await page.route("**/api/status", async (route) => route.fulfill({ json: { ...(await (await fetch(route.request().url())).json()), mode } }));
    // A handler of `route` can still read an answer when the test ends. That is no failure of a test.
    const close = page.close.bind(page);
    page.close = async () => (await page.unrouteAll({ behavior: "ignoreErrors" }), await close());
    await page.goto(base + path + hash);
    return page;
  }
  return { browser, base, start };
}

/** What does not fit on the page: a box that scrolls sideways, and a control that is cut or less than 44px. */
export const misfits = (page) =>
  page.evaluate(() => {
    const bad = [];
    const name = (el) => `"${el.textContent.trim().slice(0, 40) || el.ariaLabel || el.tagName}"`;
    for (const box of [document.documentElement, ...document.querySelectorAll(".roll, .scroll")])
      if (box.scrollWidth > box.clientWidth) bad.push(`${box.className || "the page"} is ${box.scrollWidth - box.clientWidth} px too wide`);
    // The target of a radio button that nobody sees is its tile.
    for (const control of document.querySelectorAll("button, a, input, select, textarea")) {
      const el = control.type === "radio" ? control.closest("label") : control;
      const box = el.getBoundingClientRect();
      if (!box.width || el.type === "file") continue;
      // The target of a small button is a box around it (`::after`). The round corners of the open row are such boxes too, but only of 12 px.
      const more = getComputedStyle(el, "::after");
      const px = (side) => (more.content !== "none" && more.position === "absolute" ? Number.parseFloat(more[side]) || 0 : 0);
      const width = box.width + Math.max(0, -px("left") - px("right"));
      // A field of one line has its whole box as the target.
      const height = el.tagName === "TEXTAREA" ? (el.closest(".say") ?? el).getBoundingClientRect().height : box.height + Math.max(0, -px("top") - px("bottom"));
      // With a mouse, a link in a sentence is as high as its line.
      const line = getComputedStyle(el).display === "inline" && !matchMedia("(any-pointer: coarse)").matches;
      if (!line && (height < 43.5 || width < 43.5)) bad.push(`${name(el)} is ${width} x ${height} px`);
      if (box.left < -0.5 || box.right > innerWidth + 0.5) bad.push(`${name(el)} leaves the window`);
    }
    return bad;
  });
