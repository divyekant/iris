// The list of the brief in a browser (client/src/ui/places/Brief.svelte), on the fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, misfits, NEVER, NOW, PHONE, serve } from "./ui-page.mjs";

const { browser, base, at } = await serve("brief");
const MINUTE = 60_000;
const start = (options, answers, hash = "#/brief") => at(options, answers, hash);
const turn = (page, state) => page.evaluate((state) => {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}, state);
const title = (page) => page.locator(".list h1").innerText().then((t) => t.replace(/\s+/g, " "));
const rows = (page) => page.locator(".list .slide").evaluateAll((all) => all.map((e) => e.dataset.k.slice(2)));
const calm = { you_owe: { count: 0, items: [] }, owed_to_you: { count: 0, items: [] }, conversations: { count: 0, items: [] }, records: {}, feed: { count: 0, items: [] }, signals: { count: 0, items: [] }, strangers: { count: 0, items: [] }, gate: { count: 0, senders: [], next: null }, hostile: 0, not_understood: 0 };
const none = { brief: calm, gate: calm.gate, watches: [], notices: { count: 0, notices: [], next: null }, jobs: { jobs: [], next: null }, changesets: { changesets: [] }, matters: { proposed: [], confirmed: [] }, items: { items: [], next: null }, policy: (p) => ({ ...p, proposals: [], file: { state: "same" } }) };
const todo = (n) => ({ id: `c-${n}`, form: "commitment", status: "open", title: `Task ${n}`, direction: "you_owe", sources: [{ message: `m-${n}`, thread: `t-${n}`, role: "origin" }], created: NOW });
const owe = (...n) => ({ ...none, brief: { ...calm, you_owe: { count: n.length, items: n.map(todo) } } });
/** The same answers, with what the person set aside: [n, day] of each. */
const aside = (answers, ...days) => ({ ...answers, brief: { ...answers.brief, later: { count: days.length, things: days.map(([n, until]) => ({ id: `c-${n}`, title: `Task ${n}`, until, since: null })), next: null, away: {} } } });

test("the desktop opens the first thing one time, and the title, the iris and the rows agree", async () => {
  const page = await start(DESKTOP);
  await page.locator(".list [aria-current=true]").first().waitFor();
  assert.equal(new URL(page.url()).hash, "#/brief/rules");
  assert.equal(await title(page), "Nineteen things wait for you.");
  assert.equal(await page.locator(".list .eye text").textContent(), "19");
  assert.equal(await page.locator(".list .petal").count(), 19);
  assert.equal(await page.locator(".list .group:not(.quiet) .slide").count(), 19);
  // The person closes the page: it stays closed. Things still wait, so Iris does not say that the rest can wait.
  await page.evaluate(() => (location.hash = "#/brief"));
  await page.getByText("Pick one on the left.").waitFor();
  await page.clock.runFor(2 * MINUTE);
  assert.equal(new URL(page.url()).hash, "#/brief");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a new thing does not move the list: it waits for a press", async () => {
  const page = await start(PHONE, owe(1, 2));
  await page.locator(".list .slide").nth(1).waitFor();
  assert.deepEqual([await title(page), await rows(page)], ["Two things wait for you.", ["c-1", "c-2"]]);
  page.answers = owe(3, 1, 4, 2);
  await page.clock.runFor(MINUTE);
  const show = page.getByRole("button", { name: "2 new things came in. Show them" });
  await show.waitFor();
  assert.deepEqual([await title(page), await rows(page)], ["Two things wait for you.", ["c-1", "c-2"]]);
  await show.click();
  assert.deepEqual([await title(page), await rows(page), await show.count()], ["Four things wait for you.", ["c-3", "c-1", "c-4", "c-2"], 0]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a row does not move when a notice comes for its mail, or when the engine only counts more things", async () => {
  const page = await start(PHONE, owe(1, 2));
  await page.locator(".list .slide").nth(1).waitFor();
  const before = [["Can wait"], ["c-1", "c-2"], "Two things wait for you."];
  const groups = () => page.locator(".list .group h2").allInnerTexts();
  const now = async () => [await groups(), await rows(page), await title(page)];
  assert.deepEqual(await now(), before);
  const notice = { id: "n-1", rule: 1, rule_name: "", title: "x", text: "y", created: NOW, message: { id: "m-2", thread: "t-2", received: NOW, from: { name: "Dana", address: "dana@northwind.example" }, subject: "Task 2", labels: [] } };
  page.answers = { ...owe(1, 2), notices: { count: 1, notices: [notice], next: null } };
  await page.clock.runFor(MINUTE);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).waitFor();
  assert.deepEqual(await now(), before);
  const many = owe(1, 2);
  many.brief.you_owe.count = 5;
  page.answers = many;
  await page.clock.runFor(MINUTE);
  const show = page.getByRole("button", { name: "3 new things came in. Show them" });
  await show.waitFor();
  assert.deepEqual(await now(), before);
  await show.click();
  await page.getByRole("button", { name: "3 more things to do" }).waitFor();
  assert.deepEqual(await now(), [["Can wait"], ["c-1", "c-2"], "Five things wait for you."]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a short look at another window moves nothing, and after five minutes the brief is new", async () => {
  const page = await start(PHONE, owe(1, 2));
  await page.locator(".list .slide").nth(1).waitFor();
  await turn(page, "hidden");
  page.answers = owe(1, 2, 3);
  await page.clock.runFor(4 * MINUTE);
  await turn(page, "visible");
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).waitFor();
  assert.deepEqual(await rows(page), ["c-1", "c-2"]);
  // The person opens the new thing from a notice of the computer. It stays when its page closes.
  await page.evaluate(() => (location.hash = "#/brief/c-3"));
  await page.getByText("Three things wait for you.").waitFor({ state: "attached" });
  await page.evaluate(() => (location.hash = "#/brief"));
  await page.clock.runFor(1000);
  assert.deepEqual(await rows(page), ["c-1", "c-2", "c-3"]);
  await turn(page, "hidden");
  page.answers = owe(4, 1, 2, 3);
  await page.clock.runFor(5 * MINUTE);
  await turn(page, "visible");
  await page.locator("[data-k='r:c-4']").waitFor();
  assert.deepEqual([await rows(page), await title(page), await page.getByRole("button", { name: "Show it" }).count()], [["c-4", "c-1", "c-2", "c-3"], "Four things wait for you.", 0]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a commitment that the person set aside waits in Later, and its day brings it back behind the line", async () => {
  const page = await start(PHONE, aside(owe(1), [2, "2026-11-17"], [3, "2026-11-20"]));
  const later = page.locator("[data-k='g:Later']");
  await later.waitFor();
  assert.match(await later.innerText(), /2 things come back/);
  await later.getByRole("button").click();
  assert.deepEqual([await later.locator(".slide").allInnerTexts(), await title(page)].flat().map((t) => t.replace(/\s+/g, " ").trim()), ["Task 2 To do Tomorrow", "Task 3 To do Friday", "One thing waits for you."]);
  // Midnight: the engine opens the commitment again.
  page.answers = aside(owe(1, 2), [3, "2026-11-20"]);
  await page.clock.fastForward("15:00:00");
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
  assert.deepEqual([await rows(page), await title(page)], [["c-1", "c-2", "c-3"], "Two things wait for you."]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Later has all that the person set aside, and the last one opens too", async () => {
  const days = Array.from({ length: 23 }, (_, i) => [i + 10, "2026-11-20"]);
  const answers = aside(owe(1), ...days);
  const { later } = answers.brief;
  const page = await start(PHONE, { ...answers, later, brief: { ...answers.brief, later: { ...later, things: later.things.slice(0, 20), next: "a" } } });
  const group = page.locator("[data-k='g:Later']");
  await group.getByRole("button", { name: /23 things come back/ }).click();
  await group.getByRole("button", { name: "Show 11 more" }).click();
  assert.deepEqual([await group.locator(".slide").count(), await group.getByRole("button", { name: /^Show/ }).count(), page.errors], [23, 0, []]);
  await group.getByText("Task 32").click();
  await page.waitForURL(/brief\/c-32$/);
  await page.close();
});

test("an answered thing keeps its place until the person goes on, and comes back when the answer fails", async () => {
  const page = await start(DESKTOP, owe(1, 2, 3), "#/brief/c-2");
  const row = page.locator("[data-k='r:c-2']");
  await row.waitFor();
  const settle = (ms, ok) =>
    page.evaluate(async ([ms, ok]) => {
      const { settle } = await import("/src/ui/settled.svelte.ts");
      settle("c-2", "Done", "done", new Promise((good, bad) => setTimeout(ok ? good : () => bad(new Error("no")), ms)));
    }, [ms, ok]);
  await settle(1000, false);
  assert.match(await row.innerText(), /Task 2\s+Done/);
  assert.equal(await title(page), "Two things wait for you.");
  await page.clock.runFor(1000);
  await page.getByText("Three things wait for you.").waitFor();
  assert.doesNotMatch(await row.innerText(), /Done/);
  // Now the engine takes it. The row stays as long as its page is open.
  page.answers = owe(1, 3);
  await settle(0, true);
  await page.clock.runFor(MINUTE);
  assert.deepEqual([await rows(page), await title(page)], [["c-1", "c-2", "c-3"], "Two things wait for you."]);
  await page.evaluate(async () => (await import("/src/ui/walk.svelte.ts")).goOn());
  await page.locator("[data-k='r:c-3'] [aria-current=true]").waitFor();
  assert.deepEqual(await rows(page), ["c-1", "c-3"]);
  // The engine opens it again: the old answer hides nothing, and it is a new thing.
  page.answers = owe(1, 2, 3);
  await page.clock.runFor(MINUTE);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
  await row.waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("what the person set aside is in Later at once, and Undo puts it back at its place", async () => {
  const page = await start(DESKTOP, owe(1, 2, 3), "#/brief/c-2");
  await page.locator("[data-k='r:c-2']").waitFor();
  const call = (name, ...more) => page.evaluate(async ([name, more]) => (await import("/src/ui/settled.svelte.ts"))[name]("c-2", ...more, Promise.resolve()), [name, more]);
  // The brief answers after the person went on.
  let late;
  const slow = held(new Promise((ok) => (late = ok)));
  const later = aside(owe(1, 3), [2, "2026-11-19"]);
  page.answers = { ...later, brief: async () => (await slow, later.brief) };
  await call("settle", "Back on Thursday", "later");
  await page.evaluate(async () => (await import("/src/ui/walk.svelte.ts")).goOn());
  await page.waitForFunction(() => location.hash === "#/brief/c-3");
  late();
  await page.locator("[data-k='g:Later']").waitFor();
  assert.deepEqual([await rows(page), await title(page), await page.getByText(/came in/).count()], [["c-1", "c-3"], "Two things wait for you.", 0]);
  // On the next thing, the person takes the answer back.
  page.answers = owe(1, 2, 3);
  await page.clock.runFor(MINUTE);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
  await page.locator("[data-k='r:c-2']").click();
  page.answers = later;
  await call("settle", "Back on Thursday", "later");
  await page.getByText("Two things wait for you.").waitFor();
  await page.clock.runFor(MINUTE);
  page.answers = owe(1, 2, 3);
  await call("unsettle");
  await page.getByText("Three things wait for you.").waitFor();
  assert.deepEqual([await rows(page), await page.getByText(/came in/).count(), page.errors], [["c-1", "c-2", "c-3"], 0, []]);
  await page.close();
});

test("an answered thing stays away while the list does not load, and is new when the engine opens it again", async () => {
  const page = await start(DESKTOP, owe(1, 2, 3), "#/brief/c-2");
  await page.locator("[data-k='r:c-2']").waitFor();
  page.answers = { ...owe(1, 3), brief: 503 };
  await page.evaluate(async () => {
    (await import("/src/ui/settled.svelte.ts")).settle("c-2", "Done", "done", Promise.resolve());
    (await import("/src/ui/walk.svelte.ts")).goOn();
  });
  await page.clock.runFor(2 * MINUTE);
  assert.deepEqual(await rows(page), ["c-1", "c-3"], "The old list still has it, and the person answered it.");
  const { brief } = page.asked;
  await page.clock.runFor(5 * MINUTE);
  // A try that finds the one before it still at work does nothing, so a slow computer counts fewer.
  const tries = page.asked.brief - brief;
  assert.ok(tries >= 1 && tries <= 5, `The list tries again only by its own clock, not ${tries} times in 5 minutes.`);
  page.answers = owe(1, 3);
  await page.clock.runFor(MINUTE);
  page.answers = owe(1, 2, 3);
  await page.clock.runFor(MINUTE);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
  await page.locator("[data-k='r:c-2']").waitFor();
  assert.deepEqual(await rows(page), ["c-1", "c-2", "c-3"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a list that does not load keeps an answer only when it still has the thing", async () => {
  const told = { count: 1, notices: [{ id: "n-7", rule: 1, rule_name: "", title: "Dana", text: "The contract", created: NOW, message: { id: "m-2", thread: "t-2", received: NOW, from: { name: "Dana", address: "dana@northwind.example" }, subject: "The contract", labels: [] } }], next: null };
  const page = await start(DESKTOP, { ...owe(1, 2, 3), notices: told }, "#/brief/c-2");
  await page.locator("[data-k='r:c-2']").waitFor();
  const done = () =>
    page.evaluate(async () => {
      (await import("/src/ui/settled.svelte.ts")).settle("c-2", "Done", "done", Promise.resolve());
      (await import("/src/ui/walk.svelte.ts")).goOn();
    });
  // The notices do not load. The old ones have a notice of the mail of c-2, and this notice is no new thing.
  page.answers = { ...owe(1, 3), notices: 503 };
  await done();
  await page.clock.runFor(2 * MINUTE);
  assert.deepEqual([await rows(page), await page.getByText(/came in/).count()], [["c-1", "c-3"], 0]);
  page.answers = owe(1, 3);
  await page.clock.runFor(MINUTE);
  // The rules do not load. They do not have c-2, so it is a new thing when the engine opens it again.
  page.answers = { ...owe(1, 2, 3), policy: 503 };
  await page.clock.runFor(MINUTE);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
  await page.locator("[data-k='r:c-2']").click();
  page.answers = { ...owe(1, 3), policy: 503 };
  await done();
  await page.clock.runFor(MINUTE);
  assert.deepEqual(await rows(page), ["c-1", "c-3"]);
  page.answers = { ...owe(1, 2, 3), policy: 503 };
  await page.clock.runFor(MINUTE);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
  await page.locator("[data-k='r:c-2']").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("after two answers, the way goes on only with what waits, also when the engine is slow", async () => {
  const page = await start(DESKTOP, owe(1, 2, 3), "#/brief/c-1");
  const answer = (id) =>
    page.evaluate(async (id) => {
      (await import("/src/ui/settled.svelte.ts")).settle(id, "Done", "done", new Promise(() => {}));
      await new Promise(requestAnimationFrame);
      (await import("/src/ui/walk.svelte.ts")).goOn();
    }, id);
  await page.locator("[data-k='r:c-1'] [aria-current=true]").waitFor();
  for (const [id, next] of [["c-1", "#/brief/c-2"], ["c-2", "#/brief/c-3"], ["c-3", "#/brief"]]) {
    await answer(id);
    await page.waitForFunction((next) => location.hash === next, next);
  }
  await page.getByText("Nothing waits for you.").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a long group shows 12 rows, then more, and never hides the open one", async () => {
  const many = Array.from({ length: 40 }, (_, i) => i + 1);
  const page = await start(PHONE, { ...owe(...many), brief: { ...calm, you_owe: { count: 240, items: many.map(todo) } } });
  await page.getByText("240 things wait for you.").waitFor();
  assert.equal((await rows(page)).length, 12);
  // Past 24 petals, one petal is not one thing any more. The number is exact.
  assert.deepEqual([await page.locator(".petal").count(), await page.locator(".eye text").textContent()], [24, "240"]);
  page.answers = { ...none, brief: { ...calm, you_owe: { count: 5, items: many.slice(0, 2).map(todo) } } };
  await page.clock.runFor(MINUTE);
  await page.getByText("Five things wait for you.").waitFor();
  assert.deepEqual([(await rows(page)).length, await page.locator(".petal").count()], [2, 5], "What the source has more has its petals.");
  page.answers = { ...owe(...many), brief: { ...calm, you_owe: { count: 240, items: many.map(todo) } } };
  await page.clock.runFor(MINUTE);
  await page.getByRole("button", { name: /new things came in/ }).click();
  await page.getByRole("button", { name: "Show 20 more" }).click();
  await page.getByRole("button", { name: "Show 8 more" }).click();
  assert.equal((await rows(page)).length, 40);
  await page.getByRole("button", { name: "200 more things to do" }).click();
  assert.equal(new URL(page.url()).hash, "#/find/todo");
  await page.close();
  const at = await start(DESKTOP, owe(...many), "#/brief/c-30");
  await at.locator("[data-k='r:c-30'] [aria-current=true]").waitFor();
  assert.equal((await rows(at)).length, 30);
  await at.close();
});

test("a new quiet thing shows when the person opens its group, and the rest of the list stays", async () => {
  const letter = (n) => ({ id: `f-${n}`, form: "feed", status: "new", title: `Letter ${n}`, publisher: { kind: "sender", name: "Mail Weekly" }, published: NOW, sources: [], created: NOW });
  const at = (letters, ...n) => ({ ...owe(...n), brief: { ...calm, you_owe: { count: n.length, items: n.map(todo) }, feed: { count: letters.length, items: letters.map(letter) } } });
  const page = await start(PHONE, at([1], 1, 2));
  const quiet = page.locator("[data-k='g:To read']").getByRole("button").first();
  await quiet.waitFor();
  page.answers = at([1, 2], 1, 2, 3);
  await page.clock.runFor(MINUTE);
  await page.getByText("1 new thing came in. Show it").waitFor();
  assert.match(await page.locator("[data-k='g:To read']").innerText(), /To read\s+Letter 1$/);
  await quiet.click();
  await page.locator("[data-k='r:f-2']").waitFor();
  assert.deepEqual([await rows(page), await title(page)], [["c-1", "c-2", "f-1", "f-2"], "Two things wait for you."]);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
  await page.locator("[data-k='r:c-3']").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a brief that waits, a brief that fails, and a brief with nothing", async () => {
  let page = await start(PHONE, { ...none, brief: 500 });
  await page.getByText("Iris could not load your brief.").waitFor();
  await page.clock.runFor(1000);
  assert.equal(page.asked.brief, 1, "The other answers do not make Iris ask for the brief again.");
  page.answers = owe(1, 2);
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByText("Two things wait for you.").waitFor();
  assert.deepEqual([await rows(page), await page.getByRole("button", { name: /^Show|came in/ }).count()], [["c-1", "c-2"], 0], "The first brief is not new.");
  await page.close();
  // The brief itself fails: the other sources show, and what comes later waits for a press.
  const people = (...n) => ({ count: n.length, senders: n.map((k) => ({ id: `p-${k}`, name: `Person ${k}`, address: `p${k}@x.example`, count: 0, items: [] })), next: null });
  page = await start(PHONE, { ...none, brief: 500, gate: people(1) });
  await page.getByText("Here is the rest.").waitFor();
  page.answers = { ...none, brief: 500, gate: people(1, 2) };
  await page.clock.runFor(MINUTE);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).waitFor();
  assert.deepEqual([await rows(page), await misfits(page)], [["p-1"], []]);
  // The brief has the new senders itself.
  page.answers = { ...none, brief: { ...owe(1, 2).brief, gate: people(1, 2) } };
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByText("Four things wait for you.").waitFor();
  assert.deepEqual(await rows(page), ["c-1", "c-2", "p-1", "p-2"]);
  page.answers = none;
  await page.clock.runFor(MINUTE);
  await page.getByText("Nothing waits for you.").waitFor();
  assert.deepEqual([await rows(page), await page.locator(".petal").count(), await misfits(page)], [[], 0, []]);
  // An older engine gives a brief with no new senders. Then their list shows, and the page says when it does not load.
  const { gate, ...older } = calm;
  page.answers = { ...none, brief: older, gate: people(3) };
  await page.clock.runFor(2 * MINUTE);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
  assert.deepEqual(await rows(page), ["p-3"]);
  page.answers = { ...none, brief: older, gate: 500 };
  await page.clock.runFor(MINUTE);
  await page.getByText("A part of your brief did not load.").waitFor();
  page.answers = none;
  await page.clock.runFor(MINUTE);
  await page.getByText("Nothing waits for you.").waitFor();
  assert.equal(await page.getByText("A part of your brief did not load.").count(), 0);
  // One part fails: the others stay, and a line says it.
  page.answers = { ...owe(1), matters: 500 };
  await page.clock.runFor(MINUTE);
  await page.getByText("A part of your brief did not load.").waitFor();
  await page.close();
});

test("with nothing in the brief, the count of the mails that Iris could not read stands below it", async () => {
  for (const [not_understood, text] of [[1, "Iris could not read 1 mail. It is still in your mailbox."], [1204, "Iris could not read 1,204 mails. They are still in your mailbox."]]) {
    const page = await start(PHONE, { ...none, brief: { ...calm, not_understood } });
    await page.locator(".list").getByText(text, { exact: true }).waitFor();
    assert.deepEqual(await misfits(page), []);
    await page.close();
  }
  const page = await start(PHONE, none);
  await page.getByText("Nothing waits for you.").waitFor();
  assert.equal(await page.getByText(/Iris could not read/).count(), 0);
  await page.close();
});

test("the first thing opens on the desktop when the first list comes late, but not after the person closed a page", async () => {
  for (const [hash, opens] of [["#/brief", "#/brief/c-1"], ["#/brief/c-2", "#/brief"]]) {
    const page = await start(DESKTOP, { ...none, brief: 500 }, hash);
    await page.getByText("Iris could not load your brief.").waitFor();
    await page.evaluate(() => (location.hash = "#/brief"));
    // Iris does not know what waits, so the other side of the desktop has no words.
    await page.locator(".pane .rest .eye").waitFor();
    assert.equal(await page.locator(".pane .rest").innerText(), "");
    await page.waitForFunction(() => location.hash === "#/brief");
    page.answers = owe(1, 2);
    await page.getByRole("button", { name: "Try again" }).click();
    await page.locator(".list .slide").nth(1).waitFor();
    await page.clock.runFor(1000);
    assert.equal(new URL(page.url()).hash, opens);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("a source that never answers does not keep the start of the visit open", async () => {
  const page = await start(DESKTOP, { ...owe(1), matters: NEVER });
  await page.locator("[data-k='r:c-1']").waitFor();
  await page.clock.runFor(6000);
  await page.waitForFunction(() => location.hash === "#/brief/c-1");
  page.answers = { ...owe(1, 2), matters: NEVER };
  await page.clock.runFor(MINUTE);
  await page.getByRole("button", { name: "1 new thing came in. Show it" }).waitFor();
  assert.deepEqual(await rows(page), ["c-1"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("when the brief itself is slow, the other sources show, and the brief does not move them", async () => {
  const people = { count: 1, senders: [{ id: "p-1", name: "Person 1", address: "p1@x.example", count: 0, items: [] }], next: null };
  for (const gate of [people, none.gate]) {
    let come;
    const brief = held(new Promise((ok) => (come = ok)));
    const page = await start(PHONE, { ...none, gate, brief: () => brief });
    await page.getByText("Your brief comes now.").waitFor();
    // On a busy computer the people can come after the 5 seconds that the page waits. Then they are new, and wait for a press.
    for (let n = 0; n < 200 && !page.came.has("gate"); n++) await new Promise((ok) => setTimeout(ok, 25));
    await page.clock.runFor(6000);
    if (gate === people) await page.locator("[data-k='r:p-1']").waitFor();
    assert.deepEqual([await rows(page), await title(page), await misfits(page)], [gate.senders.map((s) => s.id), "Your brief comes now.", []]);
    come({ ...owe(1).brief, gate });
    if (gate === people) await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
    await page.locator("[data-k='r:c-1']").waitFor();
    assert.equal(await title(page), gate === people ? "Two things wait for you." : "One thing waits for you.");
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("Iris never says that nothing waits while a new thing waits behind the line", async () => {
  for (const look of [PHONE, DESKTOP]) {
    const page = await start(look, none);
    await page.getByText("Nothing waits for you.").waitFor();
    if (look === DESKTOP) await page.getByText("The rest can wait.").waitFor();
    page.answers = owe(1);
    await page.clock.runFor(MINUTE);
    await page.getByRole("button", { name: "1 new thing came in. Show it" }).waitFor();
    assert.equal(await title(page), "Something new came in.");
    assert.equal(await page.getByText("The rest can wait.").count(), 0);
    await page.getByRole("button", { name: "1 new thing came in. Show it" }).click();
    await page.getByText("One thing waits for you.").waitFor();
    assert.deepEqual([await rows(page), page.errors], [["c-1"], []]);
    await page.close();
  }
});

test("each visit opens the first thing on the desktop, but not after the person closed a page", async () => {
  const page = await start(DESKTOP, none);
  const at = (hash) => page.waitForFunction((hash) => location.hash === hash, hash);
  const visit = async (answers) => {
    await page.getByRole("button", { name: "Find" }).click();
    await at("#/find");
    page.answers = answers;
    await page.getByRole("button", { name: /^Brief/ }).click();
  };
  await page.getByText("Nothing waits for you.").waitFor();
  // What another person owes does not need the person, so the desktop rests.
  await visit({ ...none, brief: { ...calm, owed_to_you: { count: 1, items: [{ ...todo(9), direction: "owed_to_you" }] } } });
  await page.locator("[data-k='r:c-9']").waitFor();
  await page.getByText("The rest can wait.").waitFor();
  // The first visits had nothing to open. The next one has.
  await visit(owe(1, 2));
  await at("#/brief/c-1");
  // The last thing went away while its page was open, and then the page closed. The person did not refuse the next one.
  page.answers = none;
  await page.clock.runFor(2 * MINUTE);
  await page.evaluate(() => (location.hash = "#/brief"));
  await page.getByText("Nothing waits for you.").waitFor();
  await visit(owe(3, 4));
  await at("#/brief/c-3");
  // The person closes the page while two things wait.
  await page.evaluate(() => (location.hash = "#/brief"));
  await at("#/brief");
  await visit(owe(3, 4, 5));
  await page.locator(".list .slide").nth(2).waitFor();
  await page.clock.runFor(1000);
  assert.equal(new URL(page.url()).hash, "#/brief");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the rest of Later does not come: the brief shows what it has, and says that a part is missing", async () => {
  const things = Array.from({ length: 20 }, (_, i) => ({ id: `v-${900 + i}`, title: `Away ${i}`, until: "2026-11-20", since: null }));
  const page = await start(PHONE, { brief: { ...calm, you_owe: { count: 1, items: [todo(1)] }, later: { count: 23, things, next: "20", away: {} } }, later: 500 });
  await page.locator(".list .slide").first().waitFor();
  await page.getByText("A part of your brief did not load.").waitFor();
  // The brief knows how many there are.
  await page.getByText("23 things come back").waitFor();
  await page.getByRole("button", { name: /^Later/ }).click();
  await page.getByText("Away 0", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Show 8 more" }).click();
  await page.getByText("3 more things did not load.").waitFor();
  // The rest comes at the next read.
  page.answers = { ...page.answers, later: { count: 23, things: [...things, ...[20, 21, 22].map((i) => ({ id: `v-${900 + i}`, title: `Away ${i}`, until: "2026-11-21", since: null }))], next: null } };
  await page.clock.runFor(MINUTE);
  await page.getByText("A part of your brief did not load.").waitFor({ state: "detached" });
  for (const i of [0, 19, 20, 21, 22]) await page.getByText(`Away ${i}`, { exact: true }).waitFor();
  assert.equal(await page.getByText(/did not load/).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the page with the commitments that are due does not come: the last whole brief stays, and none of them says that it can wait", async () => {
  const all = Array.from({ length: 205 }, (_, i) => ({ ...todo(i + 1), due: { date: "2026-11-15" } }));
  const page = await start(PHONE, { brief: { ...calm, you_owe: { count: 205, items: all.slice(0, 5) } }, "brief/you_owe": { items: all, next: null } });
  await page.getByRole("button", { name: "Show 20 more" }).waitFor();
  page.answers = { ...page.answers, "brief/you_owe": 500 };
  await page.clock.runFor(MINUTE);
  await page.getByText("A part of your brief did not load.").waitFor();
  assert.equal(await page.getByText(/more things? to do/).count(), 0);
  await page.close();
});

test("the brief says that Iris only looks when the engine says it, and not when the status does not load", async () => {
  const says = (page) => page.getByText("Iris only looks.").count();
  for (const [status, count] of [[(s) => ({ ...s, mode: "observe" }), 1], [(s) => ({ ...s, mode: "apply" }), 0], [500, 0]]) {
    const page = await start(PHONE, { ...owe(1), status });
    await page.locator(".list .slide").waitFor();
    await page.clock.runFor(1000);
    assert.equal(await says(page), count);
    // The status does not load any more. The mode can be another one now.
    page.answers = { ...owe(1), status: 500 };
    await page.clock.runFor(MINUTE);
    await page.getByText("A part of your brief did not load.").waitFor();
    assert.equal(await says(page), 0);
    await page.close();
  }
});

test("the brief counts only the mails that Iris changed today, and not what waits or did not happen", async () => {
  const handled = (today, count = 4210) => ({ brief: { ...calm, you_owe: { count: 1, items: [todo(1)] }, hidden: 4, handled: { count, verbs: { archive: count - 4 }, today } } });
  for (const look of [DESKTOP, PHONE, { ...PHONE, viewport: { width: 320, height: 568 } }]) {
    const page = await start(look, { ...none, ...handled(2314) });
    await page.getByRole("button", { name: "Iris handled 2,314 mails today" }).waitFor();
    assert.deepEqual(await misfits(page), []);
    page.answers = { ...none, ...handled(1) };
    await page.clock.runFor(MINUTE);
    await page.getByRole("button", { name: "Iris handled 1 mail today" }).waitFor();
    // Each change waits, or a rule refused it. The day is new, or the engine does not say it.
    for (const last of [handled(0), handled(undefined)]) {
      page.answers = { ...none, ...last };
      await page.clock.runFor(MINUTE);
      await page.getByRole("button", { name: "See what Iris did" }).waitFor();
      assert.equal(await page.getByText("Iris handled").count(), 0);
    }
    await page.close();
  }
});

test("the side of a phone never cuts the number in the iris", async () => {
  for (const [width, count, shown] of [[320, 88, 0], [352, 88, 0], [354, 88, 1], [368, 1200, 0], [369, 1200, 1], [390, 1200, 1]]) {
    const page = await start({ ...PHONE, viewport: { width, height: 700 } }, { ...none, brief: { ...calm, you_owe: { count, items: [todo(1)] } } });
    await page.locator(".hero .eye").waitFor();
    const number = page.locator(".hero .eye text").filter({ visible: true });
    assert.equal(await number.count(), shown, `${width}px`);
    if (shown) assert.ok(await number.evaluate((e) => e.getBoundingClientRect().right <= innerWidth), `${width}px`);
    await page.close();
  }
});

test("while the first copy runs, the brief says how far it is", async () => {
  const status = (s) => ({ ...s, messages: { ...s.messages, total: 38204, fetched: 12480 }, accounts: [{ ...s.accounts[0], mirror_ready_at: null }] });
  const page = await start(DESKTOP, { ...owe(1), status, brief: { ...calm, oldest_fetched: "2026-10-03", you_owe: { count: 1, items: [todo(1)] } } });
  await page.getByText("Your first brief grows now.").waitFor();
  assert.match(await page.locator(".list .top").innerText(), /Iris copied 12,480 of 38,204 mails\. This brief covers the mail since Sat, Oct 3\./);
  assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuenow"), "33");
  // The brief grows: it reads again after 5 seconds, not after a minute.
  page.answers = { ...page.answers, ...owe(1, 2) };
  await page.clock.runFor(5000);
  await page.getByText(/1 new thing came in/).waitFor();
  // Iris removes the mailbox now: that is no copy.
  page.answers = { ...page.answers, status: (s) => ({ ...status(s), accounts: [{ ...s.accounts[0], mirror_ready_at: null, state: "removing" }] }) };
  await page.clock.runFor(5000);
  await page.getByText("Your first brief grows now.").waitFor({ state: "detached" });
  assert.equal(await page.getByRole("progressbar").count(), 0);
  await page.close();
});

test("a code copies from its row, and leaves at its minute", async () => {
  const page = await start({ ...DESKTOP, permissions: ["clipboard-read", "clipboard-write"] });
  await page.getByRole("button", { name: /482 913/ }).click();
  await page.getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "482913");
  await page.clock.runFor(2000);
  assert.equal(await page.getByRole("button", { name: /482 913/ }).count(), 1);
  await page.clock.runFor(10 * MINUTE);
  assert.equal(await page.getByRole("button", { name: /482 913/ }).count(), 0);
  assert.equal(await title(page), "Eighteen things wait for you.");
  await page.close();
});

test("a code that ended while the computer slept is not there when the person comes back", async () => {
  const page = await start(PHONE);
  const code = page.getByRole("button", { name: /482 913/ });
  await code.waitFor();
  await turn(page, "hidden");
  // The time goes on, and no timer runs.
  await page.clock.setSystemTime(new Date(Date.parse(NOW) + 60 * MINUTE));
  await turn(page, "visible");
  await code.waitFor({ state: "detached" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("when the browser does not copy the code, the code stands there to select", async () => {
  for (const look of [PHONE, DESKTOP]) {
    const page = await start(look);
    const code = page.getByRole("button", { name: /482 913/ });
    await code.waitFor();
    if (look === DESKTOP) await page.waitForFunction(() => location.hash === "#/brief/rules");
    const [before] = await Promise.all([page.evaluate(() => location.hash), page.evaluate(() => (navigator.clipboard.writeText = () => Promise.reject(new Error("no"))))]);
    await code.click();
    assert.equal(await page.getByText("482913", { exact: true }).evaluate((e) => getComputedStyle(e).userSelect), "auto");
    await page.clock.runFor(10_000);
    assert.deepEqual([await page.getByText("482913", { exact: true }).count(), await page.evaluate(() => location.hash)], [1, before], "It stays, and no page opens.");
    await page.close();
  }
});

test("a quiet group is one line until a press, and all fits on each width", async () => {
  for (const width of [320, 390, 880, 881, 1280]) {
    const page = await start({ ...(width > 880 ? DESKTOP : PHONE), viewport: { width, height: 800 } });
    const group = page.locator("[data-k='g:Iris suggests']");
    await group.waitFor();
    assert.equal(await group.locator(".slide").count(), 0);
    await group.getByRole("button").click();
    assert.equal(await group.locator(".slide").count(), 5);
    assert.deepEqual(await misfits(page), [], `${width}px`);
    await group.getByRole("button", { name: "Close this group" }).click();
    assert.equal(await group.locator(".slide").count(), 0);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});
