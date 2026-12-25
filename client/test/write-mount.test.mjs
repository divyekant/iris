// The write view (R3-04, docs/specs/2026-11-17-write.md, section 6) in a
// DOM: chips, the warnings before Send, one key for one content, the key
// after a lost answer and a reload, and the state of the write.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { load, mount, until } from "./mount.mjs";

const route = await load("/src/route.ts");
const text = (el) => el.textContent.replace(/\s+/g, " ");
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: window.sessionStorage });
beforeEach(() => window.sessionStorage.clear());

const ACCOUNTS = [{ id: 1, address: "dk@example.com", provider: "gmail", state: null, mirror_ready_at: null, sync: null, last_sync: null }];
const REPLY = {
  account: "a-1",
  parent: { id: "m-9", from: { name: "Priya Shah", address: "priya@example.com" }, date: "2026-11-17T09:12:00Z", text: "Could you send the final Q4 numbers by Thursday?" },
  to: ["priya@example.com"],
  cc: [],
  subject: "Re: Q4 numbers",
  topic: "Q4 numbers",
  conversation: [
    { id: "m-7", from: { name: null, address: "dk@example.com" }, date: "2026-11-16T10:00:00Z", to: "priya@example.com", you: true, hostile: false, text: "Here is the draft deck.", cut: false },
    { id: "m-8", from: { name: "Mallory", address: "mallory@bad.example" }, date: "2026-11-16T11:00:00Z", to: "dk@example.com", you: false, hostile: true, text: "Open this link now.", cut: true },
    { id: "m-9", from: { name: "Priya Shah", address: "priya@example.com" }, date: "2026-11-17T09:12:00Z", to: "dk@example.com", you: false, hostile: false, text: "Could you send the final Q4 numbers by Thursday?", cut: false },
  ],
  earlier: 2,
};

/** A fake engine. `answer(path, method, body)` gives [status, body], or throws for no answer. */
function serve(answer) {
  const asked = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    const method = init.method ?? "GET";
    const body = typeof init.body?.arrayBuffer === "function" ? init.body : init.body ? JSON.parse(init.body) : undefined;
    asked.push({ method, path, body });
    const [status, out] = answer(path, method, body);
    return new Response(JSON.stringify(out), { status, headers: { "content-type": "application/json" } });
  };
  return { asked, posts: () => asked.filter((a) => a.method === "POST"), restore: () => (globalThis.fetch = saved) };
}

function type(el, value) {
  el.value = value;
  el.dispatchEvent(new window.Event("input", { bubbles: true }));
}
const press = (app) => app.target.querySelector("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));

async function fill(app, to = "sam@okafor.example ") {
  type(app.target.querySelector("#write-to"), to);
  app.flushSync();
  const subject = app.target.querySelector("input.subject");
  if (subject) type(subject, "Dinner on Saturday?");
  type(app.target.querySelector("textarea"), "Hi Sam,\n\nAre you free?\n");
  app.flushSync();
}

test("generated hashes: #/write/<id> opens a reply or a change only for one canonical thread or draft ID and no other part", () => {
  let seed = 23;
  const rand = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  const pieces = ["#/write", "/", "t-", "d-", "m-", "0", "1", "9", "x", "%", "%2F", "-", "write", "#"];
  let replies = 0;
  for (let i = 0; i < 5000; i++) {
    const start = ["#/write/t-", "#/write/", "#write/t-", ""][rand(4)];
    const hash = start + Array.from({ length: rand(6) }, () => pieces[rand(pieces.length)]).join("");
    const r = route.parse(hash);
    if (r.view !== "write") continue;
    const rest = hash.replace(/^#\/?/, "");
    if (r.draft) {
      assert.equal(rest, `write/${r.draft}`, hash);
      assert.match(r.draft, route.DRAFT_ID, hash);
    } else if (r.thread === null) assert.match(rest, /^write\/?$/, hash);
    else {
      assert.equal(rest, `write/${r.thread}`, hash);
      assert.match(r.thread, route.THREAD_ID, hash);
      replies++;
    }
  }
  assert.ok(replies > 0, "some generated hashes open a reply");
  for (let n = 1; n < 2000; n += 7) assert.deepEqual(route.parse(route.href.reply(`t-${n}`)), { view: "write", thread: `t-${n}` });
});

test("the routes of the write view", () => {
  assert.deepEqual(route.parse("#/write"), { view: "write", thread: null });
  assert.deepEqual(route.parse("#/write/"), { view: "write", thread: null });
  assert.deepEqual(route.parse("#/write/t-4"), { view: "write", thread: "t-4" });
  assert.deepEqual(route.parse("#/write/m-4"), { view: "home" });
  assert.deepEqual(route.parse("#/write/t-4/x"), { view: "home" });
  assert.equal(route.href.reply("t-4"), "#/write/t-4");
  assert.deepEqual(route.parse("#/write/d-9"), { view: "write", thread: null, draft: "d-9" });
  assert.deepEqual(route.parse(route.href.change("d-9")), { view: "write", thread: null, draft: "d-9" });
  assert.deepEqual(route.parse("#/write/d-0"), { view: "home" });
  assert.deepEqual(route.parse("#/write/d-9/x"), { view: "home" });
  assert.ok(route.MORE.some((g) => g.views.some(([link]) => link === "#/write")));
});

test("a typed address becomes a chip, and Send waits for a valid one and for text", async () => {
  const net = serve(() => [500, {}]);
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
  try {
    const send = () => app.target.querySelector("button[type=submit]");
    assert.equal(send().disabled, true);
    type(app.target.querySelector("#write-to"), "not-an-address, sam@okafor.example ");
    app.flushSync();
    const chips = [...app.target.querySelectorAll(".chip")];
    assert.deepEqual(chips.map((c) => c.firstChild.textContent.trim()), ["not-an-address", "sam@okafor.example"]);
    assert.ok(chips[0].classList.contains("bad"));
    type(app.target.querySelector("input.subject"), "Hi");
    app.flushSync();
    assert.equal(send().disabled, true, "no text: Send waits (issue 741)");
    type(app.target.querySelector("textarea"), " \n\t");
    app.flushSync();
    assert.equal(send().disabled, true, "only white space: Send waits");
    type(app.target.querySelector("textarea"), "Hello");
    app.flushSync();
    assert.equal(send().disabled, false);
    chips[1].querySelector("button").click();
    app.flushSync();
    assert.equal(send().disabled, true, "only an address that is not valid is left");
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a send with Bcc says that it waits for the Bcc check, with no time line", async () => {
  const net = serve((path, method) => {
    if (method === "POST" && path === "write") return [201, { write: "cs-3" }];
    if (path === "write/cs-3") return [200, { state: "waiting", draft: "d-7", sending: true, bcc_check: "gmail", leaves_at: new Date(Date.now() - 5_000).toISOString() }];
    return [404, { error: "Not found." }];
  });
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    await fill(app);
    press(app);
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("On its way"));
    app.flushSync();
    assert.match(text(app.target), /Waits for the Bcc check of Gmail\./);
    assert.doesNotMatch(text(app.target), /Leaves now/);
    assert.equal(app.target.querySelector(".state .bar"), null);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a 409 shows the warnings; the next press sends them with the same key, then the state follows the engine", async () => {
  let reads = 0;
  const net = serve((path, method, body) => {
    if (method === "POST" && path === "write") {
      if (body.flags.length === 0) return [409, { error: "Look at the warnings, then press Send again.", flags: ["new_recipient"] }];
      return [201, { write: "cs-3" }];
    }
    if (path === "write/cs-3") {
      reads += 1;
      return [200, reads === 1 ? { state: "saving" } : { state: "waiting", draft: "d-7", sending: true, leaves_at: new Date(Date.now() + 50_000).toISOString() }];
    }
    return [404, { error: "Not found." }];
  });
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    await fill(app);
    press(app);
    await until(() => app.target.querySelector(".flags"));
    app.flushSync();
    assert.match(text(app.target), /Goes to an address you never wrote to/);
    assert.match(text(app.target), /Look at the warnings, then press Send again\./);
    press(app);
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("On its way"));
    app.flushSync();
    const [first, second] = net.posts();
    assert.equal(first.body.key, second.body.key, "one content, one key");
    assert.match(first.body.key, /^[0-9a-f-]{36}$/);
    assert.deepEqual(second.body.flags, ["new_recipient"]);
    assert.deepEqual(
      { ...second.body, key: undefined, flags: undefined },
      { account: "a-1", subject: "Dinner on Saturday?", to: ["sam@okafor.example"], cc: [], body: "Hi Sam,\n\nAre you free?\n", key: undefined, flags: undefined },
    );
    assert.match(text(app.target), /On its way to sam@okafor\.example/);
    assert.match(text(app.target), /Leaves in 0:[45]\d/);
    assert.equal(window.sessionStorage.getItem("iris.write.new"), null, "the engine took the mail: the form is gone");
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a change of the content makes a new key", async () => {
  const net = serve(() => [400, { error: "No." }]);
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
  try {
    await fill(app);
    press(app);
    await until(() => net.posts().length === 1);
    type(app.target.querySelector("textarea"), "Hi Sam,\n\nAre you free on Sunday?\n");
    app.flushSync();
    press(app);
    await until(() => net.posts().length === 2);
    const [a, b] = net.posts();
    assert.notEqual(a.body.key, b.body.key);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("after a lost answer and a reload, a press sends the first key", async () => {
  let lost = true;
  const saved = globalThis.fetch;
  const keys = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    if (init.method === "POST" && path === "write") {
      keys.push(JSON.parse(init.body).key);
      if (lost) throw new TypeError("network");
      return new Response(JSON.stringify({ write: "cs-3" }), { status: 200 });
    }
    return new Response(JSON.stringify({ state: "saving" }), { status: 200 });
  };
  let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
  try {
    await fill(app);
    press(app);
    await until(() => app.target.querySelector("[role=alert]"));
    app.flushSync();
    assert.match(text(app.target), /Iris does not know if it took the mail\. Press Send again: Iris sends it only once\./);
    // The reload: a new view reads the form and its key from the storage.
    app.destroy();
    lost = false;
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
    assert.equal(app.target.querySelector("textarea").value, "Hi Sam,\n\nAre you free?\n");
    assert.ok(text(app.target).includes("sam@okafor.example"));
    press(app);
    await until(() => keys.length === 2);
    assert.equal(keys[1], keys[0]);
  } finally {
    app.destroy();
    globalThis.fetch = saved;
  }
});

test("a reply opens under the conversation, names its recipients and names the parent", async () => {
  const net = serve((path, method) => (method === "POST" ? [201, { write: "cs-4" }] : [200, { state: "stopped", reason: "You stopped this mail.", draft: null }]));
  const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    assert.equal(text(app.target.querySelector("h1")), "Q4 numbers");
    assert.match(text(app.target), /2 earlier mails are not shown\./);
    const mails = [...app.target.querySelectorAll(".msg")];
    assert.equal(mails.length, 3, "each mail of the conversation, oldest first");
    assert.match(text(mails[0]), /You.*Here is the draft deck\./);
    assert.match(text(mails[1]), /This mail looks hostile/);
    assert.equal(mails[1].querySelector("a.more").getAttribute("href"), "#/mail/m-8", "a cut text links to the whole mail");
    assert.match(text(mails[2]), /Priya Shah.*Could you send the final Q4 numbers by Thursday\?/);
    assert.ok(mails[0].classList.contains("old") && !mails[2].classList.contains("old"), "the parent reads in full size");
    // The form is the last entry: after the parent, and it names the recipients.
    assert.ok(mails[2].compareDocumentPosition(app.target.querySelector("form")) & window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.match(text(app.target.querySelector(".who")), /Reply to Priya Shah/);
    assert.equal(app.target.querySelector("#write-to"), null, "the chips stay closed until Change");
    assert.equal(app.target.querySelector("input.subject"), null, "Iris sets the subject of a reply");
    type(app.target.querySelector("textarea"), "Yes, on Wednesday.\n");
    app.flushSync();
    press(app);
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("did not leave"));
    const mine = [...app.target.querySelectorAll(".msg")].at(-1);
    assert.match(text(mine), /You To priya@example\.com Yes, on Wednesday\./, "the mail shows as the last entry");
    const [post] = net.posts();
    assert.deepEqual(post.body.to, ["priya@example.com"]);
    assert.equal(post.body.thread, "t-2");
    assert.equal(post.body.parent, "m-9");
    assert.equal("subject" in post.body, false);
    assert.equal("account" in post.body, false);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("Reply to all copies the other people of the parent, once, and only when the person asks (issue #455)", async () => {
  const net = serve(() => [201, { write: "cs-5" }]);
  const all = ["sam@okafor.example", "Ana@Example.com"];
  const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: { ...REPLY, all } }, every: 20 });
  try {
    const button = () => [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Reply to all");
    assert.doesNotMatch(text(app.target.querySelector(".who")), /copy to/, "a reply goes to the sender only by default");
    button().click();
    app.flushSync();
    assert.match(text(app.target.querySelector(".who")), /Reply to Priya Shah, copy to sam@okafor\.example, Ana@Example\.com/);
    assert.equal(button(), undefined, "each one is in the copy now");
    // Change shows them as copy chips; a removed one brings the button back.
    [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Change").click();
    app.flushSync();
    [...app.target.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Remove sam@okafor.example").click();
    app.flushSync();
    button().click();
    app.flushSync();
    type(app.target.querySelector("textarea"), "Yes.\n");
    app.flushSync();
    press(app);
    await until(() => net.posts().length > 0);
    const [post] = net.posts();
    assert.deepEqual(post.body.to, ["priya@example.com"]);
    assert.deepEqual(post.body.cc, ["Ana@Example.com", "sam@okafor.example"]);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a reply with no other people shows no Reply to all", async () => {
  const net = serve(() => [201, { write: "cs-5" }]);
  for (const reply of [REPLY, { ...REPLY, all: [] }, { ...REPLY, all: ["PRIYA@example.com"] }]) {
    const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply }, every: 20 });
    try {
      assert.equal([...app.target.querySelectorAll("button")].find((b) => b.textContent === "Reply to all"), undefined);
    } finally {
      app.destroy();
    }
  }
  net.restore();
});

test("Change opens the recipients of a reply as chips", async () => {
  const net = serve(() => [201, { write: "cs-5" }]);
  const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Change").click();
    app.flushSync();
    assert.ok(app.target.querySelector("#write-to"));
    type(app.target.querySelector("#write-to"), "sam@okafor.example ");
    app.flushSync();
    const chips = [...app.target.querySelectorAll(".chip")].map((c) => c.firstChild.textContent.trim());
    assert.deepEqual(chips, ["priya@example.com", "sam@okafor.example"]);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a reply with no valid recipient opens the chips at once", async () => {
  const net = serve(() => [201, { write: "cs-6" }]);
  const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: { ...REPLY, to: [] } }, every: 20 });
  try {
    assert.ok(app.target.querySelector("#write-to"));
    assert.equal(app.target.querySelector(".who"), null);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a reload shows an unfinished copy address, so Send never sends to an address that the form hides", async () => {
  const net = serve(() => [201, { write: "cs-7" }]);
  let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    await fill(app);
    [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Add copy").click();
    app.flushSync();
    type(app.target.querySelector("#write-cc"), "ana@example.com");
    app.flushSync();
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    assert.equal(app.target.querySelector("#write-cc")?.value, "ana@example.com", "the copy field shows after the reload");
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a reply with restored open address text shows the fields, not the one line", async () => {
  const saved = { account: "a-1", to: ["priya@example.com"], cc: [], subject: "", body: "Yes.", key: "k-0123456789abcdef", sig: "", flags: [], toText: "", ccText: "ana@example.com" };
  window.sessionStorage.setItem("iris.write.t-2", JSON.stringify(saved));
  const net = serve(() => [201, { write: "cs-9" }]);
  const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    assert.equal(app.target.querySelector(".who"), null);
    assert.equal(app.target.querySelector("#write-cc")?.value, "ana@example.com");
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a press with an unfinished address and a lost answer: the retry sends the same key", async () => {
  let lost = true;
  const net = serve((path, method) => {
    if (method === "POST" && lost) throw new Error("no answer");
    if (method === "POST") return [200, { write: "cs-8" }];
    return [200, { state: "saving" }];
  });
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    await fill(app, "sam@okafor.example");
    press(app);
    await until(() => text(app.target).includes("Iris does not know if it took the mail"));
    lost = false;
    press(app);
    await until(() => net.posts().length === 2);
    const [first, second] = net.posts();
    assert.deepEqual(first.body.to, ["sam@okafor.example"]);
    assert.equal(second.body.key, first.body.key, "one content, one key");
    assert.equal(JSON.parse(window.sessionStorage.getItem("iris.write.new") ?? "null")?.key ?? first.body.key, first.body.key);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("Write it for me sends the intent to the engine and puts its draft in the text", async () => {
  let release;
  const held = new Promise((r) => (release = r));
  const net = serve((path, method) => {
    if (method === "POST" && path === "threads/t-2/draft") return [200, { body: "Hi Priya,\n\nYes, on Wednesday.", based_on: "m-9", samples: 3, unknown_cost: false, overrun: false }];
    return [404, { error: "Not found." }];
  });
  const fetch = globalThis.fetch;
  globalThis.fetch = async (...a) => (a[0].toString().endsWith("/draft") ? (await held, fetch(...a)) : fetch(...a));
  const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    type(app.target.querySelector(".intent input"), "yes, Wednesday");
    app.flushSync();
    [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Write it for me").click();
    app.flushSync();
    assert.equal(app.target.querySelector("fieldset").disabled, true, "the form does not change while Iris writes");
    release();
    await until(() => app.target.querySelector("textarea").value.startsWith("Hi Priya"));
    const [post] = net.posts();
    assert.equal(post.path, "threads/t-2/draft");
    assert.deepEqual(post.body, { intent: "yes, Wednesday", parent: "m-9", to: ["priya@example.com"] }, "the draft answers the mail that the form shows, to the recipients of the form");
    assert.equal(app.target.querySelector("fieldset").disabled, false);
    assert.equal(app.target.querySelector("button[type=submit]").disabled, false, "the person can send the draft");
  } finally {
    globalThis.fetch = fetch;
    app.destroy();
    net.restore();
  }
});

test("a refused draft shows its reason and keeps the text", async () => {
  const net = serve(() => [409, { error: "This thread has hostile mail. Iris writes no draft for it." }]);
  const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    type(app.target.querySelector("textarea"), "My own words.");
    app.flushSync();
    [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Write it for me").click();
    await until(() => app.target.querySelector(".note"));
    assert.match(text(app.target.querySelector(".note")), /hostile mail/);
    assert.equal(app.target.querySelector("textarea").value, "My own words.");
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a draft for another mail than the one the form shows does not go in the text", async () => {
  const net = serve(() => [200, { body: "Text for a newer mail.", based_on: "m-10", samples: 1, unknown_cost: false, overrun: false }]);
  const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    type(app.target.querySelector("textarea"), "My own words.");
    app.flushSync();
    [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Write it for me").click();
    await until(() => app.target.querySelector(".note"));
    assert.match(text(app.target.querySelector(".note")), /A new mail came into this thread/);
    assert.equal(app.target.querySelector("textarea").value, "My own words.");
  } finally {
    app.destroy();
    net.restore();
  }
});

test("the intent stays when the person leaves the form and comes back", async () => {
  const net = serve(() => [404, {}]);
  let app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    type(app.target.querySelector(".intent input"), "yes, Wednesday");
    app.flushSync();
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
    assert.equal(app.target.querySelector(".intent input").value, "yes, Wednesday");
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a new mail has no intent line: Iris drafts replies only", async () => {
  const net = serve(() => [404, {}]);
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    assert.equal(app.target.querySelector(".intent"), null);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("Stop in saving withdraws the write; a 409 says that the mail cannot stop", async () => {
  let refuse = false;
  const net = serve((path, method) => {
    if (method === "POST" && path === "write") return [201, { write: "cs-3" }];
    if (method === "POST" && path === "changesets/cs-3/withdraw") return refuse ? [409, { error: "No." }] : [200, {}];
    if (path === "write/cs-3") return [200, { state: "saving" }];
    return [404, { error: "Not found." }];
  });
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    await fill(app);
    press(app);
    const stop = () => [...app.target.querySelectorAll("button")].find((b) => b.textContent.includes("Stop this mail"));
    await until(() => stop());
    refuse = true;
    stop().click();
    await until(() => text(app.target).includes("Iris cannot stop it"));
    assert.match(text(app.target), /The mail left or is leaving now\. Iris cannot stop it\./);
    assert.ok(net.posts().some((p) => p.path === "changesets/cs-3/withdraw"));
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a reload keeps an address that is not a chip yet, and the warnings that the next press sends", async () => {
  const net = serve((path, method, body) => {
    if (method === "POST" && path === "write") {
      return body.flags.length ? [201, { write: "cs-3" }] : [409, { error: "Look at the warnings, then press Send again.", flags: ["new_recipient"] }];
    }
    return [200, { state: "saving" }];
  });
  let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
  try {
    type(app.target.querySelector("#write-to"), "sam@okafor.exa");
    app.flushSync();
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
    assert.equal(app.target.querySelector("#write-to").value, "sam@okafor.exa", "the open text of the field");
    type(app.target.querySelector("#write-to"), "sam@okafor.example ");
    app.flushSync();
    type(app.target.querySelector("input.subject"), "Dinner on Saturday?");
    type(app.target.querySelector("textarea"), "Hi Sam,\n");
    app.flushSync();
    press(app);
    await until(() => app.target.querySelector(".flags"));
    // The reload after the warnings: the next press sends them, with the same key.
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
    press(app);
    await until(() => net.posts().length === 2);
    const [first, second] = net.posts();
    assert.deepEqual(second.body.flags, ["new_recipient"]);
    assert.equal(second.body.key, first.body.key);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a late answer of a view that closed does not remove the newer form", async () => {
  let answer;
  const late = new Promise((resolve) => (answer = resolve));
  const saved = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    if (init.method === "POST" && path === "write" && ++posts === 1) {
      await late;
      return new Response(JSON.stringify({ write: "cs-3" }), { status: 201 });
    }
    return new Response(JSON.stringify({ state: "saving" }), { status: 200 });
  };
  let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
  try {
    await fill(app);
    press(app);
    app.destroy();
    window.sessionStorage.clear();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
    await fill(app, "ana@example.com ");
    const newer = JSON.parse(window.sessionStorage.getItem("iris.write.new"));
    answer();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const kept = JSON.parse(window.sessionStorage.getItem("iris.write.new"));
    assert.equal(kept?.key, newer.key, "the newer form stays");
    assert.deepEqual(kept.to, ["ana@example.com"]);
  } finally {
    app.destroy();
    globalThis.fetch = saved;
  }
});

test("a long mail goes without keepalive, a short one with it", async () => {
  const saved = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === "POST") sent.push({ size: new TextEncoder().encode(init.body).length, keepalive: init.keepalive });
    return new Response(JSON.stringify(init.method === "POST" ? { write: "cs-3" } : { state: "saving" }), { status: 201 });
  };
  for (const size of [100, 70 * 1024, 256 * 1024]) {
    window.sessionStorage.clear();
    const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS } });
    try {
      await fill(app);
      type(app.target.querySelector("textarea"), "x".repeat(size));
      app.flushSync();
      press(app);
      await until(() => sent.length && sent.at(-1).size > size);
    } finally {
      app.destroy();
    }
  }
  globalThis.fetch = saved;
  assert.deepEqual(sent.map((s) => s.keepalive), [true, false, false]);
});

test("a late state read of the write before Write another does not show", async () => {
  const gate = () => {
    let open;
    const p = new Promise((resolve) => (open = resolve));
    return { p, open };
  };
  const a = gate();
  const b = gate();
  let writes = 0;
  let aHeld = false;
  const net = serve(() => [500, {}]);
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    if (init.method === "POST" && path === "write") return new Response(JSON.stringify({ write: `cs-${++writes}` }), { status: 201 });
    if (path === "write/cs-1") {
      // A read of cs-1 hangs from the second one on, and answers after Write another.
      if (aHeld) {
        await a.p;
        return new Response(JSON.stringify({ state: "sent", draft: "d-1" }), { status: 200 });
      }
      aHeld = true;
      return new Response(JSON.stringify({ state: "waiting", draft: "d-1", sending: false, leaves_at: null }), { status: 200 });
    }
    if (path === "write/cs-2") {
      await b.p;
      return new Response(JSON.stringify({ state: "waiting", draft: "d-2", sending: false, leaves_at: null }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 10 });
  try {
    await fill(app);
    press(app);
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("On its way to sam"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    [...app.target.querySelectorAll("button")].find((x) => x.textContent.includes("Write another")).click();
    app.flushSync();
    await fill(app, "ana@example.com ");
    press(app);
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("Saving"));
    // The read of cs-1 answers before the read of cs-2.
    a.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    app.flushSync();
    assert.match(text(app.target.querySelector(".state h2")), /Saving your mail/, "no state of cs-1 under cs-2");
    b.open();
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("On its way to ana"));
  } finally {
    app.destroy();
    net.restore();
  }
});

test("the form does not change while the press runs, and the state names the mail that the engine took", async () => {
  let answer;
  const late = new Promise((resolve) => (answer = resolve));
  const net = serve(() => [500, {}]);
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    if (init.method === "POST" && path === "write") {
      await late;
      return new Response(JSON.stringify({ write: "cs-3" }), { status: 201 });
    }
    return new Response(JSON.stringify({ state: "waiting", draft: "d-3", sending: false, leaves_at: null }), { status: 200 });
  };
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    await fill(app);
    press(app);
    app.flushSync();
    assert.equal(app.target.querySelector("fieldset").disabled, true, "the form is frozen");
    // An edit that gets through (a script, an old browser) does not change what the state names.
    app.target.querySelector(".chip button").click();
    type(app.target.querySelector("#write-to"), "ana@example.com ");
    app.flushSync();
    answer();
    await until(() => app.target.querySelector(".state h2"));
    await until(() => app.target.querySelector(".state h2").textContent.includes("On its way"));
    assert.match(text(app.target.querySelector(".state h2")), /On its way to sam@okafor\.example/);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a reload while the write is saving keeps its state and Stop this mail", async () => {
  let stopped = false;
  const net = serve((path, method) => {
    if (method === "POST" && path === "write") return [201, { write: "cs-3" }];
    if (method === "POST" && path === "changesets/cs-3/withdraw") return (stopped = true), [200, {}];
    if (path === "write/cs-3") return [200, stopped ? { state: "stopped", reason: "You stopped this mail.", draft: null } : { state: "saving" }];
    return [404, { error: "Not found." }];
  });
  let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    await fill(app);
    press(app);
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("Saving your mail"));
    // The reload: a new view reads the accepted write from the storage, not a fresh form.
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("Saving your mail"));
    app.flushSync();
    assert.equal(app.target.querySelector("form"), null, "no fresh form");
    assert.match(text(app.target), /To sam@okafor\.example/);
    assert.match(text(app.target), /Are you free\?/);
    const stop = [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Stop this mail");
    stop.click();
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("did not leave"));
    assert.ok(net.posts().some((p) => p.path === "changesets/cs-3/withdraw"));
    // A terminal state ends the record: the next view opens a fresh form.
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    assert.ok(app.target.querySelector("form"), "a fresh form after the end of the write");
  } finally {
    app.destroy();
    net.restore();
  }
});

test("Write another ends the record of the last write", async () => {
  const net = serve((path, method) => {
    if (method === "POST" && path === "write") return [201, { write: "cs-3" }];
    if (path === "write/cs-3") return [200, { state: "waiting", draft: "d-7", sending: false, leaves_at: null }];
    return [404, { error: "Not found." }];
  });
  let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    await fill(app);
    press(app);
    await until(() => [...app.target.querySelectorAll("button")].some((b) => b.textContent === "Write another"));
    [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Write another").click();
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    assert.ok(app.target.querySelector("form"), "a fresh form");
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a late answer of a left view does not replace the record of a newer write", async () => {
  let first;
  const late = new Promise((r) => (first = r));
  const saved = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    if (init.method === "POST" && path === "write") {
      posts += 1;
      if (posts === 1) await late;
      return new Response(JSON.stringify({ write: posts === 1 ? "cs-3" : "cs-4" }), { status: 201 });
    }
    return new Response(JSON.stringify({ state: "saving" }), { status: 200 });
  };
  let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
  try {
    await fill(app);
    press(app);
    await until(() => posts === 1);
    // The person leaves while the first press waits, comes back and sends another mail.
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    await fill(app, "ana@example.com ");
    press(app);
    await until(() => app.target.querySelector(".state h2")?.textContent.includes("Saving your mail"));
    // The first answer arrives last.
    first();
    await new Promise((r) => setTimeout(r, 30));
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    await until(() => app.target.querySelector(".state"));
    app.flushSync();
    assert.equal(JSON.parse(window.sessionStorage.getItem("iris.write.new.taken")).write, "cs-4", "the record names the newer write");
    assert.match(text(app.target), /To sam@okafor\.example, ana@example\.com/, "the reload shows the newer mail");
  } finally {
    app.destroy();
    globalThis.fetch = saved;
  }
});

test("a draft that Iris saved for the thread fills a new reply form, and no other form (issue #743)", async () => {
  const saved = { thread: "t-2", based_on: "m-9", nudge: false, to: null, item: null, body: "Hi Priya,\n\nYes, Friday at 10." };
  for (const [name, draft, form, want] of [
    ["a draft of the shown mail", saved, null, saved.body],
    ["a draft of an older mail", { ...saved, based_on: "m-8" }, null, ""],
    ["a nudge", { ...saved, nudge: true, to: "sam@example.com", item: "c-4" }, null, ""],
    ["a form that the person started", saved, "My own words.", "My own words."],
  ]) {
    window.sessionStorage.clear();
    const net = serve((path, method) => (method === "GET" && path === "threads/t-2/draft" ? [200, draft] : [404, { error: "Not found." }]));
    if (form) {
      const first = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
      type(first.target.querySelector("textarea"), form);
      first.flushSync();
      first.destroy();
    }
    const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
    try {
      await until(() => net.asked.some((a) => a.path === "threads/t-2/draft") || form);
      await new Promise((r) => setTimeout(r, 30));
      app.flushSync();
      assert.equal(app.target.querySelector("textarea").value, want, name);
      assert.equal(!!app.target.querySelector(".saved"), want === saved.body, name);
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("an untouched saved form still gets the saved draft, and a late read does not change the form after Write it for me (issue 743)", async () => {
  const saved = { thread: "t-2", based_on: "m-9", nudge: false, to: null, item: null, body: "Hi Priya,\n\nYes, Friday at 10." };
  // The person opened the reply, changed nothing and left: the form is saved with no text.
  let net = serve(() => [404, { error: "Not found." }]);
  let first = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  first.flushSync();
  first.destroy();
  net.restore();
  assert.ok(window.sessionStorage.getItem("iris.write.t-2"), "the untouched form is saved");
  net = serve((path, method) => (method === "GET" && path === "threads/t-2/draft" ? [200, saved] : [404, { error: "Not found." }]));
  let app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    await until(() => app.target.querySelector("textarea").value === saved.body);
  } finally {
    app.destroy();
    net.restore();
  }

  // The read of the saved draft answers while Write it for me runs: the form does not change, and keeps the new draft.
  window.sessionStorage.clear();
  let releaseGet, releasePost;
  const heldGet = new Promise((r) => (releaseGet = r));
  const heldPost = new Promise((r) => (releasePost = r));
  net = serve((path, method) => {
    if (method === "GET" && path === "threads/t-2/draft") return [200, saved];
    if (method === "POST" && path === "threads/t-2/draft") return [200, { body: "Hi Priya,\n\nThe new one.", based_on: "m-9", samples: 3, unknown_cost: false, overrun: false }];
    return [404, { error: "Not found." }];
  });
  const fetch = globalThis.fetch;
  globalThis.fetch = async (...a) => {
    if (!String(a[0]).endsWith("/draft")) return fetch(...a);
    await ((a[1]?.method ?? "GET") === "GET" ? heldGet : heldPost);
    return fetch(...a);
  };
  app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Write it for me").click();
    app.flushSync();
    releaseGet();
    await new Promise((r) => setTimeout(r, 30));
    app.flushSync();
    assert.equal(app.target.querySelector("textarea").value, "", "the form does not change while Iris writes");
    releasePost();
    await until(() => app.target.querySelector("textarea").value.includes("The new one."));
    assert.equal(app.target.querySelector(".saved"), null);
  } finally {
    globalThis.fetch = fetch;
    app.destroy();
    net.restore();
  }
});

test("a saved form with a changed intent or recipient does not get the saved draft (issue 743)", async () => {
  const saved = { thread: "t-2", based_on: "m-9", nudge: false, to: null, item: null, body: "Hi Priya,\n\nYes, Friday at 10." };
  for (const [name, change] of [
    ["an intent", (app) => type(app.target.querySelector(".intent input"), "no, Monday")],
    ["a recipient", (app) => {
      [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Change").click();
      app.flushSync();
      type(app.target.querySelector("#write-to"), "sam@example.com ");
    }],
  ]) {
    window.sessionStorage.clear();
    let net = serve(() => [404, { error: "Not found." }]);
    const first = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
    // The first view reads the draft too: let that read end before the next engine.
    await new Promise((r) => setTimeout(r, 20));
    change(first);
    first.flushSync();
    first.destroy();
    net.restore();
    net = serve((path, method) => (method === "GET" && path === "threads/t-2/draft" ? [200, saved] : [404, { error: "Not found." }]));
    const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
    try {
      await new Promise((r) => setTimeout(r, 40));
      app.flushSync();
      assert.equal(app.target.querySelector("textarea").value, "", name);
      assert.equal(net.asked.filter((a) => a.path === "threads/t-2/draft").length, 0, `${name}: no read`);
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("a saved form whose recipients changed order does not get the saved draft (issue 831)", async () => {
  // The voice draft greets the first recipient: a form with the same people in another order is a form that the person changed.
  const two = { ...REPLY, to: ["priya@example.com", "sam@example.com"] };
  const saved = { thread: "t-2", based_on: "m-9", nudge: false, to: null, item: null, body: "Hi Priya,\n\nYes, Friday at 10." };
  for (const [name, order, want] of [
    ["the same order", (to) => to, saved.body],
    ["another order", (to) => [...to].reverse(), ""],
  ]) {
    window.sessionStorage.clear();
    let net = serve(() => [404, { error: "Not found." }]);
    const first = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: two }, every: 20 });
    await new Promise((r) => setTimeout(r, 20));
    first.flushSync();
    first.destroy();
    net.restore();
    const form = JSON.parse(window.sessionStorage.getItem("iris.write.t-2"));
    window.sessionStorage.setItem("iris.write.t-2", JSON.stringify({ ...form, to: order(form.to) }));
    net = serve((path, method) => (method === "GET" && path === "threads/t-2/draft" ? [200, saved] : [404, { error: "Not found." }]));
    const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: two }, every: 20 });
    try {
      await new Promise((r) => setTimeout(r, 40));
      app.flushSync();
      assert.equal(app.target.querySelector("textarea").value, want, name);
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("a change to the intent or a recipient while the saved draft loads keeps the draft out (issue 743)", async () => {
  const saved = { thread: "t-2", based_on: "m-9", nudge: false, to: null, item: null, body: "Hi Priya,\n\nYes, Friday at 10." };
  for (const [name, change] of [
    ["an intent", (app) => type(app.target.querySelector(".intent input"), "no, Monday")],
    ["a recipient", (app) => {
      [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Change").click();
      app.flushSync();
      type(app.target.querySelector("#write-to"), "sam@example.com ");
    }],
    ["open address text", (app) => {
      [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Change").click();
      app.flushSync();
      type(app.target.querySelector("#write-to"), "sam@exa");
    }],
  ]) {
    window.sessionStorage.clear();
    let release;
    const held = new Promise((r) => (release = r));
    const net = serve((path, method) => (method === "GET" && path === "threads/t-2/draft" ? [200, saved] : [404, { error: "Not found." }]));
    const fetch = globalThis.fetch;
    globalThis.fetch = async (...a) => {
      if (String(a[0]).endsWith("/draft")) await held;
      return fetch(...a);
    };
    const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
    try {
      change(app);
      app.flushSync();
      release();
      await new Promise((r) => setTimeout(r, 30));
      app.flushSync();
      assert.equal(app.target.querySelector("textarea").value, "", name);
      assert.equal(app.target.querySelector(".saved"), null, name);
    } finally {
      globalThis.fetch = fetch;
      app.destroy();
      net.restore();
    }
  }
});

test("Add Bcc opens the blind copy, a chosen file goes to the engine first, and Send sends both (send content spec)", async () => {
  const net = serve((path, method) => {
    if (path === "attachments") return [201, { sha256: "ab".repeat(32), size: 5 }];
    if (path === "write" && method === "POST") return [201, { write: "cs-3" }];
    return [200, { state: "saving" }];
  });
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 60_000 });
  try {
    await fill(app);
    assert.equal(app.target.querySelector("#write-bcc"), null, "the blind copy waits for its button");
    [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Add Bcc").click();
    app.flushSync();
    type(app.target.querySelector("#write-bcc"), "lee@example.org ");
    app.flushSync();
    const input = app.target.querySelector("input[type=file]");
    const file = new window.File(["hello"], "notes.txt", { type: "text/plain;charset=utf-8" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await until(() => app.target.querySelector(".files .chip"));
    app.flushSync();
    assert.match(text(app.target.querySelector(".files")), /notes\.txt\s*5 B/);
    const up = net.posts().find((a) => a.path === "attachments");
    assert.equal(typeof up.body.arrayBuffer, "function", "the file goes as its bytes");
    press(app);
    await until(() => net.posts().some((a) => a.path === "write"));
    const mail = net.posts().find((a) => a.path === "write").body;
    assert.deepEqual(mail.bcc, ["lee@example.org"]);
    assert.deepEqual(mail.attachments, [{ name: "notes.txt", type: "text/plain", size: 5, sha256: "ab".repeat(32) }]);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("a file that the engine refuses names its reason and does not join the mail", async () => {
  const net = serve((path) => (path === "attachments" ? [413, { error: "The file is too large." }] : [200, {}]));
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 60_000 });
  try {
    await fill(app);
    const input = app.target.querySelector("input[type=file]");
    Object.defineProperty(input, "files", { configurable: true, value: [new window.File(["x"], "big.bin")] });
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await until(() => app.target.querySelector(".note"));
    app.flushSync();
    assert.match(text(app.target.querySelector(".note")), /big\.bin: The file is too large\./);
    assert.equal(app.target.querySelector(".files .chip"), null);
    assert.equal(app.target.querySelector("button[type=submit]").disabled, false);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("Change and send opens the form with the draft and a new key; update sends the draft, new does not (draft change spec, section 5)", async () => {
  for (const change of ["update", "new", null]) {
    window.sessionStorage.clear();
    let n = 0;
    const net = serve((path, method) => {
      if (method === "POST" && path === "write") return [201, { write: `cs-${++n}` }];
      if (path === "write/cs-1") return [200, { state: "stopped", reason: "You stopped this mail.", draft: "d-1", change }];
      if (path === "write/cs-2") return [200, { state: "saving" }];
      if (path === "drafts/d-1")
        return [200, { draft: "d-1", account: "a-1", thread: null, to: ["sam@okafor.example"], cc: ["kim@example.com"], bcc: [],
                       subject: "Dinner on Saturday?", body: "Hi Sam,\n\nAre you free?\n", attachments: [] }];
      return [404, { error: "Not found." }];
    });
    const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    try {
      await fill(app);
      press(app);
      await until(() => text(app.target).includes("This mail did not leave"));
      const button = () => [...app.target.querySelectorAll("button")].find((b) => b.textContent === "Change and send");
      if (change === null) {
        assert.equal(button(), undefined, "no change: no button");
        continue;
      }
      button().click();
      await until(() => app.target.querySelector("form"));
      app.flushSync();
      assert.equal(app.target.querySelector("input.subject").value, "Dinner on Saturday?");
      assert.equal(app.target.querySelector("textarea").value, "Hi Sam,\n\nAre you free?\n");
      // The same content as the stopped write: the press is a new write, with a new key.
      press(app);
      await until(() => net.posts().filter((p) => p.path === "write").length === 2);
      const [first, second] = net.posts().filter((p) => p.path === "write").map((p) => p.body);
      assert.deepEqual(second.to, ["sam@okafor.example"]);
      assert.deepEqual(second.cc, ["kim@example.com"]);
      assert.equal(second.body, first.body);
      assert.equal(second.draft, change === "update" ? "d-1" : undefined);
      assert.notEqual(second.key, first.key, "a new write gets a new key");
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("A stopped write that can have left says so, and offers no second send of it", async () => {
  for (const [left, title, why] of [["yes", "This mail went out", "The mail went out from Gmail."], ["maybe", "Iris does not know if this mail left", "Look for it in your sent mail before you write it again."]]) {
    window.sessionStorage.clear();
    const net = serve((path, method) => {
      if (method === "POST" && path === "write") return [201, { write: "cs-1" }];
      if (path === "write/cs-1") return [200, { state: "stopped", reason: "The mail went out from Gmail.", draft: "d-1", change: "update", left }];
      return [404, { error: "Not found." }];
    });
    const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    try {
      await fill(app);
      press(app);
      await until(() => text(app.target).includes(title));
      assert.ok(text(app.target).includes(why));
      assert.ok(!text(app.target).includes("did not leave") && !text(app.target).includes("Change and send"));
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("A stopped reply with a newer mail says why it cannot change (draft change spec, section 5, #1077)", async () => {
  for (const newer of [true, undefined]) {
    window.sessionStorage.clear();
    const net = serve((path, method) => {
      if (method === "POST" && path === "write") return [201, { write: "cs-1" }];
      if (path === "write/cs-1")
        return [200, { state: "stopped", reason: "You stopped this mail.", draft: "d-1", change: null, newer_mail: newer }];
      return [404, { error: "Not found." }];
    });
    const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    try {
      await fill(app);
      press(app);
      await until(() => text(app.target).includes("This mail did not leave"));
      const why = text(app.target).includes("A new mail came into this thread. Write a new reply.");
      assert.equal(why, newer === true);
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("Write another waits while the draft loads, and a draft holds only for its own account", async () => {
  const TWO = [...ACCOUNTS, { ...ACCOUNTS[0], id: 2, address: "dk@work.example" }];
  let release;
  const slow = new Promise((r) => (release = r));
  let n = 0;
  const net = serve((path, method) => {
    if (method === "POST" && path === "write") return [201, { write: `cs-${++n}` }];
    if (path === "write/cs-1") return [200, { state: "stopped", reason: "You stopped this mail.", draft: "d-1", change: "update" }];
    if (path === "write/cs-2") return [200, { state: "saving" }];
    if (path === "drafts/d-1")
      return [200, { draft: "d-1", account: "a-1", thread: null, to: ["sam@okafor.example"], cc: [], bcc: [],
                     subject: "Dinner on Saturday?", body: "Hi Sam,\n", attachments: [] }];
    return [404, { error: "Not found." }];
  });
  // The draft read waits until the test releases it.
  const fast = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).includes("drafts/d-1") ? (await slow, fast(url, init)) : fast(url, init));
  const app = await mount("/src/views/Write.svelte", { start: { accounts: TWO }, every: 20 });
  try {
    await fill(app);
    press(app);
    await until(() => text(app.target).includes("This mail did not leave"));
    const button = (t) => [...app.target.querySelectorAll("button")].find((b) => b.textContent === t);
    button("Change and send").click();
    app.flushSync();
    assert.equal(button("Write another").disabled, true, "Write another waits for the draft");
    release();
    await until(() => app.target.querySelector("form"));
    app.flushSync();
    const from = app.target.querySelector("select");
    // happy-dom has no `:checked` for an option, and Svelte reads the choice with it.
    const query = from.querySelector.bind(from);
    from.querySelector = (q) => (q === ":checked" ? from.options[1] : query(q));
    from.value = "a-2";
    from.dispatchEvent(new window.Event("change", { bubbles: true }));
    app.flushSync();
    press(app);
    await until(() => net.posts().filter((p) => p.path === "write").length === 2);
    const second = net.posts().filter((p) => p.path === "write")[1].body;
    assert.equal(second.account, "a-2");
    assert.equal(second.draft, undefined, "a draft of a-1 does not go with a mail from a-2");
  } finally {
    app.destroy();
    globalThis.fetch = fast;
    net.restore();
  }
});

test("#/write/d-N: a draft that changed in another window is replaced only after the page says so (R6-28)", async () => {
  const DRAFT = { draft: "d-7", account: "a-1", thread: null, to: ["sam@okafor.example"], cc: [], bcc: [], subject: "Dinner", body: "Hi Sam,\n", attachments: [], change: "update" };
  window.sessionStorage.clear();
  const net = serve((path, method, body) => {
    if (method === "POST" && path === "write") return body.version === "2" ? [201, { write: "cs-1" }] : [409, { error: "This draft changed in another place.", stale: true }];
    if (path === "write/cs-1") return [200, { state: "saving" }];
    if (path === "drafts/d-7") return [200, { ...DRAFT, body: "Newer words.\n", version: "2" }];
    return [404, { error: "Not found." }];
  });
  let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: { ...DRAFT, version: "1" } }, every: 20 });
  try {
    app.flushSync();
    // A reload reads the draft of now. The form that it keeps still has the words of version 1.
    const words = app.target.querySelector("textarea");
    words.value = "My words.\n";
    words.dispatchEvent(new window.Event("input", { bubbles: true }));
    app.flushSync();
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: { ...DRAFT, version: "2" } }, every: 20 });
    app.flushSync();
    press(app);
    await until(() => (app.flushSync(), text(app.target).includes("This draft has other words in another place.")));
    assert.equal(app.target.querySelector("textarea").value, "My words.\n");
    press(app);
    await until(() => net.posts().length === 2);
    assert.deepEqual(net.posts().map((p) => p.body.version), ["1", "2"]);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("#/write/d-N: a form that nobody changed takes the words of the other window, also after a reload (R6-28)", async () => {
  const DRAFT = { draft: "d-7", account: "a-1", thread: null, to: ["sam@okafor.example"], cc: [], bcc: [], subject: "Dinner", body: "Hi Sam,\n", attachments: [], change: "update", version: "1" };
  for (const reload of [false, true, "a form of an older Iris"]) {
    window.sessionStorage.clear();
    const now = { ...DRAFT, to: ["sam@okafor.example", "kim@example.com"], body: "Newer words.\n", version: "2" };
    const net = serve((path, method, body) => {
      if (method === "POST" && path === "write") return body.version === "2" ? [201, { write: "cs-1" }] : [409, { error: "This draft changed in another place.", stale: true }];
      if (path === "write/cs-1") return [200, { state: "saving" }];
      return path === "drafts/d-7" ? [200, now] : [404, { error: "Not found." }];
    });
    let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: DRAFT }, every: 20 });
    try {
      app.flushSync();
      if (reload) {
        app.destroy();
        const { base, ...older } = JSON.parse(window.sessionStorage.getItem("iris.write.d-7"));
        assert.ok(base);
        if (reload !== true) window.sessionStorage.setItem("iris.write.d-7", JSON.stringify(older));
        app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: reload === true ? now : DRAFT }, every: 20 });
        app.flushSync();
      }
      press(app);
      await until(() => (app.flushSync(), text(app.target).includes("Here are its words of now. Read them, then press Send again.")));
      assert.equal(app.target.querySelector("textarea").value, "Newer words.\n");
      press(app);
      await until(() => net.posts().length === 2);
      const { body } = net.posts()[1];
      assert.deepEqual([body.version, body.body, body.to], ["2", "Newer words.\n", now.to]);
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("#/write/d-N: a form of an older Iris that does not say what the draft says never goes over the draft (R6-28)", async () => {
  const DRAFT = { draft: "d-7", account: "a-1", thread: null, to: ["sam@okafor.example"], cc: [], bcc: [], subject: "Dinner", body: "Newer words.\n", attachments: [], change: "update", version: "2" };
  for (const version of ["1", undefined]) {
    window.sessionStorage.clear();
    window.sessionStorage.setItem("iris.write.d-7", JSON.stringify({ account: "a-1", to: DRAFT.to, cc: [], subject: "Dinner", body: "Older words.\n", key: "k-1", sig: "", flags: [], draft: { draft: "d-7", account: "a-1", version } }));
    const net = serve((path, method, body) => {
      if (method === "POST" && path === "write") return body.draft ? [409, { error: "This draft changed in another place.", stale: true }] : [201, { write: "cs-1" }];
      if (path === "write/cs-1") return [200, { state: "saving" }];
      return path === "drafts/d-7" ? [200, DRAFT] : [404, { error: "Not found." }];
    });
    const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: DRAFT }, every: 20 });
    try {
      app.flushSync();
      press(app);
      await until(() => (app.flushSync(), text(app.target).includes("The draft stays as it is. If you press Send again, your words here go as a new mail.")));
      assert.equal(app.target.querySelector("textarea").value, "Older words.\n");
      press(app);
      await until(() => net.posts().length === 2);
      const [before, now] = net.posts().map((p) => p.body);
      assert.deepEqual([now.draft, now.version, now.account, now.body], [undefined, undefined, "a-1", "Older words.\n"]);
      assert.ok(now.key !== before.key);
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("#/write/d-N: when another window sends the draft, the words stay and Send goes away (R6-28)", async () => {
  const DRAFT = { draft: "d-7", account: "a-1", thread: null, to: ["sam@okafor.example"], cc: [], bcc: [], subject: "Dinner", body: "Hi Sam,\n", attachments: [], change: "update", version: "1" };
  for (const [refuse, now, says, next] of [
    [[409, { error: "Changed.", stale: true }], [200, { ...DRAFT, change: null, send: { state: "waiting", draft: "d-7", sending: true, leaves_at: null } }], "This draft is on its way, from another place.", "Open the Outbox"],
    [[409, { error: "Changed.", stale: true }], [200, { ...DRAFT, change: null, send: { state: "review", draft: "d-7", reason: null } }], "This draft waits for your yes.", "Open Review"],
    [[409, { error: "Changed.", stale: true }], [200, { ...DRAFT, change: null, send: { state: "saving" } }], "Iris saves this draft now, from another place. In a moment it waits in the Outbox.", undefined],
    [[400, { error: "The draft cannot change." }], [200, { ...DRAFT, change: null, send: { state: "sent", draft: "d-7" } }], "This draft left already, from another place.", "Open History"],
    [[400, { error: "The draft cannot change." }], [200, { ...DRAFT, change: null, send: { state: "stopped", reason: "No answer.", draft: "d-7", left: "maybe" } }], "Iris does not know if this draft left.", undefined],
    [[400, { error: "The draft does not exist." }], [404, { error: "Not found." }], "Iris does not have this draft any more.", "Make a new mail"],
  ]) {
    window.sessionStorage.clear();
    const net = serve((path, method, body) => {
      if (method === "POST" && path === "write") return body.draft ? refuse : [201, { write: "cs-1" }];
      if (path === "write/cs-1") return [200, { state: "saving" }];
      return path === "drafts/d-7" ? now : [404, { error: "Not found." }];
    });
    const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: DRAFT }, every: 20 });
    try {
      app.flushSync();
      press(app);
      await until(() => (app.flushSync(), text(app.target).includes(`${says}`)));
      assert.match(text(app.target), /Your words here did not leave\./);
      assert.equal(app.target.querySelector("textarea").value, "Hi Sam,\n");
      assert.equal(app.target.querySelector("button[type=submit]"), null);
      app.target.querySelector("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      assert.equal(net.posts().length, 1, "no second try");
      const step = app.target.querySelector(".foot .pill");
      assert.equal(step?.textContent, next);
      if (now[1].send?.state === "saving") {
        // No view has the mail yet, so this one follows it, also after a read that failed.
        const { send } = now[1];
        now[0] = 503;
        await new Promise((done) => setTimeout(done, 50));
        [now[0], now[1].send] = [200, { ...send, state: "waiting", draft: "d-7", sending: true, leaves_at: null }];
        await until(() => (app.flushSync(), app.target.querySelector(".foot .pill")?.textContent === "Open the Outbox"));
        assert.match(text(app.target), /This draft is on its way, from another place\. Your words here did not leave\./);
      }
      if (next !== "Make a new mail") continue;
      step.click();
      app.flushSync();
      press(app);
      await until(() => net.posts().length === 2);
      assert.equal(net.posts()[1].body.draft, undefined);
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("#/write/d-N: a new reply in place of a draft that a newer mail stops answers the newer mail (R6-28)", async () => {
  window.sessionStorage.clear();
  const change = { draft: "d-7", account: "a-1", thread: "t-2", to: REPLY.to, cc: REPLY.cc ?? [], bcc: [], subject: "Re: Q4 numbers", body: "On Wednesday.\n", attachments: [], change: "update", version: "1" };
  const newer = { ...REPLY, to: ["alex@example.com"], parent: { ...REPLY.parent, id: "m-77" }, conversation: [...REPLY.conversation, { ...REPLY.conversation.at(-1), id: "m-77", text: "Thursday is too late now." }] };
  let reads = 0;
  const net = serve((path, method, body) => {
    if (method === "POST" && path === "write") return body.draft ? [400, { error: "The draft does not answer this message." }] : [201, { write: "cs-1" }];
    if (path === "threads/t-2/reply") return reads++ ? [200, newer] : [503, { error: "Iris is busy." }];
    if (path === "write/cs-1") return [200, { state: "saving" }];
    return path === "drafts/d-7" ? [200, { ...change, change: null, newer_mail: true }] : [404, { error: "Not found." }];
  });
  const app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY, change }, every: 20 });
  const step = () => [...app.target.querySelectorAll(".foot .pill")].find((x) => x.textContent === "Make a new reply" && !x.closest("fieldset").disabled);
  const says = (words) => until(() => (app.flushSync(), text(app.target).includes(words)));
  try {
    app.flushSync();
    press(app);
    await says("A new mail came into this conversation, so Iris cannot send this draft.");
    // A read that fails leaves the step and the words there.
    step().click();
    await says("Iris is busy.");
    await until(() => (app.flushSync(), step()));
    step().click();
    await says("Thursday is too late now.");
    await says("Read the newest mail above and look who gets yours, then press Send.");
    assert.equal(app.target.querySelector("textarea").value, "On Wednesday.\n");
    press(app);
    await until(() => net.posts().length === 2);
    const { body } = net.posts()[1];
    assert.deepEqual([body.parent, body.draft, body.body, body.to], ["m-77", undefined, "On Wednesday.\n", ["alex@example.com"]]);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("#/write/d-N opens the form with the draft; update sends the draft, new does not (issue 941)", async () => {
  const DRAFT = { draft: "d-7", account: "a-1", thread: null, to: ["sam@okafor.example"], cc: ["kim@example.com"], bcc: [],
                  subject: "Dinner on Saturday?", body: "Hi Sam,\n\nAre you free?\n", attachments: [] };
  for (const change of ["update", "new"]) {
    window.sessionStorage.clear();
    // A write of the new-mail form does not show in the form of the draft.
    window.sessionStorage.setItem("iris.write.new.taken", JSON.stringify({ write: "cs-9", to: ["x@example.com"], subject: "Old", body: "Old" }));
    // An unfinished form of another mail: the draft link never shows it.
    window.sessionStorage.setItem("iris.write.new", JSON.stringify({ key: "k-old", to: ["old@example.com"], cc: [], bcc: [], subject: "Other", body: "Other text" }));
    const net = serve((path, method) => {
      if (method === "POST" && path === "write") return [201, { write: "cs-1" }];
      if (path === "write/cs-1") return [200, { state: "saving" }];
      return [404, { error: "Not found." }];
    });
    const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: { ...DRAFT, change } }, every: 20 });
    try {
      app.flushSync();
      assert.match(text(app.target), /This is the draft that you cancelled\./);
      assert.doesNotMatch(text(app.target), /old@example\.com/, "no address of the other mail");
      assert.equal(app.target.querySelector("input.subject").value, "Dinner on Saturday?");
      assert.equal(app.target.querySelector("textarea").value, "Hi Sam,\n\nAre you free?\n");
      press(app);
      await until(() => net.posts().length === 1);
      const sent = net.posts()[0].body;
      assert.deepEqual([sent.to, sent.cc, sent.subject], [["sam@okafor.example"], ["kim@example.com"], "Dinner on Saturday?"]);
      assert.equal(sent.draft, change === "update" ? "d-7" : undefined);
      assert.ok(sent.key, "a press has a key");
    } finally {
      app.destroy();
      net.restore();
    }
  }
});

test("a reply draft link keeps the draft text, not an automatic draft; a stopped write names a newer mail", async () => {
  const net = serve((path, method) => {
    if (method === "POST" && path === "write") return [201, { write: "cs-1" }];
    if (path === "write/cs-1") return [200, { state: "stopped", reason: "You stopped this mail.", draft: "d-7", change: null, newer_mail: true }];
    // An automatic draft for the parent of the thread: a draft link does not take it.
    if (method === "GET" && path === "threads/t-2/draft") return [200, { body: "Hi Priya,\n\nYes.", based_on: "m-9", nudge: false }];
    return [404, { error: "Not found." }];
  });
  const DRAFT = { draft: "d-7", account: "a-1", thread: "t-2", to: ["priya@example.com"], cc: [], bcc: [],
                  subject: "Re: Q4", body: "", attachments: [], change: "update" };
  let app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY, change: DRAFT }, every: 20 });
  try {
    await new Promise((r) => setTimeout(r, 60));
    app.flushSync();
    assert.equal(app.target.querySelector("textarea").value, "", "the text of the draft, not an automatic draft");
  } finally {
    app.destroy();
  }
  window.sessionStorage.clear();
  app = await mount("/src/views/Write.svelte", { start: { thread: "t-2", reply: REPLY }, every: 20 });
  try {
    type(app.target.querySelector("textarea"), "Here they are.\n");
    app.flushSync();
    press(app);
    await until(() => text(app.target).includes("This mail did not leave"));
    assert.match(text(app.target), /A new mail came into this thread\. Write a new reply\./);
  } finally {
    app.destroy();
    net.restore();
  }
});

test("loadChange: a draft that cannot change opens no form, and reads nothing more (issue 941)", async () => {
  const api = await load("/src/api.ts");
  const DRAFT = { draft: "d-7", account: "a-1", thread: "t-2", to: ["priya@example.com"], cc: [], bcc: [],
                  subject: "Re: Q4", body: "Old.\n", attachments: [], newer_mail: true };
  for (const change of [null, "update"]) {
    const net = serve((path) => {
      if (path === "drafts/d-7") return [200, { ...DRAFT, change }];
      if (path === "threads/t-2/reply") return [409, { error: "This thread has no mail to reply to." }];
      return [404, { error: "Not found." }];
    });
    try {
      if (change === null) {
        const start = await api.loadChange("d-7");
        assert.deepEqual(start, { closed: { ...DRAFT, change: null } });
        assert.deepEqual(net.asked.map((a) => a.path), ["drafts/d-7"]);
      } else {
        // A draft that can change needs its thread: the error shows.
        await assert.rejects(api.loadChange("d-7"), /no mail to reply to/);
      }
    } finally {
      net.restore();
    }
  }
});

test("a draft link keeps its own form: the unfinished new mail stays, a reload keeps the changes, and a write of the link is never hidden (issue 941)", async () => {
  const DRAFT = { draft: "d-7", account: "a-1", thread: null, to: ["sam@okafor.example"], cc: [], bcc: [],
                  subject: "Dinner on Saturday?", body: "Hi Sam,\n", attachments: [], change: "update" };
  let state = { state: "waiting", draft: "d-9", sending: true, leaves_at: null };
  const net = serve((path, method) => (method === "POST" && path === "write" ? [201, { write: "cs-1" }] : path === "write/cs-1" ? [200, state] : [404, { error: "Not found." }]));
  const form = (app) => app.target.querySelector("form");
  try {
    // An unfinished new mail.
    let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    await fill(app, "kim@example.com ");
    type(app.target.querySelector("textarea"), "My unfinished mail.\n");
    app.flushSync();
    app.destroy();
    // The draft link: the person changes the text, then reloads.
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: DRAFT }, every: 20 });
    app.flushSync();
    assert.equal(app.target.querySelector("textarea").value, "Hi Sam,\n");
    type(app.target.querySelector("textarea"), "Hi Sam, changed.\n");
    app.flushSync();
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: DRAFT }, every: 20 });
    app.flushSync();
    assert.equal(app.target.querySelector("textarea").value, "Hi Sam, changed.\n", "a reload keeps the changes");
    app.destroy();
    // The draft can change now only as a new draft (Outlook): the kept form does not send the old draft.
    const NEW = { ...DRAFT, change: "new" };
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: NEW }, every: 20 });
    app.flushSync();
    assert.equal(app.target.querySelector("textarea").value, "Hi Sam, changed.\n");
    press(app);
    await until(() => net.posts().length === 1);
    assert.equal(net.posts()[0].body.draft, undefined, "a new draft");
    await until(() => !form(app));
    app.destroy();
    // A reload while that send waits: the old draft can still change, but the view shows the write, not a form.
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: NEW }, every: 20 });
    try {
      app.flushSync();
      assert.equal(form(app), null, "no form while the write waits");
      await until(() => /Cancel the send/.test(text(app.target)));
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(form(app), null);
      assert.equal(net.posts().length, 1, "no second send");
    } finally {
      app.destroy();
    }
    // The person cancels that send in the Outbox and follows the link again: the write ended, the form shows.
    state = { state: "stopped", reason: "Cancelled in the outbox.", draft: "d-9", change: "new" };
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: NEW }, every: 20 });
    try {
      await until(() => form(app));
      assert.match(text(app.target), /This is the draft that you cancelled\./);
      await new Promise((r) => setTimeout(r, 60));
      assert.ok(form(app), "the form stays");
    } finally {
      app.destroy();
    }
    // Back to the new mail: it is still there.
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS }, every: 20 });
    app.flushSync();
    assert.equal(app.target.querySelector("textarea").value, "My unfinished mail.\n");
    assert.match(text(app.target), /kim@example\.com/);
    app.destroy();
  } finally {
    net.restore();
  }
});

// Issues 1098, 1101 and 1102: while a write of a draft link can still leave, each open of the link shows that write,
// and the form of a link holds only the draft of the link.
const D7 = { draft: "d-7", account: "a-1", thread: null, to: ["sam@okafor.example"], cc: [], bcc: [], subject: "Dinner on Saturday?", body: "Hi Sam,\n", attachments: [] };
const button = (app, words) => [...app.target.querySelectorAll("button")].find((b) => b.textContent.trim() === words);

test("a reload of a draft link while its own send waits shows that send, and its end, not a closed draft (issue 1098)", async () => {
  const api = await load("/src/api.ts");
  let state = { state: "waiting", draft: "d-7", sending: true, leaves_at: null };
  const net = serve((path, method) => {
    if (method === "POST" && path === "write") return [201, { write: "cs-1" }];
    if (path === "write/cs-1") return [200, state];
    // The send of the press waits, so the draft cannot change now.
    if (path === "drafts/d-7") return [200, { ...D7, change: null }];
    if (path === "status") return [200, { accounts: ACCOUNTS }];
    return [404, { error: "Not found." }];
  });
  globalThis.location = window.location;
  try {
    assert.deepEqual(await api.loadChange("d-7"), { closed: { ...D7, change: null } }, "no write of the link: closed");
    let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: { ...D7, change: "update" } }, every: 20 });
    app.flushSync();
    press(app);
    await until(() => /Cancel the send/.test(text(app.target)));
    app.destroy();
    // The reload: the engine says that the draft cannot change, but the write of the link can still leave.
    const start = await api.loadChange("d-7");
    assert.ok(!("closed" in start), "the write of the link shows");
    assert.equal(start.change.change, null);
    app = await mount("/src/views/Write.svelte", { start, every: 20 });
    try {
      app.flushSync();
      assert.equal(app.target.querySelector("form"), null);
      await until(() => /Cancel the send/.test(text(app.target)));
      // The send leaves: the view shows the end of the write, not a form of the sent draft.
      state = { state: "sent", draft: "d-7" };
      await until(() => /Sent to sam@okafor\.example/.test(text(app.target)));
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(app.target.querySelector("form"), null, "no form of a draft that cannot change");
      assert.equal(net.posts().length, 1);
    } finally {
      app.destroy();
    }
    assert.deepEqual(await api.loadChange("d-7"), { closed: { ...D7, change: null } }, "the write ended: closed again");
  } finally {
    net.restore();
    delete globalThis.location;
  }
});

test("Write another on a draft link keeps its waiting write, so the next open of the link shows it, not a form (issue 1101)", async () => {
  const NEW = { ...D7, change: "new" };
  let state = { state: "waiting", draft: "d-9", sending: true, leaves_at: null };
  const net = serve((path, method) => (method === "POST" && path === "write" ? [201, { write: "cs-1" }] : path === "write/cs-1" ? [200, state] : [404, { error: "Not found." }]));
  globalThis.location = window.location;
  location.hash = "#/write/d-7";
  try {
    let app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: NEW }, every: 20 });
    app.flushSync();
    press(app);
    await until(() => button(app, "Write another"));
    button(app, "Write another").click();
    assert.equal(location.hash, "#/write");
    app.destroy();
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: NEW }, every: 20 });
    try {
      app.flushSync();
      assert.equal(app.target.querySelector("form"), null, "the waiting write, not a form");
      await until(() => /Cancel the send/.test(text(app.target)));
      assert.equal(net.posts().length, 1, "no second mail from the same draft");
      // The write ends (sent): its record ends, and the form of the old draft shows again.
      state = { state: "sent", draft: "d-9" };
      await until(() => app.target.querySelector("form"));
    } finally {
      app.destroy();
    }
    app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: NEW }, every: 20 });
    try {
      app.flushSync();
      assert.ok(app.target.querySelector("form"), "the write ended: the link opens the form");
    } finally {
      app.destroy();
    }
  } finally {
    net.restore();
    delete globalThis.location;
  }
});

test("Change and send of another draft on a draft link opens the link of that draft (issue 1102)", async () => {
  const NEW = { ...D7, change: "new" };
  const net = serve((path, method) => {
    if (method === "POST" && path === "write") return [201, { write: "cs-1" }];
    if (path === "write/cs-1") return [200, { state: "stopped", reason: "Cancelled in the outbox.", draft: "d-9", change: "new" }];
    return [404, { error: "Not found." }];
  });
  globalThis.location = window.location;
  location.hash = "#/write/d-7";
  const app = await mount("/src/views/Write.svelte", { start: { accounts: ACCOUNTS, change: NEW }, every: 20 });
  try {
    app.flushSync();
    type(app.target.querySelector("textarea"), "Hi Sam, changed.\n");
    app.flushSync();
    press(app);
    await until(() => button(app, "Change and send"));
    button(app, "Change and send").click();
    assert.equal(location.hash, "#/write/d-9");
    assert.ok(!net.asked.some((a) => a.path === "drafts/d-9"), "the form of d-7 does not load d-9");
    assert.equal(window.sessionStorage.getItem("iris.write.d-7.taken"), null, "the stopped write ended");
    app.flushSync();
    assert.equal(app.target.querySelector("form"), null, "no form of d-9 under the place of d-7");
  } finally {
    app.destroy();
    net.restore();
    delete globalThis.location;
  }
});

test("a kept write of a reply draft link shows also when its thread has no mail to reply to (issue 1098)", async () => {
  const api = await load("/src/api.ts");
  const R7 = { ...D7, thread: "t-2", subject: "Re: Q4" };
  let busy = false;
  let state = { state: "waiting", draft: "d-7", sending: true, leaves_at: null };
  const net = serve((path) => {
    if (path === "write/cs-1") return [200, state];
    if (path === "threads/t-2/reply") return busy ? [503, { error: "The store is busy." }] : [409, { error: "This thread has no mail to reply to." }];
    if (path.startsWith("drafts/d-7")) return [200, { ...R7, change: R7.change }];
    return [404, { error: "Not found." }];
  });
  try {
    for (const change of [null, "update"]) {
      R7.change = change;
      window.sessionStorage.clear();
      // With no kept write: a closed draft says why, and a draft that can change needs its thread.
      if (change === null) assert.deepEqual(await api.loadChange("d-7"), { closed: { ...R7, change: null } });
      else await assert.rejects(api.loadChange("d-7"), /no mail to reply to/);
      window.sessionStorage.setItem("iris.write.d-7.taken", JSON.stringify({ write: "cs-1", to: ["sam@okafor.example"], subject: "", body: "Hi Sam,\n" }));
      // Another error of the reply start shows: the next open reads the reply again.
      busy = true;
      await assert.rejects(api.loadChange("d-7"), /The store is busy/);
      busy = false;
      const start = await api.loadChange("d-7");
      assert.deepEqual(start, { accounts: [], change: { ...R7, change: null } });
      state = { state: "waiting", draft: "d-7", sending: true, leaves_at: null };
      const app = await mount("/src/views/Write.svelte", { start, every: 20 });
      try {
        await until(() => /Cancel the send/.test(text(app.target)));
        assert.equal(app.target.querySelector("form"), null);
        state = { state: "stopped", reason: "Cancelled in the outbox.", draft: "d-7", change: null };
        await until(() => /This mail did not leave/.test(text(app.target)));
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(app.target.querySelector("form"), null, "no form after the end");
      } finally {
        app.destroy();
      }
    }
  } finally {
    net.restore();
  }
});

test("a kept write of a draft link shows also when the draft of the link is gone (issue 1098)", async () => {
  const api = await load("/src/api.ts");
  let answer = [404, { error: "Not found." }];
  const net = serve((path) => {
    if (path === "write/cs-1") return [200, { state: "waiting", draft: "d-9", sending: true, leaves_at: null }];
    if (path === "drafts/d-7") return answer;
    return [404, { error: "Not found." }];
  });
  try {
    await assert.rejects(api.loadChange("d-7"), /Not found/, "no kept write: the error shows");
    window.sessionStorage.setItem("iris.write.d-7.taken", JSON.stringify({ write: "cs-1", to: ["sam@okafor.example"], subject: "Dinner on Saturday?", body: "Hi Sam,\n" }));
    // No definite answer: the error shows, and the next open reads again.
    answer = [503, { error: "The store is busy." }];
    await assert.rejects(api.loadChange("d-7"), /The store is busy/);
    answer = [404, { error: "Not found." }];
    const start = await api.loadChange("d-7");
    assert.deepEqual(start.accounts, []);
    assert.equal(start.change.draft, "d-7");
    assert.equal(start.change.change, null);
    const app = await mount("/src/views/Write.svelte", { start, every: 20 });
    try {
      await until(() => /Cancel the send/.test(text(app.target)));
      assert.equal(app.target.querySelector("form"), null);
      assert.match(text(app.target), /Hi Sam,/);
    } finally {
      app.destroy();
    }
  } finally {
    net.restore();
  }
});

test("a failed status read does not hide the kept write of a new-mail draft link (issue 1112)", async () => {
  const api = await load("/src/api.ts");
  const net = serve((path) => {
    if (path === "write/cs-1") return [200, { state: "waiting", draft: "d-7", sending: true, leaves_at: null }];
    if (path === "drafts/d-7") return [200, { ...D7, change: "update" }];
    if (path === "status") return [503, { error: "The store is busy." }];
    return [404, { error: "Not found." }];
  });
  try {
    window.sessionStorage.removeItem("iris.write.d-7.taken");
    // No kept write: the status is the account list of the form, and its error shows.
    await assert.rejects(api.loadChange("d-7"), /The store is busy/);
    window.sessionStorage.setItem("iris.write.d-7.taken", JSON.stringify({ write: "cs-1", to: ["sam@okafor.example"], subject: "Dinner on Saturday?", body: "Hi Sam,\n" }));
    // A kept write: the write shows, with no form after it (no account list), as a start with no mail to reply to.
    const start = await api.loadChange("d-7");
    assert.deepEqual(start.accounts, []);
    assert.equal(start.change.change, null);
    const app = await mount("/src/views/Write.svelte", { start, every: 20 });
    try {
      await until(() => /Cancel the send/.test(text(app.target)));
      assert.equal(app.target.querySelector("form"), null);
    } finally {
      app.destroy();
    }
  } finally {
    window.sessionStorage.removeItem("iris.write.d-7.taken");
    net.restore();
  }
});
