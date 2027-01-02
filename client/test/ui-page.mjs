// The client in headless Chromium, on the fixtures dev server: what the `ui-*` browser tests share.
import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";

export const DESKTOP = { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" };
export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" };

/** The time of `at`, in the world of the fixtures. */
export const NOW = "2026-11-16T09:05:00Z";
export const NEVER = "no answer comes";
// The longest run of the page clock with no wait for the open requests.
const PART = 10_000;
const LATE = Number(process.env.IRIS_LATE ?? 0);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// For the code of one handler: `hold` says that its request waits for the test, and gives the function that ends this.
const handler = new AsyncLocalStorage();
/**
 * A promise that the test ends by itself. A handler that waits for it holds its answer, so `page.still` does not wait for
 * that request in the meantime. Each other wait of a handler has its own end, and `page.still` waits for it.
 */
export const held = (promise) => ({
  then(done, failed) {
    const free = handler.getStore()?.();
    return promise.finally(() => free?.()).then(done, failed);
  },
});

/**
 * Follow the requests of `page`, so that a test waits for the end of each one. `page.still` ends when none is open. A step
 * of the clock waits for that before and after it: else the page gives up on an answer that is on its way.
 * A request is open until the page has its answer. Only a test can hold it: its handler waits for a promise of `held`, or
 * ends with no answer. The request is open again when the test gives the answer. So there is no guess with a time.
 */
async function follow(page) {
  const open = new Set();
  // A page that loads again ends its requests, and Chromium does not always say so. A handler can still answer one later.
  let mine = new WeakSet();
  let loads = false;
  const add = (request) => mine.has(request) && open.add(request);
  page.on("request", (request) => {
    if (request.isNavigationRequest()) loads = true;
    mine.add(request);
    add(request);
  });
  page.on("framenavigated", (frame) => {
    // An address that changes only after the # loads nothing.
    if (!loads || frame !== page.mainFrame()) return;
    [loads, mine] = [false, new WeakSet()];
    open.clear();
  });
  for (const end of ["requestfinished", "requestfailed"]) page.on(end, (request) => (mine.delete(request), open.delete(request)));
  // The routes that got an answer from their handler.
  const answered = new WeakSet();
  const known = new WeakSet();
  const watch = (route) => {
    if (known.has(route)) return;
    known.add(route);
    const request = route.request();
    const go = Object.fromEntries(["fetch", "continue", "fulfill", "abort", "fallback"].map((name) => [name, route[name].bind(route)]));
    for (const name of Object.keys(go))
      route[name] = async (options) => {
        if (name !== "fetch") answered.add(route);
        add(request);
        // A late answer has the world as it was when the engine got the request.
        const late = LATE && request.method() === "GET" && (name === "fulfill" || (name === "continue" && !options));
        const answer = late && name === "continue" ? { response: await go.fetch() } : options;
        if (late) await wait(Math.random() * LATE);
        return go[late ? "fulfill" : name](answer);
      };
  };
  const route = page.route.bind(page);
  page.route = (url, act, options) =>
    route(url, async (at, request) => {
      watch(at);
      answered.delete(at);
      const hold = () => (open.delete(request), () => add(request));
      await handler.run(hold, async () => act(at, request));
      if (!answered.has(at)) hold();
    }, options);
  const ended = async () => {
    // A handler that the test let go on a moment ago opens its request again now.
    await wait(0);
    for (const end = Date.now() + 30_000; open.size; await wait(10))
      if (Date.now() > end) throw new Error(`No answer in 30 seconds: ${[...open].map((r) => `${r.method()} ${r.url()}`).join(", ")}`);
  };
  // An answer can lead to the next request, or to a part of the program that loads now. So there must be no request in three
  // looks. Each look waits for the page itself: on a slow computer it can work for a long time between two requests.
  page.still = async () => {
    for (let calm = 0; calm < 3; await wait(20)) {
      await ended();
      await page.evaluate(() => 0);
      calm = open.size ? 0 : calm + 1;
    }
  };
  for (const name of ["goto", "reload"]) {
    const load = page[name].bind(page);
    page[name] = async (...how) => {
      // An empty page has no request of its own.
      if (how[0] === "about:blank") loads = true;
      // The browser can tell of a request of the old page only after the new page came, and never of its end.
      await page.still();
      const answer = await load(...how);
      await page.still();
      return answer;
    };
  }
  for (const name of ["runFor", "fastForward", "pauseAt"]) {
    const move = page.clock[name].bind(page.clock);
    page.clock[name] = async (time) => {
      await ended();
      // A long run goes in short parts. The page ends a read with no answer after 20 seconds (`LIMIT` in api.ts), and its clock
      // must not run past that time while an answer is on its way.
      const parts = name === "runFor" && time > PART ? [...Array(Math.ceil(time / PART)).keys()].map((n) => Math.min(PART, time - n * PART)) : [time];
      for (const part of parts) {
        await move(part);
        // The page sends its requests now.
        await wait(20);
        await ended();
      }
    };
  }
  // `page.route` makes the answer of each handler late. This one is for a request that no other handler takes.
  if (LATE) await page.route("**/api/**", (at) => at.continue());
}

/**
 * Start a browser and a dev server for the test file `name`. `start` opens `path` in a new page (`mode` "apply": Iris
 * follows the rules, where the fixtures only look). Its clock is the one of the computer, as in the engine of the fixtures. A
 * test that reads a date gives `now` in the options: else the date gets its year when the year of the computer changes. `at` opens it with a fixed clock and an engine that the test can change.
 * A page puts together the answers of more than one request, so `page.goto` and `page.reload` end when the page has no open
 * request (`follow`).
 * To find a test that reads the page too early, run it with IRIS_LATE=400: each answer then comes up to 400 ms late.
 */
export async function serve(name) {
  const browser = await chromium.launch();
  after(() => browser.close());
  // A page keeps the wait of Playwright, 30 seconds. On GitHub the tests of the engine run at the same time, and a page
  // can need more than 5 seconds there to open. A shorter wait makes no test faster: it only makes a slow computer red.
  // A test can end while its page still asks the engine. The answer to that has no page any more, and that is no failure.
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (options) => {
    const page = await newPage(options);
    const close = page.close.bind(page);
    page.never = [];
    await follow(page);
    page.close = async () => {
      // A request with no answer must not go to the server when the routes go away: it can be a write.
      await Promise.all(page.never.map((route) => route.abort().catch(() => {})));
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await close();
    };
    return page;
  };
  process.env.IRIS_DEV_TODAY = NOW.slice(0, 10);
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
  await first.goto(`${base}`, { timeout: 60_000 });
  await first.locator("main").first().waitFor({ timeout: 60_000 });
  await first.close();
  async function start({ now, ...options }, hash = "", path = "", mode = "") {
    const page = await browser.newPage(options);
    if (now) await page.clock.install({ time: new Date(now) });
    page.errors = [];
    page.on("pageerror", (e) => page.errors.push(String(e)));
    if (mode) await page.route("**/api/status", async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), mode } }));
    // A handler of `route` can still read an answer when the test ends. That is no failure of a test.
    const close = page.close.bind(page);
    page.close = async () => (await page.unrouteAll({ behavior: "ignoreErrors" }), await close());
    await page.goto(base + path + hash);
    return page;
  }
  /**
   * Open `hash` at `NOW`. `answers` gives other answers of the engine: a value, a function of the true answer and the
   * query, an HTTP status, or NEVER. A function of a write gets its body in place of the query. `page.asked` counts the
   * requests of each path, and `page.sent` has each write. `page.meanwhile` runs one time: the engine has the first write,
   * and it did not answer yet. So a test changes the world after each read of the page, also when the computer is slow.
   */
  async function at(options, answers = {}, hash = "") {
    const page = await browser.newPage({ ...options, timezoneId: "Europe/London" });
    page.errors = [];
    page.on("pageerror", (e) => page.errors.push(String(e)));
    await page.clock.install({ time: new Date(NOW) });
    page.answers = answers;
    page.asked = {};
    page.sent = [];
    page.came = new Set();
    page.on("requestfinished", (r) => page.came.add(new URL(r.url()).pathname.replace(/^\/api\//, "")));
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const name = url.pathname.replace(/^\/api\//, "");
      const write = request.method() === "POST" ? `POST ${name}` : "";
      page.asked[name] = (page.asked[name] ?? 0) + 1;
      if (write) {
        page.sent.push([name, request.postDataJSON()]);
        page.meanwhile?.();
        page.meanwhile = undefined;
      }
      const answer = Object.hasOwn(page.answers, write || name) ? page.answers[write || name] : undefined;
      if (answer === undefined) return route.continue();
      if (answer === NEVER) return void page.never.push(route);
      const json = typeof answer === "function" ? await answer(await (await route.fetch()).json(), write ? request.postDataJSON() : url.searchParams) : answer;
      return route.fulfill(typeof json === "number" ? { status: json, json: { error: "The store is busy." } } : { json });
    });
    await page.goto(`${base}${hash}`);
    return page;
  }
  return { browser, base, start, at };
}

/**
 * Runs `act` at the next press of a button, before an answer of the engine that comes after it. A page that reads again by
 * its clock can take away the button when the answer changes first. So the answer changes with the press, not before.
 */
export async function atPress(page, act) {
  await page.evaluate(() => addEventListener("click", () => (window.pressed = true), { capture: true, once: true }));
  let ran = false;
  await page.route("**/api/**", async (route) => {
    if (!ran && (await page.evaluate(() => window.pressed)) && !ran) {
      ran = true;
      act();
    }
    await route.fallback();
  });
}

/** Give the page of a phone a finger: `page.push` and `page.lift`. */
export async function finger(page) {
  const wire = await page.context().newCDPSession(page);
  const send = (type, ...points) => wire.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  /** Put a finger on `at` (a locator or a point), and move it by `x`, `y` px. */
  page.push = async (at, x, y, { hold = false, second = false } = {}) => {
    const box = Array.isArray(at) ? null : await at.boundingBox();
    const [left, top] = box ? [box.x + box.width / 2, box.y + Math.min(box.height / 2, 200)] : at;
    await send("touchStart", [left, top]);
    for (let i = 1; i <= 6; i++) await send("touchMove", [left + (x * i) / 6, top + (y * i) / 6]);
    if (second) for (const type of ["touchStart", "touchMove"]) await send(type, [left + x, top + y], [left, top + 60]);
    if (!hold) await send("touchEnd");
  };
  page.lift = () => send("touchEnd");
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
