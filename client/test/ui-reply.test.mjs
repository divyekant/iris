// The reply of the new look (client/src/ui/reply.svelte.ts) with a fake engine: its people, the help
// of Iris, and the words that stay.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { load, mount, until } from "./mount.mjs";

Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: window.sessionStorage });
const { newDays } = await load("/src/ui/days.ts");
const { forget } = await load("/src/ui/load.svelte.ts");
const from = (name, address) => ({ name, address });
const START = {
  account: "a-1", parent: { id: "m-9", from: from("Dana Whitfield", "dana@acme.example"), date: "2026-11-17T09:12:00Z", text: "Can you sign on Tuesday?" },
  to: ["dana@acme.example"], cc: [], all: ["sam@acme.example"], subject: "Re: Contract", topic: "Contract",
  conversation: [{ id: "m-9", from: from("Dana Whitfield", "dana@acme.example"), date: "2026-11-17T09:12:00Z", to: "you@example.com", you: false, hostile: false, text: "Can you sign on Tuesday?", cut: false }],
  earlier: 0,
};
const NEXT = { ...START, parent: { ...START.parent, id: "m-12" } };
const saved = () => JSON.parse(window.sessionStorage.getItem(`iris.write.t-${count}`) ?? "null");

/** A fake engine. A test changes its answers. An answer is [status, body], a promise of it, or "lost". */
let engine, asked, count = 0;
const posts = () => asked.filter((a) => a.method === "POST");
beforeEach(() => {
  window.sessionStorage.clear();
  forget();
  // Each test has its own conversation: the client keeps words that did not leave.
  count++;
  asked = [];
  engine = {
    start: START, draft: [404, { error: "Not found." }], on: true, account: null,
    intent: () => [200, { body: "Hi Dana, I sign on Wednesday.", based_on: "m-9" }],
  };
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    asked.push({ method, path, body });
    const answer = await (method === "POST" ? engine.intent(body)
      : path.endsWith("/reply") ? [200, engine.start]
      : path.endsWith("/draft") ? engine.draft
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

/** A page with the field. */
async function open(props = {}) {
  const app = await mount("/dev/PartsReply.svelte", { thread: `t-${count}`, ...props });
  const $ = (q) => app.target.querySelector(q);
  const field = () => $("textarea");
  const button = (name) => [...app.target.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === name);
  const press = async (name) => (await until(() => button(name)), button(name).click(), app.flushSync());
  const type = (el, value) => ((el.value = value), el.dispatchEvent(new window.Event("input", { bubbles: true })), app.flushSync());
  const says = (text) => until(() => (app.flushSync(), app.target.textContent.replace(/\s+/g, " ").includes(text)));
  await until(() => (app.flushSync(), $("textarea, .tell")));
  const words = (text) => ($(".say")?.dispatchEvent(new window.Event("focusin", { bubbles: true })), type(field(), text));
  return { ...app, $, field, button, press, type, says, words };
}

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
  await page.press("Correct dana@");
  assert.equal(cc().value, "dana@");
  page.type(cc(), "dana@b.example");
  await page.press("Remove dana@acme.example");
  await page.press("Send");
  await page.says("Write an address.");
  page.type(page.$("[name=to]"), "lena@acme.example");
  await page.press("Send");
  await page.says("The new look cannot send yet. Your words stay here, and the old look sends them.");
  assert.deepEqual([saved().to, saved().cc, saved().body], [["lena@acme.example"], ["sam@acme.example", "dana@b.example"], "Hi"]);
  assert.deepEqual(posts(), []);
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
