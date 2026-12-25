// How much Iris helps, in the new look: the sentence, the bars and the measures behind the button.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, misfits, PHONE } from "./ui-page.mjs";
import { settings } from "./ui-settings.mjs";
import * as fixtures from "../dev/fixtures.ts";

const words = await load("/src/ui/measures.ts");
const { localDay } = await load("/src/measures.ts");
const start = await settings("ui-measures");
const NOW = new Date(2026, 10, 17, 9, 5);
/** The day `n` days before `now`. */
const ago = (n, now = NOW) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
/** Measures with these opens. The last is today, and null is a day with no use. */
const used = (opens, now = NOW, more = {}) => ({ ...fixtures.measures, days: opens.map((n, i) => ({ day: ago(opens.length - 1 - i, now), opens: n })).filter((d) => d.opens !== null).reverse(), ...more });
const WEEKS = [9, 7, 8, null, 6, 5, 7, 4, 5, 3, 4, 2, 3, 2];

test("the sentence compares today with the first day of the bars on which you used Iris", () => {
  const good = " A low number is good: with a good brief, you seldom need the mail itself.";
  assert.equal(words.opening(used(WEEKS), NOW), `You opened 2 mails today. On November 4 it was 9.${good}`);
  assert.equal(words.opening(used([4, null, 1]), NOW), `You opened 1 mail today. On November 15 it was 4.${good}`);
  assert.equal(words.opening(used([3, null]), NOW), `You opened no mail today. On November 16 it was 3.${good}`);
  // The first day has nothing to compare with, and a day before these bars does not count.
  assert.equal(words.opening(used([2]), NOW), `You opened 2 mails today.${good}`);
  assert.equal(words.opening(used([8, ...Array(13).fill(null), 2]), NOW), `You opened 2 mails today.${good}`);
});

test("the days with no use start after your first day, and today is not one of them", () => {
  assert.equal(words.away(used(WEEKS), NOW), "On November 7 you did not open Iris.");
  assert.equal(words.away(used([1, null, null, 2]), NOW), "On November 15 and November 16 you did not open Iris.");
  assert.equal(words.away(used([1, null, null, null, null]), NOW), "On November 14, November 15 and November 16 you did not open Iris.");
  assert.equal(words.away(used([1, null, null, null, null, 2]), NOW), "On 4 of these days you did not open Iris.");
  for (const opens of [[1, 2, 3], [2], [], [5, null]]) assert.equal(words.away(used(opens), NOW), "");
});

test("each measure is in one of the two lists, and each one says that it misses its target", () => {
  const { you, technical } = words.split(used(WEEKS, NOW, { memory: { rss_kib: 90_000, messages: 100 } }), NOW);
  assert.deepEqual(you.map((r) => [r.name, r.value, r.detail]), [
    ["Days you used Iris", "13 of 14", "In the last 14 days. Target: each day. It misses the target."],
    ["Changes you approved as proposed", "47 of 50", "94%. Higher is better."],
    ["Changes that you undid", "1 of 48", "2%. Lower is better."],
  ]);
  assert.deepEqual(technical.map((r) => r.name), ["Time to the first brief", "Differences from Gmail", "Memory of the engine", "Sends without review after dangerous mail"]);
  assert.equal(technical[0].detail, "From the connect step on November 3. Target: 10 minutes or less.");
  assert.deepEqual(technical.map((r) => /It misses the target\.$/.test(r.detail)), [false, false, true, false]);
  assert.ok(!JSON.stringify([you, technical]).includes("hostile"));
});

test("the page shows a bar for each day, and the technical measures come with a press", async () => {
  const now = new Date();
  const page = await start(DESKTOP, "#/settings/measures", { measures: used(WEEKS, now, { memory: { rss_kib: 90_000, messages: 100 } }) });
  await page.getByText("You opened 2 mails today.").waitFor();
  const bars = page.getByRole("img", { name: /^Mails that you opened on each day\./ });
  const label = await bars.getAttribute("aria-label");
  assert.equal(label.match(/: \d+/g).length, 13);
  assert.equal(label.match(/: no use/g).length, 1);
  // The heights follow the numbers, and a day with no use is not a bar.
  const heights = await bars.locator("i").evaluateAll((all) => all.map((i) => Math.round(i.getBoundingClientRect().height)));
  assert.deepEqual(heights, WEEKS.map((n) => (n === null ? 4 : Math.round((n / 9) * 168))));
  // Two numbers show. Another one shows below the pointer.
  const seen = () => bars.locator("b").evaluateAll((all) => all.filter((b) => getComputedStyle(b).opacity === "1").map((b) => b.textContent));
  assert.deepEqual(await seen(), ["9", "2"]);
  await bars.locator("span").nth(4).hover({ position: { x: 4, y: 4 } });
  await page.waitForFunction(() => [...document.querySelectorAll(".bars b")].filter((b) => getComputedStyle(b).opacity === "1").length === 3);
  assert.deepEqual(await seen(), ["9", "6", "2"]);

  // The keyboard shows each number.
  await page.mouse.move(0, 0);
  await page.keyboard.press("Tab");
  await bars.focus();
  await page.waitForFunction(() => [...document.querySelectorAll(".bars b")].every((b) => getComputedStyle(b).opacity === "1"));
  assert.deepEqual(await seen(), WEEKS.filter((n) => n !== null).map(String));
  await page.locator(".bars span b").first().evaluate(() => document.activeElement.blur());

  assert.equal(await page.getByText("Memory of the engine").count(), 0);
  await page.getByText("One of them misses its target.").waitFor();
  await page.getByRole("button", { name: "Show the technical ones" }).click();
  await page.getByText("Memory of the engine").waitFor();
  const shut = page.getByRole("button", { name: "Hide the technical ones" });
  assert.equal(await shut.getAttribute("aria-expanded"), "true");
  assert.ok(await shut.evaluate((b) => b === document.activeElement));
  await shut.click();
  await page.getByText("Memory of the engine").waitFor({ state: "detached" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("each day is the day of the owner, also when the browser has another date", async () => {
  // It is November 17 in Tokyo, and November 16 in New York.
  const now = new Date("2026-11-16T20:00:00Z");
  const measures = { ...fixtures.measures, days: [{ day: "2026-11-17", opens: 2 }, { day: "2026-11-16", opens: 5 }, { day: "2026-11-14", opens: 7 }] };
  const page = await start({ ...DESKTOP, timezoneId: "America/New_York" }, "", {});
  await page.clock.setFixedTime(now);
  await page.route("**/api/status", (route) => route.fulfill({ json: { ...fixtures.status, time_zone: "Asia/Tokyo" } }));
  await page.route("**/api/measures", (route) => route.fulfill({ json: measures }));
  const asked = page.waitForRequest("**/api/measures");
  await page.goto(new URL("/?look=new#/settings/measures", page.url()).href);
  await page.getByText("You opened 2 mails today. On November 14 it was 7.").waitFor();
  await page.getByText("On November 15 you did not open Iris.").waitFor();
  assert.match(await page.getByRole("img", { name: /^Mails that you opened/ }).getAttribute("aria-label"), /November 4: no use.*November 14: 7, November 15: no use, November 16: 5, November 17: 2\.$/);
  assert.equal((await asked).headers()["x-iris-day"], "2026-11-17");
  // The first requests of a page load come before the status. They have the day of the owner too, also in the old look.
  for (const look of ["new", "old"]) {
    const days = [];
    const note = (r) => new URL(r.url()).pathname.startsWith("/api/") && days.push(r.headers()["x-iris-day"]);
    page.on("request", note);
    await page.goto(new URL(`/?look=${look}&again#/${look === "old" ? "" : "settings/"}measures`, page.url()).href);
    await page.getByRole("img", { name: look === "old" ? /^Source mail opened/ : /^Mails that you opened/ }).waitFor();
    page.off("request", note);
    assert.ok(days.length > 1);
    assert.deepEqual([...new Set(days)], ["2026-11-17"], look);
  }
  await page.close();
});

test("before the first brief, the page does not say that a brief is there", () => {
  const text = words.opening(used([null], NOW, { first_brief: null }), NOW);
  assert.equal(text, "You opened no mail today. A low number is good: with a good brief, you seldom need the mail itself.");
});

test("measures that Iris cannot read have a way to try again", async () => {
  let bad = true;
  const page = await start(DESKTOP, "#/settings/measures", { measures: () => (bad ? [500, { error: "The store is busy." }] : used([1, 2], new Date())) });
  await page.getByText("Iris could not read its measures").waitFor();
  bad = false;
  await page.locator(".pane").getByRole("button", { name: "Try again" }).click();
  await page.getByText("You opened 2 mails today.").waitFor();
  await page.close();
});

test("the page fits a small phone, also with large numbers and with no use before today", async () => {
  const now = new Date();
  const cases = [used(WEEKS.map((n) => n && n * 12_345), now), used([], now, { undo: { applied: 1_234_567, undone: 1_234_566 } })];
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }])
    for (const measures of cases) {
      const page = await start({ ...PHONE, viewport }, "#/settings/measures", { measures });
      await page.getByRole("button", { name: "Show the technical ones" }).tap();
      await page.getByText("Memory of the engine").waitFor();
      // The button grows back after the press.
      await page.waitForFunction(() => !document.querySelector(".btn:active") && !document.getAnimations().length);
      assert.deepEqual(await misfits(page), [], String(viewport.width));
      await page.close();
    }
});
