// What the person decided, in words, and what its way back does (client/src/ui/decided.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { load } from "./render.mjs";

const { about, before, decided, nameOf, pageOf, refusal, said, stand, told, wayOf } = await load("/src/ui/decided.ts");
const { PAGES } = await load("/src/ui/places.ts");
const { parse } = await load("/src/ui/route.ts");
const { access } = await load("/src/access.svelte.ts");
access.zone = "Europe/London";
const NOW = new Date("2026-11-17T10:00:00Z");
const post = (path, body = null) => ({ path: `/api/${path}`, body });
const one = (kind, decision, more = {}) => ({ kind, decision, id: "c-1", title: "Lisbon", at: "2026-11-17T09:30:00Z", count: 1, until: null, undone: false, undo: null, ...more });

/** Each decision that the engine can give (crates/iris-api/src/decisions.rs), with its words, its page, and its page after the way back. */
const ALL = [
  [one("item", "close", { undo: post("ledger/l-7/undo") }), "Marked as done", "c-1", "c-1"],
  [one("item", "decline"), "You said no", "c-1", "c-1"],
  [one("item", "defer", { until: "2026-11-20" }), "Moved to Later, until Fri, Nov 20", "c-1", "c-1"],
  [one("item", "correct"), "You corrected it", "c-1", "c-1"],
  [one("item", "skip", { id: "s-3" }), "Skipped", "s-3", "s-3"],
  [one("item", "mute", { id: "v-3" }), "Muted", "v-3", "v-3"],
  [one("item", "dismiss", { id: "f-3" }), "Removed from your brief", "f-3", "f-3"],
  [one("sender", "accept", { id: "p-3" }), "Accepted", "p-3", "p-3"],
  [one("sender", "decline", { id: "p-3" }), "Ignored", "p-3", "p-3"],
  [one("sender", "trust", { id: "p-3" }), "You said that this sender is safe", "p-3", "p-3"],
  [one("change", "deny", { id: "cs-3" }), "You said no", "cs-3", "cs-3"],
  [one("change", "deny", { id: "cs-3", count: 1200 }), "You said no to 1,200 changes", "cs-3", "cs-3"],
  [one("change", "withdraw", { id: "cs-3" }), "You ended the request", "cs-3", "cs-3"],
  [one("topic", "accept", { id: "g-3" }), "You made this topic", "g-3", "g-3"],
  [one("topic", "decline", { id: "g-3" }), "You said no to this topic", "g-3", "g-3"],
  [one("rule", "accept", { id: "rp-3", undo: post("policy/remove", { version: 4, id: 9 }) }), "You made this rule", "rule/9", ""],
  [one("rule", "dismiss", { id: "rp-3" }), "You said no to this rule", "", "suggested/3"],
  [one("watch", "close", { id: "w-3" }), "You stopped this watch", "", "w-3"],
  [one("later", "later", { id: "p-3", until: "2026-11-20" }), "Moved to Later, until Fri, Nov 20", "p-3", "p-3"],
  [one("later", "done", { id: "v-3" }), "Marked as done", "v-3", "v-3"],
  [one("later", "later", { id: "rp-3", until: "2026-11-20" }), "Moved to Later, until Fri, Nov 20", "suggested/3", "suggested/3"],
];

test("each decision of the engine has its words, and opens a page that Iris has", async () => {
  for (const [d, words, page, back] of ALL) {
    assert.deepEqual([said(d), pageOf(d), pageOf(d, true)], [words, page, back], `${d.kind} ${d.decision}`);
    for (const id of [page, back].filter(Boolean)) {
      assert.ok(PAGES.some(([pattern]) => pattern.test(id)), `No page for ${id}`);
      assert.equal(parse(`#/activity/decided/${id}`).page, id);
    }
  }
  // The engine writes these words. A new one needs words here too.
  const engine = await readFile(new URL("../../crates/iris-api/src/decisions.rs", import.meta.url), "utf8");
  const kinds = [...engine.match(/fn sources[\s\S]*?\n}/)[0].matchAll(/^ +"([a-z]+)",$/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set([...ALL.map(([d]) => d.kind), "withdraw"])].sort(), kinds.sort());
});

test("a thing with no name, more things, and a decision that this page does not know have words too", () => {
  assert.deepEqual(["item", "sender", "change", "topic", "rule", "watch", "later"].map((kind) => about(one(kind, "x", { title: null }))), ["A thing", "A sender", "A request", "A topic", "A rule", "A watch", "A thing"]);
  const many = one("item", "close", { count: 12, undo: post("ledger/l-7/undo") });
  assert.deepEqual([about(many), pageOf(many), pageOf({ ...many, undo: null })], ["12 things", "l-7", ""]);
  assert.equal(pageOf(one("topic", "decline", { id: null })), "");
  const strange = one("moon", "howl");
  assert.deepEqual([about(strange), said(strange), !!told(strange).face], ["Lisbon", "You decided “howl”", true]);
});

test("the list has a group for each day, a name for each row, and no row for the way back of a sender", () => {
  const list = [
    one("sender", "reopen", { id: "p-3" }), one("sender", "decline", { id: "p-3", undone: true }), one("item", "close"), one("item", "close"),
    one("topic", "accept", { id: "g-3", at: "2026-11-16T23:59:00Z" }), one("later", "done", { at: "2025-11-09T08:00:00Z" }),
  ];
  const groups = decided(list, NOW);
  assert.deepEqual(groups.map((g) => [g.name, g.things.map((t) => t.sub)]), [["Today", ["Ignored, 9:30 AM", "Marked as done, 9:30 AM", "Marked as done, 9:30 AM"]], ["Yesterday", ["You made this topic, 11:59 PM"]], ["Nov 9, 2025", ["Marked as done, 8:00 AM"]]]);
  const ids = groups.flatMap((g) => g.things.map((t) => t.id));
  assert.equal(new Set(ids).size, 5);
});

test("a row has its button exactly while the engine has a way back that it did not refuse", () => {
  const undo = post("matters/g-3/reopen", { decision: 4 });
  const row = told(one("topic", "decline", { id: "g-3", undo }));
  const press = (state, why = "", way = wayOf(row.d)) => ({ state, why, way, since: 1 });
  const see = (...how) => (({ back, chip, note, sub, calm }) => [back, chip?.text ?? note ?? sub, !!calm])(stand(...how));
  const words = "You said no to this topic, 9:30 AM";
  assert.deepEqual(see(row), ["can", words, false]);
  assert.deepEqual(see(told({ ...row.d, undo: null })), ["", words, false]);
  assert.deepEqual(see(row, press("goes")), ["busy", words, false]);
  assert.deepEqual(see(row, press("runs")), ["", "Iris takes this back now", false]);
  assert.deepEqual(see(row, press("done")), ["", "Taken back", false]);
  assert.deepEqual(see(row, press("done"), true), ["", "Taken back", false]);
  assert.deepEqual(see(row, press("no", "It changed.")), ["", "It changed.", false]);
  assert.deepEqual(see(row, press("lost", "No answer.")), ["can", "No answer.", false]);
  // The engine gives another call now, so the refusal is old. This is also so for another decision in the same second.
  assert.deepEqual(see(row, press("no", "It changed.", "old")), ["can", words, false]);
  assert.deepEqual(see(row, press("done", "", "old")), ["can", words, false]);
  // Somebody else took it back, or the thing is gone. Nobody knows which.
  assert.deepEqual(see(row, undefined, true), ["", "This changed since then, 9:30 AM", true]);
  assert.deepEqual(see(row, press("no", "It changed."), true), ["", "It changed.", true]);
  assert.deepEqual(see(told({ ...row.d, undone: true, undo: null })), ["", "Taken back", false]);
});

test("a refusal is a sentence, and the search in the list goes past the second of the decision", () => {
  assert.equal(refusal("the topic, or one of its items, changed since your answer"), "Iris could not take this back: the topic, or one of its items, changed since your answer.");
  assert.equal(refusal(""), "Iris could not take this back.");
  const d = one("topic", "decline");
  assert.equal(before(d, "2026-11-17T09:30:00.999Z"), false);
  assert.equal(before(d, "2026-11-17T09:30:02Z"), true);
  assert.notEqual(nameOf(d), nameOf({ ...d, decision: "accept" }));
});
