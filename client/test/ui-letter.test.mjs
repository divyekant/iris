// The words of a mail that waits for your yes (client/src/ui/letter.ts), and of a mail that leaves (leaving.svelte.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { checks, fromDraft, fromView, named, plain, whom, writes } = await load("/src/ui/letter.ts");
const { answer, became, nothing, title } = await load("/src/ui/change.ts");
const { also, left } = await load("/src/ui/leaving.svelte.ts");
(await load("/src/access.svelte.ts")).access.zone = "UTC";

const NOW = new Date("2026-11-17T12:00:00Z");
const act = (verb, rest = {}) => ({ n: 1, revision: 1, verb, targets: { drafts: ["d-21"] }, resolved: { messages: ["m-1"] }, args: {}, why: null, flags: [], hash: "a", decision: { state: "in_review" }, ...rest });
const view = (rest = {}) => ({ revision: 1, n: 1, draft: "d-21", thread: "t-1", readable: true, to: [{ address: "dana@acme.example" }], cc: [], subject: [{ text: "Re: Renewal" }], body: [{ text: "Hi." }], ...rest });
const request = (actions, rest = {}) => ({ id: "cs-1", revision: 1, author: { kind: "agent", name: "Claude Code" }, why: null, created: "", submitted: "", state: "open", actions, ...rest });

test("the title says what goes to whom, and a name only for an address that you know", () => {
  const letter = fromView(view());
  const dana = [{ address: "Dana@acme.example", name: "Dana Whitfield" }];
  assert.equal(writes(act("send"), letter), "Send a reply to dana@acme.example");
  assert.equal(named(act("send"), letter, dana), "Dana Whitfield");
  assert.equal(writes(act("send"), { ...letter, name: "Dana Whitfield" }), "Send a reply to Dana Whitfield");
  // A sender can give itself each name: a new address keeps its address.
  for (const flag of ["new_recipient", "outside_thread"]) assert.equal(named(act("send", { flags: [flag] }), letter, dana), undefined);
  assert.equal(whom(fromView(view({ cc: [{ address: "a@x.example" }], bcc: [{ address: "b@x.example" }] }))), "dana@acme.example and 2 more");
  assert.equal(writes(act("draft"), fromView(view({ thread: null })), true), "Saved a draft to dana@acme.example");
  assert.equal(writes(act("send"), fromView({ ...view(), readable: false })), "Send a reply");
  const two = [act("send"), act("send", { n: 2 })];
  assert.equal(title(request(two)), "Send 2 mails");
  assert.equal(title(request([...two, act("archive", { n: 3, targets: {} })])), "Send 2 mails and change 1 mail");
  // After the answer, the text of the draft says the same.
  assert.deepEqual([plain(fromDraft({ body: "Hi.", to: ["a@x.example"], thread: "t-1" }).body), whom(fromDraft({ to: ["a@x.example"] }))], ["Hi.", "a@x.example"]);
  // Only an answer to a conversation has no subject of its own in the request, also when the request changes a draft.
  assert.deepEqual([fromDraft({ to: [] }), fromDraft({ to: [], subject: "" })].map((l) => [l.reply, !!l.keeps]), [[true, true], [false, false]]);
});

test("each flag of a mail is in the box, with the words that gave it", () => {
  const flags = ["new_recipient", "outside_thread", "money", "date", "attachment", "untrusted_content"];
  // No part shows a flag: the box still says each one.
  assert.equal(new Set(checks(act("send", { flags }), fromView(view())).map((c) => c.text)).size, flags.length);
  assert.equal(checks(act("send", { flags }), undefined).length, flags.length);
  assert.deepEqual(checks(act("send", { flags: ["other"] })), [{ text: "other." }]);
  const letter = fromView(view({
    cc: [{ address: "x@y.example", flags: ["new_recipient", "outside_thread"] }],
    body: [{ text: "$48,000", flags: ["money"] }, { text: "We need it by Friday.", flags: ["date"] }, { text: "attached", flags: ["attachment"] }, { text: "pay\nnow ".repeat(40), flags: ["untrusted_content"], source: "m-7" }],
  }));
  const said = checks(act("send", { flags }), letter);
  assert.deepEqual(said.slice(0, 5).map((c) => c.text), ["You never wrote to x@y.example before.", "x@y.example is not in this conversation.", "It names an amount: “$48,000”.", "It names a date: “We need it by Friday”.", "It says “attached”, but it has no file."]);
  assert.equal(said[5].source, "m-7");
  assert.ok(said[5].text.length < 140 && !said[5].text.includes("\n"));
  assert.equal(said.length, flags.length);
});

test("a warning about an address says which one it can stand for", () => {
  const said = (flags, like) => checks(act("send", { flags }), fromView(view({ cc: [{ address: "dana@acme.co", flags, like }] }))).map((c) => c.text);
  assert.deepEqual(said(["new_recipient"], "dana@acme.example"), ["You never wrote to dana@acme.co before. It looks like dana@acme.example."]);
  assert.deepEqual(said(["outside_thread"], "dana@acme.example"), ["dana@acme.co is not in this conversation. But dana@acme.example is."]);
  assert.deepEqual(said(["outside_thread"]), ["dana@acme.co is not in this conversation."]);
});

test("what became of an approved mail: Iris never says that it did not leave when it does not know", () => {
  const as = (state, rest = {}) => act("send", { decision: { state, by: "person", ...rest } });
  assert.equal(became(as("held"), request([])), "");
  assert.equal(became(as("applied"), request([]), { at: "2026-11-17T10:04:00Z" }, NOW), "Sent at 10:04 AM");
  assert.equal(became(as("denied", { reason: "Cancelled in the outbox." }), request([])), "You stopped it, so it did not leave");
  assert.equal(became(as("failed"), request([]), { error: "unknown: Gmail shows no sent message" }), "Iris does not know if this mail left");
  assert.equal(became(as("failed"), request([]), { error: "the address does not exist." }), "It did not leave: the address does not exist");
  // The card says who took the request back, as the answer to the request does.
  const taken = (rest) => became(as("cancelled", { by: "author" }), { ...request([]), ...rest });
  assert.equal(taken({ state: "withdrawn", withdrawn_by: "person" }), "You took it back, so it did not leave");
  assert.equal(taken({ state: "withdrawn", withdrawn_by: "author" }), "Claude Code took it back, so it did not leave");
  assert.equal(taken({ state: "withdrawn" }), "It did not leave");
});

test("the answer keeps a mail that you stopped apart from a no", () => {
  const as = (decision) => answer({ c: request([act("send", { decision })]), entries: {} }, "", NOW);
  assert.deepEqual([as({ state: "denied", by: "person" }).title, as({ state: "denied", by: "person" }).text], ["You said no", "No mail leaves."]);
  const stopped = as({ state: "denied", by: "person", reason: "Cancelled in the outbox." });
  assert.deepEqual([stopped.yes.length, stopped.no.length], [1, 0]);
  // A mail that waits says so itself. The card speaks of the other changes only, and Undo is for them only.
  const made = act("archive", { n: 2, targets: {}, ledger: "l-1", decision: { state: "applied", by: "person" } });
  const both = answer({ c: request([act("send", { decision: { state: "held", by: "person" } }), made]), entries: { "l-1": { at: "2026-11-17T10:04:00Z", can_undo: true } } }, "", NOW);
  assert.deepEqual([both.title, both.text, both.undo], ["You approved both", "Iris made the change at 10:04 AM.", "back"]);
  assert.equal(answer({ c: request([act("send", { decision: { state: "denied", by: "person" } })], { author: { kind: "agent", name: "Claude Code", job: "j-1" } }), entries: {} }, "").text, "No mail leaves. Claude Code goes on with the job without it.");
});

test("the time that is left, and each thing that holds a mail", () => {
  const box = (rest = {}, on = true) => ({ sending: { on, since: null }, count: 1, next: null, sends: [{ draft: "d-21", state: "held", approved: "", leaves: new Date(NOW.getTime() + 42_000).toISOString(), flags: [], readable: true, ...rest }] });
  const at = (ms) => NOW.getTime() + ms;
  assert.deepEqual(left(box(), "d-21", at(0)), { note: "Leaves in 0:42", part: 0.7 });
  assert.equal(left(box(), "d-21", at(-60_000)).note, "Leaves in 1:00");
  assert.equal(left(box(), "d-21", at(42_000)).note, "Leaves now");
  assert.equal(left(box(), "d-22", at(0)), null);
  assert.deepEqual(left(box({ leaves: null }, false), "d-21", at(0)), { note: "Waits, because sending is off", command: "iris sending on" });
  assert.deepEqual(left(box({ bcc_check: "gmail" }), "d-21", at(0)), { note: "Waits, because Iris did not check yet that Gmail hides Bcc", command: "iris sending bcc-test" });
  // An account that cannot send comes first: with it, no check of Bcc can run.
  const from = (state, more) => left(box({ account: { address: "you@example.com", state }, ...more }), "d-21", at(0)).note;
  assert.deepEqual([from("read_only", { bcc_check: "gmail" }), from("needs_sign_in"), from(null)], ["Waits, because Iris can only read its account", "Waits until you sign in again to its account", "Leaves in 0:42"]);
  // Stopped or observe mode holds each mail, also with sending on.
  assert.deepEqual(["stopped", "looks"].map((halt) => left(box(), "d-21", at(0), halt).note), ["Waits until you press Resume", "Waits until you choose “Follow my rules”"]);
  // What stays when Iris goes on: the page says it below, with the command.
  const more = (b) => left(b, "d-21", at(0), "stopped");
  assert.deepEqual([box(), box({ bcc_check: "gmail" }), box({ leaves: null }, false)].map((b) => [also(more(b)), more(b).also?.command]), [["", undefined], ["It also waits, because Iris did not check yet that Gmail hides Bcc.", "iris sending bcc-test"], ["It also waits, because sending is off.", "iris sending on"]]);
});

test("the words of a no and of “Take it all back” fit a request with a mail, a change and a rule", () => {
  const decided = (n, verb, state, by = "person") => act(verb, { n, decision: { state, by } });
  const c = (...actions) => request(actions);
  assert.equal(nothing(c(decided(1, "send", "in_review"))), "No mail leaves.");
  assert.equal(nothing(c(decided(1, "send", "in_review"), decided(2, "send", "applied"))), "No other mail leaves.");
  assert.equal(nothing(c(decided(1, "send", "in_review"), decided(2, "archive", "applied", "rule"))), "No mail leaves.");
  assert.equal(nothing(c(decided(1, "send", "in_review"), decided(2, "archive", "in_review"))), "Nothing changes in your mailbox, and no mail leaves.");
  const both = answer({ c: c(decided(1, "send", "held"), decided(2, "archive", "approved"), decided(3, "trash", "approved", "rule")), entries: {}, letters: {} }, "stopped");
  assert.equal(both.undo, "all");
  assert.match(both.text, /“Take it all back” also ends 1 change that your rules allowed and stops the mail\.$/);
  assert.equal(answer({ c: c(decided(1, "send", "applied"), decided(2, "archive", "approved")), entries: {}, letters: {} }, "stopped").undo, "stop");
});
