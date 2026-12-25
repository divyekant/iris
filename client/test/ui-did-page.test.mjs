// The page of one change in headless Chromium (card R6-39), with a fixed clock on the fixtures dev server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base } = await serve("ui-did-page");
const NOW = new Date("2026-11-17T10:00:00Z");
const change = (more = {}) => ({
  id: "l-31", verb: "archive", args: {}, state: "applied", at: "2026-11-17T07:00:00Z", error: null, messages: 14, changed: 14, unknown: 0, returned: 0, items: 0, title: null, changeset: "cs-1",
  author: { kind: "triage", name: null, job: null, goal: null }, decided_by: "rule", rule: 5, policy: 3, reason: "Rule 5 (Old newsletters) allows archive.", why: null, can_undo: true, undo_open: false, undone_by: null, undo_of: null, skipped: 0, tried: 0, retry: false, ...more,
});
const mail = (n, more = {}) => ({ id: `m-${n}`, thread: `t-${n}`, gone: false, date: "2026-10-17T08:00:00Z", from: { name: `Sender ${n}`, address: `s${n}@example.com` }, subject: `Issue ${n}`, labels: [], state: "changed", can_undo: true, ...more });
const mails = (n, more) => Array.from({ length: n }, (_, i) => mail(i + 1, more));

/** Open the change. `engine` holds the answers, and a test can change it. A post calls `engine.undo` with the body. `one`: the person has one account. */
async function start(options, engine, id = "l-31", one = false) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(5000);
  page.errors = [];
  page.posts = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.clock.install({ time: NOW });
  await page.route("**/api/ledger/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/ledger/", "");
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      page.posts.push([path, body]);
      const [status, json] = engine.undo(path.split("/")[0], body);
      return status ? route.fulfill({ status, json }) : route.abort();
    }
    const [of, list] = path.split("/");
    if (list) {
      // As the engine: a part of at most 200, after the last one.
      const q = new URL(route.request().url()).searchParams;
      const all = engine.mails ?? [];
      const from = q.get("after") ? all.findIndex((m) => m.id === q.get("after")) + 1 : 0;
      const messages = all.slice(from, from + Math.min(200, Number(q.get("limit"))));
      return route.fulfill({ json: { messages, next: from + messages.length < all.length ? messages.at(-1).id : null } });
    }
    return engine[of] ? route.fulfill({ json: engine[of] }) : route.fulfill({ status: 404, json: { error: "not found" } });
  });
  if (one) await page.route("**/api/status", async (route) => {
    const status = await (await route.fetch()).json();
    return route.fulfill({ json: { ...status, accounts: status.accounts.slice(0, 1) } });
  });
  await page.goto(`${base}?look=new#/history/${id}`);
  // The page knows the accounts after this answer.
  await page.waitForLoadState("networkidle");
  await page.locator(".page h1, .detail h1, article h1").first().waitFor();
  return page;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
const card = (page) => page.locator(".result").innerText().then((t) => t.replace(/\s*\n\s*/g, " | "));
const says = (page, text) => page.locator(".result", { hasText: text }).waitFor();
const names = (page) => page.locator("[data-k^='m:'] strong").allInnerTexts();
const end = async (page) => (assert.deepEqual(page.errors, []), page.close());

test("a change says who decided it, shows its mails, and goes back as a whole", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const engine = { "l-31": change(), mails: mails(14) };
    const page = await start(options, engine);
    assert.ok(await page.getByText("Iris did this, by your rule").isVisible());
    assert.equal(await card(page), "Your rule allows this | Undo all 14 | An archived mail stays in your mailbox.");
    assert.equal((await names(page)).length, 12);
    await button(page, "Show all 14").click();
    assert.equal((await names(page)).length, 14);
    assert.deepEqual(await misfits(page), []);
    // The undo runs, and then it is done. Nobody presses in between.
    engine.undo = () => [200, (engine["l-31"] = change({ can_undo: false, undo_open: true }))];
    await button(page, "Undo all 14").click();
    await says(page, "Iris undoes this now");
    assert.equal(await page.locator(".result button").count(), 0);
    engine["l-31"] = change({ state: "undone", can_undo: false, returned: 13, undone_by: "l-40" });
    engine["l-40"] = change({ id: "l-40", verb: "inbox", undo_of: "l-31", changed: 13, messages: 13 });
    engine.mails = [...mails(13, { state: "back", can_undo: false }), mail(14, { can_undo: false })];
    await page.clock.runFor(2500);
    await says(page, "You undid this");
    assert.match(await card(page), /13 of 14 mails went back to your inbox\. The others changed again, or they are gone, so they stayed as they were\. Your rule goes on for new mail\.$/);
    assert.equal(await page.locator("[data-k='m:m-1']").getByText("Back", { exact: true }).count(), 1);
    assert.deepEqual(page.posts, [["l-31/undo", {}]]);
    // The undo can go back too.
    engine.undo = () => [200, (engine["l-40"] = change({ id: "l-40", verb: "inbox", undo_of: "l-31", changed: 13, messages: 13, can_undo: false, undo_open: true }))];
    await button(page, "Do it again").click();
    await says(page, "Iris does this again now");
    assert.deepEqual(page.posts.at(-1), ["l-40/undo", {}]);
    engine["l-40"] = { ...engine["l-40"], state: "undone", undo_open: false, undone_by: "l-41" };
    engine["l-31"] = { ...engine["l-31"], returned: 0 };
    await page.clock.runFor(2500);
    await says(page, "You did this again");
    await end(page);
  }
});

test("with two accounts, a change says which mailbox it changed", async () => {
  // A state verb changes no mailbox, and an older engine does not say it. A person with one account does not need it.
  // The changes in a removed account stay in the history.
  const removed = { account: "a-7", account_removed: "old@example.com" };
  for (const [more, one, says] of [[{ account: "a-2" }, false, ["Account northwind"]], [{ account: null }, false, []], [{}, false, []], [{ account: "a-1" }, true, []], [removed, false, ["Account old@example.com (removed)"]], [removed, true, ["Account old@example.com (removed)"]]]) {
    const page = await start(DESKTOP, { "l-31": change(more), mails: mails(14) }, "l-31", one);
    assert.deepEqual((await page.locator("dl > div").allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).filter((t) => t.startsWith("Account")), says);
    await end(page);
  }
});

test("the person can take back only some of the mails", async () => {
  const engine = { "l-31": change({ messages: 3, changed: 3, returned: 1 }), mails: [mail(1), mail(2, { state: "back", can_undo: false }), mail(3)] };
  const page = await start(PHONE, engine);
  assert.equal(await card(page), "You undid a part of this | Undo the rest | 1 of 3 mails went back to your inbox.");
  await button(page, "Undo only some").click();
  const box = (n) => page.getByRole("checkbox", { name: new RegExp(`Sender ${n}`) });
  assert.equal(await box(2).isDisabled(), true);
  assert.equal(await page.locator(".result button").count(), 0);
  await box(1).click();
  assert.equal(await box(1).getAttribute("aria-checked"), "true");
  await box(3).click();
  await box(3).click();
  assert.deepEqual(await misfits(page), []);
  engine.undo = () => [200, (engine["l-31"] = change({ messages: 3, changed: 3, returned: 2 }))];
  engine.mails = [mail(1, { state: "back", can_undo: false }), engine.mails[1], engine.mails[2]];
  await button(page, "Undo 1 mail").click();
  await says(page, "2 of 3 mails went back to your inbox.");
  assert.deepEqual(page.posts, [["l-31/undo", { messages: ["m-1"] }]]);
  assert.equal(await page.getByRole("checkbox").count(), 0);
  await end(page);
});

test("a refusal takes the button away and says why, and no answer says that Iris does not know", async () => {
  const engine = { "l-31": change(), mails: mails(2) };
  const page = await start(DESKTOP, engine);
  engine.undo = () => ((engine["l-31"] = change({ can_undo: false })), [409, { error: "Each mail changed again." }]);
  await button(page, "Undo all 14").click();
  await says(page, "Iris did not do this. Each mail changed again.");
  assert.equal(await page.locator(".result button").count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement !== document.body), true);
  await end(page);

  const lost = { "l-31": change(), mails: mails(2), undo: () => [0] };
  const other = await start(DESKTOP, lost);
  await button(other, "Undo all 14").click();
  await says(other, "Iris does not know if this started.");
  assert.equal(await button(other, "Undo all 14").count(), 1);
  await end(other);
});

test("a change with no way back says what stands", async () => {
  const cases = [
    [change({ verb: "send", messages: 1, changed: 1, can_undo: false, decided_by: "person", mail: { subject: "Hello", to: "dana@acme.example", recipients: 2 } }), "You approved this | A mail that left cannot come back."],
    [change({ state: "failed", messages: 40, changed: 12, error: "Gmail refused one call.", can_undo: false }), "Iris did only a part of this | Iris changed 12 of 40 mails. Gmail refused one call."],
    [change({ state: "failed", messages: 40, changed: 12, returned: 1, error: "Gmail refused one call." }), "Iris did only a part of this | Undo the rest | Iris changed 12 of 40 mails. 1 of 12 mails went back to your inbox. Gmail refused one call."],
    [change({ verb: "inbox", messages: 1, changed: 1 }), "Your rule allows this | Undo | Iris moved the mails to your inbox."],
    [change({ state: "failed", messages: 3, changed: 0, unknown: 3, error: null, can_undo: false }), "Iris could not do this | Iris could not confirm 3 mails. Look at them in your mailbox."],
    [change({ state: "writing", can_undo: false }), "Iris does this now | This can take a minute."],
    [change({ verb: "close", messages: 0, changed: 0, items: 1, title: "Pay the invoice", decided_by: "person", author: { kind: "person", name: null, job: null, goal: null }, can_undo: true }), "You decided this | Undo | This changed only your brief, not your mailbox."],
  ];
  for (const [entry, words] of cases) {
    const page = await start(DESKTOP, { "l-31": entry });
    assert.equal(await card(page), words);
    await end(page);
  }
});

test("a change that is gone says so, and the facts lead to the rule and to the undo", async () => {
  const gone = await start(DESKTOP, {}, "l-999");
  assert.ok(await gone.getByText("Iris does not have this change.").isVisible());
  // The page of each thing that is not here has these words.
  await gone.getByText("It is not here any more, or its address is wrong.").waitFor();
  await end(gone);
  const page = await start(DESKTOP, { "l-31": change({ state: "undone", returned: 14, can_undo: false, undone_by: "l-40" }), "l-40": change({ id: "l-40", verb: "inbox", undo_of: "l-31", decided_by: "person", author: { kind: "person", name: null, job: null, goal: null } }), mails: mails(1) });
  await page.getByRole("button", { name: /A later change/ }).click();
  await page.waitForFunction(() => location.hash.endsWith("/l-40"));
  await page.getByText("You undid an earlier change").first().waitFor();
  await end(page);
});

test("after two undos of a part, Do it again names its mails, and the card counts what is back", async () => {
  const back = { state: "back", can_undo: false };
  const engine = { "l-31": change({ state: "undone", messages: 2, changed: 2, returned: 2, can_undo: false, undone_by: "l-41" }), mails: mails(2, back) };
  engine["l-41"] = change({ id: "l-41", verb: "inbox", undo_of: "l-31", messages: 1, changed: 1 });
  const page = await start(DESKTOP, engine);
  await says(page, "All 2 mails went back to your inbox.");
  engine.undo = () => [200, (engine["l-41"] = { ...engine["l-41"], state: "undone", returned: 1, can_undo: false, undone_by: "l-42" })];
  engine["l-31"] = { ...engine["l-31"], returned: 1 };
  engine.mails = [mail(1, back), mail(2, { can_undo: false })];
  await button(page, "Do it again for 1 mail").click();
  await says(page, "You did a part of this again");
  // The title comes with the answer, and the count with the read after it.
  await says(page, "1 of 2 mails went back to your inbox.");
  assert.deepEqual(page.posts, [["l-41/undo", {}]]);
  assert.equal(await page.locator(".result button").count(), 0);
  await end(page);
});

test("a second undo of a part shows on its mail while the first one runs", async () => {
  const busy = change({ messages: 3, changed: 3, undo_open: true });
  const engine = { "l-31": busy, mails: [mail(1, { state: "returning", can_undo: false }), mail(2), mail(3)] };
  const page = await start(DESKTOP, engine);
  const goes = (n) => page.locator(`[data-k='m:m-${n}']`).getByText("Goes back now", { exact: true });
  await goes(1).waitFor();
  await button(page, "Undo only some").click();
  await page.getByRole("checkbox", { name: /Sender 2/ }).click();
  // The entry has the same words before and after.
  engine.undo = () => ((engine.mails = [engine.mails[0], mail(2, { state: "returning", can_undo: false }), mail(3)]), [200, busy]);
  await button(page, "Undo 1 mail").click();
  await goes(2).waitFor();
  // The first one ends, and the entry still has an open undo.
  engine.mails = [mail(1, { state: "back", can_undo: false }), ...engine.mails.slice(1)];
  await page.clock.runFor(2500);
  await page.locator("[data-k='m:m-1']").getByText("Back", { exact: true }).waitFor();
  await end(page);
});

test("when a later request of a large undo is refused, the page says how many mails go back", async () => {
  for (const [refusal, words] of [
    [[409, { error: "A mail is gone." }], "Iris undoes this for 200 mails. It did not start for the other 10. A mail is gone."],
    [[0], "Iris undoes this for 200 mails. It does not know if it started for the other 10."],
  ]) {
    const engine = { "l-31": change({ messages: 210, changed: 210 }), mails: mails(210) };
    const page = await start(DESKTOP, engine);
    await button(page, "Undo only some").click();
    // The page reads 50 mails, and more after each press.
    for (const n of [50, 100, 150, 200, 210]) {
      await button(page, "Show more").click();
      await page.waitForFunction((n) => document.querySelectorAll("[data-k^='m:']").length === n, n);
    }
    assert.equal(await button(page, "Show more").count(), 0);
    await page.evaluate(() => document.querySelectorAll("[role=checkbox]").forEach((box) => box.click()));
    engine.undo = (_, { messages }) => (messages.length < 200 ? refusal : ((engine.mails = mails(210).map((m, n) => (n < 200 ? { ...m, state: "returning", can_undo: false } : m))), [200, (engine["l-31"] = { ...engine["l-31"], undo_open: true })]));
    await button(page, "Undo 210 mails").click();
    await says(page, words);
    assert.deepEqual(page.posts.map(([, body]) => body.messages.length), [200, 10]);
    await button(page, "Undo 10 mails").waitFor();
    await end(page);
  }
});

test("a dangerous mail shows its address, and not the words that it gives itself", async () => {
  const page = await start(DESKTOP, { "l-31": change({ messages: 1, changed: 1 }), mails: [mail(1, { hostile: true, from: { name: "Dana Whitfield", address: "pay@evil.example" }, subject: "Pay now" })] });
  const text = await page.locator("[data-k='m:m-1']").innerText();
  assert.match(text, /pay@evil\.example/);
  assert.match(text, /This mail looks dangerous/);
  assert.doesNotMatch(text, /Dana|Pay now/);
  await end(page);
});

test("when an answer gets lost and the next read shows that the undo started, the page knows it", async () => {
  // The whole change, then only some of its mails while another undo of a part runs.
  const engine = { "l-31": change(), mails: mails(2) };
  const page = await start(DESKTOP, engine);
  engine.undo = () => ((engine["l-31"] = change({ can_undo: false, undo_open: true })), [0]);
  await button(page, "Undo all 14").click();
  await says(page, "Iris undoes this now");
  await page.clock.runFor(2500);
  assert.equal(await page.getByRole("alert").count(), 0);
  await end(page);

  const part = { "l-31": change({ undo_open: true }), mails: mails(3) };
  const other = await start(DESKTOP, part);
  await button(other, "Undo only some").click();
  await other.getByRole("checkbox", { name: /Sender 2/ }).click();
  // The first read after the lost answer still has the old state, and a later one has the new one.
  part.undo = () => [0];
  await button(other, "Undo 1 mail").click();
  await other.getByRole("alert").getByText("Iris does not know if this started.").waitFor();
  part.mails = [mail(1), mail(2, { state: "returning", can_undo: false }), mail(3)];
  await other.clock.runFor(2500);
  await other.locator("[data-k='m:m-2']").getByText("Goes back now").waitFor();
  assert.equal(await other.getByRole("alert").count(), 0);
  await end(other);
});

test("an Undo that the engine takes away goes from the page without a press", async () => {
  const engine = { "l-31": change({ messages: 2, changed: 2 }), mails: mails(2) };
  const page = await start(DESKTOP, engine);
  await button(page, "Undo all 2").waitFor();
  // Both mails changed in the mailbox: then nothing can go back.
  engine["l-31"] = { ...engine["l-31"], can_undo: false };
  engine.mails = [mail(1, { can_undo: false }), { id: "m-2", gone: true, state: "changed", can_undo: false }];
  await page.clock.runFor(11_000);
  await page.getByText("This mail is not in Iris any more").waitFor();
  for (const name of ["Undo all 2", "Undo only some"]) await button(page, name).waitFor({ state: "detached" });
  await end(page);
  // The same for "Do it again".
  const undone = { "l-31": change({ state: "undone", returned: 14, can_undo: false, undone_by: "l-40" }), "l-40": change({ id: "l-40", undo_of: "l-31" }), mails: mails(1) };
  const other = await start(DESKTOP, undone);
  await button(other, "Do it again").waitFor();
  undone["l-40"] = { ...undone["l-40"], can_undo: false };
  await other.clock.runFor(11_000);
  await button(other, "Do it again").waitFor({ state: "detached" });
  await end(other);
});

test("an undo reads the brief again, because its things can come back", async () => {
  const engine = { "l-31": change(), mails: mails(1) };
  const page = await start(DESKTOP, engine);
  const reads = [];
  page.on("request", (r) => new URL(r.url()).pathname === "/api/brief" && reads.push(r.url()));
  await page.evaluate(() => (location.hash = "#/brief"));
  await page.locator(".list .slide").first().waitFor();
  await page.evaluate(() => (location.hash = "#/activity/l-31"));
  await says(page, "Your rule allows this");
  const was = reads.length;
  assert.ok(was > 0);
  engine.undo = () => [200, (engine["l-31"] = change({ can_undo: false, state: "undone", undone_by: "l-40" }))];
  engine["l-40"] = change({ id: "l-40", undo_of: "l-31" });
  const again = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/brief");
  await page.locator(".result button").first().click();
  await says(page, "You undid this");
  await again;
  await end(page);
});
