// The words of a job (client/src/ui/job.ts): what it does now, what it asks, and what happened.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { job, session } from "./ui-job-engine.mjs";

const vite = await createServer({ root: new URL("..", import.meta.url).pathname, cacheDir: "node_modules/.vite-ui-job", server: { middlewareMode: true, hmr: false, ws: false }, logLevel: "error" });
after(() => vite.close());
const j = await vite.ssrLoadModule("/src/ui/job.ts");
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
  const of = (actions, state = "open") => job("working", { changesets: [{ id: "cs-88", revision: 1, state, at: time(Date.now() - HOUR), why: null, actions }] });
  const say = (d) => texts(d).at(-1);
  assert.equal(say(of({ in_review: 1 })), "Claude Code asked for 1 change. It waits for your answer.");
  assert.equal(say(of({ in_review: 2, applied: 1, denied: 1, replaced: 5 })), "Claude Code asked for 4 changes. 2 of them wait for your answer. Iris did 1 of them. 1 of them was not allowed.");
  assert.equal(say(of({}, "draft")), "Claude Code writes a new version of its request.");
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
  assert.equal(j.command(job()), "iris job run --agent claude-code j-150");
  assert.equal(j.command(job("working", { session: session({ agent: "iris" }) })), "iris job run --agent claude-code j-150");
});
