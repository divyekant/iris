// One mail of the Outbox (client/src/ui/places/Outgoing.svelte) with a fake engine.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { load, mount, until } from "./mount.mjs";

Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: window.sessionStorage });
for (const name of ["history", "location"]) Object.defineProperty(globalThis, name, { configurable: true, value: window[name] });
window.Element.prototype.scrollIntoView ??= () => {}; // happy-dom has none.
const { forget } = await load("/src/ui/load.svelte.ts");
const { stopState } = await load("/src/stop.svelte.ts");
const { nav } = await load("/src/ui/nav.svelte.ts");
const DRAFT = { draft: "d-7", account: "a-1", thread: null, to: ["sam@acme.example"], cc: ["lena@acme.example"], bcc: ["dana@acme.example"], subject: "The quote", body: "Hi Sam", attachments: [{ sha256: "aa", name: "quote.pdf", type: "application/pdf", size: 2048 }] };
/** The version that the engine gives to the words of a draft. */
const version = (d) => JSON.stringify([d.to, d.cc, d.bcc, d.subject, d.body, d.attachments]);
const STALE = [409, { error: "This draft changed in another place. Look at it, then send again.", stale: true }];
const waiting = (more) => ({ state: "waiting", draft: "d-7", sending: true, bcc_check: null, leaves_at: new Date(Date.now() + 49_000).toISOString(), ...more });
const stopped = (more) => ({ state: "stopped", reason: "Cancelled in the outbox.", draft: "d-7", ...more });

const { wait } = await load("/src/ui/leaving.svelte.ts");
let engine, sent;
beforeEach(() => {
  window.sessionStorage.clear();
  forget();
  sent = [];
  engine = { id: "d-7", change: null, send: waiting(), draft: DRAFT, cancel: () => ((engine.change = "update"), (engine.send = stopped()), [200, { cancelled: "d-7" }]), write: () => [201, { write: "cs-5" }], way: { state: "saving" } };
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    // The engine takes a change of a draft only at the version that the form names. `sent` has what it took.
    const stale = path === "write" && body.draft === engine.id && body.version !== version(engine.draft);
    if (init.method === "POST" && !stale) sent.push({ path, body });
    const answer = stale ? STALE : path === `outbox/${engine.id}/cancel` ? engine.cancel()
      : path === "changesets/cs-4/withdraw" ? engine.withdraw()
      : path === "write" ? engine.write(sent.at(-1).body)
      : path === "write/cs-5" ? [200, engine.way]
      : path === `drafts/${engine.id}` ? (engine.draft ? [200, { ...engine.draft, draft: engine.id, change: engine.change, send: engine.send, version: version(engine.draft) }] : [404, { error: "Not found." }])
      : path === "threads/t-1/reply" ? engine.start
      : path === "status" ? [200, { accounts: [{ id: 1, address: "you@example.com", provider: "gmail", state: null }], messages: {}, mode: engine.mode }]
      : path.startsWith("outbox") ? [200, { sending: { on: true, since: null }, count: 0, sends: engine.box?.() ?? [], next: null }]
      : [404, { error: "Not found." }];
    return new Response(JSON.stringify(answer[1]), { status: answer[0], headers: { "content-type": "application/json" } });
  };
});
const warned = [];
console.warn = (...parts) => warned.push(parts.join(" "));
let page;
afterEach(() => {
  page?.destroy();
  page = undefined;
  assert.deepEqual(warned.splice(0), []);
});
async function open(every = 5) {
  const app = await mount("/src/ui/places/Outgoing.svelte", { id: engine.id, every });
  const button = (name) => [...app.target.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
  const text = () => (app.flushSync(), app.target.textContent.replace(/\s+/g, " "));
  page = { ...app, button, text, says: (...words) => until(() => words.every((w) => text().includes(w))), press: async (name) => (await until(() => (app.flushSync(), button(name))), button(name).click(), app.flushSync()) };
  return page;
}

test("a mail that leaves soon counts down, and Stop it gives it back with Edit and Send", async () => {
  await open();
  await page.says("This mail leaves soon", "The quote", "Leaves in 0:4", "Hi Sam", "Cc lena@acme.example", "Bcc dana@acme.example", "quote.pdf");
  assert.ok(!page.button("Send") && !page.button("Edit"));
  await page.press("Stop it");
  await page.says("You stopped this mail", "Stopped. It does not leave.", "Hi Sam", "Bcc dana@acme.example", "quote.pdf");
  assert.deepEqual(sent.map((s) => s.path), ["outbox/d-7/cancel"]);
  await page.press("Send");
  await until(() => sent.length === 2);
  const { body } = sent[1];
  assert.deepEqual([body.draft, body.to, body.bcc, body.subject, body.body, body.attachments.length], ["d-7", DRAFT.to, DRAFT.bcc, "The quote", "Hi Sam", 1]);
  await page.says("This mail leaves soon", "Iris saves it");
  engine.way = waiting();
  await page.says("Leaves in 0:4");
  // The Outbox has the new send now. The page shows one mail with one way to stop it.
  [engine.send, engine.change] = [engine.way, null];
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(page.text().split("Leaves in").length, 2);
  engine.way = engine.send = { state: "sent", draft: "d-7" };
  await page.says("You sent this mail");
  assert.ok(!page.button("Send") && !page.button("Stop it"));
});

test("right after Stop it, before the next beat of the clock, the page has the whole mail", async () => {
  for (const way of [waiting(), { state: "saving", write: "cs-4" }]) {
    [engine.send, engine.change] = [way, null];
    engine.withdraw = () => ((engine.change = "update"), (engine.send = stopped()), [200, { changeset: "cs-4", state: "withdrawn" }]);
    await open(100_000);
    await page.press("Stop it");
    await page.says("You stopped this mail", "Stopped. It does not leave.", "The quote", "Hi Sam", "quote.pdf");
    page.destroy();
    forget();
  }
  page = undefined;
});

test("a stopped mail that changes in another window shows its new words, and Send sends these", async () => {
  engine.id = "d-60";
  [engine.send, engine.change] = [stopped({ draft: "d-60" }), "update"];
  await open();
  await page.says("You stopped this mail", "Hi Sam");
  engine.draft = { ...DRAFT, to: ["lena@acme.example"], body: "Hello Lena" };
  await page.says("Hello Lena", "lena@acme.example");
  assert.ok(!page.text().includes("Hi Sam"));
  await page.press("Send");
  await until(() => sent.length);
  assert.deepEqual([sent[0].body.body, sent[0].body.to], ["Hello Lena", ["lena@acme.example"]]);
});

test("a stopped reply shows its words when Iris cannot read its conversation, and Try again opens it", async () => {
  engine.id = "d-76";
  engine.draft = { ...DRAFT, thread: "t-1" };
  [engine.send, engine.change] = [stopped({ draft: "d-76" }), "update"];
  engine.start = [409, { error: "Iris has not read the newest mail of this thread yet. Try again in a moment." }];
  await open();
  await page.says("You stopped this mail", "Your reply to sam@acme.example", "Hi Sam", "Cc lena@acme.example", "Bcc dana@acme.example", "quote.pdf", "Iris has not read the newest mail of this thread yet.");
  assert.ok(!page.button("Send") && !page.button("Edit"));
  engine.start = [200, { account: "a-1", topic: "The quote", parent: { id: "m-1", from: { name: "Sam", address: "sam@acme.example" } }, to: ["sam@acme.example"], all: [], conversation: [], earlier: 0 }];
  await page.press("Try again");
  await until(() => (page.flushSync(), page.button("Send") && page.button("Edit")));
  assert.ok(page.text().includes("Hi Sam") && !page.text().includes("has not read"));
});

test("a warning of the engine stands in the page, and the next press sends the mail", async () => {
  [engine.send, engine.change] = [stopped(), "update"];
  engine.write = (mail) => (mail.flags.length ? [201, { write: "cs-5" }] : [409, { error: "Look.", flags: ["new_recipient"], new_recipients: DRAFT.to }]);
  await open();
  await page.press("Send");
  await page.says("You never wrote to sam@acme.example.");
  await page.press("Send");
  await page.says("This mail leaves soon");
});

test("the page of a mail that leaves shows each warning about it, and none after a stop", async () => {
  engine.id = "d-77";
  engine.send = waiting({ draft: "d-77" });
  engine.cancel = () => ((engine.change = "update"), (engine.send = stopped({ draft: "d-77" })), [200, { cancelled: "d-77" }]);
  engine.box = () => (engine.send.state === "waiting" ? [{ draft: "d-77", state: "held", readable: true, to: DRAFT.to, subject: "The quote", flags: ["new_recipient", "money"], approved: new Date().toISOString(), leaves: engine.send.leaves_at, bcc_check: null }] : []);
  await open();
  await page.says("Goes to an address you never wrote to", "Names an amount of money", "Leaves in");
  await page.press("Stop it");
  await page.says("Stopped. It does not leave.");
  assert.ok(!page.text().includes("Names an amount of money"));
});

test("each other state says what is true, and offers no send of a mail that can have left", async () => {
  for (const [send, words, none] of [
    [waiting({ sending: false, leaves_at: null }), ["This mail waits", "Waits, because sending is off", "iris sending on"], ["Send"]],
    [waiting({ bcc_check: "gmail" }), ["This mail waits", "hides Bcc"], ["Send"]],
    [waiting({ account: { address: "you@example.com", state: "read_only" } }), ["This mail waits", "Waits, because Iris can only read its account", "Iris can read you@example.com, but it cannot send from it.", "--write"], ["Send"]],
    [waiting({ account: { address: "you@example.com", state: "needs_sign_in" } }), ["This mail waits", "Waits until you sign in again to its account", "Iris cannot send from you@example.com until you sign in again."], ["Send"]],
    [waiting({ sending: false, leaves_at: null, account: { address: "you@example.com", state: "read_only" } }), ["This mail waits", "Waits, because Iris can only read its account", "Iris can read you@example.com, but it cannot send from it.", "Sending is off too.", "iris sending on"], ["Send"]],
    [waiting({ sending: false, leaves_at: null, account: { address: "you@example.com", state: "needs_sign_in" } }), ["This mail waits", "Waits until you sign in again to its account", "Iris cannot send from you@example.com until you sign in again.", "Sending is off too.", "iris sending on"], ["Send"]],
    [waiting({ account: { address: "you@example.com", state: null } }), ["This mail leaves soon", "Leaves in 0:4"], ["Send"]],
    [{ state: "review", draft: "d-7", reason: "A new address." }, ["This mail waits for your yes", "A new address."], ["Send", "Stop it"]],
    [{ state: "sent", draft: "d-7" }, ["You sent this mail"], ["Send", "Stop it", "Edit"]],
    [stopped({ left: "yes" }), ["You sent this mail"], ["Send", "Stop it", "Edit"]],
    [stopped({ left: "maybe" }), ["Iris does not know if this mail left", "Look for it in your sent mail"], ["Send", "Stop it", "Edit"]],
    [stopped({ reason: "The draft changed in Gmail." }), ["This mail did not leave", "The draft changed in Gmail.", "Write a new mail"], ["Send", "Stop it", "Edit"]],
  ]) {
    engine.send = send;
    forget();
    await open();
    await page.says(...words);
    for (const name of none) assert.ok(!page.button(name), `${words[0]}: ${name}`);
    page.destroy();
  }
  engine.send = waiting();
  await open();
});

test("while Iris is stopped or only looks, the mail waits and has no clock, and a stop works", async () => {
  for (const [id, halt, words] of [["d-50", "stopped", "Waits until you press Resume"], ["d-51", "looks", "Waits until you choose “Follow my rules”"]]) {
    [engine.id, engine.mode, stopState.stopped, engine.send, engine.change] = [id, halt === "looks" ? "observe" : "apply", halt === "stopped", waiting({ draft: id }), null];
    forget();
    await open();
    await page.says("This mail waits", words, "You can still stop it.");
    assert.ok(!page.text().includes("Leaves in") && !page.target.querySelector("[role=progressbar]"));
    await page.press("Stop it");
    await page.says("You stopped this mail");
    page.destroy();
    // Iris saves nothing then, so a mail that it did not save yet waits too.
    [engine.id, engine.send, engine.change] = [`${id}1`, { state: "saving", write: "cs-4" }, null];
    engine.withdraw = () => ((engine.send = stopped({ reason: "You stopped this mail." })), [200, {}]);
    await open();
    await page.says("This mail waits", words, "Iris did not save your mail yet. You can still stop it.");
    assert.ok(!page.text().includes("leaves soon") && !page.text().includes("Iris saves it"));
    await page.press("Stop it");
    await page.says("You stopped this mail");
    page.destroy();
    stopState.stopped = false;
  }
  [engine.id, engine.mode, engine.send] = ["d-7", "apply", waiting()];
  forget();
  await open();
});

test("while Iris is stopped or only looks, the page also says what the mail waits for after that", async () => {
  const account = (state) => ({ account: { address: "you@example.com", state } });
  const cases = [
    [account("read_only"), ["Iris can read you@example.com, but it cannot send from it."]],
    [account("needs_sign_in"), ["Iris cannot send from you@example.com until you sign in again."]],
    [{ sending: false, leaves_at: null }, ["Sending is off too.", "iris sending on"]],
    [{ sending: false, leaves_at: null, ...account("read_only") }, ["it cannot send from it.", "Sending is off too.", "iris sending on"]],
    [{ bcc_check: "gmail" }, ["It also waits, because Iris did not check yet that Gmail hides Bcc. To check it,", "iris sending bcc-test"]],
  ];
  for (const [halt, words] of [["stopped", "Waits until you press Resume"], ["looks", "Waits until you choose “Follow my rules”"]]) {
    [engine.mode, stopState.stopped] = [halt === "looks" ? "observe" : "apply", halt === "stopped"];
    for (const [more, says] of cases) {
      engine.send = waiting(more);
      forget();
      await open();
      await page.says("This mail waits", words, "You can still stop it.", ...says);
      page.destroy();
    }
  }
  [engine.mode, stopState.stopped, engine.send] = ["apply", false, waiting()];
  forget();
  await open();
});

test("Resume gives each mail a new minute: no page shows a time from before it, also when the engine does not answer or answers late", async () => {
  const over = () => new Date(Date.now() - 5000).toISOString();
  const mail = (leaves) => ({ draft: "d-90", state: "held", approved: "2026-11-17T10:00:00Z", leaves, flags: [], readable: true, to: ["sam@acme.example"], cc: [], subject: "The quote" });
  const pages = {
    "/src/ui/places/Outgoing.svelte": { id: "d-90", every: 5 },
    "/src/ui/parts/Leaving.svelte": { draft: "d-90", title: "The mail to Sam", text: "Hi Sam" },
  };
  const real = globalThis.fetch;
  /** "": the engine answers. "down": it does not. "late": it takes each request now, and answers when the test says so. */
  let how = "", late = [];
  globalThis.fetch = async (url, init) => {
    const answer = await real(url, init);
    if (how === "late") await new Promise((then) => late.push(then));
    return how === "down" && !String(url).includes("status") ? new Response(JSON.stringify({ error: "The engine is busy." }), { status: 500, headers: { "content-type": "application/json" } }) : answer;
  };
  const text = () => (page.flushSync(), page.target.textContent.replace(/\s+/g, " "));
  const lasts = async () => {
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 5));
      assert.match(text(), /Leaves soon/);
      assert.ok(!/Leaves now|Leaves in|until you press Resume/.test(text()) && !page.target.querySelector("[role=progressbar]"), text());
    }
  };
  const leaves = (at) => ((engine.send = waiting({ draft: "d-90", leaves_at: at })), (engine.box = () => [mail(at)]));
  engine.id = "d-90";
  for (const [path, props] of Object.entries(pages)) {
    forget();
    leaves(over());
    stopState.stopped = true;
    page = await mount(path, props);
    await until(() => text().includes("Waits until you press Resume"));
    page.destroy();
    // The page opens again after Resume. It has the answer from before, and the engine does not give another one.
    how = "down";
    stopState.stopped = false;
    page = await mount(path, props);
    await lasts();
    // The engine took this read before Resume, and answers after it.
    how = "late";
    page.destroy();
    stopState.stopped = true;
    page = await mount(path, props);
    await until(() => late.length);
    stopState.stopped = false;
    leaves(new Date(Date.now() + 58_000).toISOString());
    late.splice(0).forEach((then) => then());
    await lasts();
    // The page asked again at once, and that answer has the new time.
    how = "";
    await until(() => (late.splice(0).forEach((then) => then()), /Leaves in 0:5/.test(text())));
    // While the page is open and reads nothing, Resume makes it read at once, and not at the next beat of its clock.
    stopState.stopped = true;
    await until(() => !/Leaves/.test(text()));
    await new Promise((r) => setTimeout(r, 20));
    stopState.stopped = false;
    await until(() => /Leaves in 0:5/.test(text()));
    page.destroy();
  }
  page = undefined;
});

test("the line of the time is full at the start of the minute, and gets shorter until the mail leaves", () => {
  const now = Date.now();
  const part = (ms) => wait({ sending: true, leaves: new Date(now + ms).toISOString() }, now).part;
  assert.deepEqual([60_000, 45_000, 15_000, 0, -5000].map(part), [1, 0.75, 0.25, 0, 0]);
  // The clock of this computer can be behind the engine.
  assert.equal(part(63_000), 1);
});

test("the page follows the mode of Iris while it is open", async () => {
  [engine.id, engine.mode, engine.send] = ["d-64", "apply", waiting({ draft: "d-64" })];
  await open();
  await page.says("This mail leaves soon", "Leaves in 0:4");
  engine.mode = "observe";
  await page.says("This mail waits", "Waits until you choose “Follow my rules”");
  engine.mode = "apply";
  await page.says("This mail leaves soon", "Leaves in 0:");
});

test("a stop that comes too late says so, and a failed stop keeps the button", async () => {
  engine.cancel = () => [500, { error: "The engine is busy." }];
  await open();
  await page.press("Stop it");
  await page.says("Iris did not stop it.");
  engine.cancel = () => [409, { error: "The send started." }];
  await page.press("Stop it");
  await page.says("Nobody can stop it any more.");
  assert.ok(!page.button("Stop it"));
});

test("a mail that Iris still saves can be stopped too, and its words stay", async () => {
  engine.id = "d-8"; // The client keeps the mails of the other tests.
  engine.send = { state: "saving", write: "cs-4" };
  engine.draft = { ...DRAFT, body: "Hi Sam, one more thing." };
  // The engine gives the words of this press also after the stop.
  engine.withdraw = () => ((engine.change = "update"), (engine.send = stopped({ reason: "You stopped this mail." })), [200, {}]);
  await open();
  await page.says("This mail leaves soon", "Iris saves it", "Hi Sam, one more thing.");
  await page.press("Stop it");
  await page.says("You stopped this mail", "Hi Sam, one more thing.");
  assert.deepEqual(sent.map((s) => s.path), ["changesets/cs-4/withdraw"]);
  await page.press("Send");
  await until(() => sent.length === 2);
  assert.deepEqual([sent[1].body.draft, sent[1].body.body], ["d-8", "Hi Sam, one more thing."]);
});

test("a stop that comes after the save, when the engine sends the mail already, takes the button away", async () => {
  engine.send = { state: "saving", write: "cs-4" };
  engine.withdraw = () => ((engine.send = waiting()), [409, { error: "the mail left or is leaving now" }]);
  await open();
  await page.press("Stop it");
  await page.says("Nobody can stop it any more.");
  assert.ok(!page.button("Stop it"));
});

test("a draft whose words went into a newer mail leads to that one, and sends nothing again", async () => {
  engine.id = "d-10"; // Outlook: each send of a stopped mail makes a new draft.
  [engine.send, engine.change] = [stopped(), "new"];
  await open();
  await page.says("You stopped this mail", "Hi Sam", "Edit");
  assert.ok(!page.button("Send"), "A send here makes another mail, so it stands in the form.");
  page.destroy();
  // Another window wrote the newer mail: the engine says so.
  [engine.change, engine.draft] = [null, { ...DRAFT, next: "d-11" }];
  forget();
  await open();
  await page.says("A newer mail has these words", "This one does not leave.", "Open the newer mail");
  assert.ok(!page.button("Send") && !page.button("Edit"));
  await page.press("Open the newer mail");
  await until(() => nav.page === "d-11");
  // The page of a mail that another window sends again goes on to the newer one by itself.
  page.destroy();
  engine.id = "d-12";
  [engine.send, engine.change, engine.draft] = [stopped(), "new", DRAFT];
  await open();
  await page.says("You stopped this mail");
  [engine.change, engine.draft] = [null, { ...DRAFT, next: "d-13" }];
  await page.says("A newer mail has these words", "Open the newer mail");
});

test("a draft in the trash of the mailbox says so, and nothing sends or changes it", async () => {
  engine.id = "d-79";
  [engine.send, engine.change, engine.draft] = [stopped(), null, { ...DRAFT, trashed: true }];
  await open();
  await page.says("This draft is in the trash of your mailbox", "This one does not leave.", "Write a new mail");
  assert.ok(!page.button("Send") && !page.button("Edit"));
});

test("a closed reply with no newer mail leads to a new mail, not to a reply that cannot open", async () => {
  engine.id = "d-78";
  engine.draft = { ...DRAFT, thread: "t-1" };
  engine.send = stopped({ draft: "d-78", reason: "The conversation is in the bin." });
  await open();
  await page.says("The conversation is in the bin.", "Write a new mail");
  assert.ok(!page.button("Write a new reply"));
});

test("a draft with no send does not say that it leaves", async () => {
  [engine.send, engine.draft] = [null, { ...DRAFT, thread: "t-1", newer_mail: true }];
  await open();
  await page.says("This mail is a draft", "A new mail came into its conversation", "Hi Sam", "Write a new reply");
  assert.ok(!page.text().includes("leaves") && !page.button("Stop it") && !page.button("Send"));
});

test("a mail that failed says why, and does not say that you stopped it", async () => {
  engine.id = "d-9";
  [engine.send, engine.change] = [stopped({ reason: "Gmail refused the mail." }), "update"];
  await open();
  await page.says("This mail did not leave", "Gmail refused the mail.", "Edit");
  assert.ok(!page.text().includes("You stopped"));
});

test("a mail that the engine does not have says so", async () => {
  engine.draft = undefined;
  await open();
  await page.says("Iris cannot open this mail.");
  engine.draft = DRAFT;
  await page.press("Try again");
  await page.says("This mail leaves soon");
  // The mail program can change it into one that Iris cannot read, also while the page is open.
  engine.draft = undefined;
  await page.says("Iris cannot open this mail.", "It changed in your mail program");
  assert.ok(!page.text().includes("leaves soon") && !page.button("Stop it"));
});

test("after a stop, the list of the Outbox beside the page has no clock for the mail", async () => {
  engine.box = () => (engine.send.state === "waiting" ? [{ draft: "d-7", state: "approved", readable: true, to: DRAFT.to, subject: "In the list", flags: [], approved: new Date().toISOString(), leaves: engine.send.leaves_at, bcc_check: null }] : []);
  const list = await mount("/src/ui/places/ActivityOutbox.svelte");
  await open();
  try {
    await until(() => list.target.textContent.includes("In the list"));
    await page.press("Stop it");
    // The clock of the list reads only each 5 s.
    await until(() => list.target.textContent.includes("It does not wait any more"));
  } finally {
    list.destroy();
  }
});
