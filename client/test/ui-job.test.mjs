// The words of a job (client/src/ui/job.ts): what it does now, what it asks, and what happened.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { job, session } from "./ui-job-engine.mjs";

const vite = await createServer({ root: new URL("..", import.meta.url).pathname, cacheDir: "node_modules/.vite-ui-job", server: { middlewareMode: true, hmr: false, ws: false }, logLevel: "error" });
after(() => vite.close());
const j = await vite.ssrLoadModule("/src/ui/job.ts");
const { dayIn, formOf, keepForm, programOf } = await vite.ssrLoadModule("/src/ui/job-start.ts");
const e = await vite.ssrLoadModule("/src/ui/job-edit.ts");
const HOUR = 3_600_000;
const time = (ms) => new Date(ms).toISOString();
/** The job after one more event. */
const then = (d, event, rest = {}) => ({ ...d, job: { ...d.job, state: event.state, question: event.question, wait: event.wait, end: event.end, events: [...d.job.events, { at: time(Date.now()), ...event }] }, ...rest });
const texts = (d) => j.passed(d, () => {}).map((s) => s.text);

test("the phase of a job: nobody is said to work on it when nobody does", () => {
  assert.equal(j.phase(job("needs_you")), "asks");
  assert.equal(j.phase(job("waiting")), "waits");
  assert.equal(j.phase(job("done")), "done");
  assert.equal(j.phase(job("working")), "works");
  assert.equal(j.phase(job("working", { session: null })), "new");
  assert.equal(j.phase(job("working", { session: session({ end: "exit", exit: 1 }) })), "stopped");
  assert.equal(j.phase(job("working", { session: session({ end: "stop", state: "ending" }) })), "ends");
  // An answer starts the last agent again. A "Go on" of the person starts none.
  const answered = then(job("needs_you"), { state: "working", by: "person", answer: "One year" });
  assert.equal(j.phase(answered), "soon");
  // The engine tries a start again and again, and for a comment one time.
  const later = Date.now() + 5 * 60_000;
  assert.equal(j.phase(answered, later), "tries");
  assert.equal(j.says(answered, new Date(later)), "Claude Code did not start yet. Iris tries it again.");
  assert.equal(j.phase(then(job("waiting"), { state: "working", by: "engine", why: "comment" }), later), "stopped");
  assert.equal(j.phase(job("working", { session: session({ state: "starting", end: null, ended: null }) })), "starts");
  assert.equal(j.phase(then(job("waiting"), { state: "working", by: "person" })), "stopped");
  assert.equal(j.phase(then(job("waiting"), { state: "working", by: "engine", why: "reply" })), "soon");
  // A session that ended for another reason starts nothing after an answer.
  assert.equal(j.phase({ ...answered, session: session({ end: "revoke" }) }), "stopped");
});

test("the state in words: a wait names its mail only while the mailbox has it", () => {
  const d = job("waiting");
  assert.match(j.says(d), /^It waits for a reply in “Renewal for 2027”, until /);
  assert.equal(j.reply(d), "m-3000");
  // The engine gives no name for a thread that has only mail that the job cannot read.
  const unread = { ...d, threads: { "t-3000": { id: "t-3000", gone: false, subject: null } } };
  assert.match(j.says(unread), /^It waits for a reply until /);
  assert.equal(j.reply(unread), "");
  assert.deepEqual([null, "", "Renewal"].map((label) => j.refName({ label })), ["Mail that Iris does not name", "(no subject)", "Renewal"]);
  assert.deepEqual([0, 1, 1200].map((messages) => j.refMails({ messages })), ["No mail that it can read", "1 mail", "1,200 mails"]);
  const gone = { ...d, threads: { "t-3000": { id: "m-3000", gone: true } } };
  assert.match(j.says(gone), /The mail is not in your mailbox any more\.$/);
  assert.equal(j.reply(gone), "");
  assert.match(j.says(job("waiting", { wait: { until: time(Date.now() + 30 * HOUR) } })), /^It waits until /);
  assert.equal(j.says(job("needs_you")), "", "The question is the page.");
  assert.equal(j.says(job("working", { session: session({ agent: "codex", end: "exit", exit: 1 }) })), "Codex stopped with an error. Nobody works on this job now.");
  for (const end of ["exit", "helper_failed", "stop", "revoke", "time_limit", "engine", "launch_failed"])
    assert.match(j.says(job("working", { session: session({ end }) }), new Date(Date.now() + 24 * HOUR)), /^Claude Code .+\. Nobody works on this job now\.$/, end);
  assert.equal(j.says(then(job("waiting"), { state: "working", by: "engine", why: "comment" }), new Date(Date.now() + 24 * HOUR)), "Claude Code did not start again. Nobody works on this job now.");
  assert.equal(j.says(job("working", { session: session({ end: "engine" }) }), new Date(Date.now() + 24 * HOUR)), "Claude Code stopped, because Iris restarted. Nobody works on this job now.");
});

test("the title is the question, or the goal when the question does not say which job it is", () => {
  const goal = job().job.goal;
  assert.deepEqual(j.heading(job()), { title: "Do you want one year or two?", rest: "Dana offers a 5% discount for a contract of two years." });
  assert.deepEqual(j.heading(job("needs_you", { by: "engine", question: "The due date passed. Answer to go on, or end the job." })), { title: goal, rest: "The due date passed. Answer to go on, or end the job." });
  const long = `${"Many words ".repeat(20)}?`;
  assert.deepEqual(j.heading(job("needs_you", { question: long })), { title: goal, rest: long });
  assert.equal(j.heading(job("waiting")).title, goal);
});

test("each step names the program that took it, also after another one took the job", () => {
  const d = job("waiting", { session: session({ agent: "iris" }) });
  const agents = d.agents.map(({ at }, i) => ({ at, agent: ["codex", "iris"][i] }));
  const changesets = d.changesets.map((c) => ({ ...c, agent: "codex" }));
  // After a wait, the engine starts the agent that waited.
  assert.deepEqual(texts({ ...d, agents, changesets }), ["You started the job.", "Codex asked for 1 change. Iris did it.", "Codex waits for a reply.", "A reply came, so Codex goes on.", "Iris waits for a reply."]);
  const q = job("needs_you", { question: "Pay?", session: session({ agent: "iris" }) });
  const last = q.job.events.at(-1);
  assert.equal(j.asker({ ...q, agents: [{ at: last.at, agent: "codex" }] }, last), "Codex");
  // An engine from before this field: the last program is the best that the page knows.
  assert.equal(j.asker({ ...q, agents: undefined }, last), "Iris");
  // The engine does not know who took an old step, and the page does not guess.
  assert.equal(j.asker({ ...q, agents: [] }, last), "The agent");
  assert.equal(j.named("my-own-tool"), "my-own-tool");
});

test("a request of the job says what became of each change, and opens its page", () => {
  const of = (actions, state = "open") => job("working", { changesets: [{ id: "cs-88", revision: 1, agent: "claude-code", state, at: time(Date.now() - HOUR), why: null, actions }] });
  const say = (d) => texts(d).at(-1);
  assert.equal(say(of({ in_review: 1 })), "Claude Code asked for 1 change. It waits for your answer.");
  assert.equal(say(of({ in_review: 2, applied: 1, denied: 1, replaced: 5 })), "Claude Code asked for 4 changes. 2 of them wait for your answer. Iris did 1 of them. 1 of them was not allowed.");
  assert.equal(say(of({}, "draft")), "Claude Code writes a new version of its request.");
  // The engine does not know who asked, and the agent that works now is not the answer (issue 1329).
  assert.equal(say({ ...of({ applied: 1 }), changesets: of({ applied: 1 }).changesets.map((c) => ({ ...c, agent: null })) }), "The agent asked for 1 change. Iris did it.");
  const opened = [];
  j.passed(of({ in_review: 1 }), (page) => opened.push(page)).at(-1).act.act();
  assert.deepEqual(opened, ["cs-88"]);
});

test("each wait for a reply opens its own mail, also an old one, and never mail that the job cannot read", () => {
  const d = job("working");
  const [first, , back] = d.job.events;
  const wait = (thread) => ({ at: back.at, state: "waiting", by: "agent", wait: { thread, until: back.at } });
  d.job.events = [first, wait("t-3000"), wait("t-41"), wait("t-42"), wait("t-43"), wait(undefined), back];
  d.threads = { "t-3000": d.threads["t-3000"], "t-41": { ...d.threads["t-3000"], id: "m-41", subject: "" }, "t-42": { id: "t-42", gone: false, subject: null }, "t-43": { id: "t-43", gone: true } };
  d.changesets = [];
  const opened = [];
  for (const step of j.passed(d, (page) => opened.push(page))) step.act?.act();
  assert.deepEqual(opened, ["m-3000", "m-41"]);
});

test("what it costs, and who can start it", () => {
  const cost = (cost_usd, sessions = 1) => ({ cost: { limit_usd: "0.500000", cost_usd, unknown_usd: "0", left_usd: "0", calls: 1, sessions } });
  assert.equal(j.spent(job("working", cost("0.043"))), "0.05 of 0.50 USD", "A cost never looks smaller than it is.");
  assert.equal(j.spent(job("working", cost("0.0012"))), "Less than 0.01 of 0.50 USD");
  assert.equal(j.spent(job("working", cost("0", 0))), "", "Iris did not work on it.");
  const lost = cost("0.043");
  assert.equal(j.spent(job("working", { cost: { ...lost.cost, unknown_usd: "0.4" } })), "0.05 to 0.45 of 0.50 USD", "A call had no answer.");
  const some = (cost_usd, unknown_usd, limit_usd) => j.spent(job("working", { cost: { ...lost.cost, cost_usd, unknown_usd, limit_usd } }));
  assert.equal(some("0.001", "0.002", "0.014000"), "Up to 0.01 of 0.014 USD");
  assert.equal(some("0.070000", "0", "2.000000"), "0.07 of 2.00 USD");
  // Each limit that the page says is the limit that goes out.
  for (let n = 1; n < 3_000_000; n += 997) {
    const usd = (n / 1e6).toFixed(6);
    assert.equal(Number(j.dollars(usd)), Number(usd));
    assert.match(j.dollars(usd), /^\d+\.\d{2,6}$/);
    assert.ok(Number(some(usd, "0", "9").split(" of ")[0].replace("Less than ", "")) >= Number(usd), usd);
  }
  const model = (m) => ({ model: m, jobs: { model: "a", limit_usd: "0.5" } });
  assert.equal(j.able(model({ provider: "anthropic", has_key: true })), true);
  for (const m of [null, { provider: "anthropic", has_key: false }, { provider: "local", has_key: true }]) assert.equal(j.able(model(m)), false);
  assert.equal(j.lacks(model({ provider: "anthropic", has_key: true })), "");
  for (const m of [null, { provider: "anthropic", has_key: false }]) assert.equal(j.lacks(model(m)), "Iris needs an API key of Anthropic to do a job.");
  assert.match(j.lacks(model({ provider: "local", has_key: true })), /^A local AI cannot do a job yet\. Iris needs an API key of Anthropic/);
  assert.equal(j.lacks(undefined), "Iris could not read its settings, so it cannot do a job now.");
  assert.equal(j.command(job(), "codex"), "iris job run --agent codex j-150");
  // The last program goes on. The choice of the person counts before the first start.
  assert.deepEqual(j.programs(job(), "codex"), ["claude-code"]);
  assert.deepEqual(j.programs(job("working", { session: null }), "codex"), ["codex"]);
  // Nobody knows which one: the page does not pick one.
  for (const s of [null, session({ agent: "iris" })]) assert.deepEqual(j.programs(job("working", { session: s })), ["claude-code", "codex"]);
  assert.deepEqual(j.programs(job("working", { session: session({ agent: "iris" }) }), "codex"), ["claude-code", "codex"]);
});

test("the day in a goal is the next one with that name, and two days give none", () => {
  const now = new Date("2026-11-18T12:00:00Z"); // A Wednesday.
  const day = (goal) => dayIn(goal, now, "UTC")?.day;
  assert.deepEqual(["Do it today", "tomorrow!", "on Friday", "by wednesday", "on Tuesday", "before December 1", "the 1st of Dec.", "by Nov 3rd", "Feb 29"].map(day), [
    "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-18", "2026-11-24", "2026-12-01", "2026-12-01", "2027-11-03", "2028-02-29",
  ]);
  assert.equal(day("Friday, or on friday"), "2026-11-20");
  for (const none of ["", "Book a dentist", "Friday or Monday", "Fridays", "Nov 31", "may I ask 5 people"]) assert.equal(day(none), undefined, none);
  // A year in the words counts, and words that say another day than the next one give nothing.
  assert.deepEqual(["Send it by Dec 1, 2027", "1 December 2028", "Dec 1 in 2026", "by Nov 20 2,400 EUR", "Pay by Friday, 2400 EUR", "Friday, 2026"].map(day), ["2027-12-01", "2028-12-01", "2026-12-01", "2026-11-20", "2026-11-20", "2026-11-20"]);
  assert.equal(dayIn("Send it by Dec 1, 2027.", now, "UTC").said, "Dec 1, 2027");
  for (const none of ["Dec 1, 2025", "Dec 1, 2400", "Friday, 2027", "Tomorrow, 2028", "Feb 29, 2027", "Dec 1 '27", "Friday next week", "Dec 1 next year", "Summarize last Friday’s meeting", "next Friday", "Every Friday", "since May 1", "last week on Friday", "last week's Friday call", "from tomorrow on", "the second Friday", "Friday, not last Friday", "Dec 1, or Dec 1, 2027", "Finish on Friday in two weeks", "Friday after next", "In 2 weeks, on Friday", "the Friday after", "a week from Friday", "Friday week", "Two Fridays from now, on Friday", "Friday, but not this week", "a fortnight on Friday"]) assert.equal(day(none), undefined, none);
  // Each day of 9 years: its name gives the day itself, or a later one that is not more than 8 years away.
  for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2035, 0, 1); t += 24 * HOUR) {
    const d = new Date(t);
    const words = d.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
    assert.equal(dayIn(`Until ${words}.`, d, "UTC")?.day, d.toISOString().slice(0, 10));
    assert.equal(dayIn(`Until ${words}, ${d.getUTCFullYear() + 1}.`, d, "UTC")?.day, words === "February 29" ? undefined : `${d.getUTCFullYear() + 1}${d.toISOString().slice(4, 10)}`);
    assert.equal(dayIn(d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }), d, "UTC")?.day, d.toISOString().slice(0, 10));
  }
});

test("the calls of an edit end when the engine has each of them, and a wrong field sends nothing", () => {
  const policy = { version: 1, rules: [{ id: 4, effect: "allow", verbs: ["archive"], when: { author: "agent", label: "News" }, job: "j-150" }] };
  const d = job("working");
  assert.deepEqual(e.calls(e.nothing(), d, policy), []);
  // The same value again is no change.
  assert.deepEqual(e.calls({ goal: ` ${d.job.goal} `, due: e.due(e.nothing(), d), limit: "0.5", may: { trash: false }, cut: { "t-3000": false } }, d, policy), []);
  assert.deepEqual(e.calls({ goal: "", limit: "x", may: { tidy: false, 4: false }, cut: { "t-3000": true, "t-9": true } }, d, policy), [{ to: "cut", ref: "t-3000" }], "A rule that the person wrote does not go away here.");
  // A rule with a condition is not a right without one.
  assert.equal(e.allowed(policy, "j-150"), "What your own rules allow");
  assert.equal(e.allowed(policy, "j-1"), "Nothing");
  // A rule for what the person does lets no agent act.
  const own = { version: 1, rules: [{ id: 1, effect: "allow", verbs: ["trash"], when: { author: "person" }, job: "j-150" }, { id: 2, effect: "deny", verbs: ["trash"], job: "j-150" }] };
  assert.deepEqual([e.allowed(own, "j-150"), e.general(own, "j-150"), e.stricter(own, "j-150")], ["Nothing", [], false]);
  // Two copies of one rule are one switch. Off takes both away, so off is off.
  const tidy = e.may(policy, "j-150")[0];
  const two = { version: 1, rules: [...policy.rules, ...[8, 9].map((id) => ({ id, effect: "allow", verbs: [...tidy.verbs], when: { author: "agent" }, job: "j-150" }))] };
  assert.deepEqual(e.general(two, "j-150"), [{ label: "Archive", note: "Label News" }]);
  assert.deepEqual(e.calls({ may: { [tidy.key]: false }, cut: {} }, d, two), [{ to: "revoke", rule: 8 }, { to: "revoke", rule: 9 }]);
  // A rule for each agent also counts for this job. A rule for the steps of the person does not.
  const rule = (id, verbs, when, job) => ({ id, effect: "allow", verbs, when, job });
  const wide = { version: 1, rules: [...policy.rules, rule(5, ["archive"], { author: "agent" }), rule(6, ["trash"], { label: "News" }), rule(7, ["label"], { author: "person" }), rule(8, ["label"], {}, "j-2")] };
  assert.equal(e.allowed(wide, "j-150"), "What your own rules allow");
  const tidied = { version: 1, rules: [rule(1, [...tidy.verbs], { author: "agent" }, "j-150")] };
  const under = (effect, verbs, when = {}, job) => e.allowed({ version: 1, rules: [...tidied.rules, { ...rule(2, verbs, when, job), effect }] }, "j-150");
  assert.equal(e.allowed(tidied, "j-150"), "Tidy the mail");
  assert.equal(under("allow", ["trash"], { label: "News" }), "Tidy the mail and what your own rules allow");
  for (const effect of ["deny", "review"]) assert.match(under(effect, ["archive"], { label: "News" }), /^Tidy the mail\. Some of your rules still ask you/);
  // While Iris only looks, it asks for each step.
  assert.equal(e.allowed({ ...tidied, mode: "observe" }, "j-150"), "Nothing now, because Iris only looks");
  assert.equal(e.allowed({ version: 1, rules: [], mode: "observe" }, "j-150"), "Nothing");
  // These rules are not about a step that the job may do.
  assert.deepEqual([under("deny", ["trash"]), under("deny", ["archive"], { author: "person" }), under("review", ["archive"], {}, "j-2"), under("hide", ["archive"])], Array(4).fill("Tidy the mail"));
  assert.deepEqual(e.general(wide, "j-150"), [{ label: "Archive", note: "Label News" }, { label: "Archive", note: "" }, { label: "Move to the trash", note: "Label News" }]);
  for (const limit of ["0", "0.001", "101", "-1", "1e1", "", "a"]) assert.ok(e.wrong({ limit, may: {}, cut: {} }).limit, limit);
  for (const limit of ["0.01", "100", "1,5", "2 USD"]) assert.equal(e.wrong({ limit, may: {}, cut: {} }).limit, undefined, limit);
  assert.ok(e.wrong({ goal: "a".repeat(2001), may: {}, cut: {} }).goal);
  // The engine refuses each of these (`goal_and_due` in crates/iris-api/src/jobs.rs), and a refusal comes after other calls.
  for (const goal of ["", " \n", "\u0085", "Sign\0 it", "Sign it \ud83d"]) assert.ok(e.wrong({ goal, may: {}, cut: {} }).goal, JSON.stringify(goal));
  assert.equal(e.wrong({ goal: "Sign it 😀", may: {}, cut: {} }).goal, undefined);
  for (const due of ["0001-01-01", "1969-12-30", "10000-01-01"]) assert.ok(e.wrong({ due, may: {}, cut: {} }).due, due);
  for (const due of ["1970-01-02", "9999-12-30"]) assert.equal(e.wrong({ due, may: {}, cut: {} }).due, undefined, due);
});

test("a form from the browser is whole or not there, also when somebody changed what the browser keeps", () => {
  const kept = new Map();
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  Object.assign(globalThis, { sessionStorage: store, localStorage: store });
  const form = { goal: "Book a dentist.", due: "2026-11-20", who: "iris", picked: true, limit: "2", request: "r-1", asked: ["m-1"], made: "j-1", until: null, sent: "2026-11-20 Book a dentist.", shown: "2026-11-20 Book a dentist." };
  keepForm("job/new", form);
  assert.deepEqual(formOf("job/new"), form);
  // An older Iris kept Claude Code by itself, and Codex only for the person. When nobody knows, the person says it again.
  for (const who of ["claude-code", "codex"]) for (const picked of [undefined, true, "true", 1]) for (const sent of [undefined, form.sent]) {
    kept.set("iris.job.job/new", JSON.stringify({ ...form, who, picked, sent }));
    assert.equal(formOf("job/new").who, picked === true || sent || who === "codex" ? who : "", `${who} ${picked} ${sent}`);
  }
  // Each part of a good form gets each of these values, and the text of it is cut at each place.
  const odd = ["codex; touch x #", "codex", null, 0, 1, true, "", "x", [], [null], [1], [{}], [{ goal: 1, due: null }], [{ goal: "a", due: 2 }], [{ goal: "a" }], [[]], {}, { goal: "a" }];
  const text = (v) => typeof v === "string";
  const check = (raw) => {
    kept.set("iris.job.job/new", raw);
    kept.set("iris.job.programs", raw);
    assert.ok(["", "claude-code", "codex"].includes(programOf("goal")), raw);
    const f = formOf("job/new");
    if (!f) return;
    assert.ok(text(f.goal) && text(f.request) && f.request && [f.due, f.limit, f.sent, f.shown, f.until ?? undefined].every((v) => v === undefined || text(v)), raw);
    assert.ok([undefined, "", "iris", "claude-code", "codex"].includes(f.who), raw);
    assert.ok(f.asked === undefined || (Array.isArray(f.asked) && f.asked.every(text)), raw);
    assert.ok(f.made === undefined || /^j-\d+$/.test(f.made), raw);
  };
  for (const v of odd) check(JSON.stringify(v));
  for (const name of Object.keys(form)) for (const v of odd) check(JSON.stringify({ ...form, [name]: v }));
  const raw = JSON.stringify(form);
  for (let i = 0; i <= raw.length; i++) (check(raw.slice(0, i)), check(raw.slice(i)));
});

test("each amount that the form takes is one that the engine takes, and each amount of the engine goes in", () => {
  let seed = 11;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const ok = (limit) => !e.wrong({ limit, may: {}, cut: {} }).limit;
  /** `parse_usd` and `limit` of iris-setting: micro-USD, or undefined for a refusal. */
  const engine = (text) => {
    const [, whole, part = ""] = /^([0-9]{1,12})(?:\.([0-9]{1,6}))?$/.exec(text) ?? [];
    const micro = whole && BigInt(whole + part.padEnd(6, "0"));
    return micro >= 10_000n && micro <= 100_000_000n ? micro : undefined;
  };
  // Each valid amount, in the ways that a person writes it.
  for (const micro of [10_000, 100_000_000, ...Array.from({ length: 2000 }, () => 10_000 + next(99_990_001))]) {
    const text = (micro / 1e6).toFixed(6);
    const typed = [text, text.replace(/\.?0+$/, ""), text.replace(".", ","), `  ${text} USD `, `${text}usd`][next(5)];
    assert.ok(ok(typed), typed);
    assert.equal(engine(e.amount(typed)), BigInt(micro), typed);
  }
  // Any text: what the form takes, the engine takes too. What it refuses goes nowhere.
  const bits = [..."0123456789", ..."0159.,", " ", "\n", "\u00a0", "-", "+", "e", "$", "USD", "usd", "\u0663", "\uff11", "\ud83d\ude00", "\0"];
  const d = job("working");
  let taken = 0;
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: next(9) }, () => bits[next(bits.length)]).join("");
    const out = e.calls({ limit: text, may: {}, cut: {} }, d, undefined);
    if (!ok(text)) assert.deepEqual(out, [], JSON.stringify(text));
    else {
      taken++;
      assert.notEqual(engine(e.amount(text)), undefined, JSON.stringify(text));
      if (out.length) assert.deepEqual(out, [{ to: "limit", usd: e.amount(text) }]);
    }
  }
  assert.ok(taken > 1000, `${taken}`);
});
