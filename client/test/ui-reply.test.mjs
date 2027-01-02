// The reply of Iris (client/src/ui/reply.svelte.ts) with a fake engine: one key for one mail,
// the way after Send, and the words that stay.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { load, mount, until } from "./mount.mjs";

Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: window.sessionStorage });
window.Element.prototype.scrollIntoView ??= () => {}; // happy-dom has none.
const { newDays } = await load("/src/ui/days.ts");
const { forget } = await load("/src/ui/load.svelte.ts");
const from = (name, address) => ({ name, address });
const START = {
  account: "a-1", parent: { id: "m-9", from: from("Dana Whitfield", "dana@acme.example"), date: "2026-11-17T09:12:00Z", text: "Can you sign on Tuesday?" },
  to: ["dana@acme.example"], cc: [], all: ["sam@acme.example"], subject: "Re: Contract", topic: "Contract",
  conversation: [{ id: "m-9", from: from("Dana Whitfield", "dana@acme.example"), received: "2026-11-17T09:12:00Z", to: "you@example.com", you: false, hostile: false, text: "Can you sign on Tuesday?", cut: false }],
  earlier: 0,
};
const NEXT = { ...START, parent: { ...START.parent, id: "m-12" } };
const saved = () => JSON.parse(window.sessionStorage.getItem(`iris.write.t-${count}`) ?? "null");
const taken = () => JSON.parse(window.sessionStorage.getItem(`iris.write.t-${count}.taken`) ?? "null");

const WAITS = () => ({ state: "waiting", draft: "d-3", sending: true, leaves_at: new Date(Date.now() + 60_000).toISOString() });

/** A fake engine. A test changes its answers. An answer is [status, body], a promise of it, or "lost". */
let engine, asked, count = 0;
const posts = (path) => asked.filter((a) => a.method === "POST" && (!path || a.path === path));
beforeEach(() => {
  window.sessionStorage.clear();
  forget();
  // Each test has its own conversation: the client keeps words that did not leave.
  count++;
  asked = [];
  engine = {
    start: START, draft: [404, { error: "Not found." }], on: true, account: null, way: WAITS(),
    write: () => [201, { write: "cs-5" }], stop: () => ((engine.way = { state: "stopped", reason: "Cancelled in the outbox.", draft: "d-3", change: "update" }), [200, {}]),
    intent: () => [200, { body: "Hi Dana, I sign on Wednesday.", based_on: "m-9" }],
  };
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    asked.push({ method, path, body });
    const answer = await (method === "POST"
      ? path === "write" ? engine.write(body) : path.endsWith("/draft") ? engine.intent(body) : engine.stop(path)
      : path.endsWith("/reply") ? [200, engine.start]
      : path.endsWith("/draft") ? engine.draft
      : path.startsWith("write/") ? [200, engine.way]
      : path.startsWith("drafts/") ? (engine.content ?? [404, { error: "Not found." }])
      : path === "outbox" ? [200, { sending: { on: engine.on, since: null }, count: 0, sends: [], next: null }]
      : path === "status" ? [200, { accounts: [{ id: 1, address: "you@example.com", provider: "gmail", state: engine.account }], messages: {} }]
      : [404, { error: "Not found." }]);
    if (answer === "lost") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(answer[1]), { status: answer[0], headers: { "content-type": "application/json" } });
  };
});
// A reply lives longer than its page. Svelte warns when a value of it stopped with the page.
const warned = [];
console.warn = (...parts) => warned.push(parts.join(" "));
afterEach(() => assert.deepEqual(warned.splice(0), []));

/** A page with the field and the mail that leaves. */
async function open(props = {}) {
  const app = await mount("/dev/PartsReply.svelte", { thread: `t-${count}`, every: 5, ...props });
  const $ = (q) => app.target.querySelector(q);
  const field = () => $("textarea");
  const button = (name) => [...app.target.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === name);
  const press = async (name) => (await until(() => button(name)), button(name).click(), app.flushSync());
  const type = (el, value) => ((el.value = value), el.dispatchEvent(new window.Event("input", { bubbles: true })), app.flushSync());
  const says = (text) => until(() => (app.flushSync(), app.target.textContent.replace(/\s+/g, " ").includes(text)));
  await until(() => (app.flushSync(), $("textarea, .mine, .tell")));
  const words = (text) => ($(".say")?.dispatchEvent(new window.Event("focusin", { bubbles: true })), type(field(), text));
  return { ...app, $, field, button, press, type, says, words };
}

test("Send gives the mail to the engine once, and Stop it gives the words back with a new key", async () => {
  const page = await open();
  page.words("Hi Dana, yes.");
  engine.way = { state: "saving" };
  await page.press("Send");
  await page.says("Iris saves your mail. Then it waits one minute, so that you can stop it.");
  assert.ok(!page.target.textContent.includes("Leaves in"), "Nobody knows yet when it leaves.");
  assert.ok(page.button("Stop it"));
  assert.equal(page.field(), null, "One mail: the field is gone.");
  assert.equal(saved(), null);
  const [first] = posts("write");
  assert.deepEqual({ ...first.body, key: "" }, { thread: `t-${count}`, parent: "m-9", to: ["dana@acme.example"], cc: [], body: "Hi Dana, yes.", key: "", flags: [] });
  engine.way = { state: "waiting", draft: "d-3", sending: true, leaves_at: new Date(Date.now() + 42_500).toISOString() };
  await page.says("Leaves in 0:4");
  await page.says("Your mail leaves in one minute. Until then, you can stop it.");
  await page.press("Stop it");
  await page.says("Stopped. It does not leave.");
  assert.equal(posts().at(-1).path, "outbox/d-3/cancel");
  assert.equal(page.field().value, "Hi Dana, yes.");
  assert.equal(taken(), null);
  // The next press changes the same draft, as a new write.
  engine.way = { state: "saving" };
  await page.press("Send");
  const second = await until(() => posts("write")[1]);
  assert.equal(second.body.draft, "d-3");
  assert.notEqual(second.body.key, first.body.key);
  page.destroy();
});

test("one key for one mail: the same after a lost answer and a new page, another one after a change", async () => {
  let page = await open();
  page.words("Hi Dana");
  engine.write = () => "lost";
  await page.press("Send");
  await page.says("Iris does not know if it took the mail.");
  const key = posts("write")[0].body.key;
  page.destroy();
  page = await open();
  assert.equal(page.field().value, "Hi Dana");
  engine.write = () => [500, { error: "No." }];
  await page.press("Send");
  await until(() => posts("write").length === 2);
  assert.equal(posts("write")[1].body.key, key);
  await page.says("Iris does not know if it took the mail.");
  page.words("Hi Dana!");
  await page.says("The mail before this change can be on its way. Look in the Outbox before you send a second one.");
  await page.press("Send");
  assert.notEqual((await until(() => posts("write")[2])).body.key, key);
  page.destroy();
});

test("a mail that the engine can have keeps its key and its parent when a newer mail comes, so it leaves only once", async () => {
  let page = await open();
  page.words("Hi Dana");
  // The page goes away before the answer comes.
  engine.write = () => new Promise(() => {});
  await page.press("Send");
  const [first] = await until(() => posts("write").length && posts("write"));
  const kept = window.sessionStorage.getItem(`iris.write.t-${count}`);
  page.destroy();
  count++;
  first.body.thread = `t-${count}`;
  window.sessionStorage.setItem(`iris.write.t-${count}`, kept.replaceAll(`t-${count - 1}`, `t-${count}`));
  engine.start = NEXT;
  forget();
  page = await open();
  await page.says("A new mail came into this conversation.");
  // A change and its way back are the same mail.
  page.words("Hi Dana!");
  page.words("Hi Dana");
  engine.write = () => "lost";
  await page.press("Send");
  await page.says("Iris does not know if it took the mail.");
  assert.deepEqual(posts("write")[1].body, first.body);
  // The engine did not have it, and it does not take an answer to the older mail.
  engine.write = (mail) => (mail.parent === "m-12" ? [201, { write: "cs-5" }] : [409, { error: "A new mail came into this thread." }]);
  await page.press("Send");
  await until(() => posts("write").length === 3 && !page.button("Send").disabled);
  assert.deepEqual(posts("write")[2].body, first.body);
  await until(() => saved().key !== first.body.key);
  await page.says("A new mail came into this conversation. Read it before you send.");
  await page.press("Send");
  await page.says("Your mail leaves in one minute.");
  assert.equal(posts("write")[3].body.parent, "m-12");
  page.destroy();
});

test("a warning about a new address names and marks the address that the engine gives, and no other one", async () => {
  engine.start = { ...START, cc: ["lena@acme.example"], conversation: [{ ...START.conversation[0], id: "m-8", you: true, to: '"lena@acme.example" <dana@acme.example>' }, ...START.conversation] };
  const page = await open();
  page.words("Hi Dana");
  engine.write = () => [409, { error: "Look at the warnings.", flags: ["new_recipient"], new_recipients: ["Lena@acme.example"] }];
  await page.press("Send");
  await page.says("You never wrote to lena@acme.example.");
  await page.press("Add people");
  assert.deepEqual([...page.target.querySelectorAll(".look")].map((x) => x.title), ["lena@acme.example"]);
  page.destroy();
});

test("a warning says which address the person can have meant, for a new address and for a known one", async () => {
  engine.start = { ...START, cc: ["lena@acme.example", "dana@acme.exampel"] };
  const page = await open();
  page.words("Hi Dana");
  const answer = (body) => (engine.write = () => [409, { error: "Look at the warnings.", ...body }]);
  const marked = () => [...page.target.querySelectorAll(".look")].map((x) => x.title);
  answer({ flags: ["new_recipient"], new_recipients: ["lena@acme.example", "dana@acme.exampel"], alike: [{ address: "dana@acme.exampel", like: "dana@acme.example" }] });
  await page.press("Send");
  await page.says("You never wrote to dana@acme.exampel and lena@acme.example. dana@acme.exampel looks like dana@acme.example. If this is right, press Send again.");
  await page.press("Add people");
  assert.deepEqual(marked().sort(), ["dana@acme.exampel", "lena@acme.example"]);
  // The person wrote to Lena before, and the Lena of the conversation has another address.
  answer({ flags: ["outside_thread"], new_recipients: [], alike: [{ address: "lena@acme.example", like: "lena@ortiz.example" }] });
  page.words("Hi Dana and Lena");
  await page.press("Send");
  await page.says("lena@acme.example is not in this conversation, but lena@ortiz.example is. If this is right, press Send again.");
  assert.deepEqual(marked(), ["lena@acme.example"]);
  // More than one pair: the person sees each one.
  const both = (flag, fresh) => answer({ flags: [flag], new_recipients: fresh, alike: [{ address: "lena@acme.example", like: "lena@ortiz.example" }, { address: "dana@acme.exampel", like: "dana@acme.example" }] });
  both("new_recipient", ["lena@acme.example", "dana@acme.exampel"]);
  page.words("Hi both");
  await page.press("Send");
  for (const pair of ["lena@acme.example looks like lena@ortiz.example.", "dana@acme.exampel looks like dana@acme.example."]) await page.says(pair);
  both("outside_thread", []);
  page.words("Hi you two");
  await page.press("Send");
  for (const pair of ["lena@acme.example is not in this conversation, but lena@ortiz.example is.", "dana@acme.exampel is not in this conversation, but dana@acme.example is."]) await page.says(pair);
  // Each answer decides again who is new: Dana was new before, and the sync found your mail to Dana.
  answer({ flags: ["new_recipient"], new_recipients: ["lena@acme.example", "dana@acme.exampel"], alike: [] });
  page.words("Hi all");
  await page.press("Send");
  await page.says("You never wrote to ");
  answer({ flags: ["new_recipient", "outside_thread"], new_recipients: ["lena@acme.example"], alike: [{ address: "dana@acme.exampel", like: "dana@acme.example" }] });
  page.words("Hi everyone");
  await page.press("Send");
  await page.says("You never wrote to lena@acme.example.");
  await page.says("dana@acme.exampel is not in this conversation, but dana@acme.example is.");
  page.destroy();
});

test("the warnings of the engine stand over the words, and only the next press sends them", async () => {
  const page = await open();
  page.words("The offer is 400 EUR.");
  await page.press("Reply to all");
  engine.write = (mail) => (mail.flags.length ? [201, { write: "cs-5" }] : [409, { error: "Look at the warnings.", flags: ["new_recipient", "money"] }]);
  await page.press("Send");
  await page.says("You never wrote to one of these addresses. Your mail names an amount of money. If this is right, press Send again.");
  // A change makes another mail: its warnings are not known yet.
  page.words("The offer is 500 EUR.");
  await page.press("Send");
  await until(() => posts("write").length === 2);
  assert.deepEqual(posts("write")[1].body.flags, []);
  await page.says("press Send again");
  await page.press("Send");
  await page.says("Your mail leaves in one minute.");
  assert.deepEqual(posts("write")[2].body.flags, ["new_recipient", "money"]);
  assert.deepEqual(posts("write")[2].body.cc, ["sam@acme.example"]);
  page.destroy();
});

test("a newer mail keeps the words, and says so before the next press", async () => {
  const page = await open();
  page.words("Hi Dana");
  engine.write = (mail) => (mail.parent === "m-12" ? [201, { write: "cs-5" }] : ((engine.start = NEXT), [409, { error: "A new mail came into this thread." }]));
  await page.press("Send");
  await page.says("A new mail came into this conversation. Read it before you send.");
  assert.equal(page.field().value, "Hi Dana");
  assert.equal(posts("write").length, 1, "Iris does not send by itself.");
  await page.press("Send");
  await page.says("Your mail leaves in one minute.");
  page.destroy();
});

test("the words of Iris, and your words behind them, stay when a newer mail comes", async () => {
  let page = await open();
  page.words("yes, wed");
  await page.press("Write it for me");
  await page.says("Iris wrote this for you");
  page.destroy();
  engine.start = NEXT;
  forget();
  page = await open();
  await page.says("A new mail came into this conversation. Read it before you send.");
  assert.equal(page.field().value, "Hi Dana, I sign on Wednesday.");
  await page.press("Undo");
  assert.equal(page.field().value, "yes, wed");
  page.destroy();
  // The same for a draft that Iris prepared, when the engine refuses it.
  count++;
  engine.start = START;
  forget();
  engine.draft = [200, { thread: "t-1", based_on: "m-9", nudge: false, to: null, items: [], body: "Hi Dana, all good." }];
  page = await open();
  await until(() => page.field().value === "Hi Dana, all good.");
  engine.write = () => ((engine.start = NEXT), [409, { error: "A new mail came into this thread." }]);
  await page.press("Send");
  await page.says("A new mail came into this conversation. Read it before you send.");
  assert.equal(page.field().value, "Hi Dana, all good.");
  page.destroy();
});

test("an address that is not complete stops Send at its line, and a press corrects it", async () => {
  const page = await open();
  page.words("Hi");
  await page.press("Add people");
  const cc = () => page.$("[name=cc]");
  // "Reply to all" is there also when the lines are open.
  await page.press("Reply to all");
  assert.equal(page.button("Reply to all"), undefined);
  await page.press("Remove sam@acme.example");
  page.type(cc(), "sam@acme.example, dana@");
  await page.press("Send");
  await page.says("“dana@” is not a complete address. Press it to correct it.");
  assert.equal(posts("write").length, 0);
  await page.press("Correct dana@");
  assert.equal(cc().value, "dana@");
  page.type(cc(), "dana@b.example");
  await page.press("Remove dana@acme.example");
  await page.press("Send");
  await page.says("Write an address.");
  assert.equal(posts("write").length, 0);
  page.type(page.$("[name=to]"), "lena@acme.example");
  await page.press("Send");
  const { to, cc: copies } = (await until(() => posts("write")[0])).body;
  assert.deepEqual([to, copies], [["lena@acme.example"], ["sam@acme.example", "dana@b.example"]]);
  page.destroy();
});

test("a newer mail keeps the words and says so, and a change makes a new key", async () => {
  let page = await open();
  page.words("Hi Dana");
  const { key } = saved();
  page.destroy();
  page = await open();
  assert.equal(page.field().value, "Hi Dana");
  assert.equal(saved().key, key, "The same mail has the same key.");
  page.destroy();
  engine.start = NEXT;
  forget();
  page = await open();
  await page.says("A new mail came into this conversation. Read it before you send.");
  assert.equal(page.field().value, "Hi Dana");
  assert.notEqual(saved().key, key);
  // The words still answer the older mail, also after a new load of the page.
  page.destroy();
  page = await open();
  await page.says("A new mail came into this conversation. Read it before you send.");
  page.destroy();
});

/** A form as the old look keeps it: the mail that it answers is only in its signature. */
const old = (form, parent = "m-9") => window.sessionStorage.setItem(`iris.write.t-${count}`, JSON.stringify({ account: "a-1", to: ["dana@acme.example"], cc: [], bcc: [], files: [], subject: "", body: "", intent: "", key: "k", flags: [], draft: null, sig: JSON.stringify([[`t-${count}`, parent], [], [], [], [], "", "", null]), ...form }));

test("a form of the old look: the people that you changed stay, and the page says when a newer mail came", async () => {
  old({ to: ["sam@acme.example"] });
  let page = await open();
  assert.equal(page.field().placeholder, "Reply to sam@acme.example");
  assert.deepEqual(saved().to, ["sam@acme.example"]);
  assert.doesNotMatch(page.target.textContent, /A new mail came/);
  page.destroy();
  count++;
  old({ body: "Hi Dana" }, "m-8");
  page = await open();
  await page.says("A new mail came into this conversation. Read it before you send.");
  page.destroy();
});

test("a reply and a reminder to one conversation are two mails", async () => {
  engine.draft = [200, { thread: "t-1", based_on: "m-9", nudge: true, to: "alex@example.com", items: [], body: "Hi Alex, a reminder." }];
  for (const first of [false, true]) {
    for (const remind of [first, !first]) {
      const page = await open({ remind });
      if (remind) await until(() => page.field().value === "Hi Alex, a reminder.");
      else if (page.field().value !== "Hi Dana") page.words("Hi Dana");
      assert.equal(page.field().placeholder, remind ? "Remind alex@example.com" : "Reply to Dana Whitfield");
      page.destroy();
    }
    assert.equal(saved().body, "Hi Dana", "The old look finds the reply, and never the reminder.");
    count++;
  }
});

test("what the person told Iris to say in the old look comes with them", async () => {
  old({ intent: "yes, wed" });
  let page = await open();
  assert.equal(page.field().value, "yes, wed");
  page.destroy();
  count++;
  old({ body: "Hi Dana", intent: "yes, wed" });
  page = await open();
  page.words("Hi Dana!");
  assert.deepEqual([saved().body, saved().intent], ["Hi Dana!", "yes, wed"]);
  page.destroy();
});

test("with no storage in the browser, the words stay in the window", async () => {
  const real = window.sessionStorage;
  const none = () => { throw new Error("blocked"); };
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: none, setItem: none, removeItem: none } });
  try {
    let page = await open();
    page.words("Hi Dana");
    page.destroy();
    page = await open();
    assert.equal(page.field().value, "Hi Dana");
    page.words("Hi Dana!");
    assert.equal(page.field().value, "Hi Dana!");
    page.destroy();
  } finally {
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: real });
  }
});

test("Iris writes from your words, names the day that it chose, and Undo gives your words back", async () => {
  const page = await open();
  page.words("yes, wed");
  await page.press("Write it for me");
  await page.says("Iris wrote this for you");
  assert.deepEqual(posts()[0].body, { intent: "yes, wed", parent: "m-9", to: ["dana@acme.example"] });
  await page.says("“Wednesday” comes from Iris, not from the mail. Check it before you send.");
  // The same day, written by you in another way, still comes from Iris. Without the day, there is nothing to check.
  page.words("Hi Dana, I sign on wednesday!");
  await page.says("“wednesday” comes from Iris");
  page.words("Hi Dana, I sign.");
  assert.doesNotMatch(page.target.textContent, /comes from Iris/);
  page.words("Hi Dana, I sign on Wednesday.");
  // Again: from your words, not from the words of Iris.
  await page.press("Write it again");
  assert.equal((await until(() => posts()[1])).body.intent, "yes, wed");
  await until(() => page.button("Undo") && page.button("Write it again"));
  await page.press("Undo");
  assert.equal(page.field().value, "yes, wed");
  // Words that you type while Iris writes stay.
  let answer;
  engine.intent = () => new Promise((done) => (answer = done));
  await page.press("Write it for me");
  await until(() => answer);
  page.words("yes, wed at 9");
  answer([200, { body: "Late words.", based_on: "m-9" }]);
  await page.says("You changed the mail while Iris wrote, so Iris kept your words.");
  assert.equal(page.field().value, "yes, wed at 9");
  // The words of Iris can name a person who does not get the mail any more.
  answer = undefined;
  await page.press("Write it for me");
  await until(() => answer);
  await page.press("Add people");
  page.type(page.$("[name=to]"), "sam@acme.example,");
  answer([200, { body: "Hi Dana.", based_on: "m-9" }]);
  await until(() => page.button("Write it for me"));
  await page.says("You changed the mail while Iris wrote, so Iris kept your words.");
  assert.equal(page.field().value, "yes, wed at 9");
  page.destroy();
});

test("a draft that Iris prepared fills only a reply that you did not begin, and Undo is for good", async () => {
  const draft = { thread: "t-1", based_on: "m-9", nudge: false, to: null, items: [], body: "Hi Dana, all good." };
  engine.draft = [200, draft];
  let page = await open();
  await until(() => page.field().value === draft.body);
  await page.press("Undo");
  page.destroy();
  page = await open();
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(page.field().value, "");
  page.destroy();
  // The old look sent this draft, and the mail did not leave yet. The words do not come a second time.
  window.sessionStorage.clear();
  window.sessionStorage.setItem(`iris.write.t-${count}.taken`, JSON.stringify({ write: "cs-5", to: ["dana@acme.example"], subject: "", body: draft.body }));
  page = await open();
  await new Promise((done) => setTimeout(done, 30));
  assert.notEqual(page.field()?.value, draft.body);
  page.destroy();
  // A reminder is not a reply. It goes to the person who is late.
  count++;
  window.sessionStorage.clear();
  engine.draft = [200, { ...draft, nudge: true, to: "alex@example.com" }];
  page = await open();
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(page.field().value, "");
  page.destroy();
  page = await open({ remind: true });
  await until(() => page.field().value === draft.body);
  assert.equal(page.field().placeholder, "Remind alex@example.com");
  page.destroy();
});

test("a mail can be stopped at each step before the engine sends it", async () => {
  for (const [way, words, path] of [
    [{ state: "saving" }, "Iris saves it", "changesets/cs-5/withdraw"],
    [{ ...WAITS(), sending: false, leaves_at: null }, "Waits, because sending is off", "outbox/d-3/cancel"],
    [{ ...WAITS(), bcc_check: "gmail" }, "hides Bcc", "outbox/d-3/cancel"],
    [WAITS(), "Leaves in", "outbox/d-3/cancel"],
    [{ state: "review", draft: "d-3", reason: "This mail names an amount of money." }, "Waits for your yes", "changesets/cs-5/withdraw"],
  ]) {
    count++;
    asked = [];
    engine.way = way;
    const page = await open();
    page.words("Hi Dana");
    await page.press("Send");
    await page.says(words);
    await page.press("Stop it");
    await page.says("Stopped. It does not leave.");
    assert.equal(page.field().value, "Hi Dana");
    assert.deepEqual(posts().map((p) => p.path), ["write", path]);
    page.destroy();
  }
});

test("Iris says before the first word that sending is off, or that it cannot send", async () => {
  engine.on = false;
  let page = await open();
  await page.says("Sending is off, so your mail waits in the Outbox. To turn it on, run iris sending on.");
  page.destroy();
  engine.account = "read_only";
  page = await open();
  await page.says("Iris can read you@example.com, but it cannot send from it.");
  assert.equal(page.field(), null);
  page.destroy();
  // The same when it happens after the first word: the field goes, and the words stay.
  engine.account = null;
  forget();
  page = await open();
  page.words("Hi Dana");
  page.destroy();
  engine.account = "needs_sign_in";
  forget();
  page = await open();
  await page.says("until you sign in again. Settings shows how. Your words stay.");
  assert.equal(page.field(), null);
  assert.equal(saved().body, "Hi Dana");
  page.destroy();
});

test("a mail on its way shows again on a new page, and nobody stops what the engine began to send", async () => {
  let page = await open();
  page.words("Hi Dana");
  await page.press("Send");
  await page.says("you can stop it");
  page.destroy();
  engine.way = { state: "waiting", draft: "d-3", sending: true, leaves_at: new Date(Date.now() + 1000).toISOString() };
  engine.stop = () => [409, { error: "The send started. It cannot be cancelled." }];
  page = await open();
  assert.equal(page.field(), null, "No second field while the mail is on its way.");
  await page.press("Stop it");
  await page.says("The mail leaves now. Nobody can stop it any more.");
  assert.equal(page.button("Stop it"), undefined);
  engine.way = { state: "sent", draft: "d-3" };
  await page.says("Sent");
  await until(() => page.field());
  assert.equal(page.field().value, "", "The next words are a new reply.");
  assert.equal(taken(), null);
  page.destroy();
});

test("a mail that the engine refuses gives the words and the reason back, also after a new page", async () => {
  let page = await open();
  page.words("Hi Dana");
  await page.press("Send");
  await page.says("you can stop it");
  page.destroy();
  engine.way = { state: "stopped", reason: "Gmail refused the draft.", draft: null, change: null };
  page = await open();
  await page.says("This mail did not leave. Gmail refused the draft.");
  assert.equal(page.field().value, "Hi Dana");
  page.destroy();
});

test("a mail that the old look sent gives all of it back when it stops, also after a lost answer and a new page", async () => {
  const place = `iris.write.t-${count}.taken`;
  window.sessionStorage.setItem(place, JSON.stringify({ write: "cs-5", to: ["dana@acme.example"], subject: "Re: Contract", body: "Hi Dana" }));
  engine.way = { state: "stopped", reason: "Cancelled in the outbox.", draft: "d-3", change: "update" };
  engine.content = "lost";
  let page = await open();
  await page.says("This mail did not leave. Cancelled in the outbox.");
  await until(() => asked.filter((a) => a.path === "drafts/d-3").length > 1);
  assert.equal(page.field(), null, "No empty field while the words are not back.");
  assert.equal(taken().write, "cs-5", "The record stays until the words are back.");
  const file = { sha256: "a".repeat(64), name: "q3.csv", type: "text/csv", size: 5 };
  engine.content = [200, { draft: "d-3", account: "a-1", thread: `t-${count}`, to: ["dana@acme.example"], cc: ["sam@acme.example"], bcc: ["me@b.example"], subject: "Re: Contract", body: "Hi Dana", attachments: [file], change: "update" }];
  await until(() => page.field()?.value === "Hi Dana");
  assert.equal(taken(), null);
  page.destroy();
  page = await open();
  page.words("Hi Dana!");
  await page.press("Send");
  const { cc, bcc, attachments, draft } = (await until(() => posts("write")[0])).body;
  assert.deepEqual([cc, bcc, attachments, draft], [["sam@acme.example"], ["me@b.example"], [file], "d-3"]);
  page.destroy();
});

test("a mail of the old look that stops before it has a draft says what can be missing", async () => {
  window.sessionStorage.setItem(`iris.write.t-${count}.taken`, JSON.stringify({ write: "cs-5", to: ["dana@acme.example"], subject: "", body: "Hi Dana" }));
  engine.way = { state: "stopped", reason: "You stopped it.", draft: null, change: null };
  let page = await open();
  await page.says("Iris has only To and the words of this mail. If it had Cc, Bcc or files, add them again.");
  assert.equal(page.field().value, "Hi Dana");
  page.destroy();
  page = await open();
  await page.says("Iris has only To and the words of this mail.");
  page.destroy();
});

test("a mail that left all the same, or perhaps, never comes back as words to send", async () => {
  for (const [left, says] of [["yes", "The mail went out from Gmail."], ["maybe", "Look for it in your sent mail before you write it again."]]) {
    count++;
    engine.way = WAITS();
    let page = await open();
    page.words("Hi Dana, yes.");
    await page.press("Send");
    await page.says("Your mail leaves in one minute.");
    engine.way = { state: "stopped", reason: left === "yes" ? "The mail went out from Gmail." : "unknown: Gmail shows no sent message", draft: "d-3", change: null, left };
    await page.says(says);
    assert.equal(page.field().value, "", "The field is for the next mail.");
    assert.ok(!page.button("Stop it"));
    assert.ok(!page.target.textContent.includes("did not leave"));
    assert.deepEqual([saved()?.body ?? "", taken()], ["", null]);
    page.destroy();
  }
});

test("with no storage in the browser, a mail on its way and its words stay in the window", async () => {
  const real = window.sessionStorage;
  const none = () => { throw new Error("blocked"); };
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: none, setItem: none, removeItem: none } });
  try {
    let page = await open();
    page.words("Hi Dana");
    await page.press("Send");
    await page.says("you can stop it");
    page.destroy();
    await new Promise((done) => setTimeout(done, 20));
    page = await open();
    assert.equal(page.field(), null, "No second field while the mail is on its way.");
    await page.press("Stop it");
    await page.says("Stopped. It does not leave.");
    page.destroy();
    page = await open();
    assert.equal(page.field().value, "Hi Dana");
    page.destroy();
  } finally {
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: real });
  }
});

test("the days of a text: each day that no mail names comes once, in each way to write it", () => {
  assert.deepEqual(newDays("On Wednesday, November 20th or 20 Nov. at 9. Then 2026-11-21, and Wednesday.", ["Signed 2026-11-21"]), ["Wednesday", "November 20th", "2026-11-21"].slice(0, 2));
  // The same day of another year is another day. A year that no mail names comes from Iris.
  assert.deepEqual(newDays("November 20, 2026, 20 Nov. 2025 and November 20", ["Nov. 20th, 2025"]), ["November 20, 2026"]);
  assert.deepEqual(newDays("20 November 2026", ["On November 20"]), ["20 November 2026"]);
  assert.deepEqual(newDays("Mondays and Sundaywear, may 5 men, 3 marches", []), ["may 5"]);
  // Property: with any text around it, a day is found, and it is not new when a mail names it in another form.
  let seed = 5;
  const any = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  for (let i = 0; i < 2000; i++) {
    const [month, day] = [any(months), 1 + (seed % 28)];
    const ways = [`${month} ${day}`, `${month.slice(0, 3)}. ${day}`, `${day} ${month}`, `${day}th of ${month.toUpperCase()}`, `${month.slice(0, 3).toLowerCase()} ${day}`];
    const [one, two] = [any(ways), any(ways)];
    const around = (d) => `${any(["", "ok ", "(", "“", "é, ", "\n"])}${d}${any(["", ".", ")", "”", ", é", "\n"])}`;
    assert.deepEqual(newDays(around(one), []), [one]);
    assert.deepEqual(newDays(around(one), [around(two)]), [], `${one} is ${two}`);
  }
});

test("the days of a text: weeks, the 20th, and the names of other languages (issue 1255)", () => {
  const is = (text, days, mails = []) => assert.deepEqual(newDays(text, mails), days, text);
  is("See you next week, this weekend or on the 20th.", ["next week", "this weekend", "the 20th"]);
  // A number that is not a day.
  is("The 1st draft, the 2nd floor, the 3rd of three, the 4th party and the 32nd.", []);
  is("Does the 21st work? The 22nd is fine.\nBy the 23rd", ["the 21st", "The 22nd", "the 23rd"]);
  is("The 20th works.", [], ["Can we meet on November 20?"]);
  is("The 20th works.", ["The 20th"], ["We have 20 boxes, on November 2, for 3 weeks"]);
  is("On November 20", ["November 20"], ["the 20th"]);
  is("On se voit mercredi, demain ou la semaine prochaine. Le 1er mai ?", ["mercredi", "demain", "semaine prochaine", "1er mai"]);
  is("Nos vemos el 20 de noviembre de 2026", [], ["20 November 2026"]);
  is("Aujourd'hui", [], ["aujourd’hui"]);
  // The morning is not tomorrow.
  is("Guten Morgen! Am Morgen, jeden Morgen, por la mañana.", []);
  is("Bis morgen. Hasta mañana por la mañana.", ["morgen"]);
  // These languages write no space around a day.
  is("明日お願いします。11月20日は大丈夫です。", ["明日"], ["2026年11月20日"]);
  is("내일은 괜찮아요", ["내일"]);
  // The word goes on in many ways after a day, and few of them make it another thing.
  for (const next of ["should work.", "sounds good.", "suits me", "isn't free", "we can talk", "instead?", "morning is best"]) for (const nth of ["The 2nd", "the 20th"]) is(`${nth} ${next}`, [nth]);
  for (const not of ["The 1st draft is there.", "the 3rd time", "the 20th century", "a 19th-century house, the 19th-century one", "the 21st floor", "the 20thing", "the 12th of these"]) is(not, []);
  is("The 20th of November and the 21st of the month", ["20th of November", "the 21st"]);
  // The other forms of a weekday are the same day.
  for (const [form, name] of [["в среду", "среда"], ["до пятницы", "пятница"], ["w środę", "środa"], ["od poniedziałku", "poniedziałek"], ["ve středu", "středa"], ["maanantaina", "maanantai"], ["keskiviikkona", "keskiviikko"], ["szerdán", "szerda"], ["у п'ятницю", "п’ятниця"], ["cumaya kadar", "cuma"], ["på onsdagen", "onsdag"]]) {
    assert.equal(newDays(`(${form})`, []).length, 1, form);
    is(`(${form})`, [], [name]);
    is(`(${name})`, [], [form]);
  }
  is("Среди этих строк", []);
  // A day in capitals, also where a capital has another letter.
  for (const [big, small] of [["MAYIS 20", "20 Mayıs"], ["SALI", "salı"], ["PAZARTESİ", "pazartesi"], ["ΔΕΥΤΈΡΑ", "Δευτέρα"], ["ΔΕΥΤΕΡΑ", "Δευτέρα"], ["СРЕДУ", "среда"], ["DEMAIN", "demain"]]) {
    assert.equal(newDays(`${big}!`, []).length, 1, big);
    is(`${big}!`, [], [small]);
    is(small, [], [big]);
  }
  // A zero before a number changes nothing.
  for (const [one, two] of [["2026年11月02日", "2026年11月2日"], ["2026년 03월 05일", "2026년 3월 5일"], ["May 02", "2 May"]]) (is(one, [], [two]), is(two, [], [one]));
  // The morning is no day, and tomorrow is one.
  for (const morning of ["In de morgen is het rustig.", "Am frühen Morgen ist es ruhig.", "Der Morgen war gut", "een mooie morgen", "Por la mañana", "toda la mañana", "god morgen"]) is(morning, []);
  for (const day of ["Kunnen we de offerte morgen bespreken?", "Wir sprechen morgen.", "Bis Morgen!"]) is(day, [day.match(/morgen/i)[0]]);
  is("La reunión de mañana", ["mañana"]);
  // Words of other languages that are common words here.
  is("Ma, I set 5 things, mark 3 items and may do 2.", []);
  // Property: each weekday and each date, in each language, is the same day in each other one, also in capitals.
  const languages = ["en", "de", "fr", "es", "it", "pt", "nl", "sv", "da", "nb", "fi", "pl", "cs", "tr", "ru", "uk", "ro", "hu", "el", "ja", "zh", "ko"];
  for (let day = 0; day < 365; day += 5) {
    const at = Date.UTC(2026, 0, 1 + day);
    const say = (language, how) => new Intl.DateTimeFormat(language, { timeZone: "UTC", ...how }).format(at);
    for (const how of [{ weekday: "long" }, { day: "numeric", month: "long" }, { day: "numeric", month: "long", year: "numeric" }]) {
      for (const [n, language] of languages.entries()) {
        const [one, two] = [say(language, how), say(languages[(n + day) % languages.length], how)];
        assert.equal(newDays(`(${one})`, []).length, 1, one);
        is(`(${one})`, [], [`${two}, ok`]);
        is(`(${one.toLocaleUpperCase(language)})`, [], [two]);
      }
    }
  }
});

test("the days of a text: the Hungarian today, and one date in two scripts (issues 1430, 1431)", () => {
  const is = (text, days, mails = []) => assert.deepEqual(newDays(text, mails), days, text);
  is("Ma találkozunk.", ["Ma"]);
  is("Kedves Anna, ma küldöm el.", ["ma"]);
  is("Ma küldöm el, köszönöm.", [], ["Kérem, még ma."]);
  // Another language, and a name.
  // An ordinary reply has no other word that shows its language.
  for (const own of ["Ma küldöm.", "Ma megyek.", "Ma hívlak.", "Ma nem tudok.", "Ma is dolgozunk.", "Ma este jövök.", "Rendben, ma elküldjük, köszi.", "Ma írok.", "Ma elintézzük az ügyet.", "Ma befejezem."]) is(own, [own.includes("ma ") ? "ma" : "Ma"]);
  for (const other of ["Ma anche io ho un problema.", "Ma il film è bello.", "Ma sœur vient.", "C'est ma faute.", "Firma ma problem.", "Pan ma rok.", "Jack Ma took it.", "Jack Ma is right.", "Ma Müller ha scritto.", "Ma küsin homme.", "Ma söök on valmis.", "Nu ma simt bine, este greu."]) is(other, []);
  // Each word that Polish letters can make after "ma", with the ends of its nouns: "Anna ma domek."
  const starts = ["", "b", "d", "dr", "g", "k", "kr", "l", "m", "p", "r", "s", "st", "sz", "t", "w", "z", "ż"];
  const middles = ["ad", "an", "ar", "as", "at", "el", "em", "es", "ił", "in", "ob", "om", "or", "ot", "ow", "ół", "uch", "ur", "ys"];
  const words = starts.flatMap((a) => middles.flatMap((b) => ["", "a", "ak", "ek", "em", "ik", "ok", "om", "unek", "y", "ę", "ów"].map((c) => a + b + c)));
  // These two are words of the Hungarian list, and no Polish words.
  assert.deepEqual(words.filter((word) => newDays(`Anna ma ${word}.`, []).length), ["adok", "adom"]);
  // Each verb with a short "ö" or "ü" in its end.
  for (const stem of ["küld", "elküld", "jöv", "köt", "töröl", "gyűjt", "tölt"]) for (const end of ["öm", "ök", "ünk"]) is(`Ma ${stem}${end}.`, ["Ma"]);
  for (const other of ["Ma non posso.", "Voici ma réponse.", "Anna ma czas.", "Thank Ma for me.", "Ask Jack Ma."]) is(other, []);
  const same = ["2026-11-20", "2026年11月20日", "2026년 11월 20일", "20 November 2026"];
  for (const one of same) for (const two of same) is(`(${one})`, [], [`(${two})`]);
  is("2026-11-20", ["2026-11-20"], ["2025年11月20日, 2026-11-21"]);
  is("11月20日", [], ["2026-11-20"]);
});
