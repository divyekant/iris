// "What you decided" in headless Chromium, and the way back on the page of a topic (issue 1476), on the fixtures dev server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, misfits, NOW, PHONE, serve } from "./ui-page.mjs";

const { base, at } = await serve("ui-decided-page");
const LIST = "#/activity/decided";
const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });
const row = (page, title) => page.locator(".list .slide", { hasText: title }).first();
const back = (page, title) => row(page, title).getByRole("button", { name: /^Take it back/ });
const list = (page) => page.locator(".list .slide").evaluateAll((all) => all.map((r) => r.innerText.split("\n").filter(Boolean)));
/** What the person decides in another window, or did before. */
const post = async (path, body = {}) => {
  const answer = await fetch(`${base}api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.ok(answer.ok, `${path}: ${answer.status}`);
  return answer.json();
};
const decisions = async () => (await (await fetch(`${base}api/decisions?limit=200`)).json()).decisions;
const wayOf = async (kind, id) => (await decisions()).find((d) => d.kind === kind && d.id === id)?.undo;
async function end(page) {
  assert.deepEqual(page.errors, []);
  await page.close();
}
const one = (n, more = {}) => ({ kind: "topic", decision: "decline", id: `g-${n}`, title: `Topic ${n}`, at: new Date(Date.parse(NOW) - n * 60_000).toISOString(), count: 1, until: null, undone: false, undo: { path: `/api/matters/g-${n}/reopen`, body: { decision: n } }, ...more });

test("Activity leads to the list: a row says what you decided, about what and when, and opens the page of the thing", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const page = await at(options, {}, "#/activity");
    await button(page, "What you decided").click();
    await page.waitForFunction((hash) => location.hash === hash, LIST);
    await page.getByRole("heading", { level: 1, name: "What you decided" }).waitFor();
    assert.deepEqual((await list(page)).map((r) => r.join(" | ")), [
      "Send the Q4 numbers to Priya | Marked as done, 5:05 PM", "Archive 12 newsletters | You said no to 12 changes, 9:30 AM", "Growth Partners | Ignored, 5:12 PM | Taken back",
      "Kitchen renovation | You made this topic, 8:40 AM", "Archive mail from news@shop.example | You said no to this rule, 7:00 PM",
    ]);
    assert.deepEqual(await misfits(page), []);
    // The rule is gone, so its row opens nothing.
    assert.equal(await row(page, "Archive mail from news@").getByRole("button").count(), 0);
    await row(page, "Kitchen renovation").getByRole("button").click();
    await page.waitForFunction((hash) => location.hash === `${hash}/g-4`, LIST);
    await end(page);
  }
});

test("Take it back sends exactly the call of the engine, for each kind of decision, and the thing is back in the brief", async () => {
  const gate = (await (await fetch(`${base}api/gate`)).json()).senders[0];
  const policy = await (await fetch(`${base}api/policy`)).json();
  // While the file of the rules has another text, a rule has no way back.
  await post("policy/confirm", { sha256: policy.file.sha256 });
  const rule = policy.proposals[0];
  const watch = (await (await fetch(`${base}api/watches`)).json()).find((w) => w.state === "waits");
  const change = (await (await fetch(`${base}api/changesets/cs-78`)).json()).actions.filter((a) => ["proposed", "in_review"].includes(a.decision?.state));
  await post(`senders/${gate.id}/decline`);
  await post("changesets/cs-78/decide", { actions: change.map((a) => ({ revision: a.revision, n: a.n, approve: false, hash: a.hash })) });
  await post("matters/g-5/decline");
  await post("policy/dismiss", { id: rule.id });
  await post("items/c-311/close");
  await post("later", { id: "p-72", until: "2026-11-20" });
  await post(`watches/${watch.id}/remove`);
  // The last one: another change of the rules makes this call old.
  await post("policy/accept", { version: (await (await fetch(`${base}api/policy`)).json()).version, id: policy.proposals[1].id });
  const all = (await decisions()).filter((d) => d.undo);
  assert.deepEqual(all.map((d) => `${d.kind} ${d.decision}`).sort(), ["change deny", "item close", "later later", "rule accept", "rule dismiss", "sender decline", "topic decline", "watch close"]);
  const page = await at(DESKTOP, {}, LIST);
  const sent = [];
  page.on("request", (r) => r.method() === "POST" && sent.push([r.url().slice(base.length - 1), r.postDataJSON()]));
  for (const d of all) {
    await back(page, d.title).click();
    await row(page, d.title).getByText("Taken back").waitFor();
    assert.equal(await back(page, d.title).count(), 0);
    // The keyboard stays with the row, and a screen reader hears how it ended.
    assert.ok(await row(page, d.title).evaluate((el) => el.contains(document.activeElement)));
    await page.getByRole("status").filter({ hasText: `Taken back: ${d.title}` }).waitFor({ state: "attached" });
  }
  assert.deepEqual(sent, all.map((d) => [d.undo.path, d.undo.body ?? {}]));
  // Nothing moved, and nothing new waits for a press.
  assert.equal((await list(page)).length, all.length + 5);
  assert.equal(await page.getByText(/came in|changed\. Show/).count(), 0);
  assert.equal((await decisions()).filter((d) => d.undo).length, 0);
  // The suggestion is there again, so its row has a page now.
  await row(page, rule.rule.name).getByRole("button").click();
  await page.waitForFunction((to) => location.hash === to, `${LIST}/suggested/${rule.id}`);
  await button(page, "Brief").click();
  for (const name of [gate.name, "Archive 612 mails", "Review contract section 4"]) await page.locator(".list").getByText(name).first().waitFor();
  await end(page);
});

test("a way back that the engine refuses: the row says why and loses its button", async () => {
  await post("matters/g-5/decline");
  const [d] = await decisions();
  // Another window is faster, and this one has an old list.
  const page = await at(PHONE, { decisions: { decisions: [d], next: null } }, LIST);
  await post("matters/g-5/reopen", d.undo.body);
  await back(page, "Office lease").click();
  await row(page, "Office lease").getByText(/^Iris could not take this back: .+\.$/).waitFor();
  assert.equal(await back(page, "Office lease").count(), 0);
  assert.deepEqual(await misfits(page), []);
  await page.clock.runFor(30_000);
  assert.equal(await back(page, "Office lease").count(), 0, "The engine offers the same call, and it refused that one.");
  assert.equal(page.sent.length, 1);
  // The list of now does not have it. The row still says why.
  page.answers.decisions = { decisions: [], next: null };
  await page.clock.runFor(10_000);
  await row(page, "Office lease").getByText("This changed since then").waitFor();
  await row(page, "Office lease").getByText(/^Iris could not take this back/).waitFor();
  await end(page);
});

test("with no sure answer, only the list of the engine says how it ended", async () => {
  // What the list says after the press, and what the row says then. "Taken back" needs the word of the engine.
  const ENDS = [
    [(d) => [d], "did not take this back. Try again.", 1],
    [(d) => [{ ...d, undo: null, undone: true }], "Taken back", 0],
    [(d) => [{ ...d, undo: null }], "this has no way back now", 0],
    [() => [], "This changed since then", 0],
  ];
  for (const [then, words, buttons] of ENDS) {
    let now = [one(1)];
    const page = await at(DESKTOP, { decisions: () => ({ decisions: now, next: null }), "POST matters/g-1/reopen": 500 }, LIST);
    page.meanwhile = () => (now = then(one(1)));
    await back(page, "Topic 1").click();
    await row(page, "Topic 1").getByText(words).waitFor();
    // Also after the next read of the list.
    await page.clock.runFor(11_000);
    await row(page, "Topic 1").getByText(words).waitFor();
    assert.equal(await back(page, "Topic 1").count(), buttons, words);
    assert.equal(page.sent.length, 1);
    await end(page);
  }
});

test("a lost answer about a change of a thing: the engine has the undo, so the row waits for it", async () => {
  const d = one(1, { kind: "item", decision: "close", id: "c-1", title: "Pay the rent", entry: "l-9", undo: { path: "/api/ledger/l-9/undo", body: null } });
  let now = [d];
  let entry = { id: "l-9", state: "applied", undo_open: true };
  const page = await at(DESKTOP, { decisions: () => ({ decisions: now, next: null }) }, LIST);
  await page.route("**/api/ledger/l-9**", (route) => (route.request().method() === "POST" ? ((now = [{ ...d, undo: null }]), route.fulfill({ status: 500, json: {} })) : route.fulfill({ json: entry })));
  await back(page, "Pay the rent").click();
  await row(page, "Pay the rent").getByText("Iris takes this back now").waitFor();
  [now, entry] = [[{ ...d, undo: null, undone: true }], { id: "l-9", state: "undone", undo_open: false }];
  await page.clock.runFor(2500);
  await row(page, "Pay the rent").getByText("Taken back").waitFor();
  await end(page);
});

test("a part that ends between decisions of one time: the list reads on, so a row that left says so", async () => {
  // 48 with their own time, then 60 of one second, then 20 older ones. The first part of 50 ends in the second group.
  const time = (n) => one(n).at;
  let all = Array.from({ length: 128 }, (_, n) => one(n + 1, n >= 48 && n < 108 ? { at: time(49) } : {}));
  const page = await at(DESKTOP, { decisions: (_, q) => {
    const from = q.get("after") ? all.findIndex((d) => d.id === q.get("after")) + 1 : 0;
    const part = all.slice(from, from + Number(q.get("limit")));
    return { decisions: part, next: from + part.length < all.length ? part.at(-1).id : null };
  } }, LIST);
  const count = () => page.locator(".list .slide", { hasText: "Topic" }).count();
  assert.equal(await count(), 50);
  // Another window takes one back. The list of now ends at the same time or later, and does not have it.
  all = all.filter((d) => d.id !== "g-50");
  await page.clock.runFor(11_000);
  await row(page, "Topic 50").getByText("This changed since then").waitFor();
  assert.equal(await back(page, "Topic 50").count(), 0);
  // All of the second group are here already. Only the ones after it need the engine.
  await button(page, "Show more").click();
  await row(page, "Topic 100").waitFor();
  await button(page, "Show more").click();
  await row(page, "Topic 108").waitFor();
  assert.equal(await count(), 108);
  await button(page, "Show older").click();
  await row(page, "Topic 128").waitFor();
  assert.equal(await button(page, "Show older").count(), 0);
  await end(page);
});

test("an answer that starts and never ends has a limit, and then the list of the engine says how it ended", async () => {
  let took = false;
  const page = await at(DESKTOP, { decisions: () => ({ decisions: took ? [] : [one(1)], next: null }) }, LIST);
  await page.evaluate(() => {
    const real = window.fetch;
    window.fetch = (url, init) => {
      if (!String(url).includes("matters/g-1/reopen")) return real(url, init);
      // The first bytes come, and the rest never.
      const body = new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('{"mat')), init.signal?.addEventListener("abort", () => c.error(init.signal.reason))) });
      return Promise.resolve(new Response(body));
    };
  });
  for (const [done, words] of [[false, "did not take this back. Try again."], [true, "This changed since then"]]) {
    took = done;
    await back(page, "Topic 1").click();
    await row(page, "Topic 1").getByText("One moment").waitFor();
    await page.clock.runFor(21_000);
    await row(page, "Topic 1").getByText(words).waitFor();
  }
  await end(page);
});

test("a second press sends nothing, and the button says that the first one is on its way", async () => {
  let free;
  const gate = held(new Promise((done) => (free = done)));
  const page = await at(DESKTOP, { decisions: { decisions: [one(1)], next: null }, }, LIST);
  let asked = 0;
  await page.route("**/api/matters/g-1/reopen", async (route) => (asked++, await gate, route.fulfill({ json: {} })));
  const press = row(page, "Topic 1").locator(".quick button");
  await press.click();
  await press.getByText("One moment").waitFor();
  await press.click({ force: true });
  free();
  await row(page, "Topic 1").getByText("Taken back").waitFor();
  assert.equal(asked, 1);
  await end(page);
});

test("Iris takes back a change of a thing at its next step: the row says so until then", async () => {
  const d = one(1, { kind: "item", decision: "close", id: "c-1", title: "Pay the rent", entry: "l-9", undo: { path: "/api/ledger/l-9/undo", body: null } });
  let now = [d];
  let state = "applied";
  const page = await at(DESKTOP, { decisions: () => ({ decisions: now, next: null }) }, LIST);
  await page.route("**/api/ledger/l-9**", (route) => (route.request().method() === "POST" ? ((now = [{ ...d, undo: null }]), route.fulfill({ json: { id: "l-9", undo_open: true } })) : route.fulfill({ json: { id: "l-9", state } })));
  await back(page, "Pay the rent").click();
  await row(page, "Pay the rent").getByText("Iris takes this back now").waitFor();
  await page.clock.runFor(15_000);
  await row(page, "Pay the rent").getByText("Iris takes this back now").waitFor();
  [now, state] = [[{ ...d, undo: null, undone: true }], "undone"];
  await page.clock.runFor(2500);
  await row(page, "Pay the rent").getByText("Taken back").waitFor();
  await end(page);
});

test("the list comes in parts of 50, only after a press, and a new decision leaves the older ones in place", async () => {
  let all = Array.from({ length: 70 }, (_, n) => one(n + 1));
  const page = await at(PHONE, { decisions: (_, q) => {
    const from = Number(q.get("after") ?? 0);
    const part = all.slice(from, from + Number(q.get("limit")));
    return { decisions: part, next: from + part.length < all.length ? String(from + part.length) : null };
  } }, LIST);
  assert.equal((await list(page)).length, 50);
  // A new one pushes the last one out of the part that this window has. It is not gone.
  all = [one(0), ...all];
  await page.clock.runFor(10_000);
  await page.getByText("1 new thing came in. Show it").waitFor();
  assert.deepEqual((await list(page))[49], ["Topic 50", "You said no to this topic, 8:15 AM", "Take it back", ": Topic 50"]);
  // This one is gone: another window took it back.
  all = all.filter((d) => d.id !== "g-2");
  await page.clock.runFor(10_000);
  await row(page, "This changed since then").waitFor();
  assert.equal(await back(page, "This changed since then").count(), 0);
  await button(page, "Show older").click();
  await row(page, "Topic 70").waitFor();
  assert.equal((await list(page)).length, 70);
  assert.equal(await button(page, "Show older").count(), 0);
  assert.deepEqual(await misfits(page), []);
  await end(page);
});

test("two answers about one sender: only the row that you pressed is lit", async () => {
  const sender = (n) => one(n, { kind: "sender", id: "p-71", title: `Maria ${n}`, undo: null, undone: true });
  const page = await at(DESKTOP, { decisions: { decisions: [sender(1), sender(2)], next: null } }, LIST);
  await row(page, "Maria 2").getByRole("button").click();
  await page.waitForFunction((to) => location.hash === `${to}/p-71`, LIST);
  assert.deepEqual(await page.locator('.list .row[aria-current="true"]').allInnerTexts().then((all) => all.map((t) => t.split("\n")[0])), ["Maria 2"]);
  await end(page);
});

test("with nothing decided the list says so, and with no answer it has a way on", async () => {
  const page = await at(PHONE, { decisions: { decisions: [], next: null } }, LIST);
  await page.getByText("You did not decide anything yet.").waitFor();
  page.answers.decisions = 500;
  await page.goto(`${base}#/activity`);
  await button(page, "What you decided").click();
  await page.clock.runFor(10_000);
  await page.getByText("Iris could not read what you decided.").waitFor();
  page.answers.decisions = { decisions: [one(1)], next: null };
  await button(page, "Try again").click();
  await button(page, /came in\. Show it/).click();
  await row(page, "Topic 1").waitFor();
  await end(page);
});

test("the page of a topic: Take it back brings the question again, and the next answer goes out too", async () => {
  if ((await (await fetch(`${base}api/matters/g-5`)).json()).matter.status !== "proposed") await post("matters/g-5/reopen", (await wayOf("topic", "g-5")).body);
  const page = await at(DESKTOP, {}, "#/find/topics/g-5");
  for (let round = 1; round <= 2; round++) {
    await button(page, "No").click();
    await page.getByRole("status").getByText("You said no").waitFor();
    await button(page, "Undo").waitFor();
    await page.clock.runFor(5100);
    await button(page, "Take it back").click();
    await button(page, "Make this topic").waitFor();
    assert.equal(page.sent.filter(([path]) => path === "matters/g-5/reopen").length, round);
  }
  // A no from before: its page has the same button.
  await post("matters/g-5/decline");
  await page.goto("about:blank");
  await page.goto(`${base}#/find/topics/g-5`);
  await page.getByRole("status").getByText("You said no to this topic").waitFor();
  await button(page, "Take it back").click();
  await button(page, "Make this topic").click();
  await page.clock.runFor(5100);
  await page.getByRole("status").getByText("You made this topic").waitFor();
  await button(page, "Open this topic").click();
  await button(page, "More").click();
  await button(page, /^Take it back/).click();
  await button(page, "Make this topic").waitFor();
  await end(page);
});

test("the page of a topic says why the engine refused the way back, and the button goes away", async () => {
  await post("matters/g-5/decline");
  const page = await at(PHONE, { "POST matters/g-5/reopen": 500 }, "#/find/topics/g-5");
  await button(page, "Take it back").click();
  await page.getByRole("alert").getByText("did not take this back. Try again.").waitFor();
  await page.route("**/api/matters/g-5/reopen", (route) => route.fulfill({ status: 409, json: { error: "the topic, or one of its items, changed since your answer" } }));
  await button(page, "Take it back").click();
  await page.getByRole("alert").getByText("Iris could not take this back: the topic, or one of its items, changed since your answer.").waitFor();
  assert.equal(await button(page, "Take it back").count(), 0);
  assert.deepEqual(await misfits(page), []);
  await end(page);
});
