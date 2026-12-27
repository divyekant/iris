// The page "Write" of Iris (client/src/ui/places/Write.svelte) with a fake engine: a new mail, a draft
// that the person opens again, and what the engine gets. The way after Send is in ui-reply.test.mjs.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { load, mount, until } from "./mount.mjs";

Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: window.sessionStorage });
Object.assign(globalThis, { history: window.history, location: window.location });
window.Element.prototype.scrollIntoView ??= () => {}; // happy-dom has none.
const { again, forget, last } = await load("/src/ui/load.svelte.ts");
const { nav, open: go, swap } = await load("/src/ui/nav.svelte.ts");
const { undo, hush, notice } = await load("/src/ui/notice.svelte.ts");
const store = (place, value) => (value === undefined ? JSON.parse(window.sessionStorage.getItem(`iris.write.${place}`) ?? "null") : window.sessionStorage.setItem(`iris.write.${place}`, JSON.stringify(value)));
const dana = { name: "Dana Whitfield", address: "dana@acme.example" };
const START = {
  account: "a-1", parent: { id: "m-9", from: dana, date: "2026-11-17T09:12:00Z", text: "Can you sign?" }, to: [dana.address], cc: [], all: [], subject: "Re: Contract", topic: "Contract",
  conversation: [{ id: "m-9", from: dana, received: "2026-11-17T09:12:00Z", to: "you@example.com", you: false, hostile: false, text: "Can you sign?", cut: false }], earlier: 0,
};
const DRAFT = { draft: "d-7", account: "a-2", thread: null, to: ["sam@new.example"], cc: ["lena@new.example"], bcc: [], subject: "The quote", body: "Hi Sam", attachments: [{ sha256: "aa", name: "quote.pdf", type: "application/pdf", size: 2048 }], change: "update" };

/** The version that the engine gives to the words of a draft. */
const version = (d) => JSON.stringify([d.to, d.cc, d.bcc, d.subject, d.body, d.attachments]);
const STALE = [409, { error: "This draft changed in another place. Look at it, then send again.", stale: true }];
const PEOPLE = [dana, { name: "Daniel Ito", address: "daniel@acme.example" }, { name: "Sam Ortiz", address: "sam@acme.example" }];

let engine, sent;
beforeEach(() => {
  window.sessionStorage.clear();
  forget();
  hush();
  sent = [];
  engine = {
    accounts: [{ id: 1, address: "you@example.com", provider: "gmail", state: "read_only" }, { id: 2, address: "you@work.example", provider: "gmail", state: null }, { id: 3, address: "you@third.example", provider: "gmail", state: null }],
    people: (q) => PEOPLE.filter((p) => p.name.toLowerCase().startsWith(q.toLowerCase())),
    drafts: { "d-7": [200, DRAFT], "d-18": [200, { ...DRAFT, draft: "d-18" }] }, write: () => [201, { write: "cs-5" }],
    way: { state: "waiting", draft: "d-3", sending: true, leaves_at: new Date(Date.now() + 60_000).toISOString() },
  };
  const known = async (q) => (await engine.people(q.get("q"))).filter((p) => !q.get("without").toLowerCase().split(",").includes(p.address)).slice(0, 6);
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    // The engine takes a change of a draft only at the version that the form names. `sent` has what it took.
    const draft = path === "write" && engine.drafts[body.draft];
    const stale = draft && (draft[0] !== 200 || body.version !== version(draft[1]));
    if (init.method === "POST" && !stale) sent.push({ path, body });
    const answer = stale ? STALE : path === "attachments" ? await engine.file : init.method === "POST" && path.startsWith("drafts/") ? await engine.drop(path.split("/")[2], body, path.split("/")[1]) : init.method === "POST" ? (path === "write" ? engine.write(sent.at(-1).body) : ((engine.way = { state: "stopped", reason: "Cancelled in the outbox.", draft: engine.into ?? "d-3", change: engine.stopped ?? "update" }), [200, {}]))
      : path === "status" ? [200, { accounts: engine.accounts, messages: {} }]
      : path.startsWith("people?q=") ? [200, { people: await known(new URLSearchParams(path.slice(7))) }]
      : path === "outbox" ? [200, { sending: { on: true, since: null }, count: 0, sends: engine.way.state === "waiting" ? [{ draft: "d-3" }] : [], next: null }]
      : path === "threads/t-1/reply" ? [200, START]
      : path === "threads/t-2/reply" ? engine.second
      : path.startsWith("write/") ? [200, engine.way]
      : path.startsWith("drafts/") ? (engine.drafts[path.slice(7)] ?? [404, { error: "Not found." }]).map((d, i, [code]) => (i && code === 200 ? { ...d, version: version(d) } : d))
      : [404, { error: "Not found." }];
    // The engine has the answer now, and the network brings it later.
    await engine.late?.(path);
    return new Response(JSON.stringify(answer[1]), { status: answer[0], headers: { "content-type": "application/json" } });
  };
});
const warned = [];
console.warn = (...parts) => warned.push(parts.join(" "));
afterEach(() => assert.deepEqual(warned.splice(0), []));

const open_ = [];
// The client keeps a mail that did not leave, so each test ends with an empty page.
afterEach(async () => {
  for (const page of [...open_]) {
    (page.button("Write another mail") ?? page.button("Discard"))?.click();
    page.flushSync();
    page.destroy();
  }
});
async function open(id = "write") {
  const app = await mount("/src/ui/places/Write.svelte", { id, every: 5 });
  const field = (name) => app.target.querySelector(`[name="${name}"]`);
  const button = (name) => [...app.target.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === name);
  const type = (name, value) => ((field(name).value = value), field(name).dispatchEvent(new window.Event(name === "from" ? "change" : "input", { bubbles: true })), app.flushSync());
  const page = {
    ...app, field, button, type,
    press: async (name) => (await until(() => (app.flushSync(), button(name))), button(name).click(), app.flushSync()),
    says: (text) => until(() => (app.flushSync(), app.target.textContent.replace(/\s+/g, " ").includes(text))),
    destroy: () => (open_.includes(page) && open_.splice(open_.indexOf(page), 1), app.destroy()),
  };
  open_.push(page);
  await until(() => (app.flushSync(), app.target.querySelector("h1")?.textContent && (field("from") || button("Reply to all") || app.target.querySelector(".answers, .mine"))));
  return page;
}
/** The person writes a whole mail. */
function compose(page, to = "dana@acme.example ") {
  page.type("to", to);
  page.type("subject", "Offer");
  page.type("body", "Hello Dana");
}

test("Send goes to the first line that waits, and the engine gets a new mail of the account that can send", async () => {
  const page = await open();
  for (const [name, says] of [["to", "Write an address."], ["subject", "Write a subject."], ["body", "Write your mail first."]]) {
    await page.press("Send");
    await page.says(says);
    await until(() => document.activeElement === page.field(name));
    page.type(name, name === "to" ? "dana@acme.example " : "Offer");
    assert.ok(!page.target.textContent.includes(says));
  }
  assert.equal(sent.length, 0);
  await page.press("Send");
  await page.says("This mail leaves soon");
  const { key, ...mail } = sent[0].body;
  assert.match(key, /^[\w-]{16,64}$/);
  assert.deepEqual(mail, { account: "a-2", subject: "Offer", to: ["dana@acme.example"], cc: [], body: "Offer", flags: [] });
  assert.equal(page.target.querySelector("h1").textContent, "Offer");
  await page.press("Stop it");
  await page.says("Stopped. It does not leave.");
  assert.deepEqual([page.field("subject").value, page.field("body").value, page.field("from").value], ["Offer", "Offer", "a-2"]);
  // Another account does not have this draft.
  page.type("from", "a-3");
  engine.way = { state: "saving" };
  await page.press("Send");
  const next = await until(() => sent.filter((x) => x.path === "write")[1]);
  assert.deepEqual([next.body.account, next.body.draft], ["a-3", undefined]);
  assert.notEqual(next.body.key, key);
});

test("Stop it reads the Outbox at once, so the band of a stopped Iris does not count this mail any more", async () => {
  const page = await open();
  compose(page);
  await page.press("Send");
  await page.says("Leaves in");
  await again("outbox");
  assert.equal(last("outbox").sends.length, 1);
  await page.press("Stop it");
  // The clocks of the band (5 s) and of this page (30 s) are slower than this test.
  await until(() => last("outbox").sends.length === 0);
});

test("an account that cannot send says why, and the words wait behind it", async () => {
  const page = await open();
  compose(page);
  page.type("from", "a-1");
  await page.says("Iris can read you@example.com, but it cannot send from it.");
  assert.ok(!page.field("body") && !page.button("Send"));
  page.type("from", "a-2");
  assert.equal(page.field("body").value, "Hello Dana");
});

test("the account of a mail that you write does not change when it cannot send any more", async () => {
  engine.accounts[0].state = null;
  const page = await open();
  assert.equal(page.field("from").value, "a-1");
  compose(page);
  engine.accounts = engine.accounts.map((a) => (a.id === 1 ? { ...a, state: "needs_sign_in" } : a));
  await again("status");
  await page.says("Iris cannot send from you@example.com until you sign in again.");
  assert.equal(page.field("from").value, "a-1");
  page.type("from", "a-2");
  assert.equal(page.field("body").value, "Hello Dana");
});

test("an account that Iris removes now sends nothing: it is no choice, and its mail waits for another one", async () => {
  const [first, second] = engine.accounts;
  engine.accounts = [{ ...first, state: "removing" }, second];
  let page = await open();
  assert.ok(!page.target.textContent.includes(first.address));
  compose(page);
  engine.accounts = [{ ...first, state: null }, { ...second, state: "removing" }];
  await again("status");
  await page.says("The account of this mail is not in Iris any more.");
  assert.equal(page.field("body").value, "Hello Dana");
  await page.press("Discard");
  page.destroy();
  engine.accounts = [{ ...first, state: "removing" }];
  forget();
  page = await mount("/src/ui/places/Write.svelte", { id: "write" });
  await until(() => (page.flushSync(), page.target.textContent.includes("Add an account first.")));
  page.destroy();
  page = await mount("/src/ui/places/Write.svelte", { id: "write/t-1" });
  await until(() => (page.flushSync(), page.target.textContent.includes("The account of this conversation is not in Iris any more")));
  assert.equal(page.target.querySelector("textarea"), null);
  page.destroy();
});

test("a mail whose account went away keeps its words, and waits for another account", async () => {
  for (const rest of [engine.accounts.filter((a) => a.id !== 3), [engine.accounts[1]]]) {
    let page = await open();
    page.type("from", "a-3");
    compose(page);
    page.destroy();
    engine.accounts = rest;
    forget();
    page = await open();
    await page.says("The account of this mail is not in Iris any more.");
    assert.equal(page.field("body").value, "Hello Dana");
    await page.press("Send");
    assert.deepEqual(sent, []);
    await until(() => document.activeElement === page.field("from"));
    page.type("from", "a-2");
    await page.press("Send");
    await until(() => sent.length);
    assert.equal(sent[0].body.account, "a-2");
    await page.press("Write another mail");
    page.destroy();
    engine.accounts = [...rest, { id: 3, address: "you@third.example", provider: "gmail", state: null }];
    sent.length = 0;
    forget();
  }
});

test("a day that you write in a new mail or change in a draft is not a day of Iris", async () => {
  for (const id of ["write", "write/d-7"]) {
    const page = await open(id);
    page.type("body", "Hello Dana, can we meet on Wednesday or December 24?");
    assert.ok(!page.target.textContent.includes("from Iris"));
    await page.press("Discard");
    page.destroy();
  }
});

const KEY = (page, name, key) => {
  const e = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  page.field(name).dispatchEvent(e);
  page.flushSync();
  return e.defaultPrevented;
};
const listed = (page) => [...page.target.querySelectorAll("[role=option]")].map((o) => `${o.getAttribute("aria-selected") === "true" ? ">" : ""}${o.querySelector("b").textContent}`);
const picked = (page) => [...page.target.querySelectorAll(".chip")].map((c) => `${c.textContent.trim()} ${c.title}`);

test("a name in the line To shows the people that you know, and a key or a press takes one", async () => {
  const page = await open();
  page.type("to", "da");
  await until(() => (page.flushSync(), listed(page).length === 2));
  assert.deepEqual(listed(page), [">Dana Whitfield", "Daniel Ito"]);
  assert.equal(page.field("to").getAttribute("aria-activedescendant"), page.target.querySelector("[aria-selected=true]").id);
  assert.ok(KEY(page, "to", "ArrowUp"));
  assert.deepEqual(listed(page), ["Dana Whitfield", ">Daniel Ito"]);
  assert.ok(KEY(page, "to", "Enter"));
  assert.deepEqual(picked(page), ["Daniel Ito daniel@acme.example"]);
  assert.deepEqual([page.field("to").value, listed(page)], ["", []]);
  // A name with a space stays one name. A person that is in the mail does not come again.
  page.type("to", "Dana ");
  page.type("to", "Dana W");
  await until(() => (page.flushSync(), listed(page).length));
  await page.press("Dana Whitfielddana@acme.example");
  assert.deepEqual(picked(page), ["Daniel Ito daniel@acme.example", "Dana Whitfield dana@acme.example"]);
  page.type("to", "da");
  await new Promise((r) => setTimeout(r, 30));
  page.flushSync();
  assert.deepEqual(listed(page), []);
  page.type("to", "");
  page.type("subject", "Offer");
  page.type("body", "Hello");
  await page.press("Send");
  await until(() => sent.length);
  assert.deepEqual(sent[0].body.to, ["daniel@acme.example", "dana@acme.example"]);
});

test("six people of the mail do not hide the next one, and a person with no name shows the address, not a name of a mail", async () => {
  engine.accounts[0].state = null;
  const many = [..."abcdefg"].map((c) => ({ name: null, address: `da.${c}@acme.example` }));
  engine.people = () => many;
  const page = await open();
  page.type("to", many.slice(0, 6).map((p) => p.address + " ").join(""));
  page.type("to", "da");
  await until(() => (page.flushSync(), listed(page).length));
  assert.deepEqual(listed(page), [">da.g@acme.example"]);
  // The conversation gives this address a name. The person chose the address.
  engine.people = () => [{ name: null, address: dana.address }];
  const reply = await open("write/t-1");
  const field = reply.target.querySelector("textarea");
  field.dispatchEvent(new window.Event("focusin", { bubbles: true }));
  field.value = "Yes.";
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
  await reply.press("Add people");
  await reply.press(`Remove ${dana.address}`);
  reply.type("to", "da");
  await until(() => (reply.flushSync(), listed(reply).length));
  KEY(reply, "to", "Enter");
  assert.deepEqual(picked(reply), [`${dana.address} ${dana.address}`]);
});

test("a press on a person takes that person, also when the field loses the focus before the press ends", async () => {
  const page = await open();
  const down = (on) => (on.dispatchEvent(new window.Event("pointerdown", { bubbles: true })), page.flushSync());
  const blur = () => (page.field("to").blur(), page.flushSync());
  const list = async (text) => (page.field("to").focus(), page.type("to", text), await until(() => (page.flushSync(), listed(page).length)));
  await list("da");
  down(page.target.querySelector("[role=option]"));
  blur();
  await page.press("Dana Whitfielddana@acme.example");
  assert.deepEqual(picked(page), ["Dana Whitfield dana@acme.example"]);
  // A press that takes nobody: the next press at another place ends the line, as a press outside always does.
  await list("dani");
  down(page.target.querySelector("[role=option]"));
  blur();
  assert.equal(listed(page).length, 1);
  down(page.field("subject"));
  assert.deepEqual([listed(page), picked(page).length, page.field("to").value], [[], 2, ""]);
  // After a press in the list, a press on a key or outside is a usual one again.
  await page.press("Remove dani");
  await list("sam");
  down(page.target.querySelector("[role=option]"));
  KEY(page, "to", "a");
  blur();
  assert.deepEqual([listed(page), page.field("to").value], [[], ""]);
  await page.press("Remove sam");
});

test("the name that you chose in the list stays, also when a mail gives the address another name", async () => {
  engine.accounts[0].state = null;
  engine.people = () => [{ name: "Dana Known", address: dana.address }];
  const page = await open("write/t-1");
  const field = page.target.querySelector("textarea");
  field.dispatchEvent(new window.Event("focusin", { bubbles: true }));
  field.value = "Yes.";
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
  await page.press("Add people");
  await page.press(`Remove ${dana.address}`);
  page.type("cc", "da");
  await until(() => (page.flushSync(), listed(page).length));
  assert.ok(KEY(page, "cc", "Enter"));
  assert.deepEqual(picked(page), [`Dana Known ${dana.address}`]);
  await page.press("Remove " + dana.address);
  page.type("to", "da");
  await until(() => (page.flushSync(), listed(page).length));
  KEY(page, "to", "Enter");
  assert.equal(page.target.querySelector("textarea").getAttribute("aria-label"), "Reply to Dana Known");
});

test("Escape closes the list, a late answer shows nothing, and a name that nobody has is not an address", async () => {
  const page = await open();
  page.type("to", "sam");
  await until(() => (page.flushSync(), listed(page).length));
  assert.ok(KEY(page, "to", "Escape"));
  assert.deepEqual(listed(page), []);
  // While the next answer is on its way, Enter takes nobody that the new letters do not find.
  let late;
  page.type("to", "sa");
  await until(() => (page.flushSync(), listed(page).length));
  engine.people = () => new Promise(() => {});
  page.type("to", "sam");
  assert.equal(listed(page).length, 1);
  // "am" and "sa.": a letter in the middle of a word finds nobody, and a point is only a point.
  for (const none of ["am", "sa.", "sara"]) {
    engine.people = (q) => PEOPLE.filter((p) => p.name.toLowerCase().startsWith(q));
    page.type("to", "sa");
    await until(() => (page.flushSync(), listed(page).length));
    engine.people = () => new Promise(() => {});
    page.type("to", none);
    page.flushSync();
    assert.deepEqual(listed(page), [], none);
  }
  assert.ok(!KEY(page, "to", "Tab"));
  engine.people = (q) => (q === "d" ? new Promise((r) => (late = () => r(PEOPLE))) : []);
  page.type("to", "d");
  await until(() => late);
  page.type("to", "dora smith");
  late();
  await new Promise((r) => setTimeout(r, 30));
  page.flushSync();
  assert.deepEqual(listed(page), []);
  assert.ok(!KEY(page, "to", "Tab"), "With no list, Tab goes to the next field.");
  KEY(page, "to", "Enter");
  await page.says("“dora smith” is not a complete address.");
  assert.equal(page.target.querySelectorAll(".chip").length, 1);
  // The engine does not answer: the field still takes an address.
  engine.people = () => { throw new Error("offline"); };
  page.type("to", "x");
  page.type("to", "x@acme.example ");
  assert.equal(page.target.querySelectorAll(".chip").length, 2);
});

test("with no account there is no field, only the way to add one", async () => {
  engine.accounts = [];
  const page = await mount("/src/ui/places/Write.svelte", { id: "write" });
  await until(() => (page.flushSync(), page.target.textContent.includes("Add an account first.")));
  assert.equal(page.target.querySelector("textarea"), null);
  page.destroy();
});

test("the words stay when the page closes, and Discard has Undo until you begin again", async () => {
  let page = await open();
  assert.ok(!page.button("Discard"));
  compose(page, "dana@acme.example, sam@");
  page.destroy();
  page = await open();
  assert.deepEqual([page.field("to").value, page.field("subject").value, page.field("body").value], ["sam@", "Offer", "Hello Dana"]);
  await page.press("Discard");
  assert.deepEqual([page.field("subject").value, page.field("body").value, store("new")], ["", "", null]);
  // Undo works on another page of the same mail too.
  page.destroy();
  page = await open();
  undo();
  page.flushSync();
  assert.equal(page.field("body").value, "Hello Dana");
  await page.press("Discard");
  page.type("body", "Other words");
  undo();
  page.flushSync();
  assert.equal(page.field("body").value, "Other words");
});

test("a file that comes after Discard is not in the next mail", async () => {
  const page = await open();
  compose(page, "dana@acme.example");
  let came;
  engine.file = new Promise((done) => (came = done));
  const input = page.target.querySelector("input[type=file]");
  Object.defineProperty(input, "files", { configurable: true, value: [new window.File(["x"], "offer.pdf"), new window.File(["y"], "second.pdf")] });
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
  await until(() => sent.some((s) => s.path.startsWith("attachments")));
  await page.press("Discard");
  // The next mail does not wait for that file.
  compose(page, "sam@acme.example");
  await page.press("Send");
  assert.equal((await until(() => sent.find((s) => s.path === "write"))).body.attachments, undefined);
  await page.press("Write another mail");
  came([200, { sha256: "bb", name: "offer.pdf", type: "application/pdf", size: 1 }]);
  await new Promise((r) => setTimeout(r, 40));
  page.flushSync();
  assert.ok(!page.target.textContent.includes("offer.pdf"));
  assert.equal(sent.filter((s) => s.path === "attachments").length, 1);
  assert.equal(store("new"), null);
});

test("Discard throws the words of a reply away too, and Undo brings them back", async () => {
  engine.accounts[0].state = null;
  engine.drafts["d-22"] = [200, { ...DRAFT, draft: "d-22", account: "a-1", thread: "t-1", to: [dana.address], cc: [], attachments: [] }];
  for (const id of ["t-1", "d-22"]) {
    const page = await open(`write/${id}`);
    const field = () => page.target.querySelector("textarea");
    field().value = "My words";
    field().dispatchEvent(new window.Event("input", { bubbles: true }));
    page.flushSync();
    await page.press("Discard");
    assert.deepEqual([field().value, store(id)?.body || ""], ["", ""], id);
    undo();
    page.flushSync();
    assert.equal(field().value, "My words", id);
    await page.press("Discard");
    page.destroy();
    // A reply starts empty again. The draft of the engine did not change.
    const next = await open(`write/${id}`);
    assert.equal(next.target.querySelector("textarea").value, id === "t-1" ? "" : "Hi Sam");
    next.destroy();
  }
});

test("after Send, one more mail is a press away, and the first one is in the Outbox", async () => {
  const page = await open();
  compose(page);
  await page.press("Send");
  await page.says("This mail leaves soon");
  assert.equal(store("new.taken").write, "cs-5");
  await page.press("Write another mail");
  await until(() => (page.flushSync(), page.field("body")));
  assert.deepEqual([page.field("body").value, page.field("subject").value, store("new.taken")], ["", "", null]);
});

test("a mail that the old look kept opens with its own key", async () => {
  const sig = JSON.stringify(["a-3", ["dana@acme.example"], [], [], [], "Offer", "Hello", null]);
  store("new", { account: "a-3", to: ["dana@acme.example"], cc: [], subject: "Offer", body: "Hello", key: "0123456789abcdef-old", sig, flags: [], intent: "" });
  const page = await open();
  await page.press("Send");
  const { body } = await until(() => sent[0]);
  assert.deepEqual([body.key, body.account, body.subject], ["0123456789abcdef-old", "a-3", "Offer"]);
  await page.says("This mail leaves soon");
});

test("a draft opens in a place of its own, and Send changes it", async () => {
  store("new", { account: "a-2", to: [], cc: [], subject: "", body: "Another mail", key: "k", sig: "", flags: [] });
  const page = await open("write/d-7");
  assert.equal(page.target.querySelector("h1").textContent, "Your draft");
  assert.deepEqual([page.field("subject").value, page.field("body").value], ["The quote", "Hi Sam"]);
  await page.says("quote.pdf");
  page.type("body", "Hi Sam, one more thing.");
  await page.press("Send");
  const { body } = await until(() => sent[0]);
  assert.deepEqual([body.draft, body.account, body.cc, body.attachments.length], ["d-7", "a-2", ["lena@new.example"], 1]);
  await page.says("This mail leaves soon");
  assert.equal(store("new").body, "Another mail");
  page.destroy();
  // The engine does not write this draft now, and it can be gone. The mail on its way still shows.
  for (const answer of [[200, { ...DRAFT, change: null }], [404, { error: "Not found." }]]) {
    engine.drafts["d-7"] = answer;
    const again = await open("write/d-7");
    await again.says("This mail leaves soon");
    again.destroy();
  }
});

test("a stop gives back the words that the draft has now, not older ones", async () => {
  const page = await open("write/d-18");
  await page.press("Send");
  await until(() => sent.length);
  engine.drafts["d-18"][1] = { ...engine.drafts["d-18"][1], body: "Hi Sam, from Gmail." };
  engine.into = "d-18";
  await page.press("Stop it");
  await until(() => (page.flushSync(), page.field("body")?.value === "Hi Sam, from Gmail."));
});

/** Another window, or the mail program, writes these words in the draft. */
const elsewhere = (id, body) => (engine.drafts[id] = [200, { ...engine.drafts[id][1], body }]);

test("a draft that changed in another window comes into its form, and older words never go over it", async () => {
  engine.drafts["d-60"] = [200, { ...DRAFT, draft: "d-60" }];
  let page = await open("write/d-60");
  assert.equal(page.field("body").value, "Hi Sam");
  // The page is open while the draft changes: the first press shows the new words, and the next one sends them.
  elsewhere("d-60", "Hi Sam, from the phone.");
  await page.press("Send");
  await until(() => (page.flushSync(), page.field("body")?.value === "Hi Sam, from the phone."));
  assert.deepEqual(sent, []);
  page.destroy();
  // The page is closed while the draft changes.
  elsewhere("d-60", "Hi Sam, from Gmail.");
  page = await open("write/d-60");
  await until(() => (page.flushSync(), page.field("body")?.value === "Hi Sam, from Gmail."));
  await page.press("Send");
  await until(() => sent.length);
  assert.equal(sent[0].body.body, "Hi Sam, from Gmail.");
});

test("each change in another window counts, but not how the engine writes the same mail", async () => {
  const files = [{ sha256: "aa", name: "quote.pdf", type: "application/pdf", size: 2048 }];
  const ways = [
    [{ body: "Hi Sam\n\n" }, false], [{ body: " Hi Sam" }, false], [{ subject: "The new quote" }, false], [{ cc: [] }, false], [{ bcc: ["dana@acme.example"] }, false], [{ attachments: [{ ...files[0], sha256: "bb" }] }, false],
    [{ to: ["Sam@New.example", "sam@new.example"], cc: ["sam@new.example", "lena@new.example"], subject: " The  quote " }, true],
  ];
  for (const [n, [more, same]] of ways.entries()) {
    const id = `d-7${n}`;
    engine.drafts[id] = [200, { ...DRAFT, draft: id }];
    sent = [];
    const page = await open(`write/${id}`);
    engine.drafts[id] = [200, { ...engine.drafts[id][1], ...more }];
    await page.press("Send");
    await until(() => (page.flushSync(), sent.length || page.button("Send")));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sent.length, same ? 1 : 0, JSON.stringify(more));
    page.destroy();
  }
});

test("your own words stay when the draft changes in another window, and Send says so first", async () => {
  engine.drafts["d-61"] = [200, { ...DRAFT, draft: "d-61" }];
  const page = await open("write/d-61");
  page.type("body", "Hi Sam, my words.");
  elsewhere("d-61", "Hi Sam, from the phone.");
  await page.press("Send");
  await page.says("This draft has other words in another place.");
  assert.deepEqual([page.field("body").value, sent], ["Hi Sam, my words.", []]);
  await page.press("Send");
  await until(() => sent.length);
  assert.equal(sent[0].body.body, "Hi Sam, my words.");
});

test("a read that began before the press on Send brings a change of the draft: this press sends nothing", async () => {
  for (const [n, mine] of [["65", undefined], ["66", "Hi Sam, my words."]]) {
    engine.drafts[`d-${n}`] = [200, { ...DRAFT, draft: `d-${n}` }];
    let [reads, bring] = [0, undefined];
    // The draft changes right after the page read it. The next read has the change, and it is slow.
    engine.late = (path) => {
      if (path !== `drafts/d-${n}`) return;
      if (++reads === 1) elsewhere(`d-${n}`, "Hi Sam, from the phone.");
      if (reads === 2) return new Promise((done) => (bring = done));
    };
    const page = await open(`write/d-${n}`);
    await until(() => bring);
    if (mine) page.type("body", mine);
    await page.press("Send");
    bring();
    if (mine) await page.says("This draft has other words in another place.");
    else await until(() => (page.flushSync(), page.field("body")?.value === "Hi Sam, from the phone."));
    await until(() => (page.flushSync(), reads > 2 && page.button("Send")));
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(sent, []);
    await page.press("Send");
    await until(() => sent.length);
    assert.equal(sent[0].body.body, mine ?? "Hi Sam, from the phone.");
    sent = [];
    page.destroy();
  }
});

test("a late answer does not put back older words of the draft", async () => {
  engine.drafts["d-63"] = [200, { ...DRAFT, draft: "d-63" }];
  // The first read opens the page. The second one, of the open form, is slow.
  let [reads, bring] = [0, undefined];
  engine.late = (path) => (path === "drafts/d-63" && ++reads === 2 ? new Promise((done) => (bring = done)) : undefined);
  const page = await open("write/d-63");
  await until(() => bring);
  elsewhere("d-63", "Hi Sam, from the phone.");
  await page.press("Send");
  await new Promise((r) => setTimeout(r, 30));
  bring();
  await until(() => (page.flushSync(), page.field("body")?.value === "Hi Sam, from the phone."));
  await new Promise((r) => setTimeout(r, 30));
  page.flushSync();
  assert.deepEqual([page.field("body").value, sent], ["Hi Sam, from the phone.", []]);
});

test("a draft of a reply shows its words when Iris cannot read the conversation, and Try again opens the field", async () => {
  engine.accounts[0].state = null;
  engine.drafts["d-64"] = [200, { ...DRAFT, draft: "d-64", thread: "t-2" }];
  engine.second = [409, { error: "Iris has not read the newest mail yet." }];
  const app = await mount("/src/ui/places/Write.svelte", { id: "write/d-64", every: 5 });
  const text = () => (app.flushSync(), app.target.textContent.replace(/\s+/g, " "));
  await until(() => ["Iris cannot open this conversation.", "has not read the newest mail yet", "Your reply to sam@new.example", "Hi Sam"].every((w) => text().includes(w)));
  engine.second = [200, START];
  [...app.target.querySelectorAll("button")].find((b) => b.textContent.trim() === "Try again").click();
  await until(() => (app.flushSync(), app.target.querySelector("textarea")?.value === "Hi Sam"));
  assert.ok(!text().includes("cannot open"));
  app.destroy();
});

/** What the engine says of a draft that no press can change now, and what the page says and offers. */
const SHUT = [
  [{ send: { state: "saving" } }, "Iris saves this draft now, from another place.", "See the mail"],
  [{ send: { state: "waiting", draft: "d-7", sending: true, leaves_at: null } }, "This draft is on its way, from another place.", "See the mail"],
  [{ send: { state: "review", draft: "d-7", reason: null } }, "This draft waits for your yes.", "See the mail"],
  [{ send: { state: "sent", draft: "d-7" } }, "This draft left already, from another place.", "See the mail"],
  [{ send: { state: "stopped", reason: "No answer.", draft: "d-7", left: "maybe" } }, "Iris does not know if this draft left.", "See the mail"],
  [{ send: { state: "stopped", reason: "The mail went out from Gmail.", draft: "d-7", left: "yes" } }, "This draft left already. Look for it in your sent mail.", "See the mail"],
  [{ send: null }, "Iris cannot change this draft now.", "Make a new mail"],
  [undefined, "Iris does not have this draft any more.", "Make a new mail"],
];
for (const [now, says, next] of SHUT)
  test(`a draft that cannot change any more while its form is open keeps your words and has no Send: ${says}`, async () => {
    engine.accounts[0].state = null;
    // The engine refuses the press for the state of the draft (400), or first for its version (409).
    for (const [id, refuse] of [["d-40", [400, { error: "The draft cannot change." }]], ["d-41", STALE]]) {
      const place = `${id}${SHUT.findIndex(([n]) => n === now)}`;
      engine.drafts[place] = [200, { ...DRAFT, draft: place }];
      const page = await open(`write/${place}`);
      page.type("body", "My own words");
      const tried = [];
      engine.write = (body) => (tried.push(body), refuse);
      const before = engine.drafts[place];
      // Another window sends the draft at the moment of the press here.
      engine.late = (path) => void (path === "write" && (engine.drafts[place] = now ? [200, { ...before[1], change: null, ...now }] : [404, { error: "Not found." }]));
      await page.press("Send");
      await page.says(says);
      await page.says("Your words here did not leave.");
      assert.equal(tried.length, 1, "one press, one try");
      assert.ok(!page.button("Send") && !page.target.querySelector("textarea") && page.target.textContent.includes("My own words"));
      assert.equal(store(place).body, "My own words");
      if (now) {
        // The same after a reload of the page.
        page.destroy();
        const later = await open(`write/${place}`);
        await later.says(says);
        assert.ok(!later.button("Send") && later.target.textContent.includes("My own words") && later.button("Discard"));
        await later.press(next);
        if (next === "See the mail") assert.equal(nav.page, place);
        else await until(() => (later.flushSync(), later.field("body")?.value === "My own words"));
        if (next === "Make a new mail") {
          engine.write = () => [201, { write: "cs-5" }];
          await later.press("Send");
          await later.says("This mail leaves soon");
          assert.equal(sent.at(-1).body.draft, undefined);
        }
        go("write");
        later.destroy();
      } else {
        // The page opens again, and Iris does not have the draft.
        page.destroy();
        const later = await open(`write/${place}`);
        await later.says(says);
        assert.ok(!later.button("Send") && later.target.textContent.includes("My own words"));
        await later.press(next);
        await until(() => (later.flushSync(), later.field("body")?.value === "My own words"));
        engine.write = () => [201, { write: "cs-5" }];
        await later.press("Send");
        await later.says("This mail leaves soon");
        assert.deepEqual([sent.at(-1).body.account, sent.at(-1).body.draft], ["a-2", undefined]);
        later.destroy();
      }
      engine.late = undefined;
    }
  });

for (const [who, own] of [["the person who wrote the newest mail", false], ["the people that you chose", true]])
  test(`a draft of a reply that a newer mail stops goes into a new reply to the newer mail, for ${who}`, async () => {
    engine.accounts[0].state = null;
    const was = { ...START };
    const id = own ? "d-52" : "d-50";
    engine.drafts[id] = [200, { ...DRAFT, draft: id, account: "a-1", thread: "t-1", to: [dana.address, ...(own ? ["lena@acme.example"] : [])], cc: [], subject: "Re: Contract", body: "Yes, on Tuesday.", attachments: [] }];
    const page = await open(`write/${id}`);
    try {
      const alex = { name: "Alex Kim", address: "alex@acme.example" };
      const newer = { ...START.conversation[0], id: "m-10", from: alex, text: "Forget it, Friday is fine." };
      Object.assign(START, { to: [alex.address], parent: { ...START.parent, id: "m-10", from: alex, text: newer.text }, conversation: [...START.conversation, newer] });
      engine.write = () => [400, { error: "The draft does not answer this message." }];
      engine.late = (path) => void (path === "write" && (engine.drafts[id] = [200, { ...engine.drafts[id][1], change: null, newer_mail: true }]));
      await page.press("Send");
      await page.says("A new mail came into this conversation, so Iris cannot send this draft. Your words here did not leave.");
      await page.press("Make a new reply");
      await page.says("Forget it, Friday is fine.");
      await page.says(own ? "Read it, and look who gets yours, before you send." : "Read it before you send.");
      assert.equal(page.target.querySelector("textarea").value, "Yes, on Tuesday.");
      engine.write = () => [201, { write: "cs-5" }];
      await page.press("Send");
      await page.says("Leaves in");
      const { body } = sent.filter((x) => x.path === "write").at(-1);
      assert.deepEqual([body.parent, body.draft, body.body, body.to], ["m-10", undefined, "Yes, on Tuesday.", own ? [dana.address, "lena@acme.example"] : [alex.address]]);
    } finally {
      Object.assign(START, was);
    }
  });

test("Discard of your words in a draft forgets the words of the other window too, and Undo brings yours back", async () => {
  engine.accounts[0].state = null;
  engine.drafts["d-53"] = [200, { ...DRAFT, draft: "d-53" }];
  let page = await open("write/d-53");
  page.type("body", "My own words");
  engine.drafts["d-53"] = [200, { ...DRAFT, draft: "d-53", body: "Words of the other window" }];
  page.destroy();
  page = await open("write/d-53");
  await page.says("This draft has other words in another place.");
  await page.press("Discard");
  page.destroy();
  page = await open("write/d-53");
  assert.equal(page.field("body").value, "Words of the other window");
  assert.ok(!page.target.textContent.includes("This draft has other words"));
  undo();
  await until(() => (page.flushSync(), page.field("body").value === "My own words"));
  await page.says("This draft has other words in another place.");
});

/** The delete and the way back of the engine: the draft `id` is in the trash until the way back. */
function trash(id, { changeset = "cs-9", back = false } = {}) {
  const was = engine.drafts[id];
  engine.drop = (verb) => {
    engine.drafts[id] = verb === "delete" ? [200, { ...was[1], change: null, trashed: true }] : was;
    return [200, { draft: id, changeset, ...(verb === "restore" && { back }) }];
  };
}
const drops = () => sent.filter((x) => x.path.startsWith("drafts/")).map((x) => [x.path, x.body]);

test("Delete draft moves the draft that you see to the trash, and Undo brings it back", async () => {
  engine.accounts[0].state = null;
  for (const [id, more] of [["d-92", {}], ["d-93", { thread: "t-1", account: "a-1", to: [dana.address], cc: [], subject: "Re: Contract", attachments: [] }]]) {
    engine.drafts[id] = [200, { ...DRAFT, draft: id, ...more }];
    const back = id === "d-93";
    trash(id, { back });
    sent = [];
    // With no page of an earlier test under it, "back" needs no browser.
    Object.assign(nav, { trail: [], below: false, deep: 0 });
    swap(`write/${id}`);
    const page = await open(`write/${id}`);
    await until(() => (page.flushSync(), page.button("Delete draft")));
    assert.ok(!page.button("Discard"));
    await page.press("Delete draft");
    await until(() => notice()?.text === "The draft is in the trash of your mailbox");
    assert.deepEqual(drops(), [[`drafts/${id}/delete`, { version: version({ ...DRAFT, ...more }) }]]);
    await until(() => !nav.page.endsWith(id));
    assert.equal(store(id), null);
    page.destroy();
    // The page of a draft in the trash says where it is.
    const again = await mount("/src/ui/places/Write.svelte", { id: `write/${id}`, every: 5 });
    await until(() => (again.flushSync(), again.target.textContent.includes("It is in the trash of your mailbox.")));
    assert.ok(again.target.textContent.includes("Write a new mail") && !again.target.querySelector("textarea"));
    undo();
    await until(() => notice()?.text === (back ? "The draft is back" : "The draft comes back"));
    assert.deepEqual(drops().at(-1), [`drafts/${id}/restore`, { changeset: "cs-9" }]);
    // The page that the person opened again shows the draft.
    await until(() => (again.flushSync(), [...again.target.querySelectorAll("button")].some((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === "Delete draft")));
    again.destroy();
  }
});

test("a delete whose answer is lost keeps its way back", async () => {
  // One lost answer: the page asks the same again. Two: the step stays, also when the draft is in the trash.
  // An answer that was cut, or that has no changeset, is a lost one too.
  const none = () => Promise.reject(new TypeError("Failed to fetch"));
  for (const [n, id, lose] of [[1, "d-89", none], [2, "d-90", none], [1, "d-94", () => [200, undefined]], [2, "d-95", () => [200, { draft: "d-95" }]]]) {
    engine.drafts[id] = [200, { ...DRAFT, draft: id }];
    const page = await open(`write/${id}`);
    trash(id);
    const drop = engine.drop;
    let lost = 0;
    engine.drop = (...a) => {
      const answer = drop(...a);
      return a[0] === "delete" && ++lost <= n ? lose() : answer;
    };
    sent = [];
    await page.press("Delete draft");
    if (n === 2) {
      await page.says("This draft is in the trash of your mailbox. Iris does not know if this page did it.");
      await page.press("Delete draft");
    }
    await until(() => notice()?.text === "The draft is in the trash of your mailbox");
    assert.equal(new Set(drops().map((x) => JSON.stringify(x))).size, 1);
    undo();
    await until(() => notice()?.text === "The draft comes back");
    page.destroy();
  }
});

test("words of yours stay with a draft in the trash, and they can leave when the mail program takes it out", async () => {
  engine.drafts["d-96"] = [200, { ...DRAFT, draft: "d-96" }];
  let page = await open("write/d-96");
  page.type("body", "My own words");
  await until(() => store("d-96"));
  page.destroy();
  engine.drafts["d-96"] = [200, { ...DRAFT, draft: "d-96", change: null, trashed: true }];
  page = await open("write/d-96");
  await page.says("This draft is in the trash of your mailbox.");
  assert.ok(!page.field("body"));
  engine.drafts["d-96"] = [200, { ...DRAFT, draft: "d-96" }];
  await until(() => (page.flushSync(), page.field("body")?.value === "My own words"));
  await page.press("Discard");
});

test("another account is a change, also while the draft goes to the trash and after a lost answer", async () => {
  engine.accounts[0].state = null;
  for (const id of ["d-97", "d-98"]) engine.drafts[id] = [200, { ...DRAFT, draft: id }];
  // Two lost answers, and the draft is not in the trash.
  let page = await open("write/d-97");
  engine.drop = () => Promise.reject(new TypeError("Failed to fetch"));
  await page.press("Delete draft");
  await page.says("Iris does not know if the draft is in the trash.");
  assert.ok(page.button("Delete draft"));
  page.type("from", "a-1");
  assert.ok(page.button("Discard") && !page.button("Delete draft"));
  await page.press("Discard");
  page.destroy();
  // The choice of the person stays when the answer comes.
  page = await open("write/d-98");
  let answer;
  trash("d-98");
  const drop = engine.drop;
  engine.drop = async (...a) => (a[0] === "delete" && (await new Promise((r) => (answer = r))), drop(...a));
  await page.press("Delete draft");
  await until(() => answer);
  page.type("from", "a-1");
  answer();
  await until(() => notice()?.text === "The draft is in the trash of your mailbox");
  assert.equal(store("d-98").account, "a-1");
  undo();
  await until(() => (page.flushSync(), page.field("from")?.value === "a-1"));
  assert.ok(page.field("body").value === "Hi Sam" && page.button("Discard") && !page.button("Delete draft"));
  await page.press("Discard");
});

test("with the answer of the delete, words of yours cannot leave as that draft, also when no other answer comes", async () => {
  engine.accounts[0].state = null;
  engine.drafts["d-108"] = [200, { ...DRAFT, draft: "d-108" }];
  const page = await open("write/d-108");
  trash("d-108");
  const { drop } = engine;
  let answer;
  engine.drop = async (...a) => (await new Promise((r) => (answer = r)), drop(...a));
  await page.press("Delete draft");
  await until(() => answer);
  page.type("body", "My own words");
  engine.late = (path) => (path === "drafts/d-108" ? new Promise(() => {}) : undefined);
  answer();
  await until(() => notice()?.text === "The draft is in the trash of your mailbox");
  page.flushSync();
  assert.ok(page.target.textContent.includes("This draft is in the trash of your mailbox.") && page.target.textContent.includes("My own words"));
  assert.ok(!page.button("Send") && page.button("Discard"));
  engine.late = undefined;
});

test("the page takes away only what is there: the draft, the words of the person, or nothing", async () => {
  const was = engine.accounts;
  const late = [{ change: null }, { change: null, newer_mail: true }];
  const away = [{ change: null, trashed: true }, { change: null, next: "d-1" }, ...[{ state: "sent" }, { state: "stopped", left: "maybe" }, { state: "waiting" }, { state: "saving" }, { state: "review" }].map((send) => ({ change: null, send: { draft: "d-1", ...send } }))];
  let n = 110;
  // For a new mail and a reply: the state of the account, what the engine says about the draft, and new words of the person.
  for (const reply of [false, true]) for (const state of [null, "read_only", "needs_sign_in"]) for (const more of [{}, ...late, ...away]) for (const mine of [false, true]) {
    const id = `d-${n++}`;
    const form = reply ? { ...DRAFT, thread: "t-1", account: "a-1", to: [dana.address], cc: [], subject: "Re: Contract", attachments: [] } : DRAFT;
    const draft = { ...form, draft: id, ...more };
    engine.drafts[id] = [200, draft];
    engine.accounts = was.map((a) => (`a-${a.id}` === draft.account ? { ...a, state } : { ...a, state: null }));
    if (mine) store(id, { account: draft.account, to: draft.to, cc: draft.cc, bcc: [], files: draft.attachments, subject: draft.subject, body: "My own words", key: "k", sig: "", flags: [] });
    forget();
    const page = await open(`write/${id}`);
    await until(() => (page.flushSync(), state || (away.includes(more) && !mine) || page.button("Delete draft") || page.button("Discard")));
    await new Promise((r) => setTimeout(r, 20));
    page.flushSync();
    const shut = more.change === null;
    const want = mine ? (shut || !state ? "Discard" : "") : state || away.includes(more) ? "" : "Delete draft";
    assert.equal(["Delete draft", "Discard"].filter(page.button).join(), want, JSON.stringify({ reply, state, more, mine }));
    page.destroy();
    store(id, null);
  }
  engine.accounts = was;
});

test("the reason of a delete that the engine refuses stands on the page, also when the draft cannot change", async () => {
  engine.accounts[0].state = null;
  for (const [id, change] of [["d-301", "update"], ["d-302", null]]) {
    engine.drafts[id] = [200, { ...DRAFT, draft: id, change }];
    const page = await open(`write/${id}`);
    engine.drop = () => [409, { error: "Another change of this draft waits." }];
    await page.press("Delete draft");
    await page.says("Another change of this draft waits.");
    assert.ok(page.button("Delete draft") && page.target.textContent.includes(change ? "" : "Hi Sam"));
    page.destroy();
  }
});

test("in a new window, kept words change the draft that came back, and make no second one", async () => {
  engine.accounts[0].state = null;
  // The draft was in the trash, or it could not change for another reason, when this window opened it.
  for (const [id, before] of [["d-303", { change: null, trashed: true }], ["d-304", { change: null }]]) {
    engine.drafts[id] = [200, { ...DRAFT, draft: id, ...before }];
    store(id, { account: DRAFT.account, to: DRAFT.to, cc: [], bcc: [], files: [], subject: DRAFT.subject, body: "My own words", key: "k", sig: "", flags: [] });
    const page = await open(`write/${id}`);
    await until(() => (page.flushSync(), page.button("Discard")));
    assert.ok(!page.button("Send"));
    engine.drafts[id] = [200, { ...DRAFT, draft: id }];
    // The page of a draft in the trash looks again by itself.
    if (!before.trashed) (await open(`write/${id}`)).destroy();
    await until(() => (page.flushSync(), page.field("body")?.value === "My own words"));
    sent = [];
    await page.press("Send");
    const { path, body } = await until(() => sent[0]);
    assert.deepEqual([path, body.draft, body.version, body.body], ["write", id, version(DRAFT), "My own words"]);
    page.destroy();
  }
});

test("after two lost answers, the page offers the delete again only if nothing sends the draft", async () => {
  const { shutBy } = await load("/src/api.ts");
  engine.accounts[0].state = null;
  let n = 310;
  for (const [more, offers] of [[{}, true], [{ change: null }, true], [{ change: null, trashed: true }, true], [{ change: null, next: "d-1" }, false], ...["sent", "waiting", "saving", "review"].map((state) => [{ change: null, send: { state, draft: "d-1" } }, false])]) {
    const id = `d-${n++}`;
    engine.drafts[id] = [200, { ...DRAFT, draft: id }];
    const page = await open(`write/${id}`);
    engine.drop = () => {
      engine.drafts[id] = [200, { ...DRAFT, draft: id, ...more }];
      return Promise.reject(new TypeError("Failed to fetch"));
    };
    await page.press("Delete draft");
    await page.says(shutBy({ ...DRAFT, ...more })?.why ?? "Iris does not know if the draft is in the trash.");
    await until(() => (page.flushSync(), !page.target.textContent.includes("Deleting")));
    assert.equal(!!page.button("Delete draft"), offers, JSON.stringify(more));
    page.destroy();
  }
});

test("no draft page offers a delete before Iris knows the state of the account", async () => {
  const before = engine.accounts;
  for (const [id, more] of [["d-106", {}], ["d-107", { change: null, newer_mail: true }]]) {
    engine.drafts[id] = [200, { ...DRAFT, account: "a-1", thread: "t-1", to: [dana.address], cc: [], subject: "Re: Contract", attachments: [], draft: id, ...more }];
    engine.accounts = before.map((a) => (a.id === 1 ? { ...a, state: "read_only" } : a));
    forget();
    let status;
    engine.late = (path) => (path === "status" ? new Promise((r) => (status = r)) : undefined);
    const page = await open(`write/${id}`);
    await page.says("Can you sign?");
    await until(() => status);
    assert.ok(!page.button("Delete draft"), id);
    engine.late = undefined;
    status();
    await new Promise((r) => setTimeout(r, 30));
    page.flushSync();
    assert.ok(!page.button("Delete draft"), id);
    // Now Iris can write there.
    engine.accounts = before.map((a) => (a.id === 1 ? { ...a, state: null } : a));
    await again("status");
    await until(() => (page.flushSync(), page.button("Delete draft")));
    page.destroy();
  }
  engine.accounts = before;
});

test("each try of a delete names the version of the press, also when a newer draft came in the meantime", async () => {
  engine.accounts[0].state = null;
  const draft = { ...DRAFT, draft: "d-99" };
  engine.drafts["d-99"] = [200, draft];
  const page = await open("write/d-99");
  sent = [];
  let other;
  engine.drop = async (_verb, body) => {
    if (other) return body.version === version(draft) ? STALE : [200, { draft: "d-99", changeset: "cs-9" }];
    // Another page of this draft looks again while the first answer is on its way, and that answer is lost.
    engine.drafts["d-99"] = [200, { ...draft, body: "Newer words" }];
    other = await open("write/d-99");
    await until(() => (page.flushSync(), page.field("body")?.value === "Newer words"));
    throw new TypeError("Failed to fetch");
  };
  await page.press("Delete draft");
  await page.says("This draft changed in another place. Look at it before you delete it.");
  assert.deepEqual(drops(), Array(2).fill(["drafts/d-99/delete", { version: version(draft) }]));
  assert.ok(page.button("Delete draft") && page.field("body").value === "Newer words");
});

test("Iris offers no delete of a draft in a mailbox that it cannot change now", async () => {
  const before = engine.accounts;
  for (const [id, state, says] of [["d-100", "read_only", "it cannot send from it"], ["d-101", "needs_sign_in", "until you sign in again"]]) {
    engine.drafts[id] = [200, { ...DRAFT, draft: id }];
    engine.accounts = before.map((a) => (`a-${a.id}` === DRAFT.account ? { ...a, state } : a));
    const page = await open(`write/${id}`);
    await page.says(says);
    assert.ok(!page.button("Delete draft") && !page.button("Discard"));
    page.destroy();
  }
  engine.accounts = before;
});

test("a file that is on its way is a change, so the draft has no delete then", async () => {
  engine.drafts["d-91"] = [200, { ...DRAFT, draft: "d-91", attachments: [] }];
  const page = await open("write/d-91");
  await until(() => (page.flushSync(), page.button("Delete draft")));
  let answer;
  engine.file = new Promise((r) => (answer = r));
  const input = page.target.querySelector("input[type=file]");
  Object.defineProperty(input, "files", { configurable: true, value: [new window.File(["x"], "offer.pdf")] });
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
  await until(() => sent.some((s) => s.path.startsWith("attachments")));
  page.flushSync();
  assert.ok(!page.button("Delete draft"));
  answer([200, { sha256: "cc", name: "offer.pdf", type: "application/pdf", size: 1 }]);
  await page.says("offer.pdf");
  assert.ok(page.button("Discard") && !page.button("Delete draft"));
  await page.press("Discard");
});

test("a file on its way and half an address stay when the delete ends", async () => {
  engine.accounts[0].state = null;
  for (const [id, begin, kept] of [
    ["d-102", (page) => {
      const input = page.target.querySelector("input[type=file]");
      Object.defineProperty(input, "files", { configurable: true, value: [new window.File(["x"], "offer.pdf")] });
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
    }, (f) => f.files.some((x) => x.name === "offer.pdf")],
    ["d-103", (page) => page.type("to", "dan"), (f) => f.toText === "dan"],
  ]) {
    engine.drafts[id] = [200, { ...DRAFT, draft: id }];
    trash(id);
    const [drop, page] = [engine.drop, await open(`write/${id}`)];
    let answer, came;
    engine.file = new Promise((r) => (came = r));
    engine.drop = async (...a) => (a[0] === "delete" && (await new Promise((r) => (answer = r))), drop(...a));
    await page.press("Delete draft");
    await until(() => answer);
    begin(page);
    answer();
    await until(() => notice()?.text === "The draft is in the trash of your mailbox");
    came([200, { sha256: "cc", name: "offer.pdf", type: "application/pdf", size: 1 }]);
    await page.says("This draft is in the trash of your mailbox.");
    await until(() => store(id) && kept(store(id)));
    undo();
    await until(() => (page.flushSync(), page.field("to")));
    await page.press("Discard");
    page.destroy();
  }
});

test("after a lost answer, the delete goes away while Iris cannot change the mailbox", async () => {
  engine.accounts[0].state = null;
  engine.drafts["d-104"] = [200, { ...DRAFT, draft: "d-104" }];
  const { again } = await load("/src/ui/load.svelte.ts");
  const page = await open("write/d-104");
  trash("d-104");
  const { drop } = engine;
  engine.drop = (...a) => (drop(...a), Promise.reject(new TypeError("Failed to fetch")));
  await page.press("Delete draft");
  await page.says("Iris does not know if this page did it. To get an Undo, press “Delete draft” again.");
  const before = engine.accounts;
  for (const state of ["read_only", "needs_sign_in"]) {
    engine.accounts = before.map((a) => (`a-${a.id}` === DRAFT.account ? { ...a, state } : a));
    await again("status");
    await until(() => (page.flushSync(), !page.button("Delete draft")));
    assert.ok(!page.target.textContent.includes("press “Delete draft”"));
    engine.accounts = before;
    await again("status");
    await until(() => (page.flushSync(), page.button("Delete draft")));
  }
});

test("with words of yours, the draft page has only Discard, and it deletes no draft", async () => {
  engine.drafts["d-82"] = [200, { ...DRAFT, draft: "d-82" }];
  const page = await open("write/d-82");
  await until(() => (page.flushSync(), page.button("Delete draft")));
  // Half an address is a change too.
  page.type("to", "da");
  assert.ok(page.button("Discard") && !page.button("Delete draft"));
  page.type("to", "");
  assert.ok(page.button("Delete draft"));
  // From another account, it is another mail.
  page.type("from", "a-3");
  assert.ok(page.button("Discard") && !page.button("Delete draft"));
  page.type("from", "a-2");
  page.type("body", "My own words");
  assert.ok(!page.button("Delete draft"));
  await page.press("Discard");
  assert.deepEqual([notice().text, notice().about], ["Your words are gone", "The draft stays as it was"]);
  assert.deepEqual(drops(), []);
  // A new mail has no draft.
  const next = await open();
  next.type("body", "Hello");
  assert.ok(next.button("Discard") && !next.button("Delete draft"));
});

test("a draft that changed in another place is not deleted: the page shows its new words first", async () => {
  engine.drafts["d-83"] = [200, { ...DRAFT, draft: "d-83" }];
  const page = await open("write/d-83");
  await until(() => (page.flushSync(), page.button("Delete draft")));
  engine.drafts["d-83"] = [200, { ...DRAFT, draft: "d-83", body: "Words of the other window" }];
  engine.drop = (verb, body) => (body.version === version(engine.drafts["d-83"][1]) ? [200, { draft: "d-83", changeset: "cs-9" }] : STALE);
  await page.press("Delete draft");
  await page.says("This draft changed in another place. Look at it before you delete it.");
  assert.equal(page.field("body").value, "Words of the other window");
  await page.press("Delete draft");
  await until(() => notice()?.text === "The draft is in the trash of your mailbox");
  // A page that opens again deletes the version that the draft has now.
  for (const body of ["Hi Sam", "Words of the other window"]) {
    sent = [];
    engine.drafts["d-84"] = [200, { ...DRAFT, draft: "d-84" }];
    const first = await open("write/d-84");
    first.destroy();
    engine.drafts["d-84"] = [200, { ...DRAFT, draft: "d-84", body }];
    engine.drop = () => [200, { draft: "d-84", changeset: "cs-9" }];
    const again = await open("write/d-84");
    await until(() => (again.flushSync(), again.field("body").value === body && again.button("Delete draft")));
    await again.press("Delete draft");
    await until(() => drops().length);
    assert.equal(drops()[0][1].version, version({ ...DRAFT, body }));
    again.destroy();
  }
});

test("a refusal and a lost answer of a delete stay on the page, and a second press is the same delete", async () => {
  engine.drafts["d-85"] = [200, { ...DRAFT, draft: "d-85" }];
  const page = await open("write/d-85");
  const why = "Iris does not see this draft in your mailbox yet. Try again in a minute.";
  engine.drop = () => [409, { error: why }];
  await page.press("Delete draft");
  await page.says(why);
  assert.equal(notice(), null);
  engine.drop = () => Promise.reject(new TypeError("Failed to fetch"));
  await page.press("Delete draft");
  await page.says("Iris does not know if the draft is in the trash. Press “Delete draft” again.");
  // The person moved it to the trash in the mail program: Iris has nothing to take back.
  engine.drop = () => [200, { draft: "d-85", changeset: null }];
  await page.press("Delete draft");
  await until(() => notice()?.text === "The draft is in the trash already");
  assert.equal(notice().undo, undefined);
});

test("words that you write while the draft goes to the trash stay", async () => {
  engine.drafts["d-86"] = [200, { ...DRAFT, draft: "d-86" }];
  const page = await open("write/d-86");
  let answer;
  trash("d-86");
  const drop = engine.drop;
  engine.drop = async (...a) => (await new Promise((r) => (answer = r)), drop(...a));
  await page.press("Delete draft");
  await until(() => answer);
  page.type("body", "My own words");
  // Send waits for the answer.
  await page.press("Send");
  answer();
  await page.says("This draft is in the trash of your mailbox. Your words here did not leave.");
  assert.ok(page.target.textContent.includes("My own words") && page.button("Make a new mail"));
  assert.ok(!sent.some((x) => x.path === "write"));
  await page.press("Discard");
});

test("a way back that the engine refuses says why, and while Iris is stopped the draft goes to the trash later", async () => {
  const { stopState } = await load("/src/stop.svelte.ts");
  engine.drafts["d-87"] = [200, { ...DRAFT, draft: "d-87" }];
  const page = await open("write/d-87");
  const no = "Iris deletes the draft now. Try again in a minute.";
  engine.drop = (verb) => (verb === "delete" ? [200, { draft: "d-87", changeset: "cs-9" }] : [409, { error: no }]);
  stopState.stopped = true;
  try {
    await page.press("Delete draft");
    await until(() => notice()?.text === "The draft goes to the trash when Iris works again");
  } finally {
    stopState.stopped = false;
  }
  undo();
  await until(() => notice()?.text === no);
  assert.ok(notice().bad);
});

test("a new mail of the words of a locked draft stays a new mail after a reload, and after a stop", async () => {
  engine.accounts[0].state = null;
  store("d-54", { account: "a-2", to: ["sam@new.example"], cc: [], subject: "The quote", body: "My own words", key: "k", sig: "", flags: [] });
  engine.drafts["d-54"] = [200, { ...DRAFT, draft: "d-54", change: null, send: null }];
  let page = await open("write/d-54");
  await page.press("Make a new mail");
  await until(() => (page.flushSync(), page.field("body")?.value === "My own words"));
  // A reload has only what the browser keeps, and the draft can change again.
  const kept = store("d-54");
  page.destroy();
  for (const [id, change] of [["d-55", "update"], ["d-56", null]]) {
    store(id, kept);
    engine.drafts[id] = [200, { ...DRAFT, draft: id, change, send: null }];
    page = await open(`write/${id}`);
    await until(() => (page.flushSync(), page.field("body")?.value === "My own words" && page.button("Send")));
    engine.way = { state: "waiting", draft: "d-3", sending: true, leaves_at: new Date(Date.now() + 60_000).toISOString() };
    await page.press("Send");
    await page.says("Leaves in");
    assert.equal(sent.filter((x) => x.path === "write").at(-1).body.draft, undefined);
    // It stopped before Iris made a draft of it: the words come back.
    engine.way = { state: "stopped", reason: "Iris could not save the mail.", draft: null };
    await page.says("This mail did not leave. Iris could not save the mail.");
    assert.equal(page.field("body").value, "My own words");
    assert.ok(page.button("Send"));
    await page.press("Discard");
    page.destroy();
  }
});

test("words of a reply whose draft is gone show under its conversation, with a way to a new reply", async () => {
  engine.accounts[0].state = null;
  store("d-51", { account: "a-1", to: [dana.address], cc: [], subject: "", body: "Yes, on Tuesday.", key: "k", sig: JSON.stringify([["t-1", "m-9"]]), flags: [], draft: { draft: "d-51", account: "a-1" } });
  const page = await open("write/d-51");
  await page.says("Iris does not have this draft any more.");
  await page.says("Can you sign?");
  assert.ok(!page.button("Send") && page.target.textContent.includes("Yes, on Tuesday."));
  await page.press("Make a new reply");
  await until(() => (page.flushSync(), page.target.querySelector("textarea")?.value === "Yes, on Tuesday."));
});

test("a draft of this window that another window sends has no Send either, and its page gives it back after a stop", async () => {
  engine.accounts[0].state = null;
  engine.drafts["d-3"] = [200, { ...DRAFT, draft: "d-3", account: "a-1", to: ["dana@acme.example"], cc: [], attachments: [], subject: "Offer", body: "Hello Dana" }];
  let page = await open();
  compose(page);
  await page.press("Send");
  await page.press("Stop it");
  await page.says("Stopped. It does not leave.");
  page.destroy();
  engine.drafts["d-3"] = [200, { ...engine.drafts["d-3"][1], change: null, send: { state: "saving" } }];
  page = await open();
  await page.says("Iris saves this draft now, from another place.");
  assert.ok(!page.button("Send") && page.target.textContent.includes("Hello Dana"));
  page.destroy();
  engine.drafts["d-3"] = [200, { ...engine.drafts["d-3"][1], change: "update", send: null }];
  page = await open();
  await until(() => (page.flushSync(), page.field("body")?.value === "Hello Dana" && page.button("Send")));
});

test("a draft with no version of now is not sent, and one press does not go on for ever", async () => {
  engine.drafts["d-67"] = [200, { ...DRAFT, draft: "d-67" }];
  const page = await open("write/d-67");
  let tries = 0;
  engine.late = (path) => void (path === "write" && tries++);
  // Each read gives other words, but only in what the page does not show: the engine refuses each version.
  Object.defineProperty(engine.drafts["d-67"][1], "subject", { enumerable: true, get: () => "The quote" + " ".repeat(++spaces) });
  let spaces = 0;
  await page.press("Send");
  await page.says("This draft changed in another place. Look at it, then send again.");
  assert.deepEqual([tries, sent, page.field("body").value], [3, [], "Hi Sam"]);
});

test("a draft that Iris cannot read again is not sent, and the words stay", async () => {
  engine.drafts["d-62"] = [200, { ...DRAFT, draft: "d-62" }];
  const page = await open("write/d-62");
  elsewhere("d-62", "Hi Sam, from the phone.");
  const good = engine.drafts["d-62"];
  engine.drafts["d-62"] = [503, { error: "The engine is busy." }];
  await page.press("Send");
  await page.says("The engine is busy. Your mail did not leave.");
  assert.deepEqual([page.field("body").value, sent], ["Hi Sam", []]);
  engine.drafts["d-62"] = good;
  await page.press("Send");
  await until(() => (page.flushSync(), page.field("body")?.value === "Hi Sam, from the phone."));
  assert.deepEqual(sent, []);
});

test("the words of a stopped mail come back, also when the engine does not give the draft at once", async () => {
  const page = await open("write/d-18");
  await page.press("Send");
  await until(() => sent.length);
  const good = engine.drafts["d-18"];
  engine.drafts["d-18"] = [503, { error: "Busy." }];
  engine.into = "d-18";
  await page.press("Stop it");
  await new Promise((r) => setTimeout(r, 40));
  engine.drafts["d-18"] = good;
  await until(() => (page.flushSync(), page.field("body")?.value === "Hi Sam"));
});

test("the account that you chose stays, also with no words", async () => {
  engine.accounts[0].state = null;
  let page = await open();
  assert.equal(page.field("from").value, "a-1");
  page.type("from", "a-3");
  page.destroy();
  page = await open();
  assert.equal(page.field("from").value, "a-3");
  page.type("body", "Hello");
  await page.press("Discard");
  assert.deepEqual([page.field("from").value, store("new")], ["a-1", null]);
});

test("a stop of a draft that became another draft opens that one, with the words and the way back", async () => {
  engine.accounts[1].provider = "outlook";
  engine.drafts["d-17"] = [200, { ...DRAFT, draft: "d-17", change: "new" }];
  engine.drafts["d-3"] = [200, { ...DRAFT, draft: "d-3", body: "Hi Sam, one more thing.", change: "new" }];
  go("write/d-17");
  const page = await open("write/d-17");
  const deep = nav.deep;
  page.type("body", "Hi Sam, one more thing.");
  await page.press("Send");
  // The engine links the two drafts, so the press names the draft and its version, as for a change in place.
  await until(() => sent.length);
  assert.deepEqual([sent[0].body.draft, sent[0].body.version], ["d-17", version(DRAFT)]);
  engine.stopped = "new";
  await page.press("Stop it");
  await until(() => nav.page === "write/d-3");
  assert.equal(nav.deep, deep);
  assert.deepEqual([store("d-17"), store("d-17.taken"), store("d-3").body], [null, null, "Hi Sam, one more thing."]);
  page.destroy();
  const next = await open("write/d-3");
  await next.says("Stopped. It does not leave.");
  assert.equal(next.field("body").value, "Hi Sam, one more thing.");
  next.destroy();
  // The first draft is closed, also in a window that knows nothing of the newer one.
  engine.drafts["d-17"] = [200, { ...DRAFT, draft: "d-17", change: null, next: "d-3" }];
  const first = await open("write/d-17");
  await first.says("A newer mail has its words.");
  assert.equal(first.field("body"), null);
  await first.press("Open the newer mail");
  await until(() => nav.page === "d-3");
});

test("a draft that another window sent as a new one is not sent a second time: the way goes to the newer mail", async () => {
  engine.drafts["d-68"] = [200, { ...DRAFT, draft: "d-68", change: "new" }];
  const page = await open("write/d-68");
  page.type("body", "Hi Sam, from this window.");
  engine.drafts["d-68"] = [200, { ...DRAFT, draft: "d-68", body: "Hi Sam, from the phone.", change: null, next: "d-69" }];
  await page.press("Send");
  await page.says("A newer mail has the words of this draft, so Iris does not send this one. Your words here did not leave.");
  assert.deepEqual([sent, !!page.button("Send"), page.target.textContent.includes("Hi Sam, from this window.")], [[], false, true]);
  await page.press("Open the newer mail");
  await until(() => nav.page === "d-69");
});

test("a mail that stops before its draft is there still belongs to the draft of before", async () => {
  engine.accounts[0].state = null;
  for (const change of ["update", "new"]) {
    const id = change === "new" ? "d-81" : "d-82";
    engine.drafts[id] = [200, { ...DRAFT, draft: id, change }];
    engine.way = { state: "saving" };
    const page = await open(`write/${id}`);
    page.type("body", "Hi Sam, once more.");
    await page.press("Send");
    await page.says("Iris saves your mail.");
    engine.way = { state: "stopped", reason: "You stopped this mail.", draft: null };
    // The engine gives the words of the press that stopped.
    engine.drafts[id] = [200, { ...DRAFT, draft: id, body: "Hi Sam, once more.", change }];
    await until(() => (page.flushSync(), page.field("body")?.value === "Hi Sam, once more."));
    const was = sent.length;
    await page.press("Send");
    await until(() => sent.length > was);
    assert.equal(sent.at(-1).body.draft, id);
    page.destroy();
  }
});

test("a mail of a draft that cannot change shows its end, and no field", async () => {
  engine.accounts[0].state = null;
  // The draft can change when the person opens it, and not any more when its send stops.
  for (const [id, thread, next, change] of [["d-20", null, "Write another mail", null], ["d-21", "t-1", "Write a new reply", null], ["d-32", null, "Write another mail", "update"], ["d-33", "t-1", "Write a new reply", "update"]]) {
    engine.drafts[id] = [200, { ...DRAFT, draft: id, thread, change }];
    store(`${id}.taken`, { write: "cs-5", thread: thread ?? "", to: DRAFT.to, subject: "The quote", body: "Hi Sam", form: { account: "a-2", to: DRAFT.to, cc: [], subject: "The quote", body: "Hi Sam", key: "k", sig: "", flags: [] } });
    engine.way = { state: "waiting", draft: id, sending: true, leaves_at: new Date(Date.now() + 60_000).toISOString() };
    const page = await open(`write/${id}`);
    await page.says("Leaves in");
    // The last account goes away while the mail waits.
    engine.accounts = thread ? engine.accounts : [];
    engine.way = { state: "stopped", draft: id, reason: "The account is gone.", change: null };
    await page.says("This mail did not leave. The account is gone.");
    await until(() => (page.flushSync(), page.button(next)));
    assert.ok(!page.button("Send") && !page.button("Stop it") && !page.target.querySelector("textarea"));
    assert.equal(store(`${id}.taken`), null);
    page.destroy();
    engine.accounts = [{ id: 1, address: "you@example.com", provider: "gmail", state: null }];
  }
});

test("a draft that cannot change says so and shows no field", async () => {
  engine.drafts = { "d-8": [200, { ...DRAFT, draft: "d-8", change: null }], "d-9": [200, { ...DRAFT, draft: "d-9", thread: "t-1", change: null, newer_mail: true }] };
  let page = await open("write/d-8");
  await page.says("Iris cannot change this draft now.");
  assert.ok(page.button("Make a new mail") && page.target.textContent.includes("Hi Sam"));
  assert.equal(page.target.querySelector("textarea"), null);
  page.destroy();
  page = await open("write/d-9");
  await page.says("A new mail came into this conversation, so Iris cannot send this draft.");
  assert.ok(page.button("Make a new reply") && page.target.textContent.includes("Hi Sam"));
  assert.equal(page.target.querySelector("textarea"), null);
});

test("a reply that is too late to send can go to the trash, and only as the person sees it", async () => {
  engine.accounts[0].state = null;
  const late = { ...DRAFT, account: "a-1", thread: "t-1", to: [dana.address], cc: [], subject: "Re: Contract", attachments: [], change: null, newer_mail: true };
  engine.drafts["d-105"] = [200, { ...late, draft: "d-105" }];
  const page = await open("write/d-105");
  await until(() => (page.flushSync(), page.button("Delete draft")));
  assert.ok(!page.button("Discard") && !page.button("Send"));
  // It changed in another window: the page shows the newer words, and deletes nothing.
  engine.drafts["d-105"] = [200, { ...late, draft: "d-105", body: "Newer words" }];
  engine.drop = () => STALE;
  await page.press("Delete draft");
  await page.says("This draft changed in another place. Look at it before you delete it.");
  assert.ok(page.target.textContent.includes("Newer words") && page.button("Delete draft"));
  // A lost answer, with the draft not in the trash.
  engine.drop = () => Promise.reject(new TypeError("Failed to fetch"));
  await page.press("Delete draft");
  await page.says("Iris does not know if the draft is in the trash. Press “Delete draft” again.");
  assert.ok(!page.target.textContent.includes("if this page did it"));
  trash("d-105");
  sent = [];
  await page.press("Delete draft");
  await until(() => notice()?.text === "The draft is in the trash of your mailbox");
  assert.deepEqual(drops(), [["drafts/d-105/delete", { version: version({ ...late, body: "Newer words" }) }]]);
});

test("a draft of a reply opens under its conversation, apart from the reply that you began", async () => {
  engine.drafts["d-10"] = [200, { ...DRAFT, draft: "d-10", account: "a-2", thread: "t-1", to: [dana.address], cc: [], subject: "Re: Contract", body: "Yes, on Tuesday.", attachments: [] }];
  engine.accounts[0].state = null;
  store("t-1", { account: "a-1", to: [dana.address], cc: [], subject: "", body: "Other words", key: "k", sig: JSON.stringify([["t-1", "m-9"]]), flags: [] });
  let page = await open("write/t-1");
  assert.equal(page.target.querySelector("textarea").value, "Other words");
  page.destroy();
  page = await open("write/d-10");
  await page.says("Can you sign?");
  assert.equal(page.target.querySelector("textarea").value, "Yes, on Tuesday.");
  await page.press("Send");
  const { body } = await until(() => sent[0]);
  assert.deepEqual([body.thread, body.parent, body.account, body.subject, body.body], ["t-1", "m-9", undefined, undefined, "Yes, on Tuesday."]);
});
