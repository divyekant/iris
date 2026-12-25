// Which things stand in the brief, and in which group (client/src/ui/brief.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { arrange, beyond, groups, headline, needs, sum } = await load("/src/ui/brief.ts");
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
const talk = (n, more = {}) => ({ id: `v-${n}`, form: "conversation", status: "active", title: `Talk ${n}`, thread: `t-${n}`, participants: [you, dana], latest: { at: "2026-11-15T09:00:00Z", from: dana, snippet: "Are you there?" }, sources: src(n), created: "2026-11-15T09:00:00Z", ...more });
const alert = (n, more = {}) => ({ id: `s-${n}`, form: "signal", status: "active", title: `Alert ${n}`, kind: "security", issuer: { kind: "sender", sender: "p-9", name: "Example Bank" }, sources: src(n), created: "2026-11-16T08:00:00Z", ...more });
const mail = (n, more = {}) => ({ id: `m-${n}`, thread: `t-${n}`, date: "2026-11-16T08:12:00Z", from: { name: "Harbor Clinic", address: "desk@clinic.example" }, subject: `Subject ${n}`, labels: [], ...more });
const gate = (...senders) => ({ count: senders.length, senders, next: null });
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
  const watch = (n, thread, more = {}) => ({ id: `w-${n}`, text: "visa", created: "2026-11-10T09:00:00Z", state: "arrived", arrived: "2026-11-16T08:30:00Z", message: mail(thread, { date: "2026-11-16T08:29:00Z" }), ...more });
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
  const sources = { brief: { ...empty, conversations: section(today) }, gate: gate(...senders) };
  // The conversation of a new sender is in the row of the sender.
  assert.deepEqual(seen(sources), { "Just in": "p-4 p-1", "Can wait": "p-2 p-3" });
  assert.deepEqual(["p-1", "p-2", "p-3", "p-4"].map((id) => { const { title, sub, chip, face } = row(id, sources); return [title, sub, chip?.text, face.tone]; }), [
    ["Person 1", "New person. Talk 1", undefined, "new"], ["Person 2", "New person. Task 2", "Friday", "new"], ["p3@x.example", "New sender", undefined, "new"], ["Person 4", "A new address, 9:01 AM", undefined, "new"],
  ]);
});

test("a job asks now, and a job that no agent works on waits for its date", () => {
  const job = (n, more = {}) => ({ id: `j-${n}`, goal: `Goal ${n}`, created: "2026-11-16T08:00:00Z", updated: "2026-11-16T08:00:00Z", state: "needs_you", ...more });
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
  // The model did not answer, and Iris tries it again: the person has nothing to say.
  assert.deepEqual(rows({ status: { accounts: [], model: true, waits_model: 1, model_retry_at: "2026-11-16T09:10:00Z" } }), []);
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
  const brief = { ...empty, you_owe: { count: 25, items: [todo(1)] }, conversations: { count: 3, items: [talk(1), talk(2)] }, feed: { count: 9, items: [] } };
  const got = groups({ brief, gate: { count: 202, senders: [person(1, [])], next: "x" }, notices: { count: 60, notices: [] } }, NOW);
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
      brief: { ...empty, you_owe: section(...some(withDue)), conversations: section(...some(talk)), signals: section(...some(alert)) },
      gate: gate(...some((n) => person(n, any(2) ? [talk(n)] : []))),
      notices: { count: 0, notices: some((n) => ({ id: `n-${n}`, rule: 1, rule_name: "", title: "x", text: "y", created: "2026-11-16T08:00:00Z", message: any(3) ? mail(n) : null })) },
      watches: some((n) => ({ id: `w-${n}`, text: "x", created: "", state: "arrived", arrived: "2026-11-16T08:00:00Z", message: any(3) ? mail(n) : null })),
    };
    s.notices.count = s.notices.notices.length;
    const rows = all(s);
    const ids = rows.flatMap((t) => [t.id, ...(t.told ?? [])]);
    const threads = new Set([...s.brief.you_owe.items, ...s.gate.senders.flatMap((g) => g.items)].flatMap((x) => x.sources.map((y) => y.thread)));
    for (const x of [...s.brief.you_owe.items, ...s.brief.signals.items, ...s.gate.senders, ...s.notices.notices, ...s.watches]) assert.ok(ids.includes(x.id), `${x.id} is lost`);
    for (const x of s.brief.conversations.items) assert.equal(ids.includes(x.id), !threads.has(x.thread), x.id);
    const pages = rows.map((t) => t.id);
    assert.equal(new Set(pages).size, pages.length);
  }
});

/** An engine for `READ`, with `owe` in the order of their dates. It gives the requests that came. */
function engine(t, owe) {
  const fetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = fetch));
  const asked = [];
  globalThis.fetch = async (url) => {
    const { pathname, searchParams } = new URL(url, "http://iris");
    asked.push(pathname.slice(5));
    const from = Number(searchParams.get("after") ?? 0);
    const part = owe.slice(from, from + 200);
    return Response.json(pathname === "/api/brief" ? { ...empty, you_owe: { count: owe.length, items: part } } : { items: part, next: from + 200 < owe.length ? String(from + 200) : null });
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
  assert.deepEqual(await read(200, 1), [[["Now", 200, 200], ["Can wait", 1, 1]], 3]);
  assert.deepEqual(await read(450, 400), [[["Now", 450, 450], ["Can wait", 400, 150]], 4]);
  assert.deepEqual(await read(400, 0), [[["Now", 400, 400]], 3]);
});

test("in each time zone, a commitment that the brief did not read can wait", async (t) => {
  const [{ READ }, { dueSoon }] = [await load("/src/ui/read.ts"), await load("/src/format.ts")];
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
    for (const zone of ["Etc/GMT+12", "America/Los_Angeles", "UTC", "Asia/Tokyo", "Pacific/Kiritimati"]) assert.deepEqual(dueSoon(others, new Date(now), zone).map((c) => c.due), [], `${zone}, ${new Date(now).toISOString()}`);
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
        brief: { ...empty, you_owe: cut(tasks.filter(([, k]) => k > 1).map(([n, k]) => todo(n, k > 3 ? soon : {}))), feed: cut([1, 2, 3, 4, 5, 6].filter(() => any(3)).map(letter)) },
        later: tasks.filter(([, k]) => k === 1).map(([n]) => todo(n, { status: "deferred", deferred_until: "2026-11-19" })),
        notices: cut(news),
      };
    };
    let now = state();
    let answers = {};
    let page = "";
    let board = arrange(groups(now, NOW), { page, answers, all: true }).board;
    const saw = new Set(board.places.map((p) => p.thing.id));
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
        if (old && !(own.has(t.id) && !(needs(old) && needs(g)))) assert.equal(old.name, g.name, `${name}: ${t.id}`);
      }
      // Only a thing that the person saw before can come back.
      const count = (list) => need(list).flatMap((g) => g.things.filter((t) => !t.calm).map((t) => t.id));
      const back = count(next.groups).filter((id) => !count(was.groups).includes(id) && saw.has(id)).length;
      assert.ok(sum(next.groups) <= sum(was.groups) + back, `${name}: from ${sum(was.groups)} to ${sum(next.groups)}`);
      // A new row comes only by its page, by an answer, at its old place, or from the number of its own source.
      const rests = (list) => Object.fromEntries(list.flatMap((g) => g.rest).map((r) => [r.of, r.n]));
      const from = {};
      for (const t of next.groups.flatMap((g) => g.things)) if (!rows.some((r) => r.id === t.id || t.told?.includes(r.id)) && !saw.has(t.id) && t.id !== page && !own.has(t.id)) from[t.of] = (from[t.of] ?? 0) + 1;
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
      ids.forEach((id) => saw.add(id));
      was = next;
    }
  }
});

test("what the person set aside is the last group, with its day, and the first day is first", () => {
  const aside = (n, day, more = {}) => todo(n, { status: "deferred", deferred_until: day, due: { date: "2026-11-12", strict: false }, ...more });
  const sources = { brief: { ...empty, you_owe: section(todo(1)), feed: section({ id: "f-1", form: "feed", title: "Letter", sources: src(9) }) }, later: [aside(4, "2026-12-24"), aside(2, "2026-11-17"), aside(3, "2026-11-19", { direction: "owed_to_you" }), aside(5, "2026-11-16"), aside(1, "2026-11-20")] };
  // c-1 is in the brief again, so it is not set aside. The engine opens c-5 in a moment.
  assert.deepEqual(seen(sources), { "Can wait": "c-1", "To read": "f-1", Later: "c-5 c-2 c-3 c-4" });
  assert.deepEqual(["c-5", "c-2", "c-3", "c-4"].map((id) => row(id, sources).chip), [{ text: "Today" }, { text: "Tomorrow" }, { text: "Thursday" }, { text: "Dec 24" }]);
  const last = (more) => groups({ brief: empty, ...more }, NOW).at(-1);
  assert.deepEqual([needs(last(sources)), sum(last(sources)), sum(last({ later: [aside(2, "2026-11-17")] }))], [false, "4 things come back", "Task 2"]);
});

test("a new quiet thing waits in silence, and a thing that comes back from Later is new", () => {
  const at = (open, aside, ...letters) => ({ brief: { ...empty, you_owe: section(...open.map((n) => todo(n))), feed: section(...letters.map(letter)) }, later: aside.map((n) => todo(n, { status: "deferred", deferred_until: "2026-11-17" })) });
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
  const at = (open, aside) => ({ brief: { ...empty, owed_to_you: section(...open.map((n) => owed(n))) }, later: aside.map((n) => owed(n, { status: "deferred", deferred_until: "2026-11-17" })) });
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
  const owed = (n, date) => ({ ...todo(n), direction: "owed_to_you", owner: { ...dana, name: "Alex Chen" }, counterparty: you, due: date && { date, strict: false } });
  const closed = (...items) => sum(groups({ brief: { ...empty, owed_to_you: section(...items) } }, NOW)[0]);
  assert.equal(closed(owed(1, "2026-11-12"), owed(2)), "Alex is 4 days late");
  assert.equal(closed(owed(2), owed(3), owed(4)), "Task 2, and 2 more");
  assert.equal(closed(owed(2, "2026-11-30")), "Task 2");
});
