// The words of a request to change the mailbox (client/src/ui/change.ts, change-read.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { answer, approve, asked, asks, did, detail, earlier, fate, looks, mailLine, replied, ruled, some, thingLine, title, wanted, who } = await load("/src/ui/change.ts");
const { batches, load: read } = await load("/src/ui/change-read.ts");
(await load("/src/access.svelte.ts")).access.zone = "UTC";

const NOW = new Date("2026-11-17T12:00:00Z");
const act = (n, verb, mails, state = "in_review", rest = {}) => ({
  n, revision: 1, verb, targets: {}, resolved: { messages: Array.from({ length: mails }, (_, i) => `m-${n * 1000 + i}`) }, args: {}, why: null, flags: [], hash: `${n}`,
  decision: { state, ...(["in_review", "proposed"].includes(state) ? {} : { by: "person" }) }, ...rest,
});
const request = (actions, rest = {}) => ({ id: "cs-1", revision: 1, author: { kind: "triage" }, why: null, created: "", submitted: "", state: "open", actions, ...rest });
const entry = (id, rest = {}) => ({ id, state: "applied", at: "2026-11-17T10:04:00Z", error: null, messages: 1, changed: 1, can_undo: true, undo_open: false, ...rest });

test("the title says what the request changes, and stays the same after the answer", () => {
  const both = [act(1, "archive", 412), act(2, "label", 35, "in_review", { args: { label: "Receipts" } })];
  assert.equal(title(request(both)), "Tidy 447 mails in your inbox");
  assert.equal(title(request(both.map((a) => ({ ...a, decision: { state: "applied", by: "person" } })))), "Tidy 447 mails in your inbox");
  assert.equal(title(request(both, { author: { kind: "agent", name: "Claude Code" } })), "Change 447 mails");
  assert.equal(title(request([act(1, "archive", 1), act(2, "archive", 2)])), "Archive 3 mails");
  assert.equal(title(request([act(1, "read", 3)])), "Mark 3 mails as read");
  // Two changes of one mail are one mail.
  assert.equal(title(request([act(1, "archive", 2), { ...act(2, "read", 2), resolved: act(1, "archive", 2).resolved }])), "Tidy 2 mails in your inbox");
  assert.deepEqual([asks(both[1]), did(both[1])], ["Add the label “Receipts” to 35 mails", "Added “Receipts” to 35 mails"]);
  const later = act(3, "defer", 0, "in_review", { targets: { items: ["c-1"] }, args: { until: "2026-11-20" } });
  assert.deepEqual([asks(later), did(later)], ["Set 1 thing aside until Fri, Nov 20", "Set 1 thing aside until Fri, Nov 20"]);
  assert.deepEqual([asks(act(4, "trash", 1)), did(act(4, "trash", 1))], ["Move 1 mail to the trash", "Moved 1 mail to the trash"]);
});

test("the page says who asks, and never names a model", () => {
  const name = (author) => who(request([], { author }));
  assert.equal(name({ kind: "triage" }), "Iris");
  assert.equal(name({ kind: "agent", name: "iris" }), "Iris");
  assert.equal(name({ kind: "agent", name: "Claude Code" }), "Claude Code");
  assert.equal(name({ kind: "agent" }), "An agent");
  assert.equal(name({ kind: "local" }), "A program on your computer");
});

test("the next step counts what you take", () => {
  assert.deepEqual([[0, 1], [1, 1], [0, 2], [1, 2], [2, 2], [3, 3], [1200, 1300]].map(([y, n]) => approve(y, n)), ["No", "Approve", "No", "Approve 1 of 2", "Approve both", "Approve all 3", "Approve 1,200 of 1,300"]);
});

test("the answer says what you decided, what Iris does now, and what holds it", () => {
  const say = (actions, halt = "", entries = {}, rest = {}) => {
    const a = answer({ c: request(actions, rest), entries }, halt, NOW);
    return a && [a.title, a.text, a.undo];
  };
  const [one, two] = [act(1, "archive", 412, "applied", { ledger: "l-1" }), act(2, "read", 35, "applied", { ledger: "l-2" })];
  const no = act(3, "trash", 2, "denied");
  assert.equal(say([act(1, "archive", 1)]), null);
  assert.deepEqual(say([one, two], "", { "l-1": entry("l-1"), "l-2": entry("l-2") }), ["You approved both", "Iris made the changes at 10:04 AM.", "back"]);
  assert.deepEqual(say([one, no], "", { "l-1": entry("l-1") }), ["You approved a part", "Iris made the change at 10:04 AM. You said no to “Move 2 mails to the trash”.", "back"]);
  assert.deepEqual(say([no]), ["You said no", "Nothing changes in your mailbox.", undefined]);
  assert.deepEqual(say([act(1, "archive", 1, "approved")]), ["You approved this", "Iris makes the change now.", "stop"]);
  assert.deepEqual(say([act(1, "archive", 1, "approved")], "stopped"), ["You approved this", "Iris is stopped, so this waits until you press Resume.", "stop"]);
  assert.equal(answer({ c: request([act(1, "archive", 1, "held")]), entries: {} }, "looks").settings, true);
  // The engine says that a change has no way back: no Undo.
  assert.deepEqual(say([one], "", { "l-1": entry("l-1", { can_undo: false }) }), ["You approved this", "Iris made the change at 10:04 AM.", undefined]);
  assert.deepEqual(say([one], "", { "l-1": entry("l-1", { can_undo: false, undo_open: true }) }), ["You approved this", "Iris takes it back now.", undefined]);
  const undone = (a) => ({ ...a, decision: { ...a.decision, state: "undone" } });
  assert.deepEqual(say([undone(one), undone(two)]), ["You undid both", "Your mailbox is as it was.", undefined]);
  assert.deepEqual(say([undone(one), two], "", { "l-2": entry("l-2") }), ["You undid 1 of 2", "Iris made 1 change at 10:04 AM.", "back"]);
  // A failure says why, and how far Iris came.
  const failed = { ...one, decision: { state: "failed", by: "person" } };
  assert.deepEqual(say([failed], "", { "l-1": entry("l-1", { state: "failed", error: "Gmail refused one call.", messages: 412, changed: 12 }) }), ["You approved this", "“Archive 412 mails” did not work: Gmail refused one call. Iris changed 12 of 412 mails.", "back"]);
  // The end of a request without an answer.
  const over = (state, rest) => say([act(1, "archive", 1, state, { decision: { state, by: state === "expired" ? "expiry" : "author" } })], "", {}, rest);
  assert.deepEqual(over("expired", { state: "closed" }), ["This request is over", "It had no answer for 14 days. Nothing changes in your mailbox.", undefined]);
  assert.deepEqual(over("cancelled", { state: "withdrawn", withdrawn_by: "person" }), ["You took this back", "Nothing changes in your mailbox.", undefined]);
  assert.deepEqual(over("cancelled", { state: "withdrawn", withdrawn_by: "author", author: { kind: "agent", name: "Claude Code" } }), ["Claude Code took this back", "Nothing changes in your mailbox.", undefined]);
});

test("while Iris only looks, a change of your mailbox waits, and a change of what Iris says does not", () => {
  assert.equal(looks("observe", [act(1, "close", 0)]), false);
  assert.equal(looks("observe", [act(1, "close", 0), act(2, "archive", 1)]), true);
  // An undo names its entry of the history: Iris does it also while it only looks.
  for (const verb of ["restore", "untrash", "inbox"]) assert.equal(looks("observe", [act(3, verb, 1, "approved", { targets: { ledger: ["l-7"] } })]), false);
  assert.equal(looks("apply", [act(2, "archive", 1)]), false);
  assert.equal(looks(undefined, [act(2, "archive", 1)]), false);
});

test("for each mix of states: an undo only when the engine has one, and no change is lost", () => {
  const STATES = ["approved", "held", "applied", "failed", "undone", "denied"];
  for (let mix = 0; mix < STATES.length ** 3; mix++) {
    const states = [0, 1, 2].map((i) => STATES[Math.floor(mix / STATES.length ** i) % STATES.length]);
    for (const can of [true, false]) {
      const actions = states.map((state, i) => act(i + 1, "archive", 1, state, ["applied", "failed", "undone"].includes(state) ? { ledger: `l-${i + 1}` } : {}));
      const entries = Object.fromEntries(actions.filter((a) => a.ledger).map((a) => [a.ledger, entry(a.ledger, { can_undo: can && a.decision.state !== "undone" })]));
      const a = answer({ c: request(actions), entries }, "", NOW);
      const name = states.join(" ");
      assert.equal(a.yes.length + a.no.length, 3, name);
      assert.equal(a.undo === "stop", states.some((s) => s === "approved" || s === "held"), name);
      assert.equal(a.undo === "back", a.undo !== "stop" && can && states.some((s) => s === "applied" || s === "failed"), name);
      assert.ok(a.title && a.text, name);
    }
  }
});

test("what a rule decided stands apart, and your words belong to their version", () => {
  const rule = act(4, "archive", 1, "applied", { decision: { state: "applied", by: "rule", rule: 1 } });
  const c = request([act(1, "archive", 1), { ...rule }], { revision: 2, comments: [{ revision: 1, text: "Keep the receipts.", at: "" }] });
  c.actions[0].revision = c.actions[1].revision = 2;
  assert.deepEqual([asked(c), ruled(c)].map((l) => l.map((a) => a.n)), [[1], [4]]);
  assert.deepEqual([replied(c), wanted(c)], ["Keep the receipts.", ""]);
  // The page shows each of your words one time: the newest ones above, and all others in their own list.
  const said = (revision, text) => ({ revision, text, at: "2026-11-16T09:00:00Z" });
  const many = { ...c, comments: [said(1, "One"), said(1, "Two"), said(2, "Three"), said(2, "Four")] };
  const rest = (lead, says) => earlier(many, lead, says).map((k) => k.text);
  assert.deepEqual([replied(many), wanted(many)], ["Two", "Four"]);
  assert.deepEqual([rest("Two", "Four"), rest("Two", ""), rest("", "Four"), rest("", "")], [["One", "Three"], ["One", "Three", "Four"], ["One", "Two", "Three"], ["One", "Two", "Three", "Four"]]);
  // While your new words go out, the page shows them, and the engine does not have them yet.
  assert.deepEqual([rest("Two", "Five"), earlier(request([act(1, "archive", 1)]), "", "")], [["One", "Three", "Four"], []]);
  // A request that your rules decided in full still shows its changes.
  assert.deepEqual([asked(request([rule])).length, ruled(request([rule])).length], [1, 0]);
  assert.equal(answer({ c: request([rule]), entries: {} }, "").title, "Your rules answered this");
});

test("each decided change says who decided it and why, also when Iris refused it", () => {
  const no = (by, reason) => act(1, "archive", 1, "denied", { decision: { state: "denied", by, reason } });
  assert.equal(fate(no("person")), "You said no to this");
  assert.equal(fate(no("rule")), "Your rules said no to this");
  assert.equal(fate(no("policy", "No rule allows it.")), "Your rules said no to this: No rule allows it");
  for (const by of ["limit", "engine"]) {
    const c = request([no(by, "The account is gone.")]);
    assert.equal(fate(c.actions[0]), "Iris refused this: The account is gone");
    assert.deepEqual([answer({ c, entries: {} }, "").title, answer({ c, entries: {} }, "").text], ["Iris refused this", "Nothing changes in your mailbox."]);
    // Beside a change that waits for the person, it is not a part of the answer.
    const both = request([act(2, "read", 1), no(by, "")]);
    assert.deepEqual([asked(both), ruled(both)].map((l) => l.map((a) => a.n)), [[2], [1]]);
  }
  assert.equal(answer({ c: request([no("limit"), no("rule")]), entries: {} }, "").title, "This needed no answer from you");
  // Each state but the two that wait has its words, whoever decided.
  for (const state of ["approved", "held", "applied", "failed", "denied", "expired", "cancelled", "undone"])
    for (const by of ["rule", "person", "policy", "limit", "engine", "author", "expiry"]) assert.ok(fate(act(1, "archive", 1, state, { decision: { state, by } })), `${state} by ${by}`);
});

test("the page never says that nothing changed when a rule of the same request changed the mailbox", () => {
  const rule = act(9, "archive", 1, "applied", { decision: { state: "applied", by: "rule", rule: 1 } });
  const person = (state) => act(1, "archive", 1, state, { decision: { state, by: "person" } });
  for (const [a, rest] of [[person("denied"), {}], [person("undone"), {}], [act(1, "archive", 1, "expired", { decision: { state: "expired", by: "expiry" } }), {}], [act(1, "archive", 1, "cancelled", { decision: { state: "cancelled", by: "author" } }), { state: "withdrawn", withdrawn_by: "person" }]]) {
    const text = (actions) => answer({ c: request(actions, rest), entries: {} }, "").text;
    assert.match(text([a]), /Nothing changes in your mailbox|Your mailbox is as it was/);
    assert.doesNotMatch(text([a, rule]), /Nothing changes in your mailbox|Your mailbox is as it was/);
  }
});

test("each argument of a change is in its words", () => {
  const cases = [["correct", { field: "due.date", value: "2026-12-01" }], ["correct", { field: "amount", value: { value: 12, currency: "EUR" } }], ["close", { reason: "paid by card" }], ["label", { label: "Receipts" }], ["defer", { until: "2026-12-01" }], ["other", { colour: "red" }]];
  for (const [verb, args] of cases) {
    const a = act(1, verb, 0, "in_review", { targets: { items: ["c-1"] }, args });
    const all = [asks(a), ...detail(a)].join(" ");
    for (const value of Object.values(args)) assert.ok(all.includes(verb === "defer" ? "Dec 1" : typeof value === "string" ? value : JSON.stringify(value)), all);
  }
  assert.deepEqual(detail(act(1, "correct", 0, "in_review", { args: cases[0][1] })), ["New value: 2026-12-01"]);
});

test("a line of a mail names its sender, and a mail that is gone opens nothing", () => {
  const mail = { id: "m-1", thread: "t-1", date: null, from: { name: "Dana Whitfield", address: "dana@northwind.example" }, subject: null, labels: [] };
  assert.deepEqual([mailLine(mail).title, mailLine(mail).sub, mailLine(mail).face.text], ["Dana Whitfield", "No subject", "DW"]);
  assert.equal(mailLine({ id: "m-1", gone: true }).gone, true);
  assert.equal(thingLine("c-1", null).gone, true);
  assert.equal(some([mailLine(mail), mailLine(mail)], 2), "Dana Whitfield and more");
  assert.equal(some([mailLine(mail)], 1), "Dana Whitfield");
});

test("the page reads at most 200 mails and 200 entries at a time, and finds each one", async () => {
  const asks = [];
  const actions = Array.from({ length: 300 }, (_, i) => act(i + 1, "archive", 5, "applied", { ledger: `l-${(i + 1) * 7}` }));
  const was = globalThis.fetch;
  globalThis.fetch = async (path) => {
    const url = new URL(String(path), "http://local/");
    asks.push(url);
    const json = (body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    if (url.pathname.endsWith("/messages")) {
      const ids = url.searchParams.get("ids").split(",");
      assert.ok(ids.length <= 200);
      return json({ messages: ids.map((id) => ({ id, gone: true })) });
    }
    if (url.pathname.endsWith("/ledger")) {
      const [limit, after] = ["limit", "after"].map((k) => Number(url.searchParams.get(k)));
      assert.ok(limit >= 1 && limit <= 200);
      return json({ entries: Array.from({ length: Math.min(limit, after - 1) }, (_, i) => entry(`l-${after - 1 - i}`)), next: null });
    }
    return json(request(actions));
  };
  try {
    const got = await read("cs-1");
    assert.deepEqual(Object.keys(got.entries).length, 300);
    // You decide each change, so each one shows its first mails.
    assert.deepEqual([...new Set(Object.values(got.lines).map((l) => l.length))], [2]);
    assert.equal(Object.keys(got.lines).length, 300);
    const count = asks.length;
    // The next read of the same version does not read the mails again.
    await read("cs-1", got);
    assert.equal(asks.slice(count).filter((u) => u.pathname.endsWith("/messages")).length, 0);
  } finally {
    globalThis.fetch = was;
  }
});

test("more than 500 decisions go out in batches of the engine", () => {
  assert.deepEqual(batches(Array.from({ length: 1201 }, (_, i) => i)).map((b) => b.length), [500, 500, 201]);
  assert.deepEqual(batches([]), []);
});

test("the author writes a new version and nothing of the old one is left: the page does not say that Iris refused it", () => {
  const c = request([act(1, "archive", 2, "replaced")], { state: "draft" });
  assert.equal(answer({ c, entries: {} }, ""), null);
  assert.equal(title(c), "A change to your mailbox");
});

test("while Iris only looks, only a change of the mailbox waits", () => {
  const mine = (n, verb, state) => act(n, verb, 1, state, { decision: { state, by: "person" } });
  const said = (...actions) => answer({ c: request(actions), entries: {} }, "looks");
  assert.match(said(mine(1, "archive", "approved")).text, /^Iris only looks now, so this waits until/);
  assert.match(said(mine(1, "archive", "approved"), mine(2, "close", "applied")).text, /^Iris only looks now, so 1 change waits until/);
  assert.equal(said(mine(2, "close", "approved")).text, "Iris makes the change now.");
});
