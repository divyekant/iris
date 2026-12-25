// How much Iris helps, in the new look: the sentence, the bars and the measures behind the button.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, misfits, PHONE } from "./ui-page.mjs";
import { settings } from "./ui-settings.mjs";
import * as fixtures from "../dev/fixtures.ts";

const words = await load("/src/ui/measures.ts");
const start = await settings("ui-measures");
const TODAY = "2026-11-17";
/** The day `n` days before today. */
const ago = (n) => new Date(Date.parse(TODAY) - n * 86_400_000).toISOString().slice(0, 10);
/** Measures with these opens. The last is today, and null is a day with no use. */
const used = (opens, more = {}) => ({ ...fixtures.measures, today: TODAY, days: opens.map((n, i) => ({ day: ago(opens.length - 1 - i), opens: n })).filter((d) => d.opens !== null).reverse(), ...more });
const WEEKS = [9, 7, 8, null, 6, 5, 7, 4, 5, 3, 4, 2, 3, 2];

test("the sentence compares today with the first day of the bars on which you used Iris", () => {
  const good = " A low number is good: with a good brief, you seldom need the mail itself.";
  assert.equal(words.opening(used(WEEKS)), `You opened 2 mails today. On November 4 it was 9.${good}`);
  assert.equal(words.opening(used([4, null, 1])), `You opened 1 mail today. On November 15 it was 4.${good}`);
  assert.equal(words.opening(used([3, null])), `You opened no mail today. On November 16 it was 3.${good}`);
  // The first day has nothing to compare with, and a day before these bars does not count.
  assert.equal(words.opening(used([2])), `You opened 2 mails today.${good}`);
  assert.equal(words.opening(used([8, ...Array(13).fill(null), 2])), `You opened 2 mails today.${good}`);
});

test("the days with no use start after your first day, and today is not one of them", () => {
  assert.equal(words.away(used(WEEKS)), "On November 7 you did not open Iris.");
  assert.equal(words.away(used([1, null, null, 2])), "On November 15 and November 16 you did not open Iris.");
  assert.equal(words.away(used([1, null, null, null, null])), "On November 14, November 15 and November 16 you did not open Iris.");
  assert.equal(words.away(used([1, null, null, null, null, 2])), "On 4 of these days you did not open Iris.");
  for (const opens of [[1, 2, 3], [2], [], [5, null]]) assert.equal(words.away(used(opens)), "");
});

test("each measure is in one of the two lists, and each one says that it misses its target", () => {
  const { you, technical } = words.split(used(WEEKS, { memory: { rss_kib: 90_000, messages: 100 } }));
  assert.deepEqual(you.map((r) => [r.name, r.value, r.detail]), [
    ["Mails that you opened a day", "5", "On the 13 days of the bars on which you used Iris. Lower is better."],
    ["Days you used Iris", "13 of 14", "In the last 14 days. Target: each day. It misses the target."],
    ["Changes you approved as proposed", "47 of 50", "94%. Higher is better."],
    ["Changes that you undid", "1 of 48", "2%. Lower is better."],
  ]);
  assert.deepEqual(technical.map((r) => r.name), ["Time to the first brief", "Differences from your mail server", "Memory of the engine", "Sends without review after dangerous mail"]);
  assert.equal(technical[0].detail, "From the connect step on November 3. Target: 10 minutes or less.");
  assert.deepEqual(technical.map((r) => /It misses the target\.$/.test(r.detail)), [false, false, true, false]);
  assert.ok(!JSON.stringify([you, technical]).includes("hostile"));
  // An account can be at Outlook or at another server. With and without a check, no row names Gmail.
  for (const mirror of [[], [{ account: "me@outlook.example", checked: null, differences: null, complete: false, skipped: null, stopped: false }], fixtures.measures.mirror]) {
    const all = words.split(used(WEEKS, { mirror }));
    assert.ok(!JSON.stringify(all).includes("Gmail"));
    if (!mirror.some((m) => m.checked)) assert.equal(all.technical[1].detail, "Run iris mirror verify to compare the mirror with your mail server. Target: zero.");
  }
});

test("the usual number of mails counts only the days on which you used Iris", () => {
  const mean = (opens) => words.split(used(opens)).you.filter((r) => r.name === "Mails that you opened a day").map((r) => [r.value, r.detail]);
  assert.deepEqual(mean([4, null, 1]), [["2.5", "On the 2 days of the bars on which you used Iris. Lower is better."]]);
  assert.deepEqual(mean([3]), [["3", "On the day of the bars on which you used Iris. Lower is better."]]);
  // With no use, the measure stays on the page, and it has no number.
  assert.deepEqual(mean([]), [["Not yet", "No use on the days of the bars. Lower is better."]]);
});

test("the page shows a bar for each day, and the technical measures come with a press", async () => {
  const page = await start(DESKTOP, "#/settings/measures", { measures: used(WEEKS, { memory: { rss_kib: 90_000, messages: 100 } }) });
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

test("today is the day that the engine gives, also when the browser has another date", async () => {
  // It is November 17 for the owner, and November 16 in this browser.
  const measures = { ...fixtures.measures, today: "2026-11-17", days: [{ day: "2026-11-17", opens: 2 }, { day: "2026-11-16", opens: 5 }, { day: "2026-11-14", opens: 7 }] };
  const page = await start({ ...DESKTOP, timezoneId: "America/New_York" }, "", {});
  await page.clock.setFixedTime(new Date("2026-11-16T20:00:00Z"));
  await page.route("**/api/measures", (route) => route.fulfill({ json: measures }));
  for (const look of ["new", "old"]) {
    await page.goto(new URL(`/?look=${look}#/measures`, page.url()).href);
    await page.getByText(look === "new" ? "You opened 2 mails today. On November 14 it was 7." : "You opened 2 source mails today.").waitFor();
    if (look === "new") await page.getByText("On November 15 you did not open Iris.").waitFor();
    const label = await page.getByRole("img", { name: look === "new" ? /^Mails that you opened/ : /^Source mail opened/ }).getAttribute("aria-label");
    assert.match(label, look === "new" ? /November 4: no use.*November 14: 7, November 15: no use, November 16: 5, November 17: 2\.$/ : /: 4 Nov, no use;.*14 Nov, 7; 15 Nov, no use; 16 Nov, 5; 17 Nov, 2\.$/);
  }
  await page.close();
});

test("before the first brief, the page does not say that a brief is there", () => {
  const text = words.opening(used([null], { first_brief: null }));
  assert.equal(text, "You opened no mail today. A low number is good: with a good brief, you seldom need the mail itself.");
});

test("a page that stays open after midnight shows the new day with no use, and not with zero mails", async () => {
  let measures = used([4, 2]);
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/measures", { measures: () => measures });
  await page.getByText("You opened 2 mails today.").waitFor();
  // Nobody uses the page, so the engine has no use for the new day.
  measures = { ...measures, today: "2026-11-18" };
  await page.clock.fastForward(61_000);
  await page.getByText("You opened no mail today.").waitFor();
  const bars = page.getByRole("img", { name: /November 16: 4, November 17: 2, November 18: no use\.$/ });
  assert.equal(await bars.locator("span").last().locator("i.none").count(), 1);
  await page.close();
});

test("measures that Iris cannot read have a way to try again", async () => {
  let bad = true;
  const page = await start(DESKTOP, "#/settings/measures", { measures: () => (bad ? [500, { error: "The store is busy." }] : used([1, 2])) });
  await page.getByText("Iris could not read its measures").waitFor();
  bad = false;
  await page.locator(".pane").getByRole("button", { name: "Try again" }).click();
  await page.getByText("You opened 2 mails today.").waitFor();
  await page.close();
});

test("the page fits a small phone, also with large numbers and with no use before today", async () => {
  const cases = [used(WEEKS.map((n) => n && n * 12_345)), used([], { undo: { applied: 1_234_567, undone: 1_234_566 } })];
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
