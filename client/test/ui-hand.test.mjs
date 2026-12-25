// A finger on the phone in headless Chromium: the push of a row, the push and the pull of a page, and what Iris says after.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, PHONE, serve } from "./ui-page.mjs";

const { start: open } = await serve("ui-hand");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const row = (page, id) => page.locator(`[data-k="r:${id}"]`);
const title = (page) => page.locator("main h1").innerText();
const notice = (page) => page.locator(".notice:not(.ghost *)");
/** The page does not move any more. While it still rolls after a push, the browser keeps the finger for itself. */
const still = (part) => part.evaluate((e) => new Promise((done) => {
  let [top, n] = [e.scrollTop, 0];
  const look = () => ((n = e.scrollTop === top ? n + 1 : 0), (top = e.scrollTop), n > 12 ? done() : requestAnimationFrame(look));
  look();
}));
const says = (page, text) => notice(page).filter({ hasText: text }).waitFor();

async function start(hash, options = {}) {
  const page = await open({ ...PHONE, ...options }, hash, "dev/parts.html");
  await page.locator(".roll").waitFor();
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
  return page;
}

test("a push of a row to the right is Done, to the left is Later, and Undo brings the row back", async () => {
  const page = await start("#/brief");
  for (const [x, lane, said] of [[130, "Done", "Done"], [-130, "Later", "Back tomorrow"]]) {
    await page.push(row(page, "c-2"), x, 4, { hold: true });
    assert.equal(await row(page, "c-2").locator(".lane").innerText(), lane);
    assert.equal(await row(page, "c-2").evaluate((e) => e.classList.contains("far")), true);
    await page.lift();
    await row(page, "c-2").waitFor({ state: "detached" });
    await says(page, said);
    assert.equal(await page.locator("main").count(), 0, "A push is not a press.");
    await notice(page).getByRole("button", { name: "Undo" }).tap();
    await row(page, "c-2").waitFor();
    assert.equal(await notice(page).count(), 0);
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with less motion, a row and a page go with the finger, and nothing moves by itself", async () => {
  const page = await start("#/brief");
  const place = (part) => part.evaluate((e) => [getComputedStyle(e).transform, document.getAnimations().length]);
  const c2 = row(page, "c-2").locator(".row");
  await page.push(c2, 60, 0, { hold: true });
  assert.deepEqual(await place(c2), ["matrix(1, 0, 0, 1, 60, 0)", 0]);
  await page.lift();
  assert.deepEqual(await place(c2), ["none", 0]);
  await c2.tap();
  await page.push(page.locator("main .scroll"), 0, 60, { hold: true });
  assert.deepEqual(await place(page.locator("main")), ["matrix(1, 0, 0, 1, 0, 60)", 0]);
  await page.lift();
  assert.deepEqual(await place(page.locator("main")), ["none", 0]);
  await page.close();
});

test("each row that you push away has its Undo, also when you push the next one at once", async () => {
  const page = await start("#/brief");
  for (const [id, x] of [["c-2", 130], ["v-1", -130]]) {
    await page.push(row(page, id), x, 4);
    await row(page, id).waitFor({ state: "detached" });
  }
  await says(page, "Dinner on Thursday?");
  await button(page, "Undo").tap();
  await row(page, "v-1").waitFor();
  await says(page, "Review contract section 4");
  await button(page, "Undo").tap();
  await row(page, "c-2").waitFor();
  assert.equal(await notice(page).count(), 0);
  // Trouble takes no Undo away, and it stays after the others go.
  await page.push(row(page, "c-2"), 130, 4);
  await page.push(row(page, "c-4"), 130, 4);
  await says(page, "Iris could not save that");
  await notice(page).getByRole("button", { name: "Close" }).tap();
  await button(page, "Undo").tap();
  await row(page, "c-2").waitFor();
  await page.close();
});

test("a push that is short, that goes up, that starts at the side of the window, or that a second finger joins does nothing", async () => {
  const page = await start("#/brief");
  const at = await row(page, "c-2").boundingBox();
  const y = at.y + 20;
  for (const [from, dx, dy, more] of [[[200, y], 80, 0], [[200, y], 40, -120], [[10, y], 150, 0], [[380, y], -150, 0], [[200, y], 140, 0, { second: true }]]) {
    await page.push(from, dx, dy, more);
    await page.waitForFunction(() => !document.querySelector("[data-lane]"));
    assert.equal(await row(page, "c-2").locator(".row").evaluate((e) => getComputedStyle(e).transform), "none");
    assert.equal(await notice(page).count(), 0);
    assert.equal(await page.locator("main").count(), 0);
  }
  // A thing that needs an answer has no Done, and says so.
  for (const id of ["c-1", "v-1"]) {
    await page.push(row(page, id), 250, 0, { hold: true });
    assert.equal(await row(page, id).locator(".lane").innerText(), "Needs your answer");
    await page.lift();
    await page.waitForFunction(() => !document.querySelector("[data-lane]"));
    await row(page, id).waitFor();
  }
  await page.push(row(page, "c-1"), -140, 0);
  await says(page, "Back tomorrow");
  await page.close();
});

test("a row whose step fails comes back, and the trouble stays until you close it", async () => {
  const page = await start("#/brief");
  await page.push(row(page, "c-4"), 140, 0);
  assert.equal(await row(page, "c-4").locator(".lane").innerText(), "Done", "The row waits for the engine.");
  await says(page, "Iris could not save that");
  await page.waitForFunction(() => !document.querySelector("[data-lane]"));
  // Another notice takes its place for a time, and then the trouble is there again.
  await page.push(row(page, "c-2"), 140, 0);
  await says(page, "Review contract section 4");
  await button(page, "Close").tap();
  await says(page, "Iris could not save that");
  await button(page, "Close").tap();
  await notice(page).waitFor({ state: "detached" });
  // "Try again" takes the same step again.
  await page.push(row(page, "c-4"), -140, 0);
  await says(page, "Iris could not save that");
  await button(page, "Try again").tap();
  await row(page, "c-4").waitFor({ state: "detached" });
  await says(page, "Back tomorrow");
  await page.close();
});

test("a row whose step breaks at once comes back too, and it can move again", async () => {
  const page = await start("#/brief");
  await page.evaluate(() => {
    const push = (window.push = Array.prototype.push);
    Array.prototype.push = function (...all) {
      if (all[0] === "c-2") throw new Error("broken");
      return push.apply(this, all);
    };
  });
  await page.push(row(page, "c-2"), 140, 0);
  await page.waitForFunction(() => !document.querySelector("[data-lane]"));
  assert.equal(await row(page, "c-2").locator(".row").evaluate((e) => getComputedStyle(e).transform), "none");
  await page.evaluate(() => (Array.prototype.push = window.push) && null);
  await page.push(row(page, "c-2"), 140, 0);
  await row(page, "c-2").waitFor({ state: "detached" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the buttons of a page end like the push of its row: the row is gone from the list", async () => {
  const page = await start("#/brief");
  await row(page, "c-2").locator(".row").tap();
  await button(page, "Done").tap();
  await page.locator("main").getByText("You marked it as done").waitFor();
  await page.goBack();
  await row(page, "c-2").waitFor({ state: "detached" });
  await row(page, "v-1").locator(".row").tap();
  await button(page, "Later").tap();
  await page.getByRole("button", { name: /^Tomorrow/ }).tap();
  await page.goBack();
  await row(page, "v-1").waitFor({ state: "detached" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a push of a page brings the next thing or the one before, and the arrows do the same", async () => {
  const page = await start("#/brief/c-1");
  const page1 = page.locator("main .scroll");
  const spot = () => page.locator(".strip .spot p").evaluate((e) => e.textContent.replace(/\s+/g, " ").trim());
  assert.equal(await spot(), "1 of 2");
  await page.push(page1, 130, 0);
  assert.equal(await title(page), "Send the signed form for the office", "There is nothing before the first one.");
  await page.push(page1, -130, 0);
  assert.equal(await title(page), "Review contract section 4");
  assert.equal(await spot(), "2 of 2");
  assert.equal(await button(page, "The next one").isDisabled(), true);
  await page.push(page1, 130, 0);
  assert.equal(await title(page), "Send the signed form for the office");
  await button(page, "The next one").tap();
  assert.equal(await title(page), "Review contract section 4");
  await button(page, "Brief").tap();
  await page.locator("main").waitFor({ state: "detached" });
  // The rows of one group only, and one that you answered.
  await row(page, "v-1").locator(".row").tap();
  assert.equal(await spot(), "Can wait, 1 of 3");
  await button(page, "The next one").tap();
  assert.equal(await spot(), "2 left");
  // A page from a page is not a step of this way.
  await page.getByRole("button", { name: "Northwind contract" }).last().tap();
  await page.getByRole("heading", { level: 1, name: "The thing g-1" }).waitFor();
  assert.equal(await page.locator(".spot").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a pull at the top of a page closes the sheet, and further down the page scrolls", async () => {
  const page = await start("#/brief");
  const scroll = page.locator("main .scroll");
  await row(page, "c-1").locator(".row").tap();
  await scroll.waitFor();
  await page.push(scroll, 0, 60);
  assert.equal(await page.locator("main").evaluate((e) => e.style.transform), "", "A short pull does nothing.");
  await page.push(scroll, 0, -200);
  await page.waitForFunction(() => document.querySelector("main .scroll").scrollTop > 100);
  await page.push(scroll, 0, 60);
  assert.equal(await page.locator("main").count(), 1);
  await still(scroll);
  await scroll.evaluate((e) => (e.scrollTop = 0));
  await still(scroll);
  await page.push(scroll, 0, 160);
  await page.locator("main").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => location.hash), "#/brief");
  // The strip is a handle too. The list is free at once, also when one page is over another one.
  await row(page, "c-1").locator(".row").tap();
  await page.evaluate(async () => (await import("/src/ui/nav.svelte.ts")).open("g-1"));
  await page.getByRole("heading", { level: 1, name: "The thing g-1" }).waitFor();
  await page.push([200, 24], 0, 160);
  await page.locator("main").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => location.hash), "#/brief");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the browser: Back never opens a closed page, and Forward opens it again with its way back, for each way in and each way out", async () => {
  const nav = (page, name, ...args) => page.evaluate(async ([name, args]) => (await import("/src/ui/nav.svelte.ts"))[name](...args), [name, args]);
  const hash = (page) => page.evaluate(() => location.hash);
  const press = (page, way) => page.evaluate((way) => new Promise((done) => (addEventListener("popstate", () => setTimeout(done, 50), { once: true }), history[way]())), way);
  /** A step inside Iris that can go through the history of the browser. */
  const go = async (page, name, to) => (await nav(page, name), await page.waitForFunction((to) => location.hash === to, to), await page.waitForTimeout(20));
  // From the list, or directly from a notice of the computer.
  for (const look of [PHONE, DESKTOP]) for (const first of ["#/brief", "#/brief/c-1"]) {
    // A pull (`shut`) closes all pages, and Back closes the last page of a walk.
    for (const [out, ...steps] of [["shut", "open"], ["shut", "open", "open"], ["shut", "open", "pick"], ["back", "open", "pick"], ["back", "pick"], ["back"]]) {
      const page = await start(first, look);
      const name = `${look === PHONE ? "phone" : "desktop"}, ${first}, ${steps}, ${out}`;
      await page.evaluate((hash) => (history.replaceState(null, "", "#/settings"), (location.hash = hash)), first);
      if (first === "#/brief") await nav(page, "pick", "c-1");
      await page.locator("main").waitFor();
      for (const [i, step] of steps.entries()) await nav(page, step, ["g-1", "v-1"][i]);
      await go(page, out, "#/brief");
      // Forward opens the closed pages again. From each of them, the way back is the one that its button names.
      let ahead = 0;
      for (; await page.evaluate(() => navigation.canGoForward); ahead++) {
        await press(page, "forward");
        assert.notEqual(await hash(page), "#/brief", name);
        const under = await page.evaluate(async () => (await import("/src/ui/nav.svelte.ts")).nav.trail.at(-1));
        if (await page.evaluate(() => navigation.canGoForward)) continue;
        await go(page, "back", under ?? "#/brief");
        if (under) await go(page, "shut", "#/brief");
        ahead++;
        break;
      }
      assert.equal(ahead > 0, look === PHONE && first === "#/brief" || steps.includes("open"), name);
      await press(page, "back");
      // On the desktop, the settings open their first page by themselves.
      assert.match(await hash(page), /^#\/settings(\/mode)?$/, `${name}: no closed page comes back.`);
      assert.deepEqual(page.errors, []);
      await page.close();
    }
  }
});

test("a tap with a finger that slips a little is still a tap", async () => {
  const page = await start("#/brief/c-1");
  // The browser hides small steps from the page on some phones and not on others, so the events come from here.
  const stops = await page.evaluate(() => {
    const at = document.querySelector("main .scroll");
    const send = (type, x, y) => {
      const touches = type === "touchend" ? [] : [new Touch({ identifier: 1, target: at, clientX: 200 + x, clientY: 300 + y })];
      const e = new TouchEvent(type, { touches, bubbles: true, cancelable: true });
      at.dispatchEvent(e);
      return e.defaultPrevented;
    };
    return [[0, 1], [0, 8], [5, 6], [8, 0], [0, 12], [12, 0]].map(([x, y]) => {
      send("touchstart", 0, 0);
      const stopped = send("touchmove", x, y);
      send("touchend");
      return stopped;
    });
  });
  assert.deepEqual(stops, [false, false, false, false, true, true]);
  await page.close();
});

test("a notice goes by itself, but not while you are at it, and the keyboard goes back to where it was", async () => {
  const page = await start("#/brief", { ...DESKTOP, isMobile: false });
  await page.clock.install();
  const tell = (undo) => page.evaluate(async (undo) => (await import("/src/ui/notice.svelte.ts")).tell({ text: "Back tomorrow", undo: undo ? () => {} : undefined }), undo);
  await row(page, "c-2").locator(".row").focus();
  await tell(false);
  await page.clock.runFor(3900);
  assert.equal(await notice(page).count(), 1);
  await page.clock.runFor(200);
  assert.equal(await notice(page).count(), 0);
  await tell(true);
  await page.clock.runFor(5000);
  await button(page, "Undo").focus();
  await page.clock.runFor(60_000);
  assert.equal(await notice(page).count(), 1);
  // The pointer leaves, and the keyboard is still there. Then the keyboard leaves, and the pointer is there.
  await notice(page).hover();
  await page.mouse.move(5, 5);
  await page.clock.runFor(60_000);
  assert.equal(await notice(page).count(), 1, "The keyboard is on Undo.");
  await notice(page).hover();
  await row(page, "c-2").locator(".row").focus();
  await page.clock.runFor(60_000);
  assert.equal(await notice(page).count(), 1, "The pointer is on the notice.");
  await page.mouse.move(5, 5);
  await page.clock.runFor(6900);
  assert.equal(await notice(page).count(), 1);
  await button(page, "Undo").focus();
  await page.keyboard.press("Enter");
  assert.equal(await notice(page).count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.closest("[data-k]").dataset.k), "r:c-2");
  await page.close();
});

test("each trouble stays until the person closes it or takes its step, whatever comes after it", async () => {
  const page = await start("#/brief");
  const tell = (about, more = {}) => page.evaluate(async ([about, more]) => (await import("/src/ui/notice.svelte.ts")).tell({ text: "Iris could not save that", about, bad: true, step: { label: "Try again", act: () => (window.again ??= []).push(about) }, ...more }), [about, more]);
  const now = () => notice(page).locator("p").innerText().then((t) => t.split("\n").at(-1));
  await tell("The first");
  await tell("The second");
  await tell("The row", { text: "Done", bad: false });
  // The same trouble again is one notice.
  await tell("The first");
  assert.equal(await now(), "The first");
  await button(page, "Try again").tap();
  assert.equal(await now(), "The second", "Its step ends the first trouble, and not the other one.");
  await button(page, "Try again").tap();
  assert.equal(await notice(page).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.again), ["The first", "The second"]);
  await page.close();
});

test("a notice covers no answer of the page and not the bar of the phone", async () => {
  for (const [options, hash] of [[{ ...DESKTOP, isMobile: false }, "#/brief/c-3"], [{ viewport: { width: 1000, height: 700 }, isMobile: false }, "#/brief/c-3"], [{ viewport: { width: 320, height: 640 } }, "#/brief/c-3"], [{}, "#/brief/c-2"]]) {
    const page = await start(hash, options);
    await page.evaluate(async () => (await import("/src/ui/notice.svelte.ts")).tell({ text: "Iris could not save that", about: "A thing with a name that is so long that it does not fit in one line", bad: true, undo: () => {}, step: { label: "Try again", act: () => {} } }));
    const over = () => page.evaluate(() => {
      const a = document.querySelector(".notice").getBoundingClientRect();
      if (a.left < 0 || a.right > innerWidth || a.top < 0 || a.bottom > innerHeight) return "It leaves the window.";
      return [...document.querySelectorAll(".answers, .dock")].filter((e) => { const b = e.getBoundingClientRect(); return b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top; }).map((e) => e.className).join();
    });
    assert.equal(await over(), "", JSON.stringify(options));
    if (hash === "#/brief/c-2") {
      await button(page, "Reply").tap();
      assert.equal(await over(), "", "The field is open.");
    }
    await page.close();
  }
});
