// The page of a request to change the mailbox (client/src/ui/places/Change.svelte) in headless Chromium, with the
// small engine of ui-change-engine.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { action, engine, until } from "./ui-change-engine.mjs";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base } = await serve("ui-change");
const AGENT = { author: { kind: "agent", name: "Claude Code" } };

async function start(options, rules) {
  const page = await browser.newPage(options);
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  // The test moves the clock: the 5 seconds of Undo and the reads of the page.
  await page.clock.install();
  const at = await engine(page, rules);
  await page.goto(base + "#/brief/cs-90");
  await page.locator("main h1").waitFor();
  return { page, at, sent: (end) => at.calls.filter(([path]) => path.endsWith(end)) };
}
const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });
const card = (page) => page.locator(".result");
const says = (page, text) => page.locator("main").getByText(text).first().waitFor();
/** The page reads again and again, so the time goes on in small steps until it says this. */
async function comes(page, text) {
  const it = page.locator("main").getByText(text).first();
  for (let i = 0; i < 40 && !(await it.isVisible()); i++) (await page.clock.runFor(500), await new Promise((r) => setTimeout(r, 25)));
  await it.waitFor();
}
async function end(page) {
  assert.deepEqual(page.errors, []);
  // An answer that is on its way ends with the page, and is no failure.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
}

test("approve both: the engine gets the version and the hash of each change, and Undo takes both back", async () => {
  const { page, at, sent } = await start(DESKTOP);
  await button(page, "Approve both").click();
  await says(page, "You approved both");
  await comes(page, /Iris made the changes at/);
  assert.deepEqual(sent("/decide").map(([, body]) => body), [{ actions: at.doc.actions.map(({ n, hash }) => ({ revision: 1, n, approve: true, hash })) }]);
  await says(page, "Archived 412 mails");
  await button(page, "Undo").click();
  await comes(page, "You undid both");
  assert.equal(sent("/undo").length, 2);
  assert.equal(await card(page).getByRole("button").count(), 0, "Nothing is left to undo.");
  await end(page);
});

test("a part: a no is final, so the answer waits for 5 seconds, also when the person looks at another page", async () => {
  const { page, at, sent } = await start(DESKTOP);
  const label = page.getByRole("checkbox", { name: /Add the label/ });
  await label.click();
  await says(page, "Iris leaves this out");
  await button(page, "Approve 1 of 2").click();
  await says(page, /You said no to “Add the label “Receipts” to 35 mails”/);
  await page.clock.runFor(4000);
  await button(page, "Undo").click();
  await page.clock.runFor(10_000);
  assert.equal(at.calls.length, 0, "After Undo, nothing goes out.");
  assert.equal(await label.getAttribute("aria-checked"), "false", "The person keeps what they chose.");
  await button(page, "Approve 1 of 2").click();
  await button(page, "Find").click();
  await page.clock.runFor(1000);
  await button(page, "Brief").click();
  await says(page, "You approved a part");
  await button(page, "Undo").waitFor();
  assert.equal(sent("/decide").length, 0, "The answer waits.");
  await page.clock.runFor(4500);
  // The other part then has an Undo of its own, when Iris made that change.
  await until(() => sent("/decide").length);
  await comes(page, /Iris made the change at/);
  assert.deepEqual(sent("/decide").map(([, { actions }]) => actions.map((a) => a.approve)), [[true, false]]);
  await end(page);
});

test("no: with nothing taken, the only answer is No, and it waits for 5 seconds", async () => {
  const { page, sent } = await start(PHONE);
  for (const box of await page.getByRole("checkbox").all()) await box.click();
  await page.locator("main, .dock").getByText("Nothing changes in your mailbox.").first().waitFor();
  assert.equal(await button(page, /^Approve/).count(), 0);
  assert.equal(await button(page, "No").count(), 1);
  await button(page, "No").click();
  await says(page, "You said no");
  await page.clock.runFor(6000);
  await until(() => sent("/decide").length);
  assert.deepEqual(sent("/decide").map(([, { actions }]) => actions.map((a) => a.approve)), [[false, false]]);
  await end(page);
});

test("after a no, Take it back brings the request again, and a new answer goes out. A refusal says why", async () => {
  const { page, at, sent } = await start(DESKTOP);
  const no = async () => {
    for (const box of await page.getByRole("checkbox").all()) await box.click();
    await button(page, "No").click();
    await page.clock.runFor(5100);
  };
  await no();
  await comes(page, "Take it back");
  await card(page).getByRole("button", { name: "Take it back" }).click();
  await button(page, "Approve both").waitFor();
  assert.deepEqual(sent("/reopen").map(([, body]) => body), [{ decision: 1 }]);
  await button(page, "No").click().catch(() => {});
  await page.clock.runFor(5100);
  await comes(page, "Take it back");
  assert.equal(sent("/decide").length, 2);
  // The author writes a new version in the meantime, so the no stands.
  at.noes[0].n = 9;
  await card(page).getByRole("button", { name: "Take it back" }).click();
  await page.getByRole("alert").getByText("Iris could not take this back: this is not a decision that stands now.").waitFor();
  await page.clock.runFor(1000);
  await end(page);
});

test("a part with a no: Take it back brings only what you refused", async () => {
  const { page, at, sent } = await start(PHONE);
  await page.getByRole("checkbox", { name: /Add the label/ }).click();
  await button(page, "Approve 1 of 2").click();
  await page.clock.runFor(5100);
  await comes(page, /Iris made the change at/);
  await comes(page, "Take it back");
  assert.deepEqual(await misfits(page), []);
  // The way back stands with the part that you refused: beside its title, below the change that Iris made.
  const place = await page.evaluate(() => {
    const press = [...document.querySelectorAll("button")].find((b) => b.innerText.startsWith("Take it back"));
    const title = [...document.querySelectorAll("h2")].find((h) => h.innerText === "You said no to this");
    const top = (e) => e.getBoundingClientRect();
    const part = title.parentElement.nextElementSibling;
    return { beside: title.parentElement.contains(press) && top(press).left >= top(title).right, below: top(document.querySelector(".steps")).bottom <= top(title).top, part: part.innerText, parts: part.children.length };
  });
  assert.deepEqual([place.beside, place.below, place.parts], [true, true, 1]);
  assert.match(place.part, /label/i);
  await page.getByRole("button", { name: /^Take it back/ }).click();
  await button(page, "Approve").waitFor();
  assert.equal(sent("/reopen").length, 1);
  assert.deepEqual(at.doc.actions.map((a) => a.decision.state), ["applied", "in_review"]);
  await end(page);
});

test("Iris only looks, or is stopped: the page says what holds the change, and the person can take it back", async () => {
  for (const [rules, words] of [[{ mode: "observe" }, "Follow my rules"], [{ stopped: true }, "press Resume"]]) {
    const { page, sent } = await start(DESKTOP, rules);
    await page.locator("main").getByText(words).first().waitFor();
    await button(page, "Approve both").click();
    await page.clock.runFor(1000);
    await card(page).getByText(words).waitFor();
    // The end of a request has no way back, so it waits for 5 seconds too.
    await button(page, "Take it back").click();
    await says(page, "You took this back");
    await button(page, "Undo").click();
    await page.clock.runFor(6000);
    await says(page, "You approved both");
    assert.equal(sent("/withdraw").length, 0);
    await button(page, "Take it back").click();
    await page.clock.runFor(6000);
    await button(page, "Undo").waitFor({ state: "detached" });
    await until(() => sent("/withdraw").length === 1);
    await says(page, "You took this back");
    await end(page);
  }
});

test("the end of a request also ends what a rule allowed: the button and the page say so before it goes out", async () => {
  const rule = action(2, "trash", 3000, 1, { decision: { state: "approved", by: "rule", rule: 1 } });
  const { page, at } = await start(DESKTOP, { stopped: true, actions: [action(1, "archive", 3001, 2), rule] });
  await button(page, "Approve").click();
  await comes(page, "“Take it all back” also ends 1 change that your rules allowed.");
  await button(page, "Take it all back").click();
  await page.locator("main li", { hasText: "Taken back" }).nth(1).waitFor();
  assert.equal(at.doc.state, "open", "The page says it before the engine gets it.");
  await page.clock.runFor(6000);
  await button(page, "Undo").waitFor({ state: "detached" });
  await until(() => at.doc.actions.every((a) => a.decision.state === "cancelled"));
  await end(page);
});

test("a change of an older version that waits again has the reason of its own version", async () => {
  const actions = [action(1, "trash", 3000, 1), action(2, "archive", 3001, 2)];
  const { page, at } = await start(DESKTOP, { ...AGENT, actions, why: "The old reason." });
  at.revise([action(1, "archive", 3002, 3)], "The new reason.");
  actions[0].decision = { state: "in_review" };
  await comes(page, "There is a new version");
  await button(page, "Read the new version").click();
  await says(page, "It comes from version 1, which said: “The old reason.”");
  assert.equal(await page.getByText("It comes from version").count(), 1);
  await end(page);
});

test("after the answer, a change still says its new value and its reason", async () => {
  const actions = [action(1, "correct", 1, 0, { targets: { items: ["c-1"] }, args: { field: "due.date", value: "2031-02-03" }, why: "The mail says so." })];
  const { page } = await start(DESKTOP, { ...AGENT, actions });
  await button(page, "Approve").click();
  await comes(page, /Iris made the change at/);
  await says(page, "New value: 2031-02-03");
  await says(page, "The mail says so.");
  await end(page);
});

test("a new version while the person reads: no answer for the old one, and the approval names what they saw", async () => {
  const { page, at, sent } = await start(DESKTOP, AGENT);
  await page.getByRole("checkbox").nth(1).click();
  at.revise([action(1, "archive", 2000, 3)], "Only three newsletters.");
  await comes(page, "There is a new version");
  await page.getByRole("heading", { name: "Change 447 mails" }).waitFor();
  assert.equal(await button(page, /^(Approve|No)/).count(), 0);
  await button(page, "Read the new version").click();
  await page.getByRole("heading", { name: "Archive 3 mails" }).waitFor();
  await button(page, "Approve").click();
  await comes(page, /Iris made the change at/);
  assert.deepEqual(sent("/decide").map(([, body]) => body), [{ actions: [{ revision: 2, n: 1, approve: true, hash: "21".repeat(32) }] }]);
  await end(page);
});

test("a refused or a lost answer: the page says so and shows the request as the engine has it", async () => {
  // The author sends a new version in the moment of the press.
  let race = true;
  const first = await start(DESKTOP, { ...AGENT, fail: ({ path, at }) => void (race && path.endsWith("/decide") && ((race = false), at.revise([action(1, "archive", 2000, 3)]))) });
  await button(first.page, "Approve both").click();
  await comes(first.page, /The request changed, so Iris did not do it/);
  await first.page.getByRole("heading", { name: "Archive 3 mails" }).waitFor();
  await button(first.page, "Approve").waitFor();
  assert.ok(first.at.doc.actions.every((a) => a.decision.state !== "approved"));
  await end(first.page);
  // The engine wrote the answer, and the connection broke.
  const second = await start(DESKTOP, { fail: ({ path }) => (path.endsWith("/decide") ? "lost" : 0) });
  await button(second.page, "Approve both").click();
  await comes(second.page, /Iris made the changes at/);
  assert.equal(second.sent("/decide").length, 1);
  assert.equal(await second.page.getByRole("alert").count(), 0, "The page shows what the engine did, so nothing is unknown.");
  await end(second.page);
});

test("a very large answer that fails in the middle: each change shows what the engine took, and the rest still waits", async () => {
  let race = true;
  const actions = Array.from({ length: 501 }, (_, i) => action(i + 1, "archive", 3000 + i, 1));
  const { page, at, sent } = await start(DESKTOP, { actions, fail: ({ body, path }) => (path.endsWith("/decide") && body.actions.length === 1 && race ? ((race = false), 409) : 0) });
  // Each change shows its mail before the person answers.
  await page.waitForFunction(() => document.querySelectorAll("main li .line").length === 501);
  await button(page, "Approve all 501").click();
  await comes(page, "Iris took a part of your answer. The changes with a tick still wait for you.");
  await button(page, "Approve").waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll("main li")].filter((li) => li.innerText.includes("Iris did this")).length === 500);
  assert.equal(await page.getByRole("checkbox").count(), 1);
  await button(page, "Approve").click();
  await comes(page, "You approved all 501");
  // Iris does the last change a moment after the answer.
  await until(() => at.doc.actions.every((a) => a.decision.state === "applied"));
  assert.deepEqual(sent("/decide").map(([, { actions }]) => actions.length), [500, 1]);
  await end(page);
});

test("before the answer, the page shows the new value of a change and what Iris refused", async () => {
  const actions = [action(1, "correct", 1, 0, { targets: { items: ["c-1"] }, args: { field: "due.date", value: "2031-02-03" } }), action(2, "archive", 3000, 1), action(3, "trash", 3001, 1, { decision: { state: "denied", by: "limit", reason: "Iris never does this." } })];
  const { page } = await start(PHONE, { ...AGENT, actions });
  await says(page, "New value: 2031-02-03");
  await says(page, "Decided without you");
  await says(page, "Iris refused this: Iris never does this");
  await button(page, "Approve both").waitFor();
  await end(page);
});

test("a request that is gone says so in words of Iris, and a page that gets no answer has one way on", async () => {
  let code = 404;
  const { page } = await start(DESKTOP, { fail: ({ path }) => (path === "changesets/cs-90" ? code : 0) });
  await says(page, "Iris does not have this request.");
  await says(page, "It is not here any more, or its address is wrong.");
  await end(page);
  code = 500;
  const lost = await start(PHONE, { fail: ({ path }) => (path === "changesets/cs-90" ? code : 0) });
  await says(lost.page, "Iris cannot show this request now.");
  code = 0;
  await button(lost.page, "Try again").click();
  await button(lost.page, "Approve both").waitFor();
  await end(lost.page);
});

test("the engine is down: the person cannot decide, and the page works again when it is back", async () => {
  let down = false;
  const { page, sent } = await start(DESKTOP, { fail: () => (down ? "down" : 0) });
  await button(page, "Approve both").waitFor();
  down = true;
  await comes(page, "Iris does not answer, so you cannot decide now.");
  assert.equal(await button(page, /^(Approve|No)/).count(), 0);
  down = false;
  await button(page, "Try again").click();
  await button(page, "Approve both").waitFor();
  assert.equal(sent("").length, 0);
  await end(page);
});

test("phone: words to the author keep No and Approve, go out once, and the new version answers them", async () => {
  let lost = true;
  const { page, at, sent } = await start(PHONE, { ...AGENT, fail: ({ path }) => (path.endsWith("/comments") && lost ? ((lost = false), "lost") : 0) });
  await button(page, "Ask to change").click();
  await page.getByRole("textbox").fill("Keep the receipts.");
  await button(page, "Close").click();
  await button(page, "No").waitFor();
  await button(page, "Approve both").waitFor();
  // A draft on the page opens the field again.
  await button(page, /Edit/).click();
  await button(page, "Ask").click();
  await says(page, "You asked for a change");
  await button(page, "Undo").click();
  await page.clock.runFor(6000);
  assert.equal(at.calls.length, 0);
  await page.getByText("Keep the receipts.").first().waitFor();
  await button(page, /Edit/).click();
  await button(page, "Ask").click();
  await page.clock.runFor(6000);
  // The answer is lost, so the same call goes out again. The key is the same, and the engine keeps the words one time.
  await button(page, "Undo").waitFor({ state: "detached" });
  await says(page, /The new version comes back to your brief/);
  await until(() => sent("/comments").length === 2);
  const [first, second] = sent("/comments").map(([, b]) => b);
  assert.deepEqual([first.revision, first.text], [1, "Keep the receipts."]);
  assert.match(first.key, /^[\w-]{16,64}$/);
  assert.deepEqual(second, first);
  assert.equal(at.doc.comments.length, 1);
  // The author takes long: the person can still decide this version.
  await button(page, "More").click();
  await page.getByText("Decide now").click();
  await button(page, "Approve both").waitFor();
  await button(page, "No").waitFor();
  at.revise([action(1, "archive", 1000, 412)], "Only the newsletters.");
  await comes(page, "This is the new version. You asked: “Keep the receipts.”");
  await button(page, "Approve").waitFor();
  const before = page.locator("main .words li");
  assert.equal(await before.count(), 0);
  // A second question to the author: the older words stand at the end of the page, and each one is there one time.
  // The engine has your words, so the field is empty again, and it opens with a press.
  await button(page, "Ask to change").click();
  assert.equal(await page.getByRole("textbox").inputValue(), "");
  await page.getByRole("textbox").fill("Also the tickets.");
  await button(page, "Ask").click();
  await page.clock.runFor(6000);
  await until(() => at.doc.comments?.length === 2);
  at.revise([action(1, "archive", 1000, 400)], "Without the tickets.");
  await comes(page, "This is the new version. You asked: “Also the tickets.”");
  await page.getByRole("heading", { name: "You asked before" }).waitFor();
  assert.deepEqual(await before.locator("p:first-child").allInnerTexts(), ["Keep the receipts."]);
  assert.match(await before.locator("p").last().innerText(), /\d:\d\d [AP]M/);
  await end(page);
});

/** A page for words to the author. `plan`: what goes wrong with each next call. `theirs`: words of another window that arrive with the last of them. */
async function wishes() {
  const at = { plan: [], theirs: "", keys: [] };
  const { page, at: engine } = await start(PHONE, {
    ...AGENT,
    fail: ({ path, body, at: { doc } }) => {
      if (!path.endsWith("/comments")) return 0;
      at.keys.push(body.key);
      const wrong = at.plan.shift() ?? 0;
      if (at.theirs && !at.plan.length) {
        (doc.comments ??= []).push({ revision: body.revision, text: at.theirs, key: "the-other-window", at: doc.submitted });
        at.theirs = "";
      }
      return wrong;
    },
  });
  const field = page.getByRole("textbox");
  const [more, edit] = [button(page, "More"), button(page, /^(Edit|Ask to change)/)];
  return Object.assign(at, {
    page,
    engine,
    said: () => (engine.doc.comments ?? []).map((k) => k.text),
    older: () => page.locator("main .words li p:first-child").allInnerTexts(),
    /** Open the field. Words that did not arrive stand on the page, with a way to edit them. */
    open: async () => {
      if (await more.isVisible()) (await more.click(), await page.getByText("Decide now").click());
      await edit.click();
      return field.inputValue();
    },
    ask: async (text) => {
      if (text) await field.fill(text);
      await button(page, "Ask").click();
    },
    /** The 5 seconds end, and the calls go out and come to their end. */
    go: async () => {
      await page.clock.runFor(6000);
      await more.or(edit).first().waitFor();
    },
  });
}
const DOUBT = /Iris does not know if your words arrived/;

test("words with no answer stay in the field, and only the answer to them says that they arrived", async () => {
  const at = await wishes();
  const [mine, other] = ["Keep the receipts.", "Only the news."];
  // A fault, then no answer, and the words did not arrive. The words of another window did: the page shows them too.
  await at.open();
  Object.assign(at, { plan: [500, "down"], theirs: other });
  await at.ask(mine);
  await at.go();
  await says(at.page, "That did not work");
  await says(at.page, DOUBT);
  assert.deepEqual(await at.older(), [other]);
  assert.equal(await at.open(), mine);
  await at.ask();
  await at.go();
  await says(at.page, "You asked for a change");
  assert.deepEqual(at.said(), [other, mine]);
  assert.ok(at.keys.length === 3 && new Set(at.keys).size === 1, "the first call, its second one and the new try have one key");
  // The same words a second time are new words. While they wait, the ones from before stay on the page.
  await at.open();
  Object.assign(at, { plan: ["down", "down"], theirs: mine });
  await at.ask(mine);
  await says(at.page, "You asked for a change");
  assert.deepEqual(await at.older(), [other, mine]);
  await at.go();
  // The same words of another window do not say that these ones arrived.
  await says(at.page, DOUBT);
  assert.equal(await at.open(), mine);
  await at.ask();
  await at.go();
  await says(at.page, "You asked for a change");
  assert.deepEqual(at.said(), [other, mine, mine, mine]);
  assert.ok(at.keys.length === 6 && new Set(at.keys.slice(3)).size === 1 && at.keys[3] !== at.keys[0]);
  // Undo goes back to "Decide now".
  await at.open();
  await at.ask(other);
  await button(at.page, "Undo").click();
  await button(at.page, /^Edit/).waitFor();
  assert.equal(await at.page.getByText("You asked for a change").count(), 0);
  await end(at.page);
});

test("words that arrived with no answer go out again with their key, until the person sends other words", async () => {
  const at = await wishes();
  const [mine, other] = ["Keep the receipts.", "Only the news."];
  await at.open();
  at.plan = ["lost", "lost"];
  await at.ask(mine);
  await at.go();
  // The page shows the words, because the engine has them. It does not say that these are the ones of this call.
  await says(at.page, DOUBT);
  assert.equal(await at.page.getByText("You asked for a change").count(), 0);
  assert.deepEqual([at.said(), await at.older()], [[mine], [mine]]);
  assert.equal(await at.open(), mine);
  // Other words that the person takes back are no new words yet.
  await at.ask(other);
  await button(at.page, "Undo").click();
  await at.open();
  at.plan = ["lost", "lost"];
  await at.ask(mine);
  await at.go();
  await says(at.page, DOUBT);
  assert.deepEqual([at.said(), new Set(at.keys).size], [[mine], 1]);
  // Other words go out. After them, the first words are new words.
  await at.open();
  await at.ask(other);
  await at.go();
  await says(at.page, "You asked for a change");
  await at.open();
  await at.ask(mine);
  await at.go();
  await says(at.page, "You asked for a change");
  assert.deepEqual([at.said(), new Set(at.keys).size], [[mine, other, mine], 3]);
  // Words with no answer are new words on the next version too.
  await at.open();
  at.plan = ["down", "down"];
  await at.ask(other);
  await at.go();
  at.engine.revise([action(1, "archive", 1000, 412)], "Only the newsletters.");
  await comes(at.page, `This is the new version. You asked: “${mine}”`);
  assert.equal(await at.open(), other);
  await at.ask();
  await at.go();
  await says(at.page, "You asked for a change");
  assert.deepEqual([at.said(), new Set(at.keys).size], [[mine, other, mine, other], 5]);
  // Another window ends the request. The page still says that these words have no answer.
  await at.open();
  at.plan = ["down", "down"];
  await at.ask(mine);
  await at.go();
  at.engine.doc.actions.at(-1).decision = { state: "denied", by: "person" };
  await comes(at.page, "You said no");
  await says(at.page, DOUBT);
  await end(at.page);
});

test("after a page load, the request shows the words that arrived, and the field has no old words", async () => {
  const at = await wishes();
  const [mine, other] = ["Keep the receipts.", "Only the news."];
  for (const [plan, text] of [[["down", "down"], other], [["lost", "lost"], mine]]) {
    await at.open();
    at.plan = plan;
    await at.ask(text);
    await at.go();
    await says(at.page, DOUBT);
    await at.page.reload();
    await at.page.locator("main h1").waitFor();
    // Only the second words arrived.
    if (text === mine) await says(at.page, `“${mine}”`);
    assert.equal(await at.page.getByText("You asked for a change").count(), text === mine ? 1 : 0);
    assert.equal(await at.open(), "");
    await button(at.page, "Close").click();
  }
  assert.deepEqual(at.said(), [mine]);
  await end(at.page);
});

test("the mails of a change come 40 at a time, and a mail that is gone opens nothing", async () => {
  const { page } = await start(DESKTOP);
  const mails = page.locator("main li").first().locator(".line");
  assert.equal(await mails.count(), 2);
  await button(page, /^Show 40 more of 412/).click();
  await page.waitForFunction(() => document.querySelectorAll("main li:first-child .line").length === 42);
  assert.equal(await page.locator("main li").first().locator("div.line").count(), 1);
  assert.match(await page.locator("main li").first().locator("div.line").innerText(), /not in your mailbox any more/);
  await button(page, /^Show all 35/).click();
  await page.waitForFunction(() => document.querySelectorAll("main li:nth-child(2) .line").length === 35);
  await mails.first().click();
  assert.equal(await page.evaluate(() => location.hash), "#/brief/m-3000");
  await end(page);
});

test("the page fits on each screen, also with long words", async () => {
  const long = "https://example.com/".padEnd(120, "abcdefgh");
  const actions = () => [action(1, "label", 1000, 412, { args: { label: long }, why: long, flags: ["bulk"] }), action(2, "archive", 3000, 1)];
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 320, height: 300 }]) {
    const small = viewport.width < 880;
    const { page } = await start({ viewport, isMobile: small, hasTouch: small, reducedMotion: "reduce" }, { actions: actions(), why: long, author: { kind: "agent", name: long } });
    assert.deepEqual(await misfits(page), [], `${viewport.width} x ${viewport.height}`);
    await button(page, "Approve both").click();
    await page.clock.runFor(2000);
    await says(page, "You approved both");
    assert.deepEqual(await misfits(page), [], `${viewport.width} x ${viewport.height}, after the answer`);
    await end(page);
  }
});

test("a mixed request while Iris only looks: the page says which part waits. A new version that the author writes says so", async () => {
  const first = await start(DESKTOP, { ...AGENT, mode: "observe", actions: [action(1, "archive", 3000, 1), action(2, "close", 1, 0, { targets: { items: ["c-1"] } })] });
  await says(first.page, "1 of these 2 changes waits until you choose “Follow my rules”. Iris does the rest at once.");
  await end(first.page);
  const second = await start(DESKTOP, { ...AGENT, actions: [action(1, "archive", 3000, 1, { decision: { state: "replaced", by: "author" } })] });
  second.at.doc.state = "draft";
  await comes(second.page, "Claude Code writes a new version");
  assert.equal(await second.page.getByText("Iris refused this").count(), 0);
  await end(second.page);
});

test("the new version of a request waits in the brief, also while its page is open", async () => {
  const { page, at } = await start(DESKTOP, AGENT);
  const row = page.locator(".list [data-k='r:cs-90']");
  await row.waitFor();
  await page.locator(".pane").getByRole("textbox").fill("Keep the receipts.");
  await button(page, "Ask").click();
  await row.getByText("You asked for a change").waitFor();
  await page.clock.runFor(6000);
  await until(() => at.doc.comments?.length === 1);
  // The same version in the list is no news.
  await page.clock.runFor(61_000);
  await row.getByText("You asked for a change").waitFor();
  at.revise([action(1, "archive", 1000, 412)], "Only the newsletters.");
  await comes(page, "This is the new version.");
  await page.clock.runFor(61_000);
  await row.getByText("You asked for a change").waitFor({ state: "detached" });
  await end(page);
});
