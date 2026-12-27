// What stands in Activity, and in which words (client/src/ui/activity.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { load } from "./render.mjs";

const { below, closed, day, did, headline, history, hold, jobs, leaving, once, outbox, reason, step, who } = await load("/src/ui/activity.ts");
const { HELD, left } = await load("/src/ui/leaving.svelte.ts");
const { access } = await load("/src/access.svelte.ts");
const fixtures = await load("/dev/fixtures.ts");
access.zone = "Europe/London";
const NOW = new Date("2026-11-17T10:00:00Z");
const text = (t) => [t.title, t.sub, t.chip?.text].filter(Boolean).join(" | ");
const base = fixtures.ledger.entries.find((e) => e.id === "l-23");
const entry = (more) => ({ ...base, ...more });
const page = (list, sessions) => ({ jobs: list, next: null, sessions });
const job = (n, more = {}) => ({ id: `j-${n}`, goal: `Goal ${n}`, created: "2026-11-16T09:00:00Z", updated: "2026-11-16T09:00:00Z", state: "working", ...more });
const session = (more = {}) => ({ id: "se-1", agent: "iris", state: "running", end: null, exit: null, ended: null, ...more });
const mail = (n, more = {}) => ({ draft: `d-${n}`, state: "held", approved: NOW.toISOString(), leaves: "2026-11-17T10:00:42Z", flags: [], readable: true, to: ["sam@ortiz.example"], cc: [], subject: `Mail ${n}`, ...more });
const box = (sends, on = true) => ({ sending: { on, since: null }, count: sends.length, sends, next: null });

test("a job stands in one group, by what it waits for", () => {
  const open = page(
    [
      job(1, { state: "needs_you", question: "I read it. Pay it now?" }), job(2, { state: "needs_you", question: "Go on?", due: "2026-11-16T09:00:00Z" }),
      job(3), job(4), job(5), job(6),
      job(7, { state: "waiting", wait: { thread: "t-1", until: "2026-11-18T09:00:00Z" } }), job(8, { state: "waiting", wait: { until: "2026-11-17T09:00:00Z" } }),
    ],
    { "j-3": session(), "j-4": session({ agent: "codex" }), "j-5": session({ state: "ended", end: "exit", exit: 1 }), "j-6": session({ agent: "claude-code" }) },
  );
  const done = page([job(9, { state: "done", end: "complete", updated: "2026-11-16T09:00:00Z" }), job(10, { state: "done", end: "cancel", updated: "2026-11-09T09:00:00Z" })]);
  const asks = { ...fixtures.changesets.find((c) => c.id === "cs-79"), author: { kind: "agent", name: "claude-code", job: "j-6" } };
  const got = Object.fromEntries(Object.entries(jobs(open, done, [asks], NOW)).map(([name, rows]) => [name, rows.map(text)]));
  assert.deepEqual(got, {
    // The date that comes first is first. A job that asks to change something waits for you, and is not a second row.
    needs_you: ["Go on? | Goal 2 | 1 day late", "Pay it now? | Goal 1", "Send a mail | Claude Code asks to send it"],
    still: ["Goal 5 | No agent works on it"],
    working: ["Goal 3 | Iris works on it", "Goal 4 | Codex works on it"],
    waiting: ["Goal 7 | Waits for a reply, until tomorrow", "Goal 8 | Waits"],
    done: ["Goal 9 | Done, Yesterday", "Goal 10 | You ended it, Nov 9"],
  });
});

test("each thing has one row, also when a job ends while Iris reads, or the clock of the engine went back", () => {
  // The end has the time of the step before it, and it is still the true one.
  const got = Object.entries(jobs(page([job(1, { state: "needs_you", question: "Go on?" }), job(2)]), page([job(1, { state: "done" })]), [], NOW)).flatMap(([name, rows]) => rows.map((t) => `${name} ${t.id}`));
  assert.deepEqual(got, ["working j-2", "done j-1"]);
  // Property: for any order of the days, each day is one group, and today is the first one. The first change says which day it is.
  const AT = ["2026-11-17T09:00:00Z", "2026-11-16T09:00:00Z", "2026-11-15T09:00:00Z"];
  for (let n = 0; n < 81; n++)
    for (const hidden of [0, 4]) {
      const at = [0, 1, 2, 3].map((k) => AT[Math.floor(n / 3 ** k) % 3]);
      const days = history({ entries: at.map((at, k) => entry({ id: `l-${9 - k}`, at })), next: null }, undefined, hidden, NOW);
      const names = days.map((g) => g.name);
      assert.equal(new Set(names).size, names.length);
      assert.ok(names.indexOf("Today") <= 0);
      assert.equal(names.includes("Today"), at[0] === AT[0] || !!hidden);
      assert.equal(days.flatMap((g) => g.things).length, 4 + (hidden ? 1 : 0));
    }
});

test("a job with two requests is one job in the title", () => {
  const two = fixtures.changesets.filter((c) => ["cs-77", "cs-79"].includes(c.id)).map((c) => ({ ...c, author: { kind: "agent", name: "codex", job: "j-6" } }));
  const asks = jobs(page([job(6), job(1, { state: "needs_you", question: "Go on?" })]), undefined, two, NOW).needs_you;
  assert.equal(asks.length, 3);
  assert.equal(headline(asks, []), "Two jobs wait for you.");
  assert.equal(headline(asks.slice(1), []), "One job waits for you.");
});

test("a change that no job asked for is not in Activity: the brief has it", () => {
  assert.deepEqual(jobs(undefined, undefined, [{ ...fixtures.changesets[0], author: { kind: "triage", name: null, job: null } }], NOW).needs_you, []);
});

test("a mail that leaves counts down, and a mail that waits says why", () => {
  const sends = [mail(1), mail(2, { bcc_check: "gmail", bcc: ["priya@example.com"] }), mail(3, { leaves: "2026-11-17T09:59:59Z", subject: " " }), mail(4, { readable: false, to: undefined, cc: undefined, subject: undefined })];
  const groups = (b) => outbox(b, NOW).map((g) => [g.name, ...g.things.map(text)]);
  assert.deepEqual(groups(box(sends)), [
    ["Leaves soon", "Mail 1 | To sam@ortiz.example | 0:42", "(no subject) | To sam@ortiz.example | Leaves now", "A mail | Iris cannot read this draft | 0:42"],
    ["Waits, because Iris did not check yet that Gmail hides Bcc", "Mail 2 | To sam@ortiz.example and 1 more"],
  ]);
  // With the switch off, no mail leaves, whatever its time says.
  assert.deepEqual(outbox(box(sends, false), NOW).map((g) => [g.name, g.things.length, g.things.some((t) => t.chip)]), [["Waits, because sending is off", 4, false]]);
  assert.deepEqual(outbox(box([]), NOW), []);
});

test("a mail whose account cannot send waits under that reason, apart from the ones that leave", () => {
  const from = (state) => ({ account: { address: "you@example.com", state } });
  const sends = [mail(1, from("read_only")), mail(2, from(null)), mail(3, from("needs_sign_in")), mail(4, from("read_only"))];
  assert.deepEqual(outbox(box(sends), NOW).map((g) => [g.name, ...g.things.map((t) => t.id)]), [["Leaves soon", "d-2"], ["Waits, because Iris can only read its account", "d-1", "d-4"], ["Waits until you sign in again to its account", "d-3"]]);
  // To turn sending on does not send these mails, so they keep their own reason while it is off.
  assert.deepEqual(outbox(box(sends, false), NOW).map((g) => [g.name, ...g.things.map((t) => t.id)]), [["Waits, because Iris can only read its account", "d-1", "d-4"], ["Waits, because sending is off", "d-2"], ["Waits until you sign in again to its account", "d-3"]]);
});

test("while Iris is stopped or only looks, a mail that waits for more says it, also when sending is off", () => {
  const from = (state) => ({ account: { address: "you@example.com", state } });
  const sends = [mail(1, from("read_only")), mail(2, from(null)), mail(3, from("needs_sign_in")), mail(4, { bcc_check: "gmail" })];
  for (const halt of ["stopped", "looks"]) for (const on of [true, false]) {
    const rows = new Map(outbox(box(sends, on), NOW, halt).flatMap((g) => g.things).map((t) => [t.id, t]));
    // One title above the list says that Iris is stopped, and the page says that sending is off.
    assert.equal(new Set([...rows.values()].map((t) => t.why)).size, 1);
    const begins = (id, words) => assert.ok(rows.get(id).sub.startsWith(`${words}. To `), rows.get(id).sub);
    begins("d-1", "Waits, because Iris can only read its account");
    begins("d-3", "Waits until you sign in again to its account");
    begins("d-4", "Waits, because Iris did not check yet that Gmail hides Bcc");
    assert.ok(!rows.get("d-2").sub.includes("Waits"));
  }
  // The title of the group says it when Iris works.
  assert.ok(outbox(box(sends), NOW).every((g) => g.things.every((t) => !t.sub.includes("Waits"))));
});

test("a mail that stopped or left says how and when, also at its place among the mails that wait", () => {
  const past = (n, more) => ({ draft: `d-${n}`, at: "2026-11-17T09:41:00Z", readable: true, to: ["sam@ortiz.example"], cc: ["dana@acme.example"], bcc: [], subject: `Mail ${n}`, ...more });
  const stopped = [past(1, { reason: "Cancelled in the outbox." }), past(2, { reason: "Gmail refused the mail.", at: "2026-11-16T09:41:00Z" }), past(3, { reason: "No answer.", left: "maybe" }), past(4, { reason: "You stopped this mail.", readable: false, to: undefined, cc: undefined, subject: undefined })];
  const groups = closed(stopped, [past(5)], NOW);
  assert.deepEqual(groups.map((g) => [g.name, g.over, ...g.things.map(text)]), [
    ["Stopped", true, "Mail 1 | You stopped it, 9:41 AM. To sam@ortiz.example and 1 more", "Mail 2 | It did not leave, Yesterday. Gmail refused the mail. To sam@ortiz.example and 1 more", "Mail 3 | Iris does not know if it left, 9:41 AM. To sam@ortiz.example and 1 more", "A mail | You stopped it, 9:41 AM. Iris cannot read this draft"],
    ["Sent", true, "Mail 5 | Sent, 9:41 AM. To sam@ortiz.example and 1 more"],
  ]);
  // The row of a mail that leaves while the person looks keeps its place and says it.
  const seen = hold([...outbox(box([mail(5)]), NOW), ...closed([], [], NOW)], [...outbox(box([]), NOW), ...groups]);
  assert.deepEqual([seen.groups.map((g) => [g.name, ...g.things.map(text)])[0], seen.moved], [["Leaves soon", "Mail 5 | Sent, 9:41 AM. To sam@ortiz.example and 1 more"], 1]);
});

test("a mail stands in one group of the Outbox, also when one of the answers is old", () => {
  const past = (n) => ({ draft: `d-${n}`, at: "2026-11-17T09:41:00Z", reason: "Cancelled in the outbox.", readable: true, to: ["sam@ortiz.example"], cc: [], bcc: [], subject: `Mail ${n}` });
  const at = (waits, stopped, sent) => once(outbox(box(waits.map((n) => mail(n))), NOW), closed(stopped.map(past), sent.map(past), NOW)).map((g) => [g.name, ...g.things.map((t) => t.id)]);
  // The person sent a stopped mail again: the list of stopped mails is from before it.
  assert.deepEqual(at([1, 2], [1, 3], [4]), [["Leaves soon", "d-1", "d-2"], ["Stopped", "d-3"], ["Sent", "d-4"]]);
  // It left, and the two other lists are from before it.
  assert.deepEqual(at([1], [1], [1]), [["Stopped"], ["Sent", "d-1"]]);
  // Each mix of the three answers has each mail one time.
  for (let mix = 0; mix < 512; mix++) {
    const list = (n) => [1, 2, 3].filter((d) => (mix >> (3 * n + d - 1)) & 1);
    const all = [list(0), list(1), list(2)];
    const ids = at(...all).flatMap(([, ...rest]) => rest);
    assert.deepEqual([...ids].sort(), [...new Set(all.flat())].sort().map((n) => `d-${n}`), `${mix}`);
  }
});

test("one reason for all mails of a list stands above them, and else each mail that waits says its own", () => {
  const BCC = "Waits, because Iris did not check yet that Gmail hides Bcc";
  /** The words above the rows of the first page of Activity, and the second line of each row. */
  const seen = (rows) => [reason(rows), ...below(rows, reason(rows)).map((t) => t.sub)];
  const mails = [mail(5, { flags: ["money"] }), mail(2, { bcc_check: "gmail" }), mail(1)];
  assert.deepEqual(seen(leaving(box(mails), NOW)), ["", "To sam@ortiz.example. Names an amount of money", "To sam@ortiz.example", `To sam@ortiz.example. ${BCC}`]);
  assert.deepEqual(seen(leaving(box(mails, false), NOW)), ["Waits, because sending is off", "To sam@ortiz.example. Names an amount of money", "To sam@ortiz.example", "To sam@ortiz.example"]);
  assert.deepEqual([seen(leaving(box([mail(1)]), NOW)), seen([])], [["", "To sam@ortiz.example"], [""]]);
  // Only the mails that stand there count: not a new one that waits for a press, and not one that is gone.
  const list = (sends) => [{ name: "outbox", things: leaving(box(sends), NOW) }];
  const held = (was, now) => hold(list(was), list(now)).groups[0].things;
  assert.deepEqual(seen(held([mail(1)], [mail(2, { bcc_check: "gmail" })])), ["", "It does not wait any more"]);
  assert.deepEqual(seen(held([mail(1), mail(2, { bcc_check: "gmail" })], [mail(2, { bcc_check: "gmail" })])), [BCC, "It does not wait any more", "To sam@ortiz.example"]);
  assert.deepEqual(seen(held([mail(1), mail(2, { bcc_check: "gmail" })], [mail(1)])), ["", "To sam@ortiz.example", "It does not wait any more"]);
  // In the full list, a mail with another reason than its title says so until the press that brings it to its group.
  const [soon] = hold(outbox(box([mail(1), mail(3)]), NOW), outbox(box([mail(1, { bcc_check: "gmail" }), mail(3)]), NOW)).groups;
  assert.deepEqual([soon.name, ...below(soon.things, soon.name).map(text)], ["Leaves soon", `Mail 1 | To sam@ortiz.example. ${BCC}`, "Mail 3 | To sam@ortiz.example | 0:42"]);
});

test("while Iris makes no change at all, no mail counts down, and the list says the same as the page of the mail", () => {
  const sends = [mail(1), mail(2, { bcc_check: "gmail" }), mail(3, { leaves: "2026-11-17T09:59:59Z" })];
  for (const [halt, why] of [["stopped", "Waits until you press Resume"], ["looks", "Waits until you choose “Follow my rules”"]])
    for (const on of [true, false]) {
      const rows = leaving(box(sends, on), NOW, halt);
      assert.deepEqual([HELD[halt], reason(rows), below(rows, why).map(text)], [why, why, (on ? [1, 3, 2] : [1, 2, 3]).map((n) => `Mail ${n} | ${n === 2 ? "Waits, because Iris did not check yet that Gmail hides Bcc. " : ""}To sam@ortiz.example`)]);
      // Each mail keeps its group: the one title above all of them moves no row.
      assert.deepEqual(outbox(box(sends, on), NOW, halt).map((g) => g.name), outbox(box(sends, on), NOW).map((g) => g.name));
      assert.equal(headline([], rows), "No mail leaves now.");
      assert.equal(left(box(sends, on), "d-1", NOW.getTime(), halt).note, why);
    }
});

test("after Resume, a mail leaves soon and has no time until its new one is there", () => {
  const sends = box([mail(1, { leaves: "2026-11-17T09:59:59Z" }), mail(2, { bcc_check: "gmail" }), mail(3, { leaves: null })]);
  assert.deepEqual(outbox(sends, NOW, "again").map((g) => [g.name, g.things.map((t) => t.chip?.text)]), [["Leaves soon", ["Soon", "Soon"]], ["Waits, because Iris did not check yet that Gmail hides Bcc", [undefined]]]);
  assert.equal(headline([], leaving(sends, NOW, "again")), "Two mails leave soon.");
  assert.deepEqual([left(sends, "d-1", NOW.getTime(), "again"), reason(leaving(box([mail(1)]), NOW, "again"))], [{ note: "Leaves soon" }, ""]);
  assert.deepEqual(outbox(box([mail(1)], false), NOW, "again").map((g) => g.name), ["Waits, because sending is off"]);
});

test("the title counts what waits and what leaves", () => {
  const asks = (n) => Array.from({ length: n }, (_, i) => ({ id: `j-${i}` }));
  const sends = (b) => leaving(b, NOW);
  assert.equal(headline(asks(3), sends(box([mail(1)]))), "Three jobs wait for you. One mail leaves soon.");
  assert.equal(headline(asks(1), []), "One job waits for you.");
  assert.equal(headline([], sends(box([mail(1), mail(2)]))), "Two mails leave soon.");
  assert.equal(headline([], sends(box([mail(1)], false))), "No mail leaves now.");
  assert.equal(headline([], []), "All is quiet.");
  // What went away while you looked does not count.
  assert.equal(headline([{ id: "j-1", calm: true }], [{ id: "d-1", calm: true }]), "All is quiet.");
});

test("each verb of the changeset schema has words for what Iris did and for what it did not do", async () => {
  const schema = JSON.parse(await readFile(new URL("../../docs/spec/schema/changeset.schema.json", import.meta.url), "utf8"));
  for (const verb of schema.$defs.verb.enum) {
    const e = entry({ verb, args: { label: "L", until: "2026-11-20" } });
    assert.match(did(e), /^[A-Z][^#]+$/, verb);
    assert.doesNotMatch(did(e), /^Did “/, verb);
    assert.notEqual(did(e), did({ ...e, state: "failed" }), verb);
  }
});

test("a change is a sentence with its count, its item or its mail", () => {
  assert.equal(did(entry({ messages: 1 })), "Archived 1 mail");
  assert.equal(did(entry({ messages: 1200, verb: "label", args: { label: "Finance" } })), "Added “Finance” to 1,200 mails");
  assert.equal(did(entry({ verb: "defer", args: { until: "2026-11-20" }, items: 1, title: "Pay Acme" })), "Moved “Pay Acme” to Later, until Fri, Nov 20");
  assert.equal(did(entry({ verb: "close", items: 2, title: "x" })), "Marked 2 things as done");
  assert.equal(did(entry({ verb: "draft", mail: { subject: "Q4", to: null, recipients: 0 } })), "Wrote the draft “Q4”");
  assert.equal(did(entry({ verb: "draft", change: true, undo_of: "l-1", mail: null })), "Brought back the old text of a draft");
  // A subject is text: no sign in it has a meaning.
  assert.equal(did(entry({ verb: "close", items: 1, title: "$& and # and $1" })), "Marked “$& and # and $1” as done");
  assert.equal(did(entry({ verb: "label", args: { label: "# 1" }, messages: 2 })), "Added “# 1” to 2 mails");
  assert.equal(did(entry({ verb: "fold", messages: 2 })), "Did “fold” for 2 mails");
});

test("who decided: the rule with the name of that day, or the person", () => {
  const agent = { kind: "agent", name: "claude-code", job: "j-4", goal: "Pay" };
  const by = (rule, reason) => who(entry({ decided_by: "rule", rule, reason }));
  assert.equal(by(5, "Rule 5 (Old (shop) letters) allows archive."), "Your rule “Old (shop) letters”");
  assert.equal(by(5, null), "Your rule 5");
  assert.equal(who(entry({ author: agent, decided_by: "person" })), "You approved it");
  assert.equal(who(entry({ author: agent, decided_by: null })), "Claude Code did this");
  assert.equal(who(entry({})), "You did this");
  assert.equal(who(entry({ undo_of: "l-3" })), "Undo of an earlier change");
});

test("each state of a change has its own row", () => {
  const row = (more) => text(step(entry({ messages: 12, changed: 12, ...more })));
  assert.equal(row({}), "Archived 12 mails | You did this, 10:05 AM");
  assert.equal(row({ state: "writing" }), "Archive 12 mails | Iris does this now");
  assert.equal(row({ state: "failed", changed: 3 }), "Archive 12 mails | 3 of 12 mails changed, 10:05 AM | Failed");
  assert.equal(row({ undo_open: true }), "Archived 12 mails | Iris undoes this now");
  assert.equal(row({ state: "undone" }), "Archived 12 mails | You did this, 10:05 AM | Undone");
  assert.equal(row({ returned: 2 }), "Archived 12 mails | 2 of 12 mails went back, 10:05 AM");
  // What Iris could not confirm comes before each other state.
  for (const state of ["failed", "undone"]) assert.match(row({ state, unknown: 1, undo_open: true }), /Iris could not confirm 1 mail, 10:05 AM \| Check it$/);
  assert.equal(row({ undo_of: "l-1", verb: "inbox", skipped: 12, tried: 12 }), "Move 12 mails to your inbox | Undo of an earlier change, 10:05 AM | Nothing changed");
  const send = { verb: "send", mail: { subject: "Re: Lake", to: "sam@ortiz.example", recipients: 3 } };
  assert.equal(row(send), "Re: Lake | To sam@ortiz.example and 2 more, 10:05 AM | Sent");
  assert.equal(row({ ...send, mail: null }), "Sent a mail | You did this, 10:05 AM | Sent");
  assert.equal(row({ ...send, messages: 1, changed: 0, state: "failed" }), "Re: Lake | 0 of 1 mail changed, 10:05 AM | Failed");
});

test("a day has one name, in the zone of the owner", () => {
  assert.deepEqual(["2026-11-17T00:10:00Z", "2026-11-16T23:50:00Z", "2026-11-13T09:00:00Z", "2025-11-09T09:00:00Z", "2026-11-18T01:00:00Z"].map((at) => day(at, NOW)), ["Today", "Yesterday", "Fri, Nov 13", "Nov 9, 2025", "Today"]);
  access.zone = "America/Los_Angeles";
  assert.equal(day("2026-11-17T05:00:00Z", NOW), "Yesterday");
  access.zone = "Europe/London";
  const got = history(fixtures.ledger, undefined, 4, NOW);
  assert.deepEqual(got.map((g) => [g.name, g.things.length]), [["Today", 5], ["Yesterday", 3], ["Sun, Nov 15", 2], ["Sat, Nov 14", 1]]);
  assert.equal(text(got[0].things[4]), "4 things hidden from your brief | By your rules");
  // What the rules hide is of now, also on a day with no change.
  assert.deepEqual(history({ entries: [entry({})], next: null }, undefined, 1, NOW).map((g) => g.name), ["Today", "Sun, Nov 15"]);
  assert.deepEqual(history(undefined, undefined, 0, NOW), []);
});

test("a job that ended stands with the changes of its day, by the time of its end", () => {
  const done = page([
    job(3, { state: "done", end: "complete", updated: "2026-11-17T09:30:00Z" }), job(9, { state: "done", end: "cancel", updated: "2026-11-17T08:30:00Z" }),
    job(1, { state: "done", end: "complete", updated: "2026-11-16T09:00:00Z" }),
  ]);
  const steps = { entries: [["l-2", "2026-11-17T09:00:00Z"], ["l-1", "2026-11-15T09:00:00Z"]].map(([id, at]) => entry({ id, at })), next: null };
  assert.deepEqual(history(steps, done, 0, NOW).map((g) => [g.name, ...g.things.map((t) => t.id)]), [["Today", "j-3", "l-2", "j-9"], ["Yesterday", "j-1"], ["Sun, Nov 15", "l-1"]]);
  assert.deepEqual(history(undefined, done, 0, NOW)[0].things.map(text), ["Goal 3 | Job done, 9:30 AM", "Goal 9 | You ended this job, 8:30 AM"]);
});

test("the days have no hole: a row shows only when each newer row is there too", () => {
  // Property: for any two lists that come in parts, the rows are the newest ones of all of them.
  const at = (n) => new Date(NOW.getTime() - n * 3_600_000).toISOString();
  for (let mix = 0; mix < 128; mix++)
    for (const part of [1, 2, 3, 7]) {
      const kind = Array.from({ length: 7 }, (_, n) => (mix >> n) & 1);
      const all = kind.map((k, n) => (k ? job(n, { state: "done", end: "complete", updated: at(n) }) : entry({ id: `l-${n}`, at: at(n) })));
      const of = (k) => all.filter((_, n) => kind[n] === k);
      const next = (k) => (of(k).length > part ? "more" : null);
      const got = history({ entries: of(0).slice(0, part), next: next(0) }, { jobs: of(1).slice(0, part), next: next(1) }, 0, NOW).flatMap((g) => g.things.map((t) => t.id));
      assert.deepEqual(got, all.slice(0, got.length).map((t) => t.id));
      assert.ok(got.length >= Math.min(part, 7));
    }
  // Property: for any clock of the engine and any parts, one more part only adds rows below, and at the end each row is there.
  for (let mix = 0; mix < 4 ** 6; mix += 5) {
    const hour = (k) => Math.floor(mix / 4 ** k) % 4;
    const entries = [0, 1, 2, 3].map((k) => entry({ id: `l-${9 - k}`, at: at(12 * hour(k) - 6) }));
    const ends = [0, 1, 2].map((n) => 12 * n - 6 + 6 * (hour(n + 3) % 3)).sort((a, b) => a - b).map((h, n) => job(n, { state: "done", end: "complete", updated: at(h) }));
    let was = [];
    for (let n = 1; n <= 4; n++) {
      const days = history({ entries: entries.slice(0, n), next: n < 4 ? "more" : null }, { jobs: ends.slice(0, n), next: n < 3 ? "more" : null }, 0, NOW);
      const got = days.flatMap((g) => g.things.map((t) => `${g.name} ${t.id}`));
      assert.deepEqual(got.slice(0, was.length), was);
      assert.equal(new Set(days.map((g) => g.name)).size, days.length);
      was = got;
    }
    assert.equal(was.length, 7);
  }
});

test("the list does not move: a row keeps its place, and a new thing waits", () => {
  // Property: for any two states of the engine, the list has the same rows in the same groups. `news` counts the new rows, and
  // `moved` the rows whose group is another one now. So the button is there when the list is not the one of now.
  const was = [{ name: "Today", things: [{ id: "hidden", title: "4 things hidden from your brief", sub: "By your rules" }] }];
  const [now] = hold(was, [], () => true).groups[0].things;
  assert.deepEqual([now.title, now.calm], ["Nothing is hidden from your brief now", true]);
  let seed = 7;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const state = () => {
    const out = ["A", "B", "C"].map((name) => ({ name, things: [], ...(name === "A" && { asks: true }) }));
    for (let id = 0; id < 9; id++) if (any(3)) out[any(3)].things.push({ id: `j-${id}`, title: `T${id}`, sub: String(any(99)) });
    return out;
  };
  const ids = (groups) => groups.map((g) => g.things.map((t) => t.id));
  for (let round = 0; round < 300; round++) {
    const [was, now] = [state(), state()];
    const here = new Map(now.flatMap((g) => g.things.map((t) => [t.id, t])));
    const cut = (id, group) => id === "j-0" || group === "C";
    const { groups, news, moved } = hold(was, now, cut);
    const place = (groups, id) => groups.find((g) => g.things.some((t) => t.id === id))?.name;
    assert.equal(moved, ids(was).flat().filter((id) => here.has(id) && place(was, id) !== place(now, id)).length);
    assert.deepEqual(ids(groups), ids(was));
    assert.equal(news, [...here.keys()].filter((id) => !ids(was).flat().includes(id)).length);
    for (const [g, group] of groups.entries())
      for (const [n, t] of group.things.entries()) {
        // A thing that does not ask any more is quiet between those that do.
        if (here.has(t.id)) group.asks && place(now, t.id) !== "A" ? assert.deepEqual(t, { ...here.get(t.id), calm: true }) : assert.ok(t === here.get(t.id));
        else if (cut(t.id, group.name)) assert.ok(t === was[g].things[n]);
        else assert.deepEqual([t.calm, t.chip, t.sub], [true, undefined, "This job ended"]);
      }
  }
  // A job that asks with a request has another row, and its old one says so.
  const job = [{ name: "jobs", things: [{ id: "j-1", title: "T", sub: "Iris works on it" }] }];
  const asks = hold(job, [{ name: "asks", asks: true, things: [{ id: "cs-4", title: "R", sub: "", job: "j-1" }] }]);
  assert.deepEqual([asks.groups[0].things[0].sub, asks.news], ["It waits for you now", 1]);
  const [mail] = hold([{ name: "outbox", things: [{ id: "d-1", title: "M", sub: "To x" }] }], []).groups[0].things;
  assert.equal(mail.sub, "It does not wait any more");
});

test("a mail that leaves says how each address gets it, and its first warning", () => {
  const at = new Date("2026-11-17T10:00:00Z");
  const sub = (more) => outbox({ sending: { on: true, since: null }, count: 1, next: null, sends: [{ draft: "d-1", state: "held", approved: at.toISOString(), leaves: "2026-11-17T10:00:42Z", flags: [], readable: true, to: [], cc: [], subject: "Hi", ...more }] }, at)[0].things[0].sub;
  assert.equal(sub({ to: ["a@x.example"], cc: ["b@x.example"], bcc: ["c@x.example"] }), "To a@x.example and 2 more");
  assert.equal(sub({ cc: ["b@x.example"] }), "Cc b@x.example");
  assert.equal(sub({ bcc: ["c@x.example", "d@x.example"] }), "Bcc c@x.example and 1 more");
  assert.equal(sub({}), "To nobody");
  assert.equal(sub({ to: ["a@x.example"], flags: ["attachment"] }), "To a@x.example. Mentions an attachment");
  assert.equal(sub({ to: ["a@x.example"], flags: ["money", "new_recipient", "date"] }), "To a@x.example. Goes to an address you never wrote to, and 2 more warnings");
  assert.equal(sub({ to: ["a@x.example"], flags: ["money", "date"] }), "To a@x.example. Names an amount of money, and 1 more warning");
});
