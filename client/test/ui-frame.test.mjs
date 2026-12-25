// The frame of the new look in headless Chromium, on the fixtures dev server: the places, the
// addresses, the way back, and the two layouts (docs/specs/2026-12-25-new-look.md, "The frame").
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base, start } = await serve("ui-frame");
const at = (page) => page.evaluate(() => location.hash);
const places = (page) => page.getByRole("navigation", { name: "Places" });
const place = (page, name) => places(page).getByRole("button", { name, exact: true });
const list = (page, name) => page.getByRole("region", { name, exact: true });
// A module of the page, as the views use it.
const nav = (page, call, ...args) => page.evaluate(async ([call, args]) => (await import("/src/ui/nav.svelte.ts"))[call](...args), [call, args]);
const later = (page, hash) => page.waitForFunction((h) => location.hash === h, hash);

test("the parameter starts the new look, the browser keeps it, and the old look stays the default", async () => {
  const context = await browser.newContext(DESKTOP);
  const page = await context.newPage();
  await page.goto(base + "#/brief");
  await page.getByRole("navigation", { name: "Views" }).waitFor();
  const loaded = async () => (await page.evaluate(() => performance.getEntriesByType("resource").map((r) => new URL(r.name).pathname))).filter((p) => p.startsWith("/src/"));
  assert.ok(!(await loaded()).some((p) => p.startsWith("/src/ui/")), "The old look loads no file of the new one.");
  await page.goto(base + "?look=new#/brief");
  await places(page).waitFor();
  assert.ok(!(await loaded()).some((p) => p.startsWith("/src/views/") || p === "/src/tokens.css"), "The new look loads no view of the old one.");
  await page.goto("about:blank");
  await page.goto(base);
  await places(page).waitFor();
  await page.goto(base + "?look=old");
  await page.getByRole("navigation", { name: "Views" }).waitFor();
  await context.close();
});

test("desktop: the four places and Write, with the open place marked", async () => {
  const page = await start(DESKTOP);
  await places(page).waitFor();
  assert.deepEqual(await places(page).getByRole("button").allInnerTexts(), ["Brief", "Find", "Activity", "Write", "Settings"]);
  // The brief opened its first thing, and it keeps it. Settings opens its first page.
  await later(page, "#/brief/rules");
  for (const [name, hash] of [["Find", "#/find"], ["Activity", "#/activity"], ["Settings", "#/settings/mode"], ["Brief", "#/brief/rules"]]) {
    await place(page, name).click();
    await list(page, name).waitFor();
    assert.equal(await at(page), hash);
    assert.deepEqual(await places(page).locator("[aria-current]").allInnerTexts(), [name]);
  }
  // Write is a page over the place: the place stays open, and the list stays in view.
  await place(page, "Write").click();
  assert.equal(await at(page), "#/brief/write");
  assert.equal(await place(page, "Write").getAttribute("aria-current"), "page");
  assert.ok(await list(page, "Brief").isVisible());
  // The three parts stand side by side, and nothing scrolls sideways.
  const [rail, side, main] = await Promise.all([places(page), list(page, "Brief"), page.locator("main")].map((e) => e.boundingBox()));
  assert.equal(rail.x + rail.width, side.x);
  assert.equal(side.x + side.width, main.x);
  assert.equal(main.x + main.width, 1280);
  for (const part of [rail, side, main]) assert.deepEqual([part.y, part.height], [0, 800]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("desktop: a walk through a list adds no history, a page from a page does, and a place keeps its page", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  await list(page, "To do").waitFor();
  const before = await page.evaluate(() => history.length);
  for (const id of ["c-1", "c-2", "c-3"]) await nav(page, "pick", id);
  assert.equal(await at(page), "#/find/todo/c-3");
  assert.equal(await page.evaluate(() => history.length), before);
  assert.equal(await page.locator("main").getByRole("button").count(), 0, "A page that the list opened has no way back.");
  await nav(page, "called", "Send the contract");
  await nav(page, "open", "m-9");
  await page.locator("main").getByRole("button", { name: "Send the contract" }).click();
  await later(page, "#/find/todo/c-3");
  // The page of a place is still there after a visit to another place. A second press goes to the main list.
  await place(page, "Brief").click();
  await place(page, "Find").click();
  assert.equal(await at(page), "#/find/todo/c-3");
  await place(page, "Find").click();
  assert.equal(await at(page), "#/find");
  await place(page, "Find").click();
  // The browser goes the same way back.
  await page.goBack();
  await later(page, "#/find/todo/c-3");
  await list(page, "To do").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the way back holds after a page load, and an address with no trail goes to its list", async () => {
  const page = await start(DESKTOP, "#/find/todo/c-3");
  await nav(page, "open", "m-9");
  await nav(page, "open", "g-4", { place: "find", list: "topics" });
  await page.reload();
  // The title of the page before is not known after a load: the way back has the name of its place.
  await page.locator("main").getByRole("button", { name: "Find" }).click();
  await later(page, "#/find/todo/m-9");
  await page.locator("main .back").click();
  await later(page, "#/find/todo/c-3");
  await list(page, "To do").getByRole("button", { name: "Find" }).click();
  assert.equal(await at(page), "#/find");
  // A list that another place opened leads back to that place, with its page.
  await page.evaluate(() => (location.hash = "#/brief/c-9"));
  await list(page, "Brief").waitFor();
  await nav(page, "show", "reading", "find");
  await nav(page, "pick", "f-1");
  await page.reload();
  await list(page, "To read").getByRole("button", { name: "Brief" }).click();
  assert.equal(await at(page), "#/brief/c-9");
  await page.close();
});

test("the way back opens what its name says, after each walk", async () => {
  // Property: `back` opens the last page of the trail, or the list. A place that the person comes back to has its trail again.
  for (const options of [DESKTOP, PHONE]) {
    const page = await start(options, "#/brief");
    await places(page).waitFor();
    const wrong = await page.evaluate(async () => {
      const { nav, go, show, pick, open, up, back } = await import("/src/ui/nav.svelte.ts");
      const { address } = await import("/src/ui/route.ts");
      const wrong = [];
      let seed = 11;
      const any = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
      const steps = [];
      for (let i = 0; i < 600; i++) {
        const step = any(["go", "show", "pick", "pick", "open", "open", "up", "back", "back", "back"]);
        const from = address(nav);
        steps.push(step);
        if (step === "go") go(any(["brief", "find", "activity"]));
        else if (step === "show") show(any(["topics", "todo"]), "find");
        else if (step === "pick") pick(any(["c-1", "c-2", "c-3"]));
        else if (step === "open") open(any(["m-1", "m-2", "g-1", "c-1"]));
        else if (step === "up") up();
        else if (nav.page) {
          const to = nav.trail.at(-1) ?? address({ ...nav, page: "" });
          const trail = nav.trail.slice(0, -1);
          const gone = (nav.trail.length ? nav.below : nav.deep) && new Promise((done) => addEventListener("popstate", done, { once: true }));
          back();
          await gone;
          if (address(nav) !== to || location.hash !== to || String(nav.trail) !== String(trail)) wrong.push([from, to, location.hash, String(nav.trail), steps.slice(-6).join(" ")]);
        }
        if (nav.trail.includes(address(nav)) && step === "open" && nav.trail.at(-1) === address(nav)) wrong.push(["a page over itself", from]);
      }
      return wrong.slice(0, 3);
    });
    assert.deepEqual(wrong, []);
    await page.close();
  }
});

test("a place keeps the way back of its page, and a list keeps the page that opened it", async () => {
  const page = await start(DESKTOP, "#/find/todo/c-3");
  await nav(page, "open", "m-9");
  await place(page, "Brief").click();
  await place(page, "Find").click();
  assert.equal(await at(page), "#/find/todo/m-9");
  await page.locator("main .back").click();
  await later(page, "#/find/todo/c-3");
  await place(page, "Brief").click();
  await nav(page, "pick", "c-9");
  await nav(page, "open", "m-1");
  await nav(page, "show", "reading", "find");
  await list(page, "To read").getByRole("button", { name: "Brief" }).click();
  assert.equal(await at(page), "#/brief/m-1");
  await page.locator("main .back").click();
  await later(page, "#/brief/c-9");
  await page.close();
});

test("a reply and a draft are Write", async () => {
  for (const hash of ["#/write/t-4", "#/brief/write/d-9"]) {
    const page = await start(DESKTOP, hash);
    await place(page, "Write").click();
    assert.equal(await place(page, "Write").getAttribute("aria-current"), "page");
    assert.equal(await place(page, "Brief").getAttribute("aria-current"), "true");
    assert.match(await at(page), /^#\/brief\/write\/[td]-\d$/, "Write does not open an empty page over the reply.");
    await page.close();
  }
});

test("an old address and an address that is not valid change to the address of now", async () => {
  for (const [from, to] of [["#/item/c-4", "#/brief/c-4"], ["#/jobs/j-1", "#/activity/jobs/j-1"], ["#/%", "#/brief"], ["", "#/brief"]]) {
    const page = await start(DESKTOP, from);
    await later(page, to);
    // The Mac app and a notice open an address in the page that runs.
    await page.evaluate(() => (location.hash = "#/matters/g-4"));
    await list(page, "Topics").waitFor();
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("an address that the Mac app or a link sets opens its page, and a sign-in address loads the page again", async () => {
  const page = await start(DESKTOP, "#/find/todo/c-3");
  await places(page).waitFor();
  // Each of the two events is enough. A listener that is there before the app can take one away.
  await page.addInitScript(() => {
    for (const type of ["popstate", "hashchange"]) addEventListener(type, (e) => window.only && window.only !== type && e.stopImmediatePropagation());
  });
  await page.reload();
  await places(page).waitFor();
  for (const only of ["popstate", "hashchange", ""]) {
    await page.evaluate((only) => (window.only = only), only);
    await page.evaluate(() => (location.hash = "#/item/c-9"));
    await list(page, "Brief").waitFor();
    assert.equal(await at(page), "#/brief/c-9", "The address of the old look changes to the address of now.");
    await page.evaluate(() => (location.hash = "#/jobs/j-2"));
    await list(page, "Jobs").waitFor();
  }
  const codes = [];
  await page.route("**/api/session", (route) => (codes.push(route.request().postDataJSON().code), route.fulfill({ json: { token: "of-the-test" } })));
  await page.evaluate(() => ((window.before = true), (location.hash = "#code=abc")));
  await page.waitForFunction(() => !window.before);
  assert.deepEqual(codes, ["abc"], "Two events trade the code one time.");
  await places(page).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a part that is not built yet leads to the address of the old look that opened it", async () => {
  const page = await start(DESKTOP, "#/brief/declined");
  const door = page.locator("main").getByRole("link", { name: "Open it in the old look" });
  const sections = ["you_owe", "owed_to_you", "conversations", "signals", "feed", "declined"].map((s) => `#/brief/${s}`);
  // By a link in an open tab, and after a page load.
  for (const hash of [...sections, "#/item/c-3"]) {
    await page.evaluate((hash) => (location.hash = hash), hash);
    await page.waitForFunction((hash) => document.querySelector("main a")?.getAttribute("href") === `?look=old${hash}`, hash);
  }
  await page.reload();
  assert.equal(await door.getAttribute("href"), "?look=old#/item/c-3");
  await page.goto(base + "?look=new#/brief/declined");
  await page.reload();
  assert.equal(await door.getAttribute("href"), "?look=old#/brief/declined");
  // The next step in the new look has its own address.
  await nav(page, "open", "c-3");
  await page.waitForFunction(() => document.querySelector("main a")?.getAttribute("href") === "?look=old#/item/c-3");
  await page.goBack();
  await page.waitForFunction(() => document.querySelector("main a")?.getAttribute("href") === "?look=old#/brief/declined");
  await page.close();
});

test("phone: one part at a time, and the bar with the places", async () => {
  const page = await start(PHONE, "#/find/todo");
  await list(page, "To do").waitFor();
  assert.deepEqual(await places(page).getByRole("button").allInnerTexts(), ["Brief", "Find", "Activity", "Settings", "Write"]);
  assert.equal(await page.locator("main").count(), 0);
  await nav(page, "pick", "c-1");
  await page.locator("main").waitFor();
  assert.equal(await page.locator(".list").evaluate((e) => e.inert), true, "The list is under the open page: nobody can press it, and a screen reader does not read it.");
  // The next page takes the place of this one. One step back then shows the list.
  await nav(page, "pick", "c-2");
  assert.equal(await at(page), "#/find/todo/c-2");
  await page.goBack();
  await later(page, "#/find/todo");
  await nav(page, "pick", "c-1");
  await page.locator("main").getByRole("button", { name: "To do" }).tap();
  await later(page, "#/find/todo");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("each control is at least 44 px and nothing scrolls sideways, from 320 px on", async () => {
  for (const width of [320, 360, 390, 768, 880, 881, 1024]) {
    const page = await start({ ...PHONE, viewport: { width, height: 740 } }, "#/find/todo/c-1");
    await page.locator("main h1").waitFor();
    const cut = await page.evaluate(() => [...document.querySelectorAll("nav button")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.innerText));
    assert.deepEqual([await misfits(page), cut], [[], []], `${width} px`);
    await page.close();
  }
});

test("the Mac app has room for its window buttons", async () => {
  const page = await start(DESKTOP, "#/settings");
  await page.evaluate(() => (document.documentElement.dataset.shell = "mac"));
  const [rail, mark] = await Promise.all([places(page).boundingBox(), places(page).getByText("Iris").boundingBox()]);
  assert.ok(mark.y - rail.y >= 44, "The window buttons are 28 px high, 16 px from the top.");
  assert.ok((await page.locator("[data-tauri-drag-region]").count()) >= 3);
  await page.close();
});

test("another page of Iris does not stop the hold of a final step, and a reload sends nothing", async () => {
  const page = await start(DESKTOP, "#/brief/c-1");
  const sent = [];
  // The settings test the saved key of the AI, which changes nothing.
  page.on("request", (r) => r.method() === "POST" && !r.url().endsWith("/api/model/list") && sent.push(new URL(r.url()).pathname));
  const hold = (key) =>
    page.evaluate(async (key) => {
      const { hold } = await import("/src/ui/hold.svelte.ts");
      window.end = hold(key, () => fetch(`/api/${key}`, { method: "POST" }), String, 300);
    }, key);
  await hold("one");
  await nav(page, "go", "settings");
  await later(page, "#/settings/mode");
  await page.evaluate(() => window.end);
  assert.deepEqual(sent, ["/api/one"]);
  await hold("two");
  await page.reload();
  await page.waitForTimeout(600);
  assert.deepEqual(sent, ["/api/one"]);
  await page.close();
});

test("with no open page, the iris stands in the middle, above its words", async () => {
  for (const width of [900, 1280, 1920]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
    await page.goto(`${base}?look=new#/activity/jobs`);
    await page.getByRole("heading", { level: 1, name: "Pick one on the left." }).waitFor();
    const [room, eye, words] = await page.locator(".rest").evaluate((rest) => [rest, rest.querySelector(".eye"), rest.querySelector("h1")].map((e) => {
      const at = e.getBoundingClientRect();
      return Math.round(at.left + at.width / 2);
    }));
    assert.ok(Math.abs(room - eye) <= 1 && Math.abs(room - words) <= 1, `${width}: ${room} ${eye} ${words}`);
    await page.close();
  }
});

test("a title of a row and of the empty page does not end with one lone word", async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 800 }, reducedMotion: "reduce" });
  await page.goto(`${base}?look=new#/activity/jobs`);
  const words = page.getByRole("heading", { level: 1, name: "Pick one on the left." });
  await words.waitFor();
  /** The lines of this text, as the browser draws them. */
  const lines = (at) => at.evaluate((e) => {
    const text = e.firstChild, line = document.createRange(), all = [];
    let top = NaN;
    for (const { 0: word, index } of text.data.matchAll(/\S+/g)) {
      line.setStart(text, index);
      line.setEnd(text, index + word.length);
      const next = Math.round(line.getBoundingClientRect().top);
      if (next === top) all.push(`${all.pop()} ${word}`);
      else all.push(word);
      top = next;
    }
    return all;
  });
  assert.deepEqual(await lines(words), ["Pick one", "on the left."]);
  const title = page.locator(".list .row strong").first();
  await title.waitFor();
  // The room of the title when the chip says "Tomorrow".
  await title.evaluate((e) => ((e.textContent = "Review contract section 4"), (e.style.width = "188px")));
  assert.deepEqual(await lines(title), ["Review contract", "section 4"]);
  await page.close();
});

test("no page and no list says a time before the zone of the owner is there, and a status that does not come holds nothing back for long", async () => {
  // It is 5:00 PM of November 16 in Los Angeles, and 1:00 AM of the next day for the owner in London.
  const now = new Date("2026-11-17T01:00:00Z");
  for (const hash of ["#/activity/history/l-31", "#/find/m-9107", "#/brief", "#/brief/m-9107"]) {
    await Promise.all(["zone", "error", "never", ...(hash === "#/brief" ? ["zone, and no brief"] : [])].map(async (end) => {
      const page = await browser.newPage({ ...DESKTOP, timezoneId: "America/Los_Angeles" });
      page.setDefaultTimeout(5000);
      await page.clock.install({ time: now });
      let go;
      const held = new Promise((done) => (go = done));
      await page.route("**/api/status", async (route) => (await held, end.startsWith("zone") ? route.continue() : end === "error" ? route.fulfill({ status: 500, json: { error: "The store is busy." } }) : undefined));
      if (end === "zone, and no brief") await page.route("**/api/brief", (route) => route.fulfill({ status: 500, json: { error: "The store is busy." } }));
      await page.goto(`${base}?look=new${hash}`);
      await places(page).waitFor();
      // Without the wait for the zone, the other answers are on the page now.
      await new Promise((done) => setTimeout(done, 500));
      const text = () => page.locator("main, .list").allInnerTexts().then((all) => all.join(" "));
      assert.doesNotMatch(await text(), /\d (AM|PM)|Tomorrow|day\b|Nov/i, `${hash} says a time that can be wrong.`);
      assert.equal(await page.locator("main button, .list button").count(), 0, `${hash} has a step before the zone is there.`);
      assert.equal((await text()).trim(), hash.startsWith("#/brief") ? "Your brief comes now." : "", `${hash} shows only that it waits.`);
      go();
      if (end === "never") await page.clock.runFor(5100);
      if (end === "zone, and no brief") await page.locator(".list h1", { hasText: "Iris could not load your brief." }).waitFor();
      else await page.locator("main h1").first().waitFor();
      await page.locator(".list h1", { hasNotText: "Your brief comes now." }).waitFor();
      if (end === "zone" && hash.endsWith("l-31")) await page.locator("main", { hasText: "Today, 9:42 AM" }).waitFor();
      if (end === "zone" && hash.startsWith("#/brief")) await page.locator(".list", { hasText: "Tuesday, November 17" }).waitFor();
      await page.close();
    }));
  }
});
