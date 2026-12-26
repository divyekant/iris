// The mails that Iris keeps out, in the new look (src/ui/places/Held.svelte), on the fixtures dev server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { start: opens } = await serve("ui-held");
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const mail = (n) => ({ id: `m-${n}`, thread: `t-${n}`, date: "2031-01-01T00:00:00Z", received: "2026-11-17T06:20:00Z", from: { name: "Example Bank", address: `help${n}@examp1e-bank.example` }, subject: `Locked ${n}`, labels: [] });
/** The engine with `total.n` mails, m-1 the newest. */
const engine = (page, total) =>
  page.route("**/api/held?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    const from = Number(q.get("after")?.slice(2) ?? 0);
    const messages = Array.from({ length: Math.min(Number(q.get("limit")), total.n - from) }, (_, i) => mail(from + i + 1));
    total.asked?.push(route.request().url().split("?")[1]);
    return route.fulfill(json({ count: total.n, messages, next: from + messages.length < total.n ? messages.at(-1).id : null }));
  });
async function start(options, before) {
  const page = await opens(options);
  await before?.(page);
  await page.evaluate(() => (location.hash = "#/find/held"));
  await page.locator("main h1").and(page.locator(":not(:text('This part'))")).waitFor();
  return page;
}
const rows = (page) => page.locator("main button.old");
const button = (page, name) => page.getByRole("button", { name, exact: true });

test("the list has each dangerous mail with its address and not its name, and a mail that you let in leaves it", async () => {
  const page = await start(DESKTOP);
  await page.getByRole("heading", { name: "Four dangerous mails." }).waitFor();
  const words = await rows(page).evaluateAll((all) => all.map((r) => r.querySelector(".words").innerText.split("\n")));
  assert.deepEqual(words, [["help@examp1e-bank.example", "Your account is locked"], ["billing@northwlnd.example", "New bank details for the contract"], ["win@prize.example", "You won"], ["pay@northwlnd.example", "Pay this today"]]);
  // The second one says a day of 2031. The rows show when each mail came, and they are in this order.
  assert.deepEqual(await rows(page).locator("time").evaluateAll((all) => all.map((t) => t.dateTime.slice(0, 10))), ["2026-11-17", "2026-11-16", "2026-11-16", "2026-11-16"]);
  await rows(page).first().click();
  await page.waitForFunction(() => location.hash === "#/find/m-9101");
  await button(page, "Let it in").click();
  await page.getByText("You let this mail in").waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "Three dangerous mails." }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll("main button.old").length === 3);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a long list comes in parts, keeps its length on the way back, and the keyboard keeps its place", async () => {
  const total = { n: 70, asked: [] };
  const page = await start(PHONE, (p) => engine(p, total));
  await page.getByRole("heading", { name: "70 dangerous mails." }).waitFor();
  assert.equal(await rows(page).count(), 12);
  await button(page, "Show 50 more").press("Enter");
  await button(page, "Show 8 more").waitFor();
  // The button stays, and the new mails stand before it. So the keyboard goes back to the first new one.
  await page.waitForFunction(() => document.activeElement?.textContent.includes("Locked 13"));
  assert.equal(await rows(page).count(), 62);
  await rows(page).nth(40).click();
  await page.waitForFunction(() => location.hash === "#/find/m-41");
  await page.goBack();
  await button(page, "Show 8 more").waitFor();
  assert.equal(await rows(page).count(), 62);
  await button(page, "Show 8 more").press("Enter");
  await page.waitForFunction(() => document.querySelectorAll("main button.old").length === 70);
  await page.waitForFunction(() => document.activeElement?.textContent.includes("Locked 63"));
  assert.equal(await page.getByRole("button", { name: /^Show/ }).count(), 0);
  assert.deepEqual(await misfits(page), []);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Show more always shows older mails, and a mail that comes or leaves is right after a minute", async () => {
  let ids = Array.from({ length: 20 }, (_, i) => i + 1);
  const page = await start(DESKTOP, async (p) => {
    await p.clock.install();
    await p.route("**/api/held?*", (route) => {
      const q = new URL(route.request().url()).searchParams;
      const from = ids.indexOf(Number(q.get("after")?.slice(2))) + 1;
      const some = ids.slice(from, from + Number(q.get("limit")));
      return route.fulfill(json({ count: ids.length, messages: some.map(mail), next: from + some.length < ids.length ? `m-${some.at(-1)}` : null }));
    });
  });
  const shown = () => rows(page).evaluateAll((all) => all.map((r) => Number(/Locked (\d+)/.exec(r.textContent)[1])));
  assert.deepEqual(await shown(), ids.slice(0, 12));
  // A new mail comes, and another tab lets mail 3 in.
  ids = [99, ...ids.filter((id) => id !== 3)];
  await button(page, "Show 8 more").press("Enter");
  await page.waitForFunction(() => document.querySelectorAll("main button.old").length === 20);
  await page.waitForFunction(() => document.activeElement?.textContent.includes("Locked 13"));
  await page.clock.runFor(61_000);
  await page.waitForFunction(() => document.querySelector("main button.old").textContent.includes("Locked 99"));
  assert.deepEqual(await shown(), ids);
  ids = ids.filter((id) => id !== 99);
  await page.clock.runFor(61_000);
  await page.getByRole("heading", { name: "19 dangerous mails." }).waitFor();
  assert.deepEqual(await shown(), ids);
  // So many mails come that they fill each page. A press still shows the next older ones, and the keyboard goes to the first of them.
  ids = Array.from({ length: 80 }, (_, i) => i + 1);
  await page.reload();
  await button(page, "Show 50 more").focus();
  ids = [...Array.from({ length: 900 }, (_, i) => 1000 + i), ...ids];
  await page.keyboard.press("Enter");
  await page.locator("main button.old:focus", { hasText: "Locked 13" }).waitFor();
  assert.deepEqual(await shown(), ids.slice(900, 962));
  // The engine does not know the last mail any more: the list starts again at the newest one.
  await page.route("**/api/held?limit=50&after=*", (route) => route.fulfill(json({ error: "after is not the next value of a page" }, 400)));
  await button(page, "Show 50 more").click();
  await page.waitForFunction(() => document.querySelectorAll("main button.old").length === 112);
  assert.deepEqual(await shown(), ids.slice(0, 112));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the keyboard keeps its place when the list gets shorter during Show more", async () => {
  const total = { n: 20 };
  const page = await start(DESKTOP, (p) => engine(p, total));
  // Another tab lets the other eight in, and then each one.
  for (const [n, place] of [[12, "Locked 12"], [0, "No dangerous mail."]]) {
    total.n = 20;
    await page.reload();
    await button(page, "Show 8 more").focus();
    total.n = n;
    await page.keyboard.press("Enter");
    await page.waitForFunction((words) => !document.querySelector("main .note button") && document.activeElement !== document.body && document.activeElement?.textContent.includes(words), place);
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the brief leads to the dangerous mails of any age, with the count of the last 7 days", async () => {
  let week = 0;
  const page = await start(DESKTOP, async (p) => {
    await p.route("**/api/brief", async (route) => {
      const answer = await route.fetch();
      return route.fulfill(json({ ...(await answer.json()), hostile: week }));
    });
    await engine(p, { n: 3 });
  });
  for (const [now, words] of [[0, "Iris keeps dangerous mails out of your brief."], [1, "Iris kept 1 dangerous mail out of your brief in the last 7 days."], [3, "Iris kept 3 dangerous mails out of your brief in the last 7 days."]]) {
    week = now;
    await page.evaluate(() => (location.hash = "#/brief"));
    await page.reload();
    await page.locator(".foot", { hasText: words }).getByRole("button", { name: "See all" }).click();
    await page.getByRole("heading", { name: "Three dangerous mails." }).waitFor();
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a failed read of more mails says so and keeps the list", async () => {
  const total = { n: 20 };
  const page = await start(DESKTOP, (p) => engine(p, total));
  await page.route("**/api/held?limit=50&after=*", (route) => route.fulfill(json({ error: "The disk is full." }, 500)));
  await button(page, "Show 8 more").click();
  await page.getByRole("alert").getByText("The disk is full.").waitFor();
  assert.equal(await rows(page).count(), 12);
  await page.unroute("**/api/held?limit=50&after=*");
  await button(page, "Show 8 more").click();
  await page.waitForFunction(() => document.querySelectorAll("main button.old").length === 20);
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.close();
});

test("one mail, no mail and no answer have their own words", async () => {
  const total = { n: 1 };
  const page = await start(DESKTOP, (p) => engine(p, total));
  await page.getByRole("heading", { name: "One dangerous mail." }).waitFor();
  await page.getByText("Iris keeps it out of your brief.", { exact: true }).waitFor();
  await page.close();
  const none = await start(PHONE, (p) => engine(p, { n: 0 }));
  await none.getByRole("heading", { name: "No dangerous mail." }).waitFor();
  assert.equal(await rows(none).count(), 0);
  await none.close();
  const failed = await start(DESKTOP, (p) => p.route("**/api/held?*", (route) => route.fulfill(json({ error: "The store is locked." }, 500))));
  await failed.getByRole("heading", { name: "Iris cannot show this list now." }).waitFor();
  await failed.unroute("**/api/held?*");
  await button(failed, "Try again").click();
  await failed.getByRole("heading", { name: /^(Three|Four) dangerous mails\.$/ }).waitFor();
  await failed.close();
});
