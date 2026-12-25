// The page of a request to send a mail (client/src/ui/places/Change.svelte) in headless Chromium, with the small
// engine of ui-change-engine.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { action, engine, reminder, send, until } from "./ui-change-engine.mjs";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base } = await serve("ui-send");
const AGENT = { author: { kind: "agent", name: "Claude Code" }, why: "Dana did not send the signed renewal yet." };
const one = (rest = {}) => ({ ...AGENT, actions: [send()], drafts: { 1: reminder() }, ...rest });

async function start(options, rules) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(5000);
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.clock.install();
  const at = await engine(page, rules);
  await page.goto(base + "?look=new#/brief/cs-90");
  await page.locator("main h1").waitFor();
  return { page, at, sent: (end) => at.calls.filter(([path]) => path.endsWith(end)) };
}
const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });
const said = (page, text) => page.locator("main").getByText(text).first();
/** The page reads again and again, so the time goes on in small steps until it says this. */
async function comes(page, text, ms = 500) {
  for (let i = 0; i < 80 && !(await said(page, text).isVisible()); i++) (await page.clock.runFor(ms), await new Promise((r) => setTimeout(r, 25)));
  await said(page, text).waitFor();
}
async function end(page) {
  assert.deepEqual(page.errors, []);
  // An answer that is on its way ends with the page, and is no failure.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
}

test("approve a mail: the hash of what you saw goes out, the mail waits one minute, and then it left", async () => {
  const { page, at, sent } = await start(DESKTOP, one());
  await said(page, "It names a date: “We need it by December 1”.").waitFor();
  assert.equal(await page.locator("mark").innerText(), "We need it by December 1.");
  await said(page, "Approve sends the mail in one minute. You can stop it.").waitFor();
  await button(page, "Approve").click();
  await comes(page, /^Leaves in 0:/);
  assert.deepEqual(sent("/decide").map(([, body]) => body), [{ actions: [{ revision: 1, n: 1, approve: true, hash: at.doc.actions[0].hash }] }]);
  await said(page, "You approved this mail").waitFor();
  at.skip = 60_000;
  await comes(page, /^Sent at/);
  assert.equal(await button(page, "Stop it").count(), 0, "After the mail left, nothing takes it back.");
  assert.equal(await button(page, "Undo").count(), 0);
  await end(page);
});

test("stop a mail in its minute: it does not leave, and a mail that the engine took cannot be stopped", async () => {
  const first = await start(PHONE, one());
  await button(first.page, "Approve").click();
  await comes(first.page, /^Leaves in 0:/);
  await button(first.page, "Stop it").click();
  await comes(first.page, "You stopped it, so it did not leave");
  first.at.skip = 90_000;
  await first.page.clock.runFor(10_000);
  assert.equal(first.at.doc.actions[0].decision.state, "denied");
  assert.equal(await button(first.page, "Stop it").count(), 0);
  await end(first.page);

  const second = await start(DESKTOP, one({ fail: ({ path }) => (path.endsWith("/cancel") ? 409 : 0) }));
  await button(second.page, "Approve").click();
  await comes(second.page, /^Leaves in 0:/);
  await button(second.page, "Stop it").click();
  await comes(second.page, "The mail leaves now. Nobody can stop it any more.");
  assert.equal(await button(second.page, "Stop it").count(), 0);
  await end(second.page);

  // No answer: the mail can still leave, so the person can press again.
  let lost = true;
  const third = await start(DESKTOP, one({ fail: ({ path }) => (path.endsWith("/cancel") && lost ? ((lost = false), 503) : 0) }));
  await button(third.page, "Approve").click();
  await comes(third.page, /^Leaves in 0:/);
  await button(third.page, "Stop it").click();
  await third.page.getByRole("alert").waitFor();
  await button(third.page, "Stop it").click();
  await comes(third.page, "You stopped it, so it did not leave");
  await end(third.page);
});

test("what holds an approved mail: sending is off, Iris is stopped, observe mode, the Bcc check", async () => {
  for (const [rules, words] of [[{ sending: false }, "Waits, because sending is off"], [{ stopped: true }, "Waits until you press Resume"], [{ mode: "observe" }, "Waits until you choose “Follow my rules”"], [{ bcc: "gmail" }, /^Waits, because Iris did not check yet that Gmail/]]) {
    const { page } = await start(DESKTOP, one(rules));
    await button(page, "Approve").click();
    await comes(page, words);
    await page.clock.runFor(1000);
    // Also then, the person can stop it.
    await button(page, "Stop it").waitFor();
    await end(page);
  }
});

test("phone: a long mail shows to its end before Approve, and No and the words to the author stay", async () => {
  const body = [{ text: "One more line of a long mail.\n".repeat(60) }, { text: "The last line." }];
  const { page } = await start(PHONE, one({ drafts: { 1: reminder({ body }) } }));
  const read = button(page, "Read on");
  await read.waitFor();
  assert.equal(await button(page, "Approve").count(), 0);
  await button(page, "No").waitFor();
  await button(page, "Ask to change").waitFor();
  for (let i = 0; i < 12 && (await read.count()); i++) {
    await read.click();
    await page.clock.runFor(1000);
    await new Promise((r) => setTimeout(r, 200));
  }
  await button(page, "Approve").waitFor();
  await end(page);
});

test("a mail that Iris cannot show, or that did not come with the request, can only get a no", async () => {
  for (const drafts of [{ 1: { draft: "d-21", thread: null, readable: false } }, {}]) {
    const { page, sent } = await start(DESKTOP, one({ drafts }));
    assert.equal(await button(page, /^Approve/).count(), 0);
    await button(page, "No").click();
    await said(page, "No mail leaves.").waitFor();
    await page.clock.runFor(6000);
    await comes(page, "You said no");
    await until(() => sent("/decide").length);
    assert.deepEqual(sent("/decide").map(([, { actions }]) => actions.map((a) => a.approve)), [[false]]);
    await end(page);
  }
});

test("one mail of several: the person leaves it out, and the other parts go on", async () => {
  const actions = [send(), send(2, { flags: [] }), action(3, "label", 5002, 35, { args: { label: "Receipts" } })];
  const { page, sent } = await start(DESKTOP, { ...AGENT, actions, drafts: { 1: reminder(), 2: reminder({ draft: "d-22", thread: null, to: [{ address: "sam@x.example" }] }) } });
  await page.getByRole("heading", { name: "Send 2 mails and change 35 mails" }).waitFor();
  await page.getByRole("checkbox", { name: /sam@x.example/ }).click();
  await button(page, "Approve 2 of 3").click();
  // A no is final, so all of the answer waits, and Undo takes all of it back.
  await said(page, "Leaves one minute after these 5 seconds").waitFor();
  assert.equal(sent("/decide").length, 0);
  await page.clock.runFor(6000);
  await comes(page, /^Leaves in 0:/);
  await comes(page, /Iris made the change at/);
  assert.deepEqual(sent("/decide").map(([, { actions }]) => actions.map((a) => a.approve)), [[true, false, true]]);
  assert.equal(await button(page, "Stop it").count(), 1);
  await end(page);
});

test("write it myself: a no to this mail only, and then its draft opens", async () => {
  const { page, sent } = await start(DESKTOP, one());
  await button(page, "More").click();
  await page.getByText("Write it myself").click();
  await page.waitForFunction(() => location.hash === "#/brief/write/d-21" || location.hash === "#/write/d-21");
  assert.deepEqual(sent("/decide").map(([, { actions }]) => actions.map((a) => a.approve)), [[false]]);
  await end(page);
  // A draft that cannot change has no such step, and a new mail in the conversation shows.
  const late = await start(DESKTOP, one({ drafts: { 1: reminder({ change: null, newer_mail: true }) } }));
  await said(late.page, "A new mail came into this conversation").waitFor();
  assert.equal(await button(late.page, "More").count(), 0);
  await end(late.page);
});

test("a new version of the mail: no approval before the person reads it", async () => {
  const { page, at, sent } = await start(DESKTOP, one());
  at.drafts[1] = reminder({ body: [{ text: "A very different text." }] });
  at.revise([send()], "Shorter.");
  await comes(page, "There is a new version");
  assert.equal(await button(page, "Approve").count(), 0);
  assert.equal(await said(page, "A very different text.").count(), 0, "The page keeps the version that the person reads.");
  await button(page, "Read the new version").click();
  await said(page, "A very different text.").waitFor();
  await button(page, "Approve").click();
  await comes(page, /^Leaves in 0:/);
  assert.deepEqual(sent("/decide").map(([, { actions }]) => [actions.length, actions[0].revision, actions[0].hash]), [[1, 2, "21".repeat(32)]]);
  await end(page);
});

test("the page of a mail fits on each screen, also with long words", async () => {
  const long = "https://example.com/".padEnd(120, "abcdefgh");
  const flags = ["new_recipient", "outside_thread", "money", "untrusted_content"];
  const drafts = () => ({ 1: reminder({ cc: [{ address: `${"a".repeat(60)}@${"b".repeat(60)}.example`, flags: flags.slice(0, 2) }], subject: [{ text: long }], body: [{ text: long, flags: ["money"] }, { text: long, flags: ["untrusted_content"], source: "m-9" }] }) });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 320, height: 300 }]) {
    const small = viewport.width < 880;
    const { page } = await start({ viewport, isMobile: small, hasTouch: small, reducedMotion: "reduce" }, one({ drafts: drafts(), actions: [send(1, { flags })], sending: false }));
    assert.deepEqual(await misfits(page), [], `${viewport.width} x ${viewport.height}`);
    // On the phone, the button shows the mail to its end first.
    for (let i = 0; i < 20 && !(await said(page, "You approved this mail").count()); i++) (await button(page, /^(Approve|Read on)$/).click({ timeout: 500 }).catch(() => {}), await page.clock.runFor(300));
    await comes(page, "Waits, because sending is off");
    assert.deepEqual(await misfits(page), [], `${viewport.width} x ${viewport.height}, after the answer`);
    await end(page);
  }
});

test("a mail that you did not send shows no words after a reload, because its draft can change", async () => {
  const { page, at } = await start(DESKTOP, one());
  await button(page, "No").click();
  await page.clock.runFor(6000);
  await until(() => at.doc.actions[0].decision.state === "denied");
  await said(page, "The signed copy is enough.").waitFor();
  at.drafts[1] = reminder({ body: [{ text: "Words of another request." }] });
  await page.reload();
  await said(page, "The draft can be different now").waitFor();
  assert.equal(await page.getByText("Words of another request.").count(), 0);
  await button(page, "Open the draft").click();
  await page.waitForFunction(() => location.hash.endsWith("/write/d-21"));
  await end(page);
});

test("a mail that nobody could stop can be stopped again after its next approval", async () => {
  const { page, at } = await start(DESKTOP, one({ fail: ({ path }) => (path.endsWith("/cancel") ? 409 : 0) }));
  await button(page, "Approve").click();
  await comes(page, /^Leaves in 0:/);
  await button(page, "Stop it").click();
  await comes(page, "Nobody can stop it any more.");
  assert.equal(await button(page, "Stop it").count(), 0);
  at.doc.actions[0].decision = { state: "held", by: "person", at: new Date(Date.now() + 30_000).toISOString() };
  await comes(page, /^Leaves in/);
  await button(page, "Stop it").waitFor();
  assert.equal(await said(page, "Nobody can stop it any more.").count(), 0);
  await end(page);
});

test("a yes to a draft waits for 5 seconds, because Iris deletes no draft", async () => {
  const draft = () => action(1, "draft", 3000, 1, { targets: { threads: ["t-1"] }, args: { to: ["dana@acme.example"], subject: "Re: Renewal", body: "Thanks, Dana." } });
  const { page, sent } = await start(DESKTOP, { ...AGENT, actions: [draft()], drafts: { 1: reminder({ draft: null, body: [{ text: "Thanks, Dana." }] }) } });
  await said(page, "Approve saves it in your drafts. No mail leaves.").waitFor();
  await button(page, "Approve").click();
  await page.clock.runFor(4000);
  await button(page, "Undo").click();
  await page.clock.runFor(6000);
  assert.equal(sent("/decide").length, 0, "Undo stops it.");
  await button(page, "Approve").click();
  await page.clock.runFor(4000);
  assert.equal(sent("/decide").length, 0, "It waits for the full time.");
  await page.clock.runFor(2000);
  await until(() => sent("/decide").length);
  assert.deepEqual(sent("/decide").map(([, { actions }]) => actions.map((a) => a.approve)), [[true]]);
  await end(page);
});

test("a mail that waits to leave keeps its time and Stop it, also when another change waits for you or a rule approved it", async () => {
  for (const by of ["person", "rule"]) {
    const { page, at } = await start(DESKTOP, one({ actions: [send(), ...(by === "rule" ? [action(2, "label", 5002, 35, { args: { label: "Receipts" } })] : [])] }));
    if (by === "rule") at.doc.actions[0].decision = { state: "approved", by, rule: "r-1", at: new Date(Date.now()).toISOString() };
    else {
      await button(page, "Approve").click();
      await comes(page, /^Leaves in 0:/);
      // The author sends a new version in that minute, with another change.
      at.revise([action(2, "label", 5002, 35, { args: { label: "Receipts" } })], "And a label.");
      await comes(page, "And a label.");
    }
    await comes(page, /^Leaves in 0:/);
    await button(page, "Approve").waitFor();
    assert.equal(await page.getByText(/The mail to/).count(), 1);
    assert.equal(await said(page, "The signed copy is enough.").count(), 1);
    // The minute of the mail runs on while a no to the other change waits.
    await button(page, "No").click();
    await page.clock.runFor(1000);
    await said(page, /^Leaves in 0:/).waitFor();
    await button(page, "Undo").click();
    await button(page, "Stop it").click();
    await comes(page, "You stopped it, so it did not leave");
    await button(page, "Approve").waitFor();
    assert.equal(await said(page, "The signed copy is enough.").count(), 1);
    assert.equal(at.doc.actions[0].decision.state, "denied");
    await end(page);
  }
});

test("each mail of the conversation can be read before the yes", async () => {
  const mails = Array.from({ length: 52 }, (_, i) => `m-${3014 + i}`);
  const { page } = await start(DESKTOP, one({ actions: [send(1, { resolved: { messages: mails } })] }));
  await button(page, /^Show 40 of the 52 mails of the conversation/).click();
  await page.waitForFunction(() => document.querySelectorAll(".mails > *").length === 40);
  await button(page, /^Show all 52/).click();
  await page.waitForFunction(() => document.querySelectorAll(".mails > *").length === 52);
  await end(page);
  const few = await start(DESKTOP, one({ actions: [send(1, { resolved: { messages: mails.slice(0, 3) } })] }));
  await button(few.page, /^Show the conversation: 3 mails/).click();
  await few.page.waitForFunction(() => document.querySelectorAll(".mails > *").length === 3);
  assert.equal(await button(few.page, /^Show/).count(), 0);
  await end(few.page);
});

test("after a reload, a saved reply does not say that it has no subject, and a refused mail says why", async () => {
  const args = { to: ["dana@acme.example"], cc: [], body: "Thanks, Dana." };
  // A new answer to a conversation, and a change of an answer that is there.
  for (const targets of [{ threads: ["t-1"] }, { drafts: ["d-21"] }]) {
    const { page, at } = await start(DESKTOP, { ...AGENT, actions: [action(1, "draft", 3000, 1, { targets, args })], drafts: { 1: reminder({ body: [{ text: "Thanks, Dana." }] }) } });
    await button(page, "Approve").click();
    await page.clock.runFor(6000);
    await until(() => at.doc.actions[0].decision.state !== "in_review");
    await page.reload();
    await button(page, "Look at it").or(said(page, "Save a draft to")).first().waitFor();
    assert.equal(await page.getByText("No subject").count(), 0);
    await end(page);
  }
  const { page } = await start(DESKTOP, one({ actions: [send(1, { decision: { state: "denied", by: "engine", reason: "The draft changed after the request." } })] }));
  await said(page, "Iris refused this: The draft changed after the request").waitFor();
  await end(page);
});

test("the person goes to another page while the no goes out: the draft does not take its place", async () => {
  const { page, sent } = await start(DESKTOP, one({ slow: 400 }));
  await button(page, "More").click();
  await page.getByText("Write it myself").click();
  await page.evaluate(() => (location.hash = "#/brief/m-55210"));
  await until(() => sent("/decide").length);
  await new Promise((r) => setTimeout(r, 900));
  await page.clock.runFor(1000);
  assert.match(await page.evaluate(() => location.hash), /m-55210$/);
  await end(page);
});

test("the row of the brief gets quiet only when nothing of the request waits for the person", async () => {
  const { page } = await start(DESKTOP, one({ actions: [send(), send(2)], drafts: { 1: reminder(), 2: reminder({ draft: "d-22", to: [{ address: "sam@x.example" }] }) } }));
  const row = page.locator(".list [data-k='r:cs-90']");
  await row.waitFor();
  await button(page, "More").first().click();
  await page.getByText(/^Write the mail to .* myself/).first().click();
  await page.waitForFunction(() => location.hash.includes("/write/d-2"));
  assert.equal(await row.getByText("You said no").count(), 0);
  await page.goBack();
  await button(page, "No").click();
  await row.getByText("You said no").waitFor();
  await end(page);
});

test("observe mode holds a mail also when only a step waits that Iris does in each mode", async () => {
  const { page, at } = await start(DESKTOP, one({ mode: "observe" }));
  await button(page, "Approve").click();
  await comes(page, "Waits until you choose “Follow my rules”");
  at.revise([action(2, "close", 1, 0, { targets: { items: ["c-1"] } })], "And close it.");
  at.skip = 90_000;
  await comes(page, "And close it.");
  await button(page, "Approve").waitFor();
  await page.clock.runFor(3000);
  await said(page, "Waits until you choose “Follow my rules”").waitFor();
  assert.equal(await said(page, /^Leaves/).count(), 0);
  await end(page);
});

test("a mail that leaves while the person reads an older version of the request says that it left, and when", async () => {
  const label = (n) => action(n, "label", 5002, 35, { args: { label: "Receipts" } });
  const { page, at } = await start(DESKTOP, one());
  await button(page, "Approve").click();
  await comes(page, /^Leaves in 0:/);
  at.revise([label(2)], "And a label.");
  await comes(page, "And a label.");
  at.revise([label(3)], "And another label.");
  await comes(page, "There is a new version");
  await said(page, /^Leaves in 0:/).waitFor();
  at.skip = 90_000;
  await comes(page, /^Sent at/);
  await said(page, "There is a new version").waitFor();
  await button(page, "Read the new version").click();
  await said(page, "And another label.").waitFor();
  await said(page, /^Sent at/).waitFor();
  await end(page);
});

test("the author takes the request back in the minute of its mail: the card and the answer say the same", async () => {
  const { page, at } = await start(DESKTOP, one());
  await button(page, "Approve").click();
  await comes(page, /^Leaves in 0:/);
  Object.assign(at.doc, { state: "withdrawn", withdrawn_by: "author" });
  for (const a of at.doc.actions) a.decision = { state: "cancelled", by: "author" };
  await comes(page, "Claude Code took it back, so it did not leave");
  await said(page, "Claude Code took this back").waitFor();
  await end(page);
});
