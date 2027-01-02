// A small engine for one request to change the mailbox (`cs-90`), for the browser tests of its page. It keeps the
// rules of the real one that the page depends on (crates/iris-api/README.md): the hash, the revision, a final no,
// a withdraw, the comments with their key, and the history with its undo.
const HOUR = 3_600_000;
const NAMES = [["Market Morning", "The week in markets, in five minutes"], ["Mail Weekly", "Issue 213: The two-minute rule"], ["Example Books", "Your receipt, 12.00 EUR"], ["Paper Mill", "Your receipt, 31.75 EUR"]];

export const action = (n, verb, from, mails, rest = {}) => ({
  n, revision: 1, verb, targets: {}, resolved: { messages: Array.from({ length: mails }, (_, i) => `m-${from + i}`) }, args: {}, why: null, flags: [], hash: `${n}`.repeat(64), decision: { state: "in_review" }, ...rest,
});
export const tidy = () => [
  action(1, "archive", 3000, 412, { why: "Newsletters that you do not open, from the last 30 days" }),
  action(2, "label", 5002, 35, { args: { label: "Receipts" }, why: "They came before you made your rule “Receipts”" }),
];
/** A mail that an agent wrote, as the engine gives it while it waits: the parts that gave a flag stand alone. */
export const reminder = (rest = {}) => ({
  draft: "d-21", thread: "t-3000", readable: true, change: "update",
  to: [{ address: "news@0.example" }], cc: [], subject: [{ text: "Re: Renewal for 2027" }],
  body: [{ text: "Hi, did you have time to sign the renewal? " }, { text: "We need it by December 1.", flags: ["date"] }, { text: "\n\nThe signed copy is enough. A scan is fine." }], ...rest,
});
export const send = (n = 1, rest = {}) => action(n, "send", 3000, 1, { targets: { drafts: [`d-${20 + n}`] }, flags: ["date"], ...rest });

/** Answer the calls of the page. `at` is the state that the test reads and changes. `fail(call)` can give a status, or "lost" for no answer after the write. */
export async function engine(page, { mode = "apply", stopped = false, author = { kind: "triage" }, actions = tidy(), why = "Newsletters that you do not open leave the inbox. Receipts get a label. Mail from a person stays.", fail = () => 0, slow = 0, drafts = {}, sending = true, bcc = null } = {}) {
  const now = Date.now();
  const time = (ms) => new Date(ms).toISOString();
  // The page has a clock of its own. `skip` moves the clock of the engine.
  const at = { skip: 0, mode, stopped, sending, bcc, drafts, calls: [], ledger: [], noes: [], revisions: [{ revision: 1, why, submitted: time(now - 3 * HOUR) }], doc: { id: "cs-90", revision: 1, author, why, created: time(now - 3 * HOUR), submitted: time(now - 3 * HOUR), state: "open", actions } };
  const { doc } = at;
  const HOLD = 60_000;
  /** Each mail that waits to leave, with the time that it leaves. */
  const leaves = () => doc.actions.filter((a) => a.verb === "send" && ["approved", "held"].includes(a.decision?.state)).map((a) => ({ a, draft: a.targets.drafts[0], at: Date.parse(a.decision.at) + HOLD }));
  const by = (state, rest = {}) => ({ state, by: "person", at: time(Date.now() + at.skip), ...rest });
  /** What the engine does between two calls. */
  at.tick = () => {
    for (const a of doc.actions) {
      if (!["approved", "held"].includes(a.decision?.state) || at.mode === "observe" || at.stopped) continue;
      if (a.verb === "send") {
        a.decision.state = "held";
        if (!at.sending || at.bcc || Date.now() + at.skip < Date.parse(a.decision.at) + HOLD) continue;
      }
      const id = `l-${100 + at.ledger.length}`;
      at.ledger.push({ id, verb: a.verb, args: a.args, state: "applied", at: time(Date.now() + at.skip), error: null, messages: a.resolved.messages.length, changed: a.resolved.messages.length, can_undo: !["send", "draft"].includes(a.verb), undo_open: false, action: a });
      Object.assign(a, { ledger: id, decision: { ...a.decision, state: "applied" } });
    }
    for (const e of at.ledger) if (e.undo_open) (Object.assign(e, { undo_open: false, state: "undone" }), (e.action.decision.state = "undone"));
    if (doc.state === "open" && doc.actions.every((a) => !["proposed", "in_review", "approved", "held"].includes(a.decision?.state))) doc.state = "closed";
  };
  /** The author sends a new version. */
  at.revise = (next, reason = doc.why) => {
    for (const a of doc.actions) if (["proposed", "in_review"].includes(a.decision?.state)) a.decision = { state: "replaced" };
    doc.revision++;
    doc.why = reason;
    at.revisions.push({ revision: doc.revision, why: reason, submitted: time(Date.now() + at.skip) });
    doc.actions.push(...next.map((a) => ({ ...a, revision: doc.revision, hash: `${doc.revision}${a.n}`.repeat(32) })));
  };
  /** Each "no" that still stands has its way back, as in the list of the decisions. */
  const stands = (no) => doc.state !== "withdrawn" && no.actions.every((a) => a.revision === doc.revision && a.verb !== "send" && a.decision.state === "denied");
  const decisions = () => at.noes.filter((no) => no.actions.some((a) => a.decision.state === "denied")).map((no) => ({ kind: "change", decision: "deny", id: "cs-90", title: doc.why, at: no.at, count: no.actions.length, until: null, undone: false, undo: stands(no) ? { path: "/api/changesets/cs-90/reopen", body: { decision: no.n } } : null }));
  const post = (path, body) => {
    const refuse = (error) => [409, { error }];
    if (path === "changesets/cs-90/decide") {
      if (!(body.actions.length >= 1 && body.actions.length <= 500)) return [400, { error: "1 to 500 actions" }];
      const list = body.actions.map((d) => [d, doc.actions.find((a) => a.n === d.n && a.revision === d.revision)]);
      if (doc.state !== "open" || list.some(([d, a]) => !["proposed", "in_review"].includes(a?.decision?.state) || (d.approve && d.hash !== a.hash))) return refuse("the action changed");
      for (const [d, a] of list) a.decision = d.approve ? by("approved") : by("denied");
      const no = list.flatMap(([d, a]) => (d.approve ? [] : [a]));
      if (no.length) at.noes.unshift({ n: at.noes.length + 1, at: no[0].decision.at, actions: no });
      return [200, doc];
    }
    if (path === "changesets/cs-90/reopen") {
      const no = at.noes.find((x) => x.n === body.decision && stands(x));
      if (!no) return refuse("this is not a decision that stands now");
      for (const a of no.actions) a.decision = { state: "in_review", by: "engine" };
      doc.state = "open";
      return [200, doc];
    }
    if (path === "changesets/cs-90/withdraw") {
      if (doc.state === "withdrawn") return refuse("the changeset is withdrawn");
      Object.assign(doc, { state: "withdrawn", withdrawn_by: "person" });
      for (const a of doc.actions) if (["proposed", "in_review", "approved", "held"].includes(a.decision?.state) || !a.decision) a.decision = { state: "cancelled", by: "author" };
      return [200, doc];
    }
    if (path === "changesets/cs-90/comments") {
      const had = (doc.comments ??= []).find((k) => k.key === body.key);
      if (had) return [200, had];
      if (doc.state !== "open" || body.revision !== doc.revision || !["agent", "local"].includes(doc.author.kind)) return refuse("the changeset has a newer revision");
      doc.comments.push({ ...body, at: time(Date.now() + at.skip) });
      return [200, doc.comments.at(-1)];
    }
    const stop = path.match(/^outbox\/(d-\d+)\/cancel$/)?.[1];
    if (stop) {
      const send = leaves().find((s) => s.draft === stop);
      if (!send) return [404, { error: "not found" }];
      send.a.decision = by("denied", { reason: "Cancelled in the outbox." });
      return [200, { cancelled: stop }];
    }
    const entry = at.ledger.find((e) => path === `ledger/${e.id}/undo`);
    if (!entry?.can_undo) return refuse("This change has no undo now.");
    Object.assign(entry, { can_undo: false, undo_open: true });
    return [200, entry];
  };
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\//, "");
    const body = route.request().postDataJSON?.() ?? null;
    const sends = route.request().method() === "POST";
    const wrong = fail({ path, body, sends, at });
    if (wrong === "down") return route.abort();
    if (typeof wrong === "number" && wrong) return route.fulfill({ status: wrong, json: { error: "Fault of the test." } });
    if (sends) {
      at.calls.push([path, body]);
      if (slow) await new Promise((r) => setTimeout(r, slow));
      const [status, json] = post(path, body);
      return wrong === "lost" ? route.abort() : route.fulfill({ status, json });
    }
    if (path === "decisions") return route.fulfill({ json: { decisions: decisions(), next: null } });
    if (path === "stop") return route.fulfill({ json: { stopped: at.stopped } });
    if (path === "ledger") {
      const [most, below] = ["limit", "after"].map((k) => Number(url.searchParams.get(k)));
      return route.fulfill({ json: { entries: at.ledger.filter((e) => Number(e.id.slice(2)) < below).slice(-most).reverse().map(({ action: _, ...e }) => e), next: null } });
    }
    if (path === "messages") {
      const ids = url.searchParams.get("ids").split(",");
      if (ids.length > 200) return route.fulfill({ status: 400, json: { error: "at most 200 IDs" } });
      return route.fulfill({ json: { messages: ids.map((id) => {
        const n = Number(id.slice(2));
        const [name, subject] = NAMES[n % NAMES.length];
        return n % 97 === 13 ? { id, gone: true } : { id, thread: `t-${n}`, received: time(now - (n % 50) * 24 * HOUR), from: { name, address: `news@${n % 4}.example` }, subject, labels: ["INBOX"] };
      }) } });
    }
    if (path === "changesets") return route.fulfill({ json: { changesets: doc.state === "open" ? [doc] : [] } });
    if (path === "changesets/cs-90/drafts") return route.fulfill({ json: { drafts: doc.actions.filter((a) => ["proposed", "in_review"].includes(a.decision?.state) && at.drafts[a.n]).map((a) => ({ revision: a.revision, n: a.n, ...at.drafts[a.n] })) } });
    const draft = Object.values(at.drafts).find((d) => path === `drafts/${d.draft}`);
    const plain = (parts) => parts.map((p) => p.text).join("");
    if (draft) return route.fulfill({ json: { draft: draft.draft, account: "a-1", thread: draft.thread, to: draft.to.map((r) => r.address), cc: draft.cc.map((r) => r.address), bcc: [], subject: plain(draft.subject), body: plain(draft.body), attachments: [], change: null } });
    if (path === "outbox") return route.fulfill({ json: { sending: { on: at.sending, since: null }, count: leaves().length, next: null, sends: leaves().map((s) => ({ draft: s.draft, state: s.a.decision.state, approved: s.a.decision.at, leaves: at.sending ? time(s.at) : null, flags: s.a.flags, readable: true, bcc_check: at.bcc })) } });
    if (path === "changesets/cs-90/revisions") return route.fulfill({ json: { revisions: at.revisions } });
    if (path === "changesets/cs-90/would") return route.fulfill({ json: { would: [] } });
    if (path === "changesets/cs-90") {
      await route.fulfill({ json: doc });
      return at.tick();
    }
    if (path === "status") {
      const answer = await (await route.fetch()).json();
      return route.fulfill({ json: { ...answer, mode: at.mode } });
    }
    return route.fallback();
  });
  return at;
}

/** The step goes to the engine a moment after its button goes away. */
export async function until(test) {
  for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 25));
  if (!test()) throw new Error("The engine did not get the step.");
}
