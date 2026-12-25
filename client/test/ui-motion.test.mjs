// The motion of the new look in headless Chromium, on the page dev/parts.html of the dev server.
// A test stops the clock of all animations, so it sees the same frame on each computer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, PHONE, serve } from "./ui-page.mjs";

const { start: open } = await serve("ui-motion");
const MOVES = { reducedMotion: "no-preference" };
const start = async (options, hash) => {
  const page = await open({ ...options, ...MOVES }, hash, "dev/parts.html");
  await page.locator("main article, .list h1").first().waitFor();
  // The motion of a change stands still at its first frame until `end` lets it run.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    window.runs = [];
    Element.prototype.animate = function (...args) {
      const run = animate.apply(this, args);
      run.pause();
      window.runs.push(run);
      return run;
    };
    window.end = async () => {
      for (const run of window.runs) run.finish();
      window.runs = [];
      await new Promise((done) => setTimeout(done, 20));
    };
  });
  return page;
};
const button = (page, name) => page.locator("button:not(.ghost button, [inert] button)").filter({ hasText: name }).first();
const press = (page, name) => button(page, name).dispatchEvent("click");
const count = (page, query) => page.locator(query).count();
const runs = (page) => page.evaluate(() => window.runs.length);
/** Where the first line of each part with these words stands. */
const tops = (page, words) => page.evaluate((words) => words.map((w) => {
  const found = [...document.querySelectorAll("h1, h2, p, b, strong, button")].filter((e) => !e.closest(".ghost") && e.textContent.trim().startsWith(w)).at(-1);
  return found && Math.round(found.getBoundingClientRect().top);
}), words);

test("the first frame of a change shows each part where it stood, and the last frame where it belongs", async () => {
  const page = await start(DESKTOP, "#/brief/c-3");
  const words = ["Four things", "Sign in to Gmail", "Topics", "Northwind contract", "The thing c-3", "Legal changed", "Check this first", "Line 3"];
  const old = await tops(page, words);
  await press(page, "Approve");
  assert.deepEqual(await tops(page, words), old, "Nothing jumps when the answer opens.");
  assert.match(await page.evaluate(() => getComputedStyle(document.querySelector("[data-k=res]")).clipPath), /100%/, "The answer opens like a drawer.");
  await page.evaluate(() => window.end());
  const [, , , , title, first] = await tops(page, words);
  assert.equal(title, old[4]);
  assert.ok(first > old[5] + 40, "The answer pushes the page down.");
  await press(page, "Undo");
  assert.equal((await tops(page, words))[5], first);
  await page.evaluate(() => window.end());
  assert.deepEqual(await tops(page, words), old);
  assert.equal(await count(page, ".ghost"), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a thing that is done leaves the list to the right, and the rows below close the gap", async () => {
  const page = await start(DESKTOP, "#/brief/c-3");
  await press(page, "Approve");
  await page.evaluate(() => window.end());
  const below = ["Sign in to Gmail", "Topics", "To read"];
  const old = await tops(page, below);
  await press(page, "Next");
  assert.deepEqual(await tops(page, below), old);
  const way = await page.evaluate(() => [...document.querySelectorAll(".list .ghost")].map((e) => [e.textContent.includes("Maria Ruiz"), e.getAnimations()[0].effect.getKeyframes().at(-1).transform]));
  assert.deepEqual(way, [[true, "translateX(40%)"]]);
  await page.evaluate(() => window.end());
  assert.ok((await tops(page, below)).every((y, i) => y < old[i] - 40));
  assert.equal(await count(page, ".ghost"), 0);
  await page.close();
});

test("a part that leaves cannot be pressed or read, and it takes no name from a part that stays", async () => {
  const page = await start(PHONE, "#/brief/j-1");
  assert.ok((await count(page, "main input[type=radio]:checked")) > 0);
  await page.evaluate(async () => (await import("/src/ui/nav.svelte.ts")).open("j-1", { list: "" }));
  await page.evaluate(async () => (await import("/src/ui/nav.svelte.ts")).open("c-1"));
  const ghost = await page.evaluate(() => [...document.querySelectorAll(".ghost")].map((e) => [e.inert, e.getAttribute("aria-hidden"), e.querySelectorAll("[id], [name], [data-k], [role]").length]));
  assert.deepEqual(ghost, [[true, "true", 0]]);
  await page.evaluate(() => window.end());
  assert.equal(await count(page, ".ghost"), 0);
  await page.close();
});

test("phone: a page is a sheet that comes from below and goes back there, and the next page comes from the side", async () => {
  const page = await start(PHONE, "#/brief");
  const pane = () => page.locator("main.pane").evaluate((e) => getComputedStyle(e).transform);
  const scroll = () => page.locator("main .scroll:not(.ghost *)").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).e);
  await press(page, "Review contract section 4");
  assert.equal(await pane(), "matrix(1, 0, 0, 1, 0, 844)");
  await page.evaluate(() => window.end());
  assert.equal(await pane(), "none");
  await press(page, "Northwind contract");
  assert.equal(await scroll(), 390, "A step on comes from the right.");
  await page.evaluate(() => window.end());
  await page.evaluate(() => new Promise((done) => (addEventListener("popstate", () => setTimeout(done, 20)), history.back())));
  assert.equal(await scroll(), -390, "A step back comes from the left.");
  await page.evaluate(() => window.end());
  await page.evaluate(() => new Promise((done) => (addEventListener("popstate", () => setTimeout(done, 20)), history.back())));
  assert.equal(await count(page, "main:not(.ghost *)"), 0);
  assert.equal(await count(page, ".app > .ghost"), 1, "The sheet is still there while it goes down.");
  await page.evaluate(() => window.end());
  assert.equal(await count(page, ".ghost"), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("phone: a sheet that still goes down is not the open page, so each next sheet comes from below and goes back there", async () => {
  const page = await start(PHONE, "#/brief");
  const back = () => page.evaluate(() => new Promise((done) => (addEventListener("popstate", () => setTimeout(done, 20), { once: true }), history.back())));
  const down = () => page.evaluate(() => [...document.querySelectorAll(".app > .ghost")].map((e) => [e.querySelectorAll("main.pane").length, e.getAnimations()[0].effect.getKeyframes().at(-1).transform]));
  await press(page, "Review contract section 4");
  await page.evaluate(() => window.end());
  await back();
  assert.deepEqual(await down(), [[1, "translateY(100%)"]]);
  await press(page, "Dinner on Thursday");
  assert.equal(await page.locator("main.pane:not(.ghost *)").evaluate((e) => getComputedStyle(e).transform), "matrix(1, 0, 0, 1, 0, 844)");
  await back();
  assert.deepEqual(await down(), [[1, "translateY(100%)"], [1, "translateY(100%)"]]);
  await page.evaluate(() => window.end());
  assert.deepEqual([await count(page, ".ghost"), await count(page, "main.pane")], [0, 0]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Next goes through all things of the sample list, and each row leaves when its thing is done", async () => {
  const page = await start(DESKTOP, "#/brief/c-4");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const list = () => page.evaluate(() => [location.hash.slice(8), document.querySelectorAll(".roll .row").length]);
  const [, rows] = await list();
  const seen = [];
  for (let at = "c-4"; at; [at] = await list()) {
    seen.push(at);
    if (at === "c-2" || at === "c-4") await press(page, "Done");
    else await press(page, "Approve");
    await press(page, "Next");
    assert.deepEqual((await list())[1], rows - seen.length, `The row of ${at} is gone.`);
  }
  assert.deepEqual(seen, ["c-4", "g-1", "s-1", "c-1", "c-2", "v-1", "c-3"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the second press of a double press does not reach the new words of the main button", async () => {
  const page = await start(DESKTOP, "#/brief/c-3");
  await button(page, "Approve").dblclick();
  await page.getByText("You approved it").waitFor();
  assert.equal(await page.evaluate(() => location.hash), "#/brief/c-3", "The press did not go on to the next thing.");
  await page.evaluate(() => window.end());
  await button(page, "Next").click();
  assert.equal(await page.evaluate(() => location.hash), "#/brief/c-4", "One press after it does.");
  await page.close();
});

test("a person who asked for less motion gets the same screens with no motion", async () => {
  const page = await start(DESKTOP, "#/brief/c-3");
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const name of ["Approve", "Next", "More", "To read", "Dinner on Thursday"]) await press(page, name);
  assert.equal(await page.getByRole("heading", { level: 1, name: "The thing v-1" }).count(), 1);
  assert.deepEqual([await runs(page), await count(page, ".ghost")], [0, 0]);
  await page.close();
});

test("a fault in the motion does not stop the change", async () => {
  const page = await start(DESKTOP, "#/brief/c-3");
  await page.evaluate(() => (Element.prototype.animate = () => { throw new Error("no motion"); }));
  await press(page, "Approve");
  await page.getByText("You approved it").waitFor();
  await press(page, "Next");
  assert.equal(await page.evaluate(() => location.hash), "#/brief/c-4");
  assert.deepEqual(page.errors, []);
  await page.close();
});
