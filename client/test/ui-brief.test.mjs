// Which things stand in the brief, and in which group (client/src/ui/brief.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { arrange, beyond, groups, headline, needs, NOTHING, sum } = await load("/src/ui/brief.ts");
const { access } = await load("/src/access.svelte.ts");
const fixtures = await load("/dev/fixtures.ts");
access.zone = "Europe/London";
const NOW = new Date("2026-11-16T09:05:00Z");
const DAY = 86_400_000;

const section = (...items) => ({ count: items.length, items });
const empty = { you_owe: section(), owed_to_you: section(), conversations: section(), records: {}, feed: section(), signals: section(), strangers: section(), hostile: 0, not_understood: 0 };
const dana = { kind: "sender", sender: "p-42", name: "Dana Whitfield", address: "dana@northwind.example" };
const you = { kind: "self" };
const src = (thread) => [{ message: `m-${thread}`, thread: `t-${thread}`, role: "origin", quote: "q" }];
const todo = (n, more = {}) => ({ id: `c-${n}`, form: "commitment", status: "open", title: `Task ${n}`, direction: "you_owe", counterparty: dana, sources: src(n), created: "2026-11-10T09:00:00Z", ...more });
/** What the person set aside, as the brief gives it: the first day is first. */
const setAside = (...things) => ({ count: things.length, things: things.map(([id, until, title = `Task ${id.slice(2)}`]) => ({ id, title, until, since: null })).sort((a, b) => (a.until < b.until ? -1 : 1)), next: null, away: {} });
const talk = (n, more = {}) => ({ id: `v-${n}`, form: "conversation", status: "active", title: `Talk ${n}`, thread: `t-${n}`, participants: [you, dana], latest: { at: "2026-11-15T09:00:00Z", from: dana, snippet: "Are you there?" }, sources: src(n), created: "2026-11-15T09:00:00Z", ...more });
const alert = (n, more = {}) => ({ id: `s-${n}`, form: "signal", status: "active", title: `Alert ${n}`, kind: "security", issuer: { kind: "sender", sender: "p-9", name: "Example Bank" }, sources: src(n), created: "2026-11-16T08:00:00Z", ...more });
const mail = (n, more = {}) => ({ id: `m-${n}`, thread: `t-${n}`, received: "2026-11-16T08:12:00Z", from: { name: "Harbor Clinic", address: "desk@clinic.example" }, subject: `Subject ${n}`, labels: [], ...more });
const gate = (...senders) => ({ count: senders.length, senders, next: null });
const job = (n, more = {}) => ({ id: `j-${n}`, goal: `Goal ${n}`, created: "2026-11-16T08:00:00Z", updated: "2026-11-16T08:00:00Z", state: "needs_you", ...more });
const person = (n, items, more = {}) => ({ id: `p-${n}`, name: `Person ${n}`, address: `p${n}@x.example`, count: items.length, items, ...more });

/** The groups as text: the name, then the pages that its rows open. */
const seen = (sources, now = NOW) => Object.fromEntries(groups({ brief: empty, ...sources }, now).map((g) => [g.name, g.things.map((t) => t.id).join(" ")]));
const all = (sources, now = NOW) => groups({ brief: empty, ...sources }, now).flatMap((g) => g.things);
const row = (id, sources, now = NOW) => all(sources, now).find((t) => t.id === id);

test("the fixtures: each group, its rows and their words", () => {
  const { brief, status, policy, matters, notices, watches, changesets } = fixtures;
  const got = groups({ brief, status, policy, matters, notices: { count: notices.length, notices }, watches, changes: changesets, questions: [fixtures.jobs["j-14"]] }, NOW);
  assert.deepEqual(got.map((g) => g.name), ["Iris needs you", "Now", "Just in", "Can wait", "You wait for", "Iris suggests", "To read"]);
  const text = Object.fromEntries(got.map((g) => [g.name, g.things.map((t) => `${t.title} | ${t.sub}${t.chip ? ` | ${t.chip.text}` : ""}`)]));
  assert.equal(text.Now[0], "Login code for Example Bank | Ends at 9:15 AM");
  assert.ok(text.Now.includes("Review contract section 4 | Dana Whitfield. Draft ready | Tomorrow"), JSON.stringify(text.Now));
  assert.ok(text["Can wait"].includes("Pay invoice | Example Cloud Billing, 312.77\u00a0USD | Dec 3"), JSON.stringify(text["Can wait"]));
  assert.ok(text["Can wait"].includes("Dinner on Thursday? | Sam Ortiz: Are you free for dinner on Thursday?"));
  assert.deepEqual(text["You wait for"], ["SDK examples | Alex Chen. Reminder ready", "Release notes | Alex Chen. Reminder ready"]);
  // No row is there two times, and each row opens a page of its own.
  const ids = got.flatMap((g) => g.things.map((t) => t.id));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(got.every((g) => g.count === g.things.length && !g.rest.length));
});

test("late or due in two days is now, the rest can wait, and the first date comes first", () => {
  const due = (n, date) => todo(n, { due: { date, strict: false } });
  const brief = { ...empty, you_owe: section(todo(1), due(2, "2026-11-19"), due(3, "2026-11-18"), due(4, "2026-11-12"), due(5, "2026-11-16")), conversations: section(talk(6)) };
  assert.deepEqual(seen({ brief }), { Now: "c-4 c-5 c-3", "Can wait": "c-2 c-1 v-6" });
  // Yellow says late or today. What another person owes you is never yellow: you did nothing wrong.
  assert.deepEqual(["c-4", "c-5", "c-3"].map((id) => row(id, { brief }).chip), [{ text: "4 days late", tone: "late" }, { text: "Today", tone: "soon" }, { text: "Wednesday" }]);
  const owed = { ...todo(7), direction: "owed_to_you", owner: dana, counterparty: you, due: { date: "2026-11-12", strict: false } };
  assert.deepEqual(row("c-7", { brief: { ...empty, owed_to_you: section(owed) } }).chip, { text: "4 days late" });
});

test("a code is first until its time is over, then it is not there, and the newest code is the first one", () => {
  // The newest mail is over before the others, because a mail can say its own time. And Iris read it first, because it read the newest thread first.
  const code = (n, expires) => alert(n, { kind: "code", code: "482913", expires, created: `2026-11-16T09:04:0${n === 2 ? 0 : n}Z` });
  const mailed = { "s-1": "2026-11-16T09:00:00Z", "s-2": "2026-11-16T09:03:00Z", "s-3": "2026-11-16T08:49:00Z" };
  const brief = { ...empty, signals: { ...section(code(1, "2026-11-16T09:15:00Z"), code(2, "2026-11-16T09:06:00Z"), code(3, "2026-11-16T09:04:00Z"), alert(4, { kind: "delivery" })), mailed }, you_owe: section(todo(5, { due: { date: "2026-11-01", strict: true } })) };
  assert.deepEqual(seen({ brief }), { Now: "s-2 s-1 c-5", "To read": "s-4" });
  assert.deepEqual(row("s-1", { brief }), { id: "s-1", title: "Example Bank code", sub: "Ends at 9:15 AM", face: { text: "EB", square: true }, code: "482913" });
  assert.deepEqual(seen({ brief }, new Date("2026-11-16T09:20:00Z")), { Now: "c-5", "To read": "s-4" });
  // The same for security alerts. They stand between the notices, by the dates of the mails.
  const alerts = { ...section(alert(1, { created: "2026-11-16T09:04:09Z" }), alert(2, { created: "2026-11-16T09:04:00Z" })), mailed: { "s-1": "2026-11-15T09:00:00Z", "s-2": "2026-11-16T09:00:00Z" } };
  assert.deepEqual(seen({ brief: { ...empty, signals: alerts }, notices: { count: 1, notices: [told(3)] } }), { "Just in": "s-2 n-3 s-1" });
});

test("one mail is one row, and its notice moves the row up", () => {
  const brief = { ...empty, you_owe: section(todo(1), todo(2, { due: { date: "2026-11-16", strict: false } })), conversations: section(talk(1), talk(3), talk(4)) };
  assert.deepEqual(seen({ brief }), { Now: "c-2", "Can wait": "c-1 v-3 v-4" });
  const notice = (n, thread, more = {}) => ({ id: `n-${n}`, rule: 7, rule_name: "r", title: "Harbor Clinic", text: `Subject ${thread}`, created: "2026-11-16T08:13:00Z", message: mail(thread), ...more });
  const watch = (n, thread, more = {}) => ({ id: `w-${n}`, text: "visa", created: "2026-11-10T09:00:00Z", state: "arrived", arrived: "2026-11-16T08:30:00Z", message: mail(thread, { received: "2026-11-16T08:29:00Z" }), ...more });
  const list = [notice(1, 1), notice(2, 2), notice(3, 9), notice(5, 8, { job: "j-1" })];
  const sources = { brief, questions: [], notices: { count: 4, notices: list }, watches: [watch(1, 3), watch(2, 9), watch(3, 7, { state: "waits", message: null }), watch(4, 0, { message: null })] };
  // t-1 and t-3 go up. t-2 is due today, so it stays in "Now". t-9 came with a watch and a notice: one row.
  assert.deepEqual(seen(sources), { Now: "j-1 c-2", "Just in": "w-4 v-3 w-2 c-1", "Can wait": "v-4" });
  assert.deepEqual(["c-1", "c-2", "v-3", "w-2", "v-4"].map((id) => row(id, sources).told), [["n-1"], ["n-2"], ["w-1"], ["w-2", "n-3"], undefined]);
  assert.equal(row("w-2", sources).sub, "Harbor Clinic, 8:29 AM");
  assert.equal(row("w-4", sources).title, "A mail with “visa” came");
  // Two mails of one conversation that is not in the brief: each one can say something else.
  const two = [notice(1, 9), notice(2, 9, { text: "Another subject", message: mail(9, { id: "m-other" }) }), notice(3, 9)];
  assert.deepEqual(all({ notices: { count: 3, notices: two } }).map((t) => [t.id, t.title, t.told]), [["n-1", "Subject 9", ["n-1", "n-3"]], ["n-2", "Another subject", ["n-2"]]]);
});

test("what others owe the person is a row of its own, and a new mail of the same thread shows above it", () => {
  const owed = { ...todo(1), direction: "owed_to_you", owner: dana, counterparty: you };
  const brief = { ...empty, owed_to_you: section(owed), conversations: section(talk(1)) };
  assert.deepEqual(seen({ brief }), { "Can wait": "v-1", "You wait for": "c-1" });
  const notice = { id: "n-1", rule: 1, rule_name: "", title: "Dana", text: "The examples", created: "2026-11-16T09:00:00Z", message: mail(1) };
  assert.deepEqual(seen({ brief, notices: { count: 1, notices: [notice] } }), { "Just in": "v-1", "You wait for": "c-1" });
  assert.deepEqual(seen({ brief: { ...brief, conversations: section() }, notices: { count: 1, notices: [notice] } }), { "Just in": "n-1", "You wait for": "c-1" });
});

test("a new sender of today is just in, the others can wait", () => {
  const today = talk(1, { latest: { at: "2026-11-16T07:55:00Z", from: dana, snippet: "s" } });
  const senders = [person(1, [today]), person(2, [todo(2, { due: { date: "2026-11-20", strict: false } })]), person(3, [], { name: null }), person(4, [], { latest: "2026-11-16T09:01:00Z", known_as: "sam@x.example" })];
  const sources = { brief: { ...empty, conversations: section(today), gate: gate(...senders) } };
  // The conversation of a new sender is in the row of the sender.
  assert.deepEqual(seen(sources), { "Just in": "p-4 p-1", "Can wait": "p-2 p-3" });
  assert.deepEqual(["p-1", "p-2", "p-3", "p-4"].map((id) => { const { title, sub, chip, face } = row(id, sources); return [title, sub, chip?.text, face.tone]; }), [
    ["Person 1", "New sender. Talk 1", undefined, "new"], ["Person 2", "New sender. Task 2", "Friday", "new"], ["p3@x.example", "New sender", undefined, "new"], ["Person 4", "A new address, 9:01 AM", undefined, "new"],
  ]);
});

test("a job asks now, and a job that no agent works on waits for its date", () => {
  const sources = {
    brief: { ...empty, you_owe: section(todo(1, { due: { date: "2026-11-10", strict: false } })) },
    questions: [job(1, { question: "The invoice says 2,400 EUR, but v2.1 of the quote said 2,150 EUR. Pay it, or ask Brightline?", due: "2026-11-30T12:00:00Z" }), job(2, { question: "Which tax year?" })],
    idle: [{ job: job(3, { due: "2026-11-17T12:00:00Z" }), said: "" }, { job: job(4), said: "" }],
  };
  assert.deepEqual(seen(sources), { Now: "j-2 c-1 j-3 j-1", "Can wait": "j-4" });
  // The questions are read a moment after the jobs that no agent works on, and j-4 asks now.
  assert.deepEqual(seen({ ...sources, questions: [...sources.questions, job(4, { question: "Which bank?" })] }), { Now: "j-2 j-4 c-1 j-3 j-1" });
  assert.deepEqual([row("j-2", sources).title, row("j-2", sources).sub, row("j-3", sources).sub, row("j-1", sources).title], ["Which tax year?", "Goal 2", "No agent works on it", "Pay it, or ask Brightline?"]);
  // The question of Iris is the same for each job, so the row says which job it is.
  const due = { questions: [job(5, { question: "The due date passed. Answer to go on, or end the job." })] };
  assert.deepEqual([row("j-5", due).title, row("j-5", due).sub], ["Goal 5", "The due date passed"]);
  // The notice of the job is the row when the question is not there: the questions did not load, or they came a moment before the job asked.
  const notices = { count: 1, notices: [{ id: "n-1", rule: null, job: "j-7", rule_name: "Job question", title: "j-7", text: "Goal 7", created: "2026-11-16T08:00:00Z", message: null }] };
  assert.deepEqual(all({ notices }).map((t) => [t.id, t.title, t.sub]), [["j-7", "Goal 7", "This job needs your answer"]]);
  assert.deepEqual(all({ notices, questions: [job(1, { question: "Now?" })] }).map((t) => t.id), ["j-1", "j-7"]);
  assert.deepEqual(all({ notices, questions: [], idle: [{ job: job(7), said: "" }] }).map((t) => t.sub), ["No agent works on it"]);
  assert.deepEqual(all({ notices, questions: [job(7, { question: "Which year?" })] }).map((t) => [t.id, t.title]), [["j-7", "Which year?"]]);
});

test("an approval says what it does, and who asks", () => {
  const action = (n, verb, messages, more = {}) => ({ n, revision: 1, verb, args: {}, targets: {}, resolved: { messages }, decision: { state: "in_review" }, ...more });
  const change = (n, author, actions, more = {}) => ({ id: `cs-${n}`, revision: 1, author, why: null, created: "", submitted: "", state: "open", actions, ...more });
  const agent = { kind: "agent", name: "Claude Code" };
  const text = (parts) => parts.map((t) => ({ text: t }));
  const draft = { revision: 1, n: 1, draft: "d-1", thread: null, readable: true, to: [{ address: "bookings@hotel.example" }], cc: [], subject: text(["Stay on ", "November 20"]), body: [] };
  const changes = [
    change(1, { kind: "triage" }, [action(1, "archive", ["m-1", "m-2"]), action(2, "label", ["m-2", "m-3"])]),
    change(2, agent, [action(1, "send", [])], { drafts: [draft] }),
    change(3, agent, [action(1, "send", [])]),
    change(4, agent, [action(1, "trash", ["m-1"])]),
    change(5, agent, [action(1, "trash", ["m-1"], { decision: { state: "rejected" } })]),
  ];
  assert.deepEqual(all({ changes }).map((t) => `${t.id} ${t.title} | ${t.sub}`), [
    "cs-1 Tidy 3 mails in your inbox | Iris asks to archive and label them",
    "cs-2 Send a mail to bookings@hotel.example | Claude Code wrote “Stay on November 20”",
    "cs-3 Send a mail | Claude Code asks to send it",
    "cs-4 Move to the trash 1 mail | Claude Code asks",
  ]);
});

test("trouble is first, and says what stops", () => {
  const account = { id: 2, address: "you@example.com", provider: "gmail", state: "needs_sign_in" };
  const file = (state, more = {}) => ({ mode: "apply", version: 3, next_id: 1, rules: [], error: null, file: { state, ...more } });
  const rows = (sources) => groups({ brief: empty, ...sources }, NOW).flatMap((g) => g.things.map((t) => `${g.name}: ${t.id}: ${t.title} | ${t.sub}`));
  assert.deepEqual(rows({ status: { accounts: [account], model: false, waits_model: 412 } }), [
    "Iris needs you: account/2: Sign in to Gmail again | you@example.com gets no new mail", "Iris needs you: model: Choose what reads your mail | Without it, Iris cannot read 412 mails",
  ]);
  assert.deepEqual(rows({ status: { accounts: [], model: true, waits_model: 1 } }), ["Iris needs you: model: Say how much Iris may spend | 1 new mail waits for your answer"]);
  // Property: a mail that waits for money always has its row. Only the person can end that, whatever the model does.
  // A mail that waits only for the next try of the model is not in the count, so it makes no row.
  for (const model_retry_at of [undefined, "2026-11-16T09:10:00Z"]) for (const model_fails of [undefined, true])
    for (const waits_model of [0, 1]) assert.deepEqual(rows({ status: { accounts: [], model: true, waits_model, model_retry_at, model_fails } }).length, waits_model);
  assert.deepEqual(rows({ status: { accounts: [], model: false, waits_model: 0 }, policy: file("same") }), []);
  assert.deepEqual(rows({ policy: file("invalid", { error: { line: 14, message: "x" } }) }), ["Iris needs you: rules: The file with your rules has a mistake | Line 14. Iris uses the old rules"]);
  assert.deepEqual(rows({ policy: file("changed") }), ["Iris needs you: rules: Your rules changed outside Iris | Say yes or no to the change"]);
  assert.deepEqual(rows({ policy: file("missing") }), ["Iris needs you: rules: The file with your rules is missing | Iris uses the old rules"]);
  assert.deepEqual(rows({ policy: { ...file("missing"), version: null } }), []);
  assert.deepEqual(rows({ brief: { ...empty, unconfirmed: { messages: 1, waiting: 1, entries: [] } } }), ["Iris needs you: check: Check 2 mails in your mailbox | Iris could not confirm a change"]);
  // The brief names 200 changes at most. The mails of the older ones count too.
  assert.deepEqual(rows({ brief: { ...empty, unconfirmed: { messages: 200, waiting: 1, entries: [], more: 2, older: 11 } } }), ["Iris needs you: check: Check 212 mails in your mailbox | Iris could not confirm a change"]);
});

test("no source hides a thing: the count has the others too, and a line says where they are", () => {
  const brief = { ...empty, you_owe: { count: 25, items: [todo(1)] }, conversations: { count: 3, items: [talk(1), talk(2)] }, feed: { count: 9, items: [] }, gate: { count: 202, senders: [person(1, [])], next: "x" } };
  const got = groups({ brief, notices: { count: 60, notices: [] } }, NOW);
  // The conversation 1 is in the row of the task 1, so it does not count a second time.
  assert.deepEqual(got.map((g) => [g.name, g.count, g.rest.map((r) => Object.values(beyond(r)).join(" > "))]), [
    ["Just in", 60, ["60 more notices can wait. You see them when you answer these."]],
    ["Can wait", 229, ["24 more things to do > todo", "1 more conversation > conversations", "201 more new senders can wait. You see them when you answer these."]],
    ["To read", 9, ["9 more to read > reading"]],
  ]);
  // Property: for each mix of loaded and not loaded things, no loaded thing is lost and none is there two times.
  let seed = 3;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 400; i++) {
    const some = (make) => Array.from({ length: any(4) }, () => make(any(6))).filter((x, k, list) => list.findIndex((y) => y.id === x.id) === k);
    const withDue = (n) => todo(n, any(2) ? { due: { date: new Date(NOW.getTime() + (any(9) - 4) * DAY).toISOString().slice(0, 10), strict: false } } : {});
    const s = {
      brief: { ...empty, you_owe: section(...some(withDue)), conversations: section(...some(talk)), signals: section(...some(alert)), gate: gate(...some((n) => person(n, any(2) ? [talk(n)] : []))) },
      notices: { count: 0, notices: some((n) => ({ id: `n-${n}`, rule: 1, rule_name: "", title: "x", text: "y", created: "2026-11-16T08:00:00Z", message: any(3) ? mail(n) : null })) },
      watches: some((n) => ({ id: `w-${n}`, text: "x", created: "", state: "arrived", arrived: "2026-11-16T08:00:00Z", message: any(3) ? mail(n) : null })),
    };
    s.notices.count = s.notices.notices.length;
    const rows = all(s);
    const ids = rows.flatMap((t) => [t.id, ...(t.told ?? [])]);
    const threads = new Set([...s.brief.you_owe.items.map((x) => x.sources[0].thread), ...s.brief.gate.senders.flatMap((g) => g.items).flatMap((x) => x.sources.map((y) => y.thread))]);
    for (const x of [...s.brief.you_owe.items, ...s.brief.signals.items, ...s.brief.gate.senders, ...s.notices.notices, ...s.watches]) assert.ok(ids.includes(x.id), `${x.id} is lost`);
    for (const x of s.brief.conversations.items) assert.equal(ids.includes(x.id), !threads.has(x.thread), x.id);
    const pages = rows.map((t) => t.id);
    assert.equal(new Set(pages).size, pages.length);
  }
});

/**
 * An engine for `READ`, with the commitments `every` in the order of their dates. Gives the requests that came. `change`
 * runs before the answer of each request, with its number and its path.
 */
function engine(t, every, change = () => {}) {
  const fetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = fetch));
  const asked = [];
  // As in the engine, a page starts after a thing and not at a number, and the cursor is good when the thing is gone.
  const page = (all, params, size) => {
    const from = params.has("after") ? all.findIndex((i) => every.indexOf(i.whole ?? i) > every.findIndex((e) => e.id === params.get("after"))) : 0;
    const part = from < 0 ? [] : all.slice(from, from + size);
    return { part, next: part.length && all.at(-1) !== part.at(-1) ? part.at(-1).id : null };
  };
  globalThis.fetch = async (url) => {
    const { pathname, searchParams } = new URL(url, "http://iris");
    asked.push(pathname.slice(5));
    change(asked.length, asked.at(-1));
    const owe = every.filter((i) => i.status === "open");
    const all = every.filter((i) => i.status === "deferred").map((whole) => ({ id: whole.id, title: whole.title, until: whole.deferred_until ?? "2026-11-19", since: null, whole }));
    const later = (size) => {
      const { part, next } = page(all, searchParams, size);
      return { count: all.length, things: part.map(({ whole: _, ...thing }) => thing), next };
    };
    const { part, next } = page(owe, searchParams, 200);
    if (pathname === "/api/later") return Response.json(later(200));
    return Response.json(pathname === "/api/brief" ? { ...empty, later: { ...later(20), away: {} }, you_owe: { count: owe.length, items: part } } : { items: part, next });
  };
  return asked;
}

test("the brief reads on while the commitments are late or due soon, so the others can wait", async (t) => {
  const { READ } = await load("/src/ui/read.ts");
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const read = async (late, calm) => {
    const asked = engine(t, Array.from({ length: late + calm }, (_, n) => todo(n, { due: { date: n < late ? "2026-11-10" : "2026-12-24", strict: false } })));
    const got = groups({ brief: await READ.brief() }, NOW);
    return [got.map((g) => [g.name, g.count, g.things.length]), asked.length];
  };
  assert.deepEqual(await read(3, 300), [[["Now", 3, 3], ["Can wait", 300, 197]], 1]);
  assert.deepEqual(await read(200, 1), [[["Now", 200, 200], ["Can wait", 1, 1]], 6]);
  assert.deepEqual(await read(450, 400), [[["Now", 450, 450], ["Can wait", 400, 150]], 8]);
  assert.deepEqual(await read(400, 0), [[["Now", 400, 400]], 6]);
});

test("the brief has all that the person set aside, and the engine gives only the first 20 with it", async (t) => {
  const { READ } = await load("/src/ui/read.ts");
  for (const [n, requests] of [[20, 1], [21, 4], [450, 8]]) {
    const things = Array.from({ length: n }, (_, i) => todo(i, { status: "deferred" }));
    const asked = engine(t, things);
    const [later] = groups({ brief: await READ.brief() }, NOW);
    assert.deepEqual([later.name, later.count, later.things.map((i) => i.id), later.rest, asked.length], ["Later", n, things.map((i) => i.id), [], requests]);
  }
});

test("what another window decides while the brief reads its pages: the list is one state of the engine", async (t) => {
  const { READ } = await load("/src/ui/read.ts");
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  let seed = 7;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let again = 0;
  for (let i = 0; i < 200; i++) {
    const every = Array.from({ length: 180 + any(400) }, (_, n) => todo(n, { due: { date: "2026-11-10", strict: false } }));
    // Done, Later until a day, another day for Later, or back in the brief: of any thing, also far down in its list.
    const decide = () => {
      const it = every[any(every.length)];
      if (it.status === "deferred" && any(2)) Object.assign(it, { status: "open", deferred_until: undefined });
      else if (any(3)) Object.assign(it, { status: "deferred", deferred_until: `2026-11-${17 + any(10)}` });
      else Object.assign(it, { status: "done", deferred_until: undefined });
    };
    for (let n = any(120); n > 0; n--) decide();
    // Two decisions or fewer, each at any request. The engine gives the state of now to each request.
    const at = [1 + any(12), 1 + any(12)];
    let last;
    const asked = engine(t, every, (n, name) => {
      at.filter((x) => x === n).forEach(decide);
      if (name === "brief") last = structuredClone(every);
    });
    const { you_owe, later } = await READ.brief();
    // The state at the last answer of the brief. What comes after its own page is for the next read.
    const has = (is) => last.filter((x) => x.status === is);
    const run = `run ${i}, decisions at ${at}: ${asked}`;
    assert.deepEqual(you_owe.items.map((x) => x.id), has("open").map((x) => x.id), run);
    assert.deepEqual(later.things.map((x) => [x.id, x.until]), has("deferred").map((x) => [x.id, x.deferred_until]), run);
    assert.deepEqual([you_owe.count, later.count], [you_owe.items.length, later.things.length], run);
    if (asked.filter((x) => x === "brief").length > 2) again++;
  }
  assert.ok(again > 20, `The brief read again ${again} times.`);
});

test("in each time zone, a commitment that the brief did not read can wait", async (t) => {
  const [{ READ }, { due }] = [await load("/src/ui/read.ts"), await load("/src/format.ts")];
  let seed = 11;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let left = 0;
  for (let i = 0; i < 48; i++) {
    const now = NOW.getTime() + i * 3_600_000;
    // The end of a page is at each place.
    const late = any(200);
    const key = ({ due }) => Date.parse(due?.at ?? due?.date ?? "") || Infinity;
    const owe = Array.from({ length: 900 }, (_, n) => {
      const at = new Date(now + (n < late ? -48 : any(12 * 24) - 48) * 3_600_000).toISOString();
      return todo(n, any(20) ? { due: any(2) ? { at, strict: false } : { date: at.slice(0, 10), strict: false } } : {});
    }).sort((a, b) => (key(a) === key(b) ? 0 : key(a) - key(b)));
    t.mock.timers.enable({ apis: ["Date"], now });
    engine(t, owe);
    const { items } = (await READ.brief()).you_owe;
    const others = owe.slice(items.length);
    left += others.length;
    for (const zone of ["Etc/GMT+12", "America/Los_Angeles", "UTC", "Asia/Tokyo", "Pacific/Kiritimati"]) assert.deepEqual(others.filter((c) => due(c, new Date(now), zone)?.tone).map((c) => c.due), [], `${zone}, ${new Date(now).toISOString()}`);
    t.mock.timers.reset();
  }
  assert.ok(left > 1000, "Each brief leaves many that can wait.");
});

test("a status that a newer answer overtakes is read again", async (t) => {
  const { READ } = await load("/src/ui/read.ts");
  const { postStatus } = await load("/src/api.ts");
  const fetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = fetch));
  let mode = "observe";
  const slow = Promise.withResolvers();
  let asked = 0;
  globalThis.fetch = async (_, init) => {
    if (init?.method === "POST") return (mode = "apply"), Response.json({ mode, accounts: [] });
    const old = mode;
    if (++asked === 1) await slow.promise;
    return Response.json({ mode: old, accounts: [] });
  };
  const read = READ.status();
  await postStatus("mode", {});
  slow.resolve();
  assert.deepEqual([(await read).mode, asked], ["apply", 2]);
});

test("the quiet groups: suggestions, bundles and letters", () => {
  const matter = (n, more = {}) => ({ id: `g-${n}`, title: `Topic ${n}`, items: ["c-1", "c-2", "c-3"], ...more });
  const rule = (id, kind, approvals) => ({ id, kind, approvals, created_at: 0, rule: { id, name: "Archive old newsletters", verbs: ["archive"] } });
  const letter = (n, published, name) => ({ id: `f-${n}`, form: "feed", title: `Letter ${n}`, publisher: { kind: "sender", name }, published, sources: src(n) });
  const sources = {
    brief: { ...empty, feed: section(letter(1, "2026-11-14T06:00:00Z", "A"), letter(2, "2026-11-16T06:00:00Z", "B")), bundles: [{ rule: 3, name: "Offers", count: 1200, items: [letter(3, "", "Shop"), letter(4, "", "Rail"), letter(5, "", "Shop"), letter(6, "", "Air"), letter(7, "", "Bus")] }, { rule: 4, name: "Empty", count: 0, items: [] }] },
    matters: { proposed: [matter(1)], confirmed: [matter(2, { additions: ["c-9"] }), matter(3)] },
    policy: { mode: "apply", version: 1, rules: [], error: null, file: { state: "same" }, proposals: [rule(1, "approvals", 14), rule(2, "choices", 5)] },
  };
  assert.deepEqual(all(sources).map((t) => `${t.id} ${t.title} | ${t.sub}${t.chip ? ` | ${t.chip.text}` : ""}`), [
    "g-1 Make “Topic 1” a topic? | These 3 seem to belong together", "g-2 Add 1 mail to Topic 2? | Iris found it in your mail",
    "suggested/1 Archive old newsletters? | You approved this 14 times", "suggested/2 Archive old newsletters? | You skipped this 5 times",
    "bundle/3 Offers | Shop, Rail and 2 more | 1,200", "f-2 Letter 2 | B, 6:00 AM", "f-1 Letter 1 | A, Nov 14",
  ]);
  assert.deepEqual(groups({ brief: empty, ...sources }, NOW).map(needs), [false, false]);
});

/** The list as text: each group with its number, its rows and what is beyond them. */
const text = ({ groups: list, news }) => [list.map((g) => `${g.name} ${g.count}: ${[...g.things.map((t) => (t.calm ? `(${t.id} ${t.sub})` : t.id)), ...g.rest.map((r) => `+${r.n}`)].join(" ")}`).join(", "), news];
const soon = { due: { date: "2026-11-16", strict: false } };
const letter = (n) => ({ id: `f-${n}`, form: "feed", title: `Letter ${n}`, sources: src(n) });
const told = (n, thread = n) => ({ id: `n-${n}`, rule: 1, rule_name: "", title: "x", text: "y", created: "2026-11-16T08:00:00Z", message: mail(thread) });
/** The list of a person who looks at it. `see` gives new answers of the engine, and `press` is the line "Show it". */
function screen(first) {
  let now = first;
  let board;
  let last;
  const look = (page = "", answers = {}, all = false) => {
    last = arrange(groups({ brief: empty, ...now }, NOW), { board, page, answers, all });
    board = last.board;
    return text(last);
  };
  const start = look("", {}, true);
  return { start, see: (next, ...more) => ((now = next), look(...more)), look, press: (page, answers) => look(page, answers, true), last: () => last };
}
const owe = (...n) => ({ brief: { ...empty, you_owe: section(...n.map((x) => (typeof x === "number" ? todo(x) : x))) } });

test("a new thing waits for a press, but not when its page is open", () => {
  const list = screen(owe(1, 3));
  assert.deepEqual(list.start, ["Can wait 2: c-1 c-3", 0]);
  assert.deepEqual(list.see(owe(1, 2, 3, 4)), ["Can wait 2: c-1 c-3", 2]);
  assert.deepEqual(list.look("c-4"), ["Can wait 3: c-1 c-3 c-4", 1]);
  assert.deepEqual(list.look(), ["Can wait 3: c-1 c-3 c-4", 1], "It stays when its page closes.");
  assert.deepEqual(list.press(), ["Can wait 4: c-1 c-2 c-3 c-4", 0]);
});

test("a row keeps its place when it gets a notice, a date or another order, and its words are of now", () => {
  const list = screen(owe(1, 2, 3));
  assert.deepEqual(list.see({ ...owe(1, 2, 3), notices: { count: 1, notices: [told(1, 2)] } }), ["Can wait 3: c-1 c-2 c-3", 1]);
  assert.deepEqual(list.see(owe(3, todo(1, { ...soon, title: "Call today" }), 2)), ["Can wait 3: c-1 c-2 c-3", 1]);
  assert.deepEqual([list.last().groups[0].things[0].title, list.last().groups[0].things[0].chip.text], ["Call today", "Today"]);
  assert.deepEqual(list.press(), ["Now 1: c-1, Can wait 2: c-3 c-2", 0]);
  // What is less urgent now does not move either, and no line says it.
  assert.deepEqual(list.see(owe(3, 1, 2)), ["Now 1: c-1, Can wait 2: c-3 c-2", 0]);
});

test("a row stands for the mails that it had when the person saw it, and for those of its conversation", () => {
  // The task has a mail of a second conversation too. That one is a row of its own.
  const task = todo(1, { sources: [...src(1), { ...src(2)[0], role: "update" }] });
  const mails = (list) => list.groups.flatMap((g) => g.things).find((t) => t.id === "c-1").holds;
  const before = groups({ brief: { ...empty, you_owe: section(task), conversations: section(talk(1, { sources: [...src(1), { message: "m-10", thread: "t-1", role: "update" }] }), talk(2)) } }, NOW);
  const first = arrange(before, { page: "", answers: {}, all: true });
  assert.deepEqual(mails(first), ["m-1", "m-10"]);
  assert.deepEqual(first.groups.flatMap((g) => g.things.map((t) => `${t.id}: ${t.holds}`)), ["c-1: m-1,m-10", "v-2: m-2"]);
  // A mail comes. The words of the row are the same, so the person cannot know it.
  const after = groups({ brief: { ...empty, you_owe: section(task), conversations: section(talk(1, { sources: [...src(1), { message: "m-10", thread: "t-1", role: "update" }, { message: "m-11", thread: "t-1", role: "update" }] }), talk(2)) } }, NOW);
  const next = arrange(after, { board: first.board, page: "", answers: {} });
  assert.deepEqual(mails(next), ["m-1", "m-10"]);
  assert.deepEqual(mails(arrange(after, { board: next.board, page: "", answers: {}, all: true })), ["m-1", "m-10", "m-11"]);
});

test("a late mail of a conversation and a new letter of a bundle are not in the row that the person saw", () => {
  const bundle = (...n) => ({ rule: 3, name: "Offers", count: n.length, takes: n.join(), items: n.map(letter) });
  const at = (sources, snippet, ...letters) => groups({ brief: { ...empty, conversations: section(talk(1, { sources, latest: { at: "2026-11-15T09:00:00Z", from: dana, snippet } })), bundles: [bundle(...letters)] } }, NOW);
  const holds = (list) => list.groups.flatMap((g) => g.things).map((t) => `${t.id}: ${t.holds ?? t.takes}`);
  const late = [...src(1), { message: "m-10", thread: "t-1", role: "update" }];
  const first = arrange(at(src(1), "Hi", 4, 5), { page: "", answers: {}, all: true });
  assert.deepEqual(holds(first), ["v-1: m-1", "bundle/3: 4,5"]);
  const next = arrange(at(late, "Hi", 3, 4, 5), { board: first.board, page: "", answers: {} });
  assert.deepEqual(holds(next), ["v-1: m-1", "bundle/3: 4,5"]);
  // The row says the words of the new mail, so the person sees it.
  assert.deepEqual(holds(arrange(at(late, "Are you there?", 3, 5), { board: next.board, page: "", answers: {} })), ["v-1: m-1,m-10", "bundle/3: 4,5"]);
  // Another window did each letter that the person saw. Done takes nothing then, also when a new letter came.
  for (const now of [[], [3]]) {
    const none = arrange(at(late, "Hi", ...(now.length ? now : [9]), ...now).map((g) => ({ ...g, things: g.things.map((t) => (t.takes === undefined ? t : { ...t, takes: now.join() })) })), { board: next.board, page: "", answers: {} });
    assert.equal(none.groups.flatMap((g) => g.things).find((t) => t.id === "bundle/3").takes, "");
  }
});

test("a notice that the person saw became a task: this is not a new thing", () => {
  const list = screen({ notices: { count: 1, notices: [told(1, 2)] } });
  assert.deepEqual(list.start, ["Just in 1: n-1", 0]);
  assert.deepEqual(list.see({ ...owe(2), notices: { count: 1, notices: [told(1, 2)] } }), ["Just in 1: c-2", 0]);
});

test("an answered thing keeps its place and does not count, until the person goes on", () => {
  const list = screen(owe(1, 2, 3, 4));
  const answers = { "c-2": { said: "Done" } };
  const quiet = ["Can wait 3: c-1 (c-2 Done) c-3 c-4", 0];
  assert.deepEqual(list.look("c-2", answers), quiet);
  assert.deepEqual(list.see(owe(1, 3, 4), "c-2", answers), quiet, "The engine took it out.");
  assert.deepEqual(list.press("c-2", answers), quiet, "A new visit.");
  assert.deepEqual(list.look("c-3", answers), ["Can wait 3: c-1 c-3 c-4", 0]);
  // The person takes the answer back.
  assert.deepEqual(list.see(owe(1, 2, 3, 4), "c-3"), ["Can wait 4: c-1 c-2 c-3 c-4", 0]);
  // The notice of an answered thing is no new thing, also when an old answer of the engine has it.
  const both = screen({ ...owe(1, 2), notices: { count: 1, notices: [told(7, 2)] } });
  const ends = { "c-2": { said: "Done", told: ["n-7"] } };
  both.look("c-2", ends);
  assert.deepEqual(both.see({ ...owe(1), notices: { count: 1, notices: [told(7, 2)] } }, "c-1", ends), ["Can wait 1: c-1", 0]);
  // The last thing of a group keeps its group, at the place of the group.
  const code = { ...empty, signals: section(alert(9)), you_owe: section(todo(5, soon), todo(1)) };
  const three = screen({ brief: code });
  three.look("s-9");
  assert.deepEqual(three.see({ brief: { ...code, signals: section() } }, "s-9", { "s-9": { said: "Done" } }), ["Now 1: c-5, Just in 0: (s-9 Done), Can wait 1: c-1", 0]);
});

test("what a source only counts does not move the numbers either", () => {
  const more = (count, ...n) => ({ brief: { ...empty, you_owe: { count, items: n.map((x) => todo(x)) } } });
  const list = screen(more(5, 1, 2, 3));
  assert.deepEqual(list.start, ["Can wait 5: c-1 c-2 c-3 +2", 0]);
  assert.deepEqual(list.see(more(6, 1, 2, 3)), ["Can wait 5: c-1 c-2 c-3 +2", 1], "A new thing that the engine only counts.");
  assert.deepEqual(list.press(), ["Can wait 6: c-1 c-2 c-3 +3", 0]);
  // The person did c-1, so the engine gives one more. It is not new: the number had it.
  assert.deepEqual(list.see(more(5, 2, 3, 4)), ["Can wait 5: c-2 c-3 c-4 +2", 0]);
  // A new thing comes first, so c-4 is one of those that the engine only counts.
  assert.deepEqual(list.see(more(6, 9, 2, 3)), ["Can wait 5: c-2 c-3 +3", 1]);
  assert.deepEqual(list.press(), ["Can wait 6: c-9 c-2 c-3 +3", 0]);
  // One of those that the engine only counts is done, and a notice comes. The number of one source says nothing of another one.
  const two = screen(more(2, 1));
  assert.deepEqual(two.see({ ...more(1, 1), notices: { count: 1, notices: [told(8, 80)] } }), ["Can wait 1: c-1", 1]);
  assert.deepEqual(two.press(), ["Just in 1: n-8, Can wait 1: c-1", 0]);
});

test("no row moves, no number grows and nothing is lost, for each way that the mail can change", () => {
  let seed = 3;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const order = ["Iris needs you", "Now", "Just in", "Can wait", "You wait for", "Iris suggests", "To read", "Later"];
  const PAGE = 4;
  const cut = (items) => ({ count: items.length, items: items.slice(0, PAGE) });
  for (let run = 0; run < 150; run++) {
    // What the engine can have: a task with or without a date, or set aside, letters, and notices with or without a task.
    const state = () => {
      const tasks = Array.from({ length: 9 }, (_, n) => [n, any(5)]).sort((a, b) => b[1] - a[1]);
      const news = [1, 2, 3, 11, 12, 13, 14, 15].filter(() => any(3) === 0).map((n) => told(n));
      return {
        brief: { ...empty, you_owe: cut(tasks.filter(([, k]) => k > 1).map(([n, k]) => todo(n, k > 3 ? soon : {}))), feed: cut([1, 2, 3, 4, 5, 6].filter(() => any(3)).map(letter)), later: setAside(...tasks.filter(([, k]) => k === 1).map(([n]) => [`c-${n}`, "2026-11-19"])) },
        notices: { count: news.length, notices: news.slice(0, PAGE) },
      };
    };
    let now = state();
    let answers = {};
    let page = "";
    let board = arrange(groups(now, NOW), { page, answers, all: true }).board;
    // A task and its notices are one row, so one of them can take the place of the other.
    const names = (t) => [t.id, ...(t.told ?? [])];
    const saw = new Set(board.places.flatMap((p) => names(p.thing)));
    let was = arrange(groups(now, NOW), { board, page, answers });
    for (let step = 0; step < 12; step++) {
      const kind = any(4);
      const before = Object.keys(answers);
      const rows = was.groups.flatMap((g) => g.things);
      if (kind === 0 && rows.length) page = rows[any(rows.length)].id;
      else if (kind === 1 && page) answers = { ...answers, [page]: { said: "Done" } };
      // The person goes on, and the engine has the answers.
      else if (kind === 2) [page, answers, now] = ["", {}, state()];
      else now = state();
      const all = groups(now, NOW);
      const next = arrange(all, { board: was.board, page, answers });
      const name = `run ${run}, step ${step}`;
      const flat = (list) => list.flatMap((g) => g.things.map((t) => `${g.name} ${t.id}`));
      const need = (list) => list.filter(needs);
      // Only an answer of now takes a thing to another group.
      const own = new Set([...before, ...Object.keys(answers)]);
      const sum = (list) => need(list).reduce((n, g) => n + g.count, 0);
      // The rows of before stand in the same order, and in the same group.
      const [a, b] = [flat(was.groups), flat(next.groups)];
      assert.deepEqual(a.filter((x) => b.includes(x)), b.filter((x) => a.includes(x)), name);
      for (const g of next.groups) for (const t of g.things) {
        const old = was.groups.find((x) => x.things.some((y) => y.id === t.id));
        // What another window set aside can go to its old place in a quiet group.
        if (old && needs(old) === needs(g) && (needs(g) || !own.has(t.id))) assert.equal(old.name, g.name, `${name}: ${t.id}`);
      }
      // Only a thing that the person saw before can come back.
      const count = (list) => need(list).flatMap((g) => g.things.filter((t) => !t.calm).map((t) => t.id));
      const known = (t) => names(t).some((id) => saw.has(id));
      const back = need(next.groups).flatMap((g) => g.things).filter((t) => !t.calm && !count(was.groups).includes(t.id) && known(t)).length;
      assert.ok(sum(next.groups) <= sum(was.groups) + back, `${name}: from ${sum(was.groups)} to ${sum(next.groups)}`);
      // A new row comes only by its page, by an answer, at its old place, or from the number of its own source.
      const rests = (list) => Object.fromEntries(list.flatMap((g) => g.rest).map((r) => [r.of, r.n]));
      const from = {};
      for (const t of next.groups.flatMap((g) => g.things)) if (!rows.some((r) => r.id === t.id || t.told?.includes(r.id)) && !known(t) && t.id !== page && !own.has(t.id)) from[t.of] = (from[t.of] ?? 0) + 1;
      for (const [of, n] of Object.entries(from)) assert.ok(n <= (rests(was.groups)[of] ?? 0) - (rests(all)[of] ?? 0), `${name}: ${n} new rows of ${of}`);
      // Each thing that needs the person is in the list or behind the line.
      const waits = need(all).flatMap((g) => g.things).filter((t) => !(t.id in answers)).length + need(all).flatMap((g) => g.rest).reduce((n, r) => n + r.n, 0);
      const up = need(all).flatMap((g) => g.things.filter((t) => need(next.groups).some((x) => order.indexOf(x.name) > order.indexOf(g.name) && x.things.some((y) => y.id === t.id && !y.calm)))).length;
      assert.equal(next.news, waits - sum(next.groups) + up, name);
      assert.ok(next.news >= 0, name);
      const ids = next.groups.flatMap((g) => g.things.map((t) => t.id));
      assert.equal(new Set(ids).size, ids.length, `${name}: two rows of one thing`);
      // The person opens a quiet group: the quiet groups are of now, and the others stay.
      const open = arrange(all, { board: next.board, page: "", answers: {}, all: "quiet" });
      const [stay, anew] = [arrange(all, { board: next.board, page: "", answers: {} }), arrange(all, { page: "", answers: {}, all: true })];
      assert.deepEqual([need(open.groups), open.news], [need(stay.groups), stay.news], name);
      assert.deepEqual(open.groups.filter((g) => !needs(g)), anew.groups.filter((g) => !needs(g)), name);
      // The same answer again changes nothing.
      const twice = arrange(all, { board: next.board, page, answers });
      assert.deepEqual([twice.groups, twice.news], [next.groups, next.news], name);
      // The place of a thing ends with its answer.
      before.filter((id) => !(id in answers)).forEach((id) => saw.delete(id));
      next.groups.flatMap((g) => g.things).forEach((t) => names(t).forEach((id) => saw.add(id)));
      was = next;
    }
  }
});

test("what the person set aside is the last group, with its day", () => {
  const sources = { brief: { ...empty, you_owe: section(todo(1)), feed: section({ id: "f-1", form: "feed", title: "Letter", sources: src(9) }), later: setAside(["c-4", "2026-12-24"], ["c-2", "2026-11-17"], ["c-3", "2026-11-19"], ["c-5", "2026-11-16"]) } };
  // The engine opens c-5 in a moment.
  assert.deepEqual(seen(sources), { "Can wait": "c-1", "To read": "f-1", Later: "c-5 c-2 c-3 c-4" });
  assert.deepEqual(["c-5", "c-2", "c-3", "c-4"].map((id) => row(id, sources).chip), [{ text: "Today" }, { text: "Tomorrow" }, { text: "Thursday" }, { text: "Dec 24" }]);
  const last = (brief) => groups({ brief: { ...empty, ...brief } }, NOW).at(-1);
  assert.deepEqual([needs(last(sources.brief)), sum(last(sources.brief)), sum(last({ later: setAside(["c-2", "2026-11-17"]) }))], [false, "4 things come back", "Task 2"]);
});

test("each kind that the person set aside has its own row, opens its own page, and stands in no other group", () => {
  const until = "2026-11-19";
  const job = (n) => ({ id: `j-${n}`, goal: `Goal ${n}`, created: "2026-11-16T08:00:00Z", updated: "2026-11-16T08:00:00Z", state: "needs_you" });
  const change = (n) => ({ id: `cs-${n}`, revision: 1, author: { kind: "agent", name: "Claude Code" }, why: null, created: "", submitted: "", state: "open", actions: [{ n: 1, revision: 1, verb: "archive", args: {}, targets: {}, resolved: { messages: ["m-1"] }, decision: { state: "in_review" } }] });
  const matter = (n) => ({ id: `g-${n}`, title: `Topic ${n}`, state: "proposed", items: ["c-7"], additions: [], created: "2026-11-16T08:00:00Z" });
  const watch = (n) => ({ id: `w-${n}`, text: "visa", created: "2026-11-10T09:00:00Z", state: "arrived", arrived: "2026-11-16T08:30:00Z", message: { id: "m-8", thread: "t-8", from: { name: "Dana", address: "dana@example.com" }, received: "2026-11-16T08:29:00Z", subject: "Visa" } });
  const proposal = (n) => ({ id: n, kind: "choices", approvals: 4, rule: { name: `Rule ${n}` } });
  const notice = (n, job) => ({ id: `n-${n}`, job, title: "Iris", text: `Job ${job} asks`, created: "2026-11-16T08:00:00Z", message: null });
  const notices = { count: 1, notices: [notice(1, "j-8")] };
  const all = (later) => ({ brief: { ...empty, later }, changes: [change(3)], questions: [job(4)], matters: { proposed: [matter(5)], confirmed: [] }, watches: [watch(6)], policy: { file: { state: "ok" }, proposals: [proposal(7)] }, notices });
  const before = Object.values(seen(all(setAside()))).join(" ");
  const ids = ["cs-3", "j-4", "g-5", "w-6", "j-8"];
  [...ids, "suggested/7"].forEach((id) => assert.ok(before.includes(id), `${id} is in ${before}`));
  // The brief has each kind that another list still gives: also the job that only its notice brings.
  const things = [...ids, "rp-7", "v-8", "p-9"].map((id) => [id, until, `Title ${id}`]);
  const later = { ...setAside(...things), away: Object.fromEntries([...ids, "rp-7"].map((id) => [id, until])) };
  assert.deepEqual(seen(all(later)), { Later: "cs-3 j-4 g-5 w-6 j-8 suggested/7 v-8 p-9" });
  // The engine has no title for a thing that is gone: the row still says what it is.
  const plain = setAside(["p-9", until, null]);
  assert.ok(row("p-9", { brief: { ...empty, later: plain } }).title);
});

test("the new senders and their count come from the brief, and from their own list only before the first brief", () => {
  const list = { count: 260, senders: [person(1, []), person(2, [])], next: "x" };
  const one = (sources) => groups(sources, NOW).map((g) => [g.things.map((t) => t.id).join(" "), g.count]);
  assert.deepEqual(one({ brief: NOTHING, gate: list }), [["p-1 p-2", 260]]);
  // The person set p-1 aside, and the list is from before that.
  assert.deepEqual(one({ brief: { ...empty, gate: { count: 259, senders: [person(2, [])], next: "x" } }, gate: list }), [["p-2", 259]]);
});

test("before the first brief, each list says itself what the person set aside", () => {
  const day = "2026-11-19";
  const change = (n, more) => ({ id: `cs-${n}`, revision: 1, author: { kind: "agent", name: "Claude Code" }, why: null, created: "", submitted: "", state: "open", actions: [{ n: 1, revision: 1, verb: "archive", args: {}, targets: {}, resolved: { messages: ["m-1"] }, decision: { state: "in_review" } }], ...more });
  const matter = (n) => ({ id: `g-${n}`, title: `Topic ${n}`, state: "proposed", items: ["c-7"], created: "" });
  const watch = (n, more) => ({ id: `w-${n}`, text: "visa", created: "", state: "arrived", arrived: "2026-11-16T08:30:00Z", message: null, ...more });
  const notice = (n, more) => ({ id: `n-${n}`, job: `j-${n}`, title: "Iris", text: `Goal ${n}`, created: "2026-11-16T08:00:00Z", message: null, ...more });
  const away = { away: day };
  const lists = {
    questions: [job(1, { question: "A?" }), job(2, { question: "B?", ...away })], idle: [3, 4].map((n) => ({ job: job(n, { state: "working", ...(n === 4 && away) }), said: "" })),
    changes: [change(1), change(2, away)], matters: { proposed: [matter(1), matter(2)], confirmed: [], away: { "g-2": day } }, watches: [watch(1), watch(2, away)],
    policy: { file: { state: "same" }, proposals: [{ id: 1, approvals: 4, away: null, rule: { name: "R" } }, { id: 2, approvals: 4, away: day, rule: { name: "S" } }] },
    notices: { count: 40, notices: [notice(5, {}), notice(6, away)] },
  };
  const mine = { Now: "j-1 j-5", "Just in": "w-1", "Can wait": "cs-1 j-3", "Iris suggests": "g-1 suggested/1" };
  assert.deepEqual(seen({ brief: NOTHING, ...lists }), mine);
  // The one that is away is not one of the others, which did not come.
  assert.deepEqual(groups({ brief: NOTHING, notices: lists.notices }, NOW).map((g) => [g.name, g.rest.map((r) => r.n)]), [["Now", []], ["Just in", [38]]]);
  // With a brief, only the brief decides. A list from another moment would put a thing in Later and in its group, or in none.
  assert.equal(Object.values(seen({ brief: { ...empty, later: setAside() }, ...lists })).join(" ").split(" ").length, 14);
});

test("the newest answer about a job is its row, whichever list has it", () => {
  const at = (minute, more) => job(1, { updated: `2026-11-16T08:0${minute}:00Z`, ...more });
  const ask = (minute, question) => at(minute, { question });
  const told = (asks) => ({ count: 1, notices: [{ id: "n-1", rule: null, job: "j-1", rule_name: "Job question", title: "j-1", text: "Goal 1", created: "2026-11-16T08:00:00Z", message: null, asks }] });
  const idle = (minute) => [{ job: at(minute, { state: "working" }), said: "", session: "js-1" }];
  const rows = (sources) => all(sources).map((t) => [t.id, t.title, t.sub, t.of]);
  // The questions did not load again since the first answer. The notice has the second question.
  const again = { questions: [ask(1, "Old?")], notices: told(ask(5, "New?")) };
  assert.deepEqual(rows(again), [["j-1", "New?", "Goal 1", undefined]]);
  assert.equal(all(again)[0].version, "2026-11-16T08:05:00Z", "The answer to the old question does not cover it.");
  assert.deepEqual(rows({ questions: [ask(5, "New?")], notices: told(ask(1, "Old?")) }), [["j-1", "New?", "Goal 1", undefined]]);
  assert.deepEqual(rows({ notices: told(ask(5, "New?")) }), [["j-1", "New?", "Goal 1", "notices"]]);
  assert.deepEqual(rows({ questions: [ask(1, "Old?")], idle: idle(3) }), [["j-1", "Goal 1", "No agent works on it", undefined]]);
  assert.deepEqual(rows({ questions: [ask(3, "Now?")], idle: idle(3) }), [["j-1", "Now?", "Goal 1", undefined]]);
  assert.deepEqual(rows({ idle: idle(3), notices: told(ask(5, "New?")) }), [["j-1", "New?", "Goal 1", "notices"]]);
});

test("a mail of another thread changed a task and the item of a new sender: the conversation of that thread keeps its row", () => {
  const changed = (n) => [...src(n), { ...src(9)[0], role: "update" }];
  const brief = { ...empty, you_owe: section(todo(1, { sources: changed(1) })), gate: gate(person(2, [todo(2, { sources: changed(2) })])), conversations: section(talk(9), talk(2)), waits: 3 };
  assert.deepEqual(all({ brief }).map((t) => t.id).sort(), ["c-1", "p-2", "v-9"]);
});

test("the number is exact when a source has more than it gave: one row for each mail thread", () => {
  let seed = 5;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let cut = 0;
  for (let run = 0; run < 400; run++) {
    // What the engine has, with few threads, so that many things are about the same one. The client gets the first ones of each.
    const some = (max, make) => Array.from({ length: any(max) }, (_, n) => make(n, 1 + any(12)));
    const about = (n) => src(n);
    const owe = some(6, (n, t) => todo(100 + n, { sources: about(t) }));
    const talks = [...new Set(some(9, (_, t) => t))].map((t) => talk(t));
    const senders = some(6, (n, t) => person(n, [talk(t, { id: `v-${50 + n}` })]));
    const news = some(9, (n, t) => ({ id: `n-${n}`, rule: 1, rule_name: "", title: "x", text: "y", created: "2026-11-16T08:00:00Z", message: any(5) ? mail(t) : null }));
    const watches = some(4, (n, t) => ({ id: `w-${n}`, text: "x", created: "", state: "arrived", arrived: "2026-11-16T08:00:00Z", message: any(5) ? mail(t) : null }));
    // The rule of the engine (`waits` in crates/iris-api/src/read.rs).
    const taken = new Set([...owe.map((i) => i.sources[0].thread), ...senders.flatMap((p) => p.items.map((i) => i.thread))]);
    const free = talks.filter((v) => !taken.has(v.thread));
    free.forEach((v) => taken.add(v.thread));
    const came = [...news, ...watches].map((x) => x.message);
    const waits = owe.length + senders.length + free.length + new Set(came.filter((m) => m && !taken.has(m.thread)).map((m) => m.id)).size + came.filter((m) => !m).length;
    const part = (list) => ({ count: list.length, items: list.slice(0, any(4) ? any(4) : 9) });
    const { count, items } = part(news);
    const people = part(senders);
    const brief = { ...empty, you_owe: part(owe), conversations: part(talks), gate: { count: people.count, senders: people.items, next: null }, waits };
    const list = groups({ brief, notices: { count, notices: items }, watches, questions: [] }, NOW);
    assert.equal(list.reduce((sum, g) => sum + g.count, 0), waits, `run ${run}`);
    if (groups({ brief: { ...brief, waits: undefined }, notices: { count, notices: items }, watches }, NOW).reduce((sum, g) => sum + g.count, 0) > waits) cut++;
  }
  assert.ok(cut > 100, `Only ${cut} runs had a thread two times.`);
  // `waits` has no job. The notices of jobs have their rows from the questions, and nothing hides them when these do not load.
  const jobs = { count: 3, notices: [1, 2].map((n) => ({ id: `n-${n}`, job: `j-${n}`, title: "Iris", text: "x", created: "2026-11-16T08:00:00Z", message: null, asks: job(n, { question: "A?" }) })) };
  const counted = (questions) => groups({ brief: { ...empty, waits: 0 }, notices: jobs, questions }, NOW).reduce((sum, g) => sum + g.count, 0);
  assert.deepEqual([counted([1, 2, 3].map((n) => job(n, { question: "A?" }))), counted(undefined)], [3, 3]);
});

test("a row has the day of its mail or no day, and only the address of a mail that is dangerous now", () => {
  const m = mail(1, { received: null, sender_kind: "service" });
  const watches = [{ id: "w-1", text: "visa", created: "", state: "arrived", arrived: "2026-11-16T08:30:00Z", message: m }];
  const notices = { count: 1, notices: [{ id: "n-1", rule: 1, rule_name: "", title: "Harbor Clinic", text: "Hello", created: "2026-11-16T08:13:00Z", message: m }] };
  const one = (sources) => all(sources).map(({ id, sub, face, chip }) => [id, sub, face, chip])[0];
  const calm = ["Harbor Clinic", { text: "HC", square: true }, undefined];
  assert.deepEqual([one({ watches }), one({ notices })], [["w-1", ...calm], ["n-1", ...calm]]);
  for (const [bad, chip] of [[true, { text: "Dangerous", tone: "bad" }], [false, undefined]]) {
    const words = ["desk@clinic.example", { text: "C", square: true }, chip];
    const suspects = new Map([["m-1", bad]]);
    assert.deepEqual([one({ watches, suspects: { watches: suspects, notices: new Map() } }), one({ notices, suspects: { watches: new Map(), notices: suspects } })], [["w-1", ...words], ["n-1", ...words]]);
  }
  // A task, a new sender or a conversation that has the row of the notice and of the watch says it too.
  const danger = { text: "Dangerous", tone: "bad" };
  const found = { watches: new Map(), notices: new Map([["m-1", true]]) };
  const shared = { task: { you_owe: section(todo(1)) }, talk: { conversations: section(talk(1)) }, sender: { gate: gate(person(1, [talk(1)], { latest: null })) } };
  for (const [name, brief] of Object.entries(shared)) {
    const sources = { brief: { ...empty, ...brief }, notices };
    const [before] = all(sources);
    for (const suspects of [found, { watches: found.notices, notices: new Map() }]) {
      const [now, ...more] = all({ ...sources, watches, suspects });
      assert.deepEqual([more, now.id, now.chip], [[], before.id, danger], name);
      assert.ok(JSON.stringify(before).includes("Dana") || name === "sender", name);
      assert.ok([now.title, now.sub].includes("desk@clinic.example"), name);
      assert.doesNotMatch(`${now.title} ${now.sub}`, /Dana|Person/, name);
    }
  }
  // The engine says that no mail of a new sender has a day. Then the time of a conversation is not one.
  assert.equal(row("p-1", { brief: { ...empty, gate: gate(person(1, [talk(1)], { known_as: "dana@x.example", latest: null })) } }).sub, "A new address");
  // A mail that is gone has only the day of its notice.
  assert.equal(row("n-1", { notices: { count: 1, notices: [{ ...notices.notices[0], message: null }] } }).sub, "Harbor Clinic, 8:13 AM");
});

test("the newest read of a mail says if it is dangerous, and not the answer that comes last", async () => {
  const { learn, suspects } = await load("/src/ui/suspect.svelte.ts");
  const { moment } = await load("/src/ui/load.svelte.ts");
  const mail = (...holds) => ({ id: "m-1", from: { address: "a@x.example" }, holds, released: null });
  const list = { since: moment() };
  const said = () => [...suspects(list)];
  const [first, second, third] = [moment(), moment(), moment()];
  learn(mail("spam"), second);
  assert.deepEqual(said(), [["m-1", true]]);
  // Another page asked before, and its answer is late.
  learn(mail(), first);
  assert.deepEqual(said(), [["m-1", true]]);
  learn(mail(), third);
  assert.deepEqual(said(), []);
  learn(mail("spam"), second);
  assert.deepEqual(said(), []);
  learn(mail("check"), moment());
  assert.deepEqual(said(), [["m-1", false]]);
  // A page and the list read at the same time: nobody knows which answer is newer, so the danger counts.
  const page = moment();
  list.since = moment();
  learn({ ...mail("spam"), id: "m-2" }, page);
  assert.deepEqual(said(), [["m-2", true]]);
  // The next read of the list knows better.
  assert.deepEqual([...suspects({ since: moment() })], []);
});

test("a watch that is in Later leaves the notice of a rule for the same mail, and what another person owes is no task", () => {
  const until = "2026-11-19";
  const m = mail(8);
  const watches = [{ id: "w-6", text: "visa", created: "2026-11-10T09:00:00Z", state: "arrived", arrived: m.received, message: m }];
  const notice = (n, message) => ({ id: `n-${n}`, title: "Iris", text: `Notice ${n}`, created: m.received, message });
  const notices = { count: 30, notices: [notice(1, m), notice(2, mail(9))] };
  const list = (later) => groups({ brief: { ...empty, later }, watches, notices }, NOW).map((g) => [g.name, g.things.map((t) => t.id).join(" "), g.count]);
  assert.deepEqual(list(setAside()), [["Just in", "w-6 n-2", 30]]);
  assert.deepEqual(list({ ...setAside(["w-6", until]), away: { "w-6": until } }), [["Just in", "n-1 n-2", 30], ["Later", "w-6", 1]]);
  const later = setAside(["c-1", until], ["c-2", until]);
  later.things[0].direction = "you_owe";
  later.things[1].direction = "owed_to_you";
  assert.deepEqual(["c-1", "c-2"].map((id) => row(id, { brief: { ...empty, later } }).sub), ["To do", "You wait for this"]);
});

test("a new quiet thing waits in silence, and a thing that comes back from Later is new", () => {
  const at = (open, aside, ...letters) => ({ brief: { ...empty, you_owe: section(...open.map((n) => todo(n))), feed: section(...letters.map(letter)), later: setAside(...aside.map((n) => [`c-${n}`, "2026-11-17"])) } });
  const list = screen(at([1, 2], [3], 7));
  const start = ["Can wait 2: c-1 c-2, To read 1: f-7, Later 1: c-3", 0];
  assert.deepEqual(list.start, start);
  assert.deepEqual(list.see(at([1, 2], [3], 8, 7)), start);
  assert.deepEqual(list.see(at([1], [2, 3], 7)), ["Can wait 1: c-1, To read 1: f-7, Later 1: c-3", 0], "An agent set c-2 aside: it goes away, and it is in Later after the next press.");
  assert.deepEqual(list.look("c-2"), ["Can wait 1: c-1, To read 1: f-7, Later 1: c-3", 0], "Its open page does not move it either.");
  assert.deepEqual(list.see(at([1, 2], [3], 7)), start);
  list.look("c-2", { "c-2": { said: "Back tomorrow" } });
  assert.deepEqual(list.see(at([1], [2, 3], 7)), ["Can wait 1: c-1, To read 1: f-7, Later 2: c-2 c-3", 0], "The person set c-2 aside.");
  assert.deepEqual(list.see(at([1, 2], [3], 7)), ["Can wait 1: c-1, To read 1: f-7, Later 1: c-3", 1], "The day of c-2 came in the same visit. The old answer is no press for it.");
  assert.deepEqual(list.press(), start);
  // The person sets it aside and takes this back.
  list.look("c-2", { "c-2": { said: "Back tomorrow" } });
  list.see(at([1], [2, 3], 7), "c-2", { "c-2": { said: "Back tomorrow" } });
  assert.deepEqual(list.see(at([1, 2], [3], 7), "c-2"), start);
  assert.deepEqual(list.see(at([1, 2, 3], [], 7)), ["Can wait 2: c-1 c-2, To read 1: f-7", 1], "The day of c-3 came.");
  assert.deepEqual(list.look("c-3"), ["Can wait 2: c-1 c-2, To read 1: f-7", 1], "A row that the person saw goes to another group only with a press.");
  assert.deepEqual(list.press(), ["Can wait 3: c-1 c-2 c-3, To read 1: f-7", 0]);
});

test("what another person owes goes to Later when the person sets it aside, and back at once when the person takes it back", () => {
  const owed = (n, more = {}) => todo(n, { direction: "owed_to_you", owner: dana, counterparty: you, ...more });
  const at = (open, aside) => ({ brief: { ...empty, owed_to_you: section(...open.map((n) => owed(n))), later: setAside(...aside.map((n) => [`c-${n}`, "2026-11-17"])) } });
  const list = screen(at([1, 2], []));
  assert.deepEqual(list.see(at([1, 2], []), "c-1", { "c-1": { said: "Back tomorrow" } }), ["You wait for 1: (c-1 Back tomorrow) c-2", 0]);
  assert.deepEqual(list.see(at([2], [1])), ["You wait for 1: c-2, Later 1: c-1", 0]);
  assert.deepEqual(list.see(at([1, 2], [])), ["You wait for 1: c-2, Later 1: c-1", 0], "Its day came. The row keeps its group until a press.");
  assert.deepEqual(list.press(), ["You wait for 2: c-1 c-2", 0]);
  list.look("c-2", { "c-2": { said: "Back tomorrow" } });
  list.see(at([1], [2]), "c-2", { "c-2": { said: "Back tomorrow" } });
  assert.deepEqual(list.see(at([1, 2], []), "c-2"), ["You wait for 2: c-1 c-2", 0], "The person took it back.");
});

test("the words of the title and of a closed group", () => {
  assert.deepEqual([headline(0, 2), headline(1, 2)], ["Something new came in.", "One thing waits for you."]);
  assert.deepEqual([0, 1, 12, 21, 1200].map((n) => headline(n)), ["Nothing waits for you.", "One thing waits for you.", "Twelve things wait for you.", "21 things wait for you.", "1,200 things wait for you."]);
  const owed = (n, date, name = "Alex Chen") => ({ ...todo(n), direction: "owed_to_you", owner: { ...dana, name }, counterparty: you, due: date && { date, strict: false } });
  const closed = (...items) => sum(groups({ brief: { ...empty, owed_to_you: section(...items) } }, NOW)[0]);
  assert.equal(closed(owed(1, "2026-11-12"), owed(2)), "Alex Chen is 4 days late");
  // The name comes from the thing, and not from the words of its row.
  for (const name of ["Dr. Jane Doe", "Smith, Jane", "Ampere Inc., Berlin. Billing"]) assert.equal(closed({ ...owed(1, "2026-11-12", name), amount: { value: "40.00", currency: "USD" } }), `${name} is 4 days late`);
  assert.equal(closed(owed(2), owed(3), owed(4)), "Task 2, and 2 more");
  assert.equal(closed(owed(2, "2026-11-30")), "Task 2");
});
