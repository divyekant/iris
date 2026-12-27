// What Iris did by the rules, what the rules hide, and the changes to check, in headless Chromium (card R6-39).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";
import * as fixtures from "../dev/fixtures.ts";

const { browser, base } = await serve("ui-handled-page");
const NOW = new Date("2026-11-17T10:00:00Z");
const action = (n, more = {}) => ({ changeset: `cs-${n}`, revision: 1, n: 1, verb: "archive", args: {}, messages: 12, state: "applied", rule: 5, policy: 3, why: null, reason: "Rule 5 (Old newsletters) allows archive.", at: "2026-11-17T07:00:00Z", ledger: `l-${n}`, ...more });
const entry = (id, more = {}) => ({
  id, verb: "trash", args: {}, state: "failed", at: "2026-11-16T14:10:00Z", error: null, messages: 1, changed: 0, unknown: 1, returned: 0, items: 0, title: null, changeset: "cs-1",
  author: { kind: "person", name: null, job: null, goal: null }, decided_by: "person", rule: null, policy: null, reason: null, why: null, can_undo: false, undo_open: false, undone_by: null, undo_of: null, skipped: 0, tried: 0, retry: false, ...more,
});
const mail = (n, gmail = { account: "me+x@example.com", thread: `g${n}` }) => ({ id: `m-${n}`, thread: `t-${n}`, gone: false, received: "2026-11-15T08:00:00Z", from: { name: `Shop ${n}`, address: `s${n}@example.com` }, subject: `Offer ${n}`, labels: [], gmail });
const unsure = (entries, messages = entries.length, more = {}) => ({ unconfirmed: { entries, messages, more: 0, waiting: 0, ...more } });

async function start(options, hash, answers) {
  const page = await browser.newPage(options);
  page.errors = [];
  page.posts = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.clock.install({ time: NOW });
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/", "");
    if (route.request().method() === "POST") page.posts.push([path, route.request().postDataJSON()]);
    const answer = answers[path];
    if (answer === undefined) return route.continue();
    if (answer === "lost") return route.abort();
    const body = typeof answer === "function" ? answer(url.searchParams) : path === "brief" ? { ...fixtures.brief, ...answer } : answer;
    return route.fulfill({ status: body.error ? 500 : 200, json: body });
  });
  await page.goto(`${base}${hash}`);
  return page;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
const title = (page, name) => page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
const rows = (page) => page.locator("[data-k^='m:']").evaluateAll((all) => all.map((r) => r.innerText.replace(/\s*\n\s*/g, " | ")));
const end = async (page) => (assert.deepEqual(page.errors, []), page.close());

test("what Iris did by the rules, day by day, and each change that started has its page", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const page = await start(options, "#/activity/handled", {
      handled: { count: 3, next: null, actions: [action(3, { verb: "label", args: { label: "Receipts" }, messages: 6, reason: "Rule 6 (Receipts) allows label." }), action(2), action(1, { state: "approved", ledger: null, at: "2026-11-16T07:00:00Z" })] },
    });
    await title(page, "What your rules decided");
    await page.locator("[data-k='m:hidden']").waitFor();
    assert.deepEqual(await rows(page), ["Added “Receipts” to 6 mails | Your rule “Receipts”, 7:00 AM", "Archived 12 mails | Your rule “Old newsletters”, 7:00 AM", "Archive 12 mails | Your rule “Old newsletters”, 7:00 AM | Waits", "4 things hidden from your brief | By your rules"]);
    assert.equal(await page.getByRole("button", { name: /^Archive 12 mails/ }).isDisabled(), true);
    assert.deepEqual(await misfits(page), []);
    await page.getByRole("button", { name: /^Archived 12 mails/ }).click();
    await page.waitForFunction(() => location.hash.endsWith("/l-2"));
    await end(page);
  }
});

test("an action that waits gets its page when Iris starts it, and a new one waits for a press", async () => {
  const [first, late] = [action(1, { state: "approved", ledger: null }), action(2, { state: "denied", ledger: null, messages: 2, rule: 1, reason: "Rule 1 (Block shops) denies archive." })];
  const answers = { "brief/hidden": { count: 0, items: [], next: null }, handled: { count: 2, next: null, actions: [late, first] } };
  const page = await start(DESKTOP, "#/activity/handled", answers);
  // No action is done, so the page does not say that Iris handled mail.
  await title(page, "What your rules decided");
  await page.locator("[data-k='m:cs-1/1/1']").waitFor();
  assert.equal((await rows(page))[0], "Archive 2 mails | Your rule “Block shops”, 7:00 AM | Not done");
  const row = (id) => page.locator(`[data-k='m:${id}'] button`);
  assert.equal(await row("cs-1/1/1").isDisabled(), true);
  answers.handled = { count: 3, next: null, actions: [action(3, { messages: 7 }), late, { ...first, ledger: "l-1" }] };
  await page.clock.runFor(11_000);
  await row("l-1").waitFor();
  assert.equal((await rows(page)).length, 2);
  await button(page, "The list changed. Show the new one").click();
  await page.locator("[data-k='m:l-3']").waitFor();
  assert.deepEqual((await rows(page)).map((r) => r.split(" | ")[2]), [undefined, "Not done", "Started"]);
  await row("l-1").click();
  await page.waitForFunction(() => location.hash.endsWith("/l-1"));
  await end(page);
});

test("a row that the list of now does not have says no old words, and each read stays short", async () => {
  const waits = action(9, { state: "approved", ledger: null, verb: "close", title: "Pay the invoice", items: 1 });
  let all = [waits];
  const asked = [];
  const page = await start(DESKTOP, "#/activity/handled", { handled: (q) => (asked.push([q.get("limit"), q.get("after")]), { count: all.length, actions: all.slice(0, Number(q.get("limit"))), next: all.length > Number(q.get("limit")) ? "9" : null }) });
  await page.getByText("Pay the invoice").waitFor();
  // The action goes to the review, and a first sync brings a lot of new ones.
  all = Array.from({ length: 900 }, (_, n) => action(1000 - n));
  // Three times, because a read by the clock waits for the read before it.
  for (let i = 0; i < 3; i++) await page.clock.runFor(10_500);
  await page.getByText("This moved or changed").waitFor();
  assert.equal(await page.getByText("Pay the invoice").count() + await page.getByText("Waits", { exact: true }).count(), 0);
  assert.equal((await rows(page)).filter((r) => r.startsWith("Arch")).length, 0);
  assert.ok(asked.length > 2 && asked.every(([limit, after]) => limit === "50" && !after), JSON.stringify(asked));
  await button(page, "The list changed. Show the new one").click();
  await page.locator("[data-k='m:l-1000']").waitFor();
  assert.equal(await page.getByText("This moved or changed").count(), 0);
  await end(page);
});

test("the page of what the rules decided follows the count of the hidden things", async () => {
  const answers = { handled: { count: 1, next: null, actions: [action(1)] }, "brief/hidden": { count: 4, items: [], next: null } };
  const page = await start(PHONE, "#/activity/handled", answers);
  await page.locator("[data-k='m:hidden']").getByText("4 things hidden from your brief").waitFor();
  answers["brief/hidden"] = { count: 3, items: [], next: null };
  await page.clock.runFor(11_000);
  await page.locator("[data-k='m:hidden']").getByText("3 things hidden from your brief").waitFor();
  await end(page);
});

test("with nothing done, the page says so and leads to the rules", async () => {
  const page = await start(DESKTOP, "#/activity/handled", { handled: { count: 0, next: null, actions: [] }, "brief/hidden": { count: 0, items: [], next: null } });
  await title(page, "Iris did nothing without you yet.");
  await button(page, "See your rules").click();
  await page.waitForFunction(() => location.hash.endsWith("/rules"));
  await end(page);
});

test("what the rules hide: with one rule it stands beside the page, and with more each row has its own", async () => {
  const items = fixtures.hidden;
  const page = await start(PHONE, "#/activity/hidden", {});
  await title(page, "4 things hidden from your brief");
  assert.equal((await rows(page))[0], "DW | Dana Whitfield | Review contract section 4");
  await button(page, "Your rule “Hide Acme Deals”").click();
  await page.waitForFunction(() => location.hash.endsWith("/rule/2"));
  await end(page);
  const two = [items[0], { ...items[1], attention: { state: "hidden", rule: 7, reason: "Hidden by rule 7: Quiet: shops" } }];
  const other = await start(DESKTOP, "#/activity/hidden", { "brief/hidden": { count: 2, items: two, next: null } });
  await title(other, "2 things hidden from your brief");
  assert.deepEqual(await rows(other), ["DW | Dana Whitfield | Review contract section 4. Your rule “Hide Acme Deals”", "AC | Alex Chen | SDK examples. Your rule “Quiet: shops”"]);
  await end(other);
});

test("what the rules hide: a change of the list waits for a press, and a thing that left says no old words", async () => {
  const [a, b, c] = fixtures.hidden.map((item, n) => ({ ...item, title: `Thing ${n}` }));
  const answers = { "brief/hidden": { count: 2, items: [b, c], next: null, duplicates: { [b.id]: ["c-900"] } } };
  const show = (page) => button(page, "The list changed. Show the new one").click();
  const page = await start(DESKTOP, "#/activity/hidden", answers);
  await title(page, "2 things hidden from your brief");
  // The mail of the first one is dangerous now, or no rule hides it any more. The engine does not say which.
  answers["brief/hidden"] = { count: 2, items: [a, c], next: null };
  await page.clock.runFor(11_000);
  await title(page, "What your rules hide");
  assert.equal(await page.getByText("Thing 1").count(), 0);
  assert.match((await rows(page))[0], /^This moved or changed/);
  assert.equal((await rows(page)).length, 2);
  await show(page);
  await title(page, "2 things hidden from your brief");
  await page.locator(`[data-k='m:${a.id}']`).waitFor();
  answers["brief/hidden"] = { count: 0, items: [], next: null };
  await page.clock.runFor(11_000);
  await title(page, "What your rules hide");
  await show(page);
  await title(page, "Your rules hide nothing now.");
  // The page says "nothing" only while it is true.
  answers["brief/hidden"] = { count: 1, items: [b], next: null };
  await page.clock.runFor(11_000);
  await title(page, "What your rules hide");
  await show(page);
  await title(page, "1 thing hidden from your brief");
  await end(page);
});

test("a change that Iris could not confirm during the answer asks again", async () => {
  const answers = { brief: unsure(["l-50"]) };
  for (const n of [50, 51]) Object.assign(answers, { [`ledger/l-${n}`]: entry(`l-${n}`), [`ledger/l-${n}/unknown`]: { messages: [mail(n)], next: null } });
  answers["ledger/unconfirmed/dismiss"] = () => ((answers.brief = unsure(["l-51"])), { dismissed: 1 });
  const page = await start(DESKTOP, "#/brief/check", answers);
  await button(page, "I looked at it").click();
  await page.locator("[data-k='m:m-51']").waitFor();
  await title(page, "Check 1 mail in your mailbox");
  await page.locator(".list [data-k='r:check']").getByText("Iris could not confirm a change").waitFor();
  assert.equal(await page.locator(".list [data-k='r:check']").getByText("You looked at it").count(), 0);
  await end(page);
});

test("a change that Iris cannot read does not hide the others, and the person can try again", async () => {
  const answers = { brief: unsure(["l-50", "l-51"]), "ledger/unconfirmed/dismiss": { dismissed: 1 } };
  for (const n of [50, 51]) Object.assign(answers, { [`ledger/l-${n}`]: entry(`l-${n}`), [`ledger/l-${n}/unknown`]: { messages: [mail(n)], next: null } });
  answers["ledger/l-50/unknown"] = { error: "The store is busy." };
  const page = await start(PHONE, "#/brief/check", answers);
  await page.locator("[data-k='m:m-51']").waitFor();
  await page.getByText("The store is busy.").waitFor();
  assert.deepEqual(await misfits(page), []);
  // The answer is only for the change that the person sees.
  await button(page, "I looked at this one").click();
  await title(page, "Check 1 mail in your mailbox");
  assert.deepEqual(page.posts, [["ledger/unconfirmed/dismiss", { entries: ["l-51"] }]]);
  answers["ledger/l-50/unknown"] = { messages: [mail(50)], next: null };
  await button(page, "Try again").click();
  await page.locator("[data-k='m:m-50']").waitFor();
  assert.equal(await page.getByText("The store is busy.").count(), 0);
  await end(page);
});

test("one mail to check opens at Gmail, and I looked at it takes it out of the brief", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const answers = { brief: unsure(["l-50"]), "ledger/l-50": entry("l-50"), "ledger/l-50/unknown": { messages: [mail(1)], next: null }, "ledger/unconfirmed/dismiss": { dismissed: 1 } };
    const page = await start(options, "#/brief/check", answers);
    await title(page, "Check 1 mail in your mailbox");
    await page.getByText("Gmail did not answer when Iris wanted to move 1 mail to the trash. Look if it changed.").waitFor();
    const way = page.getByRole("link", { name: "Open it in Gmail" });
    assert.equal(await way.getAttribute("href"), "https://mail.google.com/mail/?authuser=me%2Bx%40example.com#all/g1");
    assert.equal(await way.getAttribute("target"), "_blank");
    assert.deepEqual(await misfits(page), []);
    answers.brief = unsure([]);
    await button(page, "I looked at it").click();
    await title(page, "You checked your mailbox");
    // The row in the brief says the answer, and the page has the way to the next thing.
    if (options === DESKTOP) await page.locator(".list [data-k='r:check']").getByText("You looked at it").waitFor();
    await button(page, "Next").click();
    await page.waitForFunction(() => location.hash !== "#/brief/check");
    assert.deepEqual(page.posts, [["ledger/unconfirmed/dismiss", { entries: ["l-50"] }]]);
    await end(page);
  }
});

test("an answer is only for the changes on the page, and a change that Iris still checks waits", async () => {
  const ids = ["l-9", "l-8", "l-7", "l-6", "l-5", "l-4"];
  const answers = { brief: unsure(ids, 7, { waiting: 2 }), "ledger/unconfirmed/dismiss": { dismissed: 5 } };
  for (const [n, id] of ids.entries()) {
    answers[`ledger/${id}`] = entry(id, n ? {} : { messages: 3, unknown: 2 });
    answers[`ledger/${id}/unknown`] = { messages: n ? [mail(n + 10, null)] : [mail(1), mail(2)], next: null };
  }
  const page = await start(DESKTOP, "#/brief/check", answers);
  await title(page, "Check 9 mails in your mailbox");
  await page.getByText("Gmail did not answer when Iris wanted to move 3 mails to the trash. Look if these changed.").waitFor();
  assert.equal(await page.getByRole("link", { name: "Gmail" }).count(), 2);
  assert.equal(await page.getByText("Your mailbox did not answer").count(), 4);
  assert.equal(await page.getByText("Iris has no link to it, so look in your mail app.").count(), 4);
  await page.getByText("Iris still checks 2 mails.").waitFor();
  // The engine sends the old brief one time more. What the person looked at does not come back.
  await button(page, "I looked at these 6").click();
  await title(page, "Check 3 mails in your mailbox");
  assert.deepEqual(page.posts, [["ledger/unconfirmed/dismiss", { entries: ids.slice(0, 5) }]]);
  await page.locator("[data-k='m:m-15']").waitFor();
  answers["ledger/unconfirmed/dismiss"] = { error: "The store is locked." };
  await button(page, "I looked at this one").click();
  await page.getByText("The store is locked.").first().waitFor();
  await title(page, "Check 3 mails in your mailbox");
  await end(page);
});

test("a mail to check opens in Outlook, and a mailbox with no web address says where to look", async () => {
  const outlook = (n) => ({ ...mail(n, null), outlook: `https://outlook.example/${n}` });
  for (const options of [DESKTOP, PHONE]) {
    const answers = { brief: unsure(["l-50"]), "ledger/l-50": entry("l-50"), "ledger/l-50/unknown": { messages: [outlook(1)], next: null } };
    const page = await start(options, "#/brief/check", answers);
    await page.getByText("Outlook did not answer when Iris wanted to move 1 mail to the trash. Look if it changed.", { exact: true }).waitFor();
    const way = page.getByRole("link", { name: "Open it in Outlook" });
    assert.equal(await way.getAttribute("href"), "https://outlook.example/1");
    assert.equal(await way.getAttribute("target"), "_blank");
    assert.deepEqual(await misfits(page), []);
    // More than one mail: each row has its own way.
    answers["ledger/l-50"] = entry("l-50", { messages: 2, unknown: 2 });
    answers["ledger/l-50/unknown"] = { messages: [outlook(1), outlook(2)], next: null };
    answers.brief = unsure(["l-50"], 2);
    await page.reload();
    const each = page.locator("[data-k='m:m-2']").getByRole("link", { name: "Outlook" });
    assert.equal(await each.getAttribute("href"), "https://outlook.example/2");
    assert.deepEqual(await misfits(page), []);
    // Outlook gave no address for one of them.
    answers["ledger/l-50/unknown"] = { messages: [outlook(1), mail(2, null)], next: null };
    await page.reload();
    await page.getByText("Look if these changed. If a mail has no link here, look for it in your mail app.").waitFor();
    assert.equal(await page.getByRole("link", { name: "Outlook" }).count(), 1);
    assert.deepEqual(await misfits(page), []);
    // IMAP has no web address, so there is no button, and the page says where to look.
    answers["ledger/l-50/unknown"] = { messages: [mail(1, null), mail(2, null)], next: null };
    await page.reload();
    await page.getByText("Your mailbox did not answer when Iris wanted to move 2 mails to the trash. Look if these changed. Iris has no link to them, so look in your mail app.").waitFor();
    assert.equal(await page.getByRole("link", { name: /Gmail|Outlook/ }).count(), 0);
    assert.deepEqual(await misfits(page), []);
    // The first 12 of 13 mails have no address. The words are right for the last one too, before and after it comes.
    answers.brief = unsure(["l-50"], 13);
    answers["ledger/l-50"] = entry("l-50", { messages: 13, unknown: 13 });
    answers["ledger/l-50/unknown"] = { messages: Array.from({ length: 12 }, (_, n) => mail(n + 1, null)), next: "m-12" };
    await page.reload();
    await page.getByText("Look if these changed. If a mail has no link here, look for it in your mail app.").waitFor();
    // The first 12 have one, and nothing says that the last one has it too.
    answers["ledger/l-50/unknown"] = { messages: Array.from({ length: 12 }, (_, n) => outlook(n + 1)), next: "m-12" };
    await page.reload();
    await page.getByText("Outlook did not answer when Iris wanted to move 13 mails to the trash. Look if these changed. If a mail has no link here, look for it in your mail app.").waitFor();
    await end(page);
  }
});

test("a state action of a rule names its thing, not the mails that it comes from", async () => {
  const close = (n, more) => action(n, { verb: "close", reason: "Rule 6 (Paid) allows close.", messages: 1, items: 1, title: "Pay the invoice", ...more });
  const page = await start(DESKTOP, "#/activity/handled", { "brief/hidden": { count: 0, items: [], next: null }, handled: { count: 3, next: null, actions: [close(3), close(2, { messages: 0, title: null }), close(1, { items: 4, messages: 2 })] } });
  await page.locator("[data-k='m:l-3']").waitFor();
  assert.deepEqual((await rows(page)).map((r) => r.split(" | ")[0]), ["Marked “Pay the invoice” as done", "Marked 1 thing as done", "Marked 4 things as done"]);
  await end(page);
});

test("a change with many mails to check shows more of them on the page", async () => {
  const all = Array.from({ length: 30 }, (_, n) => mail(n + 1));
  const read = [];
  const page = await start(PHONE, "#/brief/check", {
    brief: unsure(["l-50"], 30),
    "ledger/l-50": entry("l-50", { messages: 900, changed: 870, unknown: 30 }),
    "ledger/l-50/unknown": (q) => {
      read.push(q.get("after"));
      const from = q.get("after") ? all.findIndex((m) => m.id === q.get("after")) + 1 : 0;
      return { messages: all.slice(from, from + 12), next: from + 12 < 30 ? all[from + 11].id : null };
    },
  });
  await title(page, "Check 30 mails in your mailbox");
  const wait = (n) => page.waitForFunction((n) => document.querySelectorAll("[data-k^='m:']").length === n, n);
  await wait(12);
  // The answer is for the full change, so the button has its number while some mails are not on the page.
  assert.equal(await button(page, "I looked at all 30").count(), 1);
  await button(page, "Show more").click();
  await wait(24);
  await button(page, "Show more").click();
  await wait(30);
  assert.equal(await button(page, "Show more").count(), 0);
  assert.equal(await button(page, "I looked at them").count(), 1);
  assert.deepEqual(read, [null, "m-12", "m-24"]);
  assert.deepEqual(await misfits(page), []);
  await end(page);
});

test("the page reads again while Iris still checks, and shows the mails when the check ends", async () => {
  const answers = { brief: unsure([], 0, { waiting: 2 }), "ledger/l-50": entry("l-50", { messages: 2, unknown: 2 }), "ledger/l-50/unknown": { messages: [mail(1), mail(2)], next: null } };
  const page = await start(DESKTOP, "#/brief/check", answers);
  await page.getByText("Iris still checks 2 mails.").waitFor();
  answers.brief = unsure(["l-50"], 2);
  await page.clock.runFor(11_000);
  await page.locator("[data-k='m:m-2']").waitFor();
  await button(page, "I looked at them").waitFor();
  await end(page);
});

test("the page is done only when no older change waits, also when the next read fails", async () => {
  // The brief names 200 changes at most. `more` counts the older ones, and `older` their mails.
  const ids = Array.from({ length: 200 }, (_, n) => `l-${300 - n}`);
  const answers = { brief: unsure(ids, 200, { more: 2, older: 11 }), "ledger/unconfirmed/dismiss": { dismissed: 200 } };
  for (const id of [...ids, "l-9", "l-8"]) Object.assign(answers, { [`ledger/${id}`]: entry(id, id === "l-9" ? { messages: 10, unknown: 10 } : {}), [`ledger/${id}/unknown`]: { messages: Array.from({ length: id === "l-9" ? 10 : 1 }, (_, n) => mail(Number(id.slice(2)) + 1000 * n)), next: null } });
  const page = await start(PHONE, "#/brief/check", answers);
  await title(page, "Check 211 mails in your mailbox");
  for (let n = 0; n < 39; n++) await button(page, "Show more").last().click();
  await page.locator("[data-k='m:m-101']").waitFor();
  answers.brief = { error: "The store is busy." };
  await button(page, "I looked at these 200").click();
  await title(page, "Check 11 mails in your mailbox");
  await page.getByText("Iris could not read the older changes. The store is busy.").waitFor();
  assert.equal(await page.getByText("You checked your mailbox").count(), 0);
  assert.deepEqual(await misfits(page), []);
  // The page reads again alone, and the person does not have to wait for that.
  answers.brief = unsure(["l-9", "l-8"], 11);
  await button(page, "Try again").click();
  await page.locator("[data-k='m:m-8']").waitFor();
  await title(page, "Check 11 mails in your mailbox");
  answers.brief = { error: "The store is busy." };
  await button(page, "I looked at them").click();
  await title(page, "You checked your mailbox");
  await end(page);
});

test("an answer that got lost: the page shows what the engine has", async () => {
  const answers = { brief: unsure(["l-50"]), "ledger/l-50": entry("l-50"), "ledger/l-50/unknown": { messages: [mail(1)], next: null }, "ledger/unconfirmed/dismiss": "lost" };
  const page = await start(DESKTOP, "#/brief/check", answers);
  await button(page, "I looked at it").click();
  await page.getByText("Iris does not know if this is stored.").waitFor();
  await title(page, "Check 1 mail in your mailbox");
  // Now the engine stored it before the answer got lost.
  await page.route("**/api/ledger/unconfirmed/dismiss", (route) => ((answers.brief = unsure([])), route.abort()));
  await button(page, "I looked at it").click();
  await title(page, "You checked your mailbox");
  assert.equal(await page.getByText("Iris does not know").count(), 0);
  await end(page);
});

test("a mail to check that is not in Iris any more can still be in the mailbox, and a dangerous one keeps its words", async () => {
  const bad = mail(2);
  const page = await start(PHONE, "#/brief/check", { brief: unsure(["l-50"], 2), "ledger/l-50": entry("l-50", { messages: 2, unknown: 2 }), "ledger/l-50/unknown": { messages: [{ id: "m-1", gone: true, gmail: { account: "me@example.com", thread: "g1" } }, { ...bad, hostile: true }], next: null } });
  await page.locator("[data-k='m:m-2']").waitFor();
  const [gone, danger] = await rows(page);
  assert.equal(gone, "This mail is not in Iris any more | Look for it in your mailbox | Gmail");
  assert.match(await page.locator("[data-k='m:m-1'] a").getAttribute("href"), /#all\/g1$/);
  assert.equal(await page.locator("[data-k='m:m-1'] button").isDisabled(), true);
  assert.match(danger, /s2@example\.com \| This mail looks dangerous/);
  await end(page);
});

test("a hidden thing shows the newer ones that can be the same, also from a later part of the list", async () => {
  const items = Array.from({ length: 60 }, (_, n) => ({ ...fixtures.hidden[0], id: `c-${n + 1}`, title: `Thing ${n + 1}` }));
  const page = await start(DESKTOP, "#/activity/hidden", {
    "brief/hidden": (q) => {
      const from = q.get("after") ? items.findIndex((i) => i.id === q.get("after")) + 1 : 0;
      const part = items.slice(from, from + Number(q.get("limit")));
      const twins = { "c-2": ["c-90", "c-91"], "c-55": ["c-92"] };
      return { count: 60, items: part, next: from + part.length < 60 ? part.at(-1).id : null, duplicates: Object.fromEntries(Object.entries(twins).filter(([id]) => part.some((i) => i.id === id))) };
    },
  });
  await page.locator("[data-k='m:c-91']").waitFor();
  assert.deepEqual((await page.locator("[data-k^='m:']").evaluateAll((all) => all.map((r) => r.dataset.k))).slice(0, 5), ["m:c-1", "m:c-2", "m:c-90", "m:c-91", "m:c-3"]);
  assert.match(await page.locator("[data-k='m:c-90']").innerText(), /Maybe the same thing again\s+Like “Thing 2”/);
  await button(page, "Show more").click();
  await page.locator("[data-k='m:c-50']").waitFor();
  await button(page, "Show more").click();
  await page.locator("[data-k='m:c-92']").waitFor();
  assert.equal(await page.locator("[data-k='m:c-90']").count(), 1);
  await end(page);
});

test("a change that Iris started says so, and a failed one says that some mails can have changed", async () => {
  const page = await start(DESKTOP, "#/activity/handled", { "brief/hidden": { count: 0, items: [], next: null }, handled: { count: 3, next: null, actions: [action(3, { state: "approved" }), action(2, { state: "failed" }), action(1, { state: "approved", ledger: null })] } });
  await page.locator("[data-k='m:l-3']").waitFor();
  assert.deepEqual(await rows(page), [
    "Archive 12 mails | Your rule “Old newsletters”, 7:00 AM | Started",
    "Archive 12 mails | Some mails can have changed. Your rule “Old newsletters”, 7:00 AM | Failed",
    "Archive 12 mails | Your rule “Old newsletters”, 7:00 AM | Waits",
  ]);
  await end(page);
});
