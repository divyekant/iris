// A small engine for one job (`j-150`), for the browser tests of its page. It keeps the rules of the real one that the
// page depends on (crates/iris-api/README.md, "Jobs"): an answer names its question, an end is final, and only an
// answer or the engine itself starts the last agent again.
const HOUR = 3_600_000;
const time = (ms) => new Date(ms).toISOString();

export const GOAL = "Get the renewal contract signed by Acme before December 1.";
export const QUESTION = "Dana offers a 5% discount for a contract of two years. Do you want one year or two?";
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
    changesets: [{ id: "cs-88", revision: 1, state: "closed", at: time(now - 25.5 * HOUR), why: "Ask Dana for the terms of 2027.", actions: { applied: 1 } }],
    threads: { "t-3000": { id: "m-3000", subject: "Renewal for 2027", from: { name: "Dana Acme", address: "dana@acme.example" }, date: time(now - 3 * HOUR) } },
    scope: [{ id: "t-3000", kind: "thread", label: "Renewal for 2027", messages: 6, newest: "m-3000" }],
    session: session(state === "working" ? { state: "running", end: null, ended: null } : {}),
    agents: events.filter((e) => e.by === "agent").map(({ at }) => ({ at, agent: "claude-code" })),
    cost: { limit_usd: "0.500000", cost_usd: "0", unknown_usd: "0", left_usd: "0.500000", calls: 0, sessions: 0 },
    ...rest,
  };
}

/** Answer the calls of the page. `at` is the state that the test reads and changes. `fail(call)` can give a status, "down", "lost" for no answer after the write, "late" for a 500 after it, or "cut" for an answer that nobody can read. */
export async function engine(page, { doc = job(), stopped = false, model = { provider: "anthropic", has_key: true }, fail = () => 0 } = {}) {
  const at = { doc, stopped, model, calls: [] };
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
  const post = (path, body) => {
    const j = at.doc.job;
    if (path === "answer") {
      if (j.state !== "needs_you" || body.question !== j.question || body.updated !== j.updated) return [409, { error: "the job asks another question" }];
      move({ state: "working", by: "person", answer: body.answer });
    } else if (path === "finish") {
      if (j.state === "done") return [409, { error: "the job is done" }];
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
    } else if (path === "limit") at.doc = { ...at.doc, cost: { ...at.doc.cost, limit_usd: body.limit_usd } };
    else return [404, { error: "not found" }];
    return [200, at.doc];
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\//, "");
    const body = route.request().postDataJSON?.() ?? null;
    const sends = route.request().method() === "POST";
    const wrong = fail({ path, body, sends, at });
    if (wrong === "down") return route.abort();
    if (typeof wrong === "number" && wrong) return route.fulfill({ status: wrong, json: { error: "Fault of the test." } });
    if (sends && path.startsWith("jobs/j-150/")) {
      at.calls.push([path.slice("jobs/j-150/".length), body]);
      const [status, json] = post(path.slice("jobs/j-150/".length), body);
      return wrong === "lost" ? route.abort() : wrong === "late" ? route.fulfill({ status: 500, json: { error: "Fault of the test." } }) : wrong === "cut" ? route.fulfill({ status, contentType: "application/json", body: '{"job": {' }) : route.fulfill({ status, json });
    }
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
