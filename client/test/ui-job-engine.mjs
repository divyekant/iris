// A small engine for one job (`j-150`), for the browser tests of its page. It keeps the rules of the real one that the
// page depends on (crates/iris-api/README.md, "Jobs"): an answer names its question, an end is final, and only an
// answer or the engine itself starts the last agent again.
const HOUR = 3_600_000;
const time = (ms) => new Date(ms).toISOString();

export const GOAL = "Get the renewal contract signed by Acme before December 1.";
export const QUESTION = "Dana offers a 5% discount for a contract of two years. Do you want one year or two?";
/** The mails of the test, for the search and for the preview of a conversation. The job cannot read `hidden` now. */
export const MAIL = [
  { id: "m-41", thread: "t-40", date: "2026-11-02T10:00:00Z", from: { name: "Brightline", address: "billing@brightline.example" }, subject: "Our new bank details", labels: ["INBOX"] },
  { id: "m-42", thread: "t-40", date: "2026-11-03T10:00:00Z", from: { name: "Paul Reyes", address: "paul@brightline.example" }, subject: "Re: Our new bank details", labels: ["INBOX"], hidden: true, hostile: true },
  { id: "m-51", thread: "t-50", date: "2026-10-12T10:00:00Z", from: { name: "Brightline", address: "sales@brightline.example" }, subject: "Quote for the new site", labels: ["INBOX"] },
  { id: "m-61", thread: "t-60", date: "2026-10-01T10:00:00Z", from: { name: "Harbor Clinic", address: "desk@clinic.example" }, subject: "Your test results are ready", labels: ["INBOX"] },
];
export const session = (rest = {}) => ({ id: "se-9", agent: "claude-code", state: "ended", end: "job_state", exit: null, ended: time(Date.now() - HOUR), ...rest });

/** A job in one state. `rest` changes the document. */
export function job(state = "needs_you", { goal = GOAL, due = time(Date.now() + 5 * 24 * HOUR), question = QUESTION, by = "agent", options = ["One year", "Two years"], why, wait = { thread: "t-3000", until: time(Date.now() + 3 * 24 * HOUR) }, end = "complete", ender = "agent", ...rest } = {}) {
  const now = Date.now();
  const events = [
    { at: time(now - 26 * HOUR), state: "working", by: "person" },
    { at: time(now - 25 * HOUR), state: "waiting", by: "agent", wait: { thread: "t-3000", until: time(now + 48 * HOUR) }, why: "Dana must send the terms first." },
    { at: time(now - 3 * HOUR), state: "working", by: "engine", why: "reply" },
  ];
  const now_ = {
    working: {}, waiting: { wait }, needs_you: { question }, done: { end },
  }[state];
  if (state === "waiting") events.push({ at: time(now - 2 * HOUR), state, by: "agent", wait, why });
  if (state === "needs_you") events.push({ at: time(now - 2 * HOUR), state, by, question, ...(by === "agent" && options.length ? { options } : {}), why: by === "engine" ? "due" : why });
  if (state === "done") events.push({ at: time(now - 2 * HOUR), state, by: ender, end, why });
  return {
    job: { id: "j-150", goal, due, created: events[0].at, updated: events.at(-1).at, state, ...now_, events },
    changesets: [{ id: "cs-88", revision: 1, agent: "claude-code", state: "closed", at: time(now - 25.5 * HOUR), why: "Ask Dana for the terms of 2027.", actions: { applied: 1 } }],
    threads: { "t-3000": { id: "m-3000", subject: "Renewal for 2027", from: { name: "Dana Acme", address: "dana@acme.example" }, received: time(now - 3 * HOUR) } },
    scope: [{ id: "t-3000", kind: "thread", label: "Renewal for 2027", messages: 6, newest: "m-3000" }],
    session: session(state === "working" ? { state: "running", end: null, ended: null } : {}),
    agents: events.filter((e) => e.by === "agent").map(({ at }) => ({ at, agent: "claude-code" })),
    cost: { limit_usd: "0.500000", cost_usd: "0", unknown_usd: "0", left_usd: "0.500000", calls: 0, sessions: 0 },
    ...rest,
  };
}

/** Answer the calls of the page. `at` is the state that the test reads and changes. `fail(call)` can give a status, "down", "lost" for no answer after the write, "late" for a 500 after it, or "cut" for an answer that nobody can read. */
export async function engine(page, { doc = job(), stopped = false, model = { provider: "anthropic", has_key: true }, fail = () => 0, slow = 0, mail = MAIL } = {}) {
  const at = { doc, stopped, model, calls: [], mail: structuredClone(mail), policy: { mode: "apply", version: 7, next_id: 30, rules: [], error: null, file: { state: "same" } } };
  const move = (event) => {
    const j = at.doc.job;
    const { wait: _w, question: _q, end: _e, ...rest } = j;
    const e = { at: time(Date.now()), ...event };
    const { by: _b, at: when, answer: _a, why: _y, options: _o, ...state } = e;
    at.doc = { ...at.doc, job: { ...rest, ...state, updated: when, events: [...j.events, e] }, agents: e.by === "agent" ? [...at.doc.agents, { at: when, agent: at.doc.session?.agent }] : at.doc.agents };
  };
  at.move = move;
  /** An agent works on the job from now on. */
  at.start = (agent = at.doc.session?.agent) => {
    at.doc = { ...at.doc, session: session({ id: "se-10", agent, state: "running", end: null, ended: null }) };
  };
  const preview = (thread) => at.mail.filter((m) => m.thread === thread).map(({ hidden, ...m }) => ({ received: m.date, ...m, readable: !hidden }));
  const rules = (path, body) => {
    if (body.version !== at.policy.version) return [409, { error: "The rules changed. Look at them again." }];
    const { rules, next_id } = at.policy;
    if (path === "remove") at.policy = { ...at.policy, rules: rules.filter((r) => r.id !== body.id) };
    else at.policy = { ...at.policy, next_id: next_id + 1, rules: [...rules, { id: next_id, effect: "allow", verbs: body.verbs, when: { author: "agent", ...(body.verbs.includes("draft") ? { recipients: "thread" } : {}) }, job: body.job, name: `Rule ${next_id}` }] };
    at.policy.version++;
    return [200, at.policy];
  };
  const post = (path, body) => {
    const j = at.doc.job;
    if (j.state === "done") return [409, { error: "the job is done" }];
    if (body.unstarted && (at.doc.session || j.state !== "working")) return [409, { error: "This job started already." }];
    if (path === "answer") {
      if (j.state !== "needs_you" || body.question !== j.question || body.updated !== j.updated) return [409, { error: "the job asks another question" }];
      move({ state: "working", by: "person", answer: body.answer });
    } else if (path === "finish") {
      move({ state: "done", by: "person", end: body.end });
      at.doc = { ...at.doc, scope: [] };
    } else if (path === "wake") {
      if (j.state !== "waiting" || body.events !== j.events.length) return [409, { error: "the job does not wait" }];
      move({ state: "working", by: "person" });
    } else if (path === "run") {
      if (at.stopped) return [409, { error: "Iris is stopped." }];
      if (at.doc.session && !at.doc.session.end) return [409, { error: "a session of this job is live" }];
      if (body.limit_usd) at.doc = { ...at.doc, cost: { ...at.doc.cost, limit_usd: body.limit_usd } };
      at.start(body.agent);
      // What a fast agent does before the answer.
      at.fast?.();
    } else if (path === "edit") {
      if (!body.goal.trim() || body.goal.includes("\0")) return [400, { error: "the goal must have 1 to 2000 characters, and no NUL" }];
      const { due: _, ...rest } = j;
      at.doc = { ...at.doc, job: { ...rest, goal: body.goal, ...(body.due && { due: body.due }) } };
      return [200, at.doc.job];
    } else if (path === "limit") at.doc = { ...at.doc, cost: { ...at.doc.cost, limit_usd: body.limit_usd } };
    else if (path === "scope") {
      const now = preview(body.thread);
      if (now.map((m) => m.id).join() !== body.messages.join()) return [409, { error: "the thread changed" }];
      at.doc = { ...at.doc, scope: [...at.doc.scope.filter((r) => r.id !== body.thread), { id: body.thread, kind: "thread", label: now[0].subject, messages: now.filter((m) => m.readable).length, newest: now.at(-1).id }] };
    } else if (path === "scope/remove") {
      if (!at.doc.scope.some((r) => r.id === body.ref)) return [404, { error: "not found" }];
      at.doc = { ...at.doc, scope: at.doc.scope.filter((r) => r.id !== body.ref), session: { ...at.doc.session, ...(at.doc.session.end ? {} : { state: "ended", end: "revoke", ended: time(Date.now()) }) } };
    } else return [404, { error: "not found" }];
    return [200, at.doc];
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\//, "");
    const body = route.request().postDataJSON?.() ?? null;
    const sends = route.request().method() === "POST";
    const wrong = fail({ path, body, sends, at });
    if (wrong === "down") return route.abort();
    if (sends && slow) await new Promise((r) => setTimeout(r, slow));
    if (typeof wrong === "number" && wrong) return route.fulfill({ status: wrong, json: { error: "Fault of the test." } });
    if (sends && path.startsWith("jobs/j-150/")) {
      at.calls.push([path.slice("jobs/j-150/".length), body]);
      const [status, json] = post(path.slice("jobs/j-150/".length), body);
      return wrong === "lost" ? route.abort() : wrong === "late" ? route.fulfill({ status: 500, json: { error: "Fault of the test." } }) : wrong === "cut" ? route.fulfill({ status, contentType: "application/json", body: '{"job": {' }) : route.fulfill({ status, json });
    }
    if (sends && path.startsWith("policy/")) {
      at.calls.push([path, body]);
      const [status, json] = rules(path.slice("policy/".length), body);
      return wrong === "lost" ? route.abort() : wrong === "late" ? route.fulfill({ status: 500, json: { error: "Fault of the test." } }) : route.fulfill({ status, json });
    }
    if (sends && path === "jobs") {
      at.calls.push([path, body]);
      // Typed words with a new request are a new job, which takes the place of the old one here.
      if (at.taken && (body.item || at.request === body.request)) return route.fulfill({ status: 409, json: { error: "A job has this item.", job: at.taken, same: at.request === body.request } });
      const now = time(Date.now());
      at.taken = "j-150";
      at.request = body.request;
      at.doc = job("working", { goal: body.goal, session: null, agents: [], changesets: [], threads: {}, scope: [] });
      at.doc.job = { ...at.doc.job, created: now, updated: now, events: [{ at: now, state: "working", by: "person" }] };
      if (!body.due) delete at.doc.job.due;
      else at.doc.job.due = body.due;
      return wrong === "lost" ? route.abort() : route.fulfill({ status: 201, json: at.doc.job });
    }
    if (path === "policy") return route.fulfill({ json: at.policy });
    if (path === "search") {
      const ask = new URL(route.request().url()).searchParams;
      const q = ask.get("q").toLowerCase().split(/\s+/);
      // Each word is a full word. With `open=true`, the last one can be the start of a word.
      const has = (m) => q.every((w, i) => `${m.subject} ${m.from.name}`.toLowerCase().split(/\W+/).some((x) => x === w || (ask.get("open") === "true" && i === q.length - 1 && x.startsWith(w))));
      const hit = at.mail.filter((m) => ask.get("q") === "label:INBOX" || has(m));
      return route.fulfill({ json: { messages: hit.sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, Number(ask.get("limit"))).map(({ hidden: _, hostile: __, ...m }) => ({ received: m.date, ...m })), hostile: hit.filter((m) => m.hostile).map((m) => m.id) } });
    }
    const thread = path.match(/^jobs\/j-150\/scope\/(t-\d+)$/)?.[1];
    if (thread) return route.fulfill({ json: { messages: preview(thread) } });
    if (path === "jobs/j-150") return at.doc ? route.fulfill({ json: at.doc }) : route.fulfill({ status: 404, json: { error: "not found" } });
    // The brief shows the job as long as it needs the person.
    if (path === "jobs") {
      const state = new URL(route.request().url()).searchParams.get("state");
      const { events: _, ...row } = at.doc?.job ?? {};
      const here = at.doc && (state === row.state || (state === "open" && row.state !== "done"));
      return route.fulfill({ json: { jobs: here ? [row] : [], next: null, sessions: here && at.doc.session ? { [row.id]: at.doc.session } : {} } });
    }
    if (path === "stop") return route.fulfill({ json: { stopped: at.stopped } });
    if (path === "model") return route.fulfill({ json: { model: at.model, jobs: { model: "a-model", limit_usd: "0.500000" } } });
    return route.fallback();
  });
  return at;
}
