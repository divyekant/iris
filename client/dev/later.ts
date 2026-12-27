// Later and the decisions list of the dev server (card R6-41), as crates/iris-api/src/later.rs and
// decisions.rs. Nothing here copies the state of a thing: `look` reads it at each request, so a thing
// is away only while its day is after today, nothing new came, and it still waits.
import type { Decided, DecisionPage, LaterPage, LaterThing } from "../src/api";

/** A thing now: its title, if it waits for the person, and the newest event. The mark grows with each event. `mails`: those of a conversation, and the newest one of a sender. */
export type Seen = { title: string | null; waits: boolean; mark: string | number; mails?: string[] };
/** `until` is null for a conversation that is done until a new mail comes (R6-26). `entry`: the answer to a commitment that it is a part of. */
type Row = { n: number; id: string; until: string | null; since: string; mark: string | number; ended: boolean; back: boolean; entry?: string };
type Key = (string | number)[];

export type World = {
  /** Today in the time zone of the owner. */
  today: () => string;
  /** Any thing with a row: a `v-`, `cs-`, `j-`, `p-`, `g-`, `rp-` or `w-` ID. */
  look: (id: string) => Seen | undefined;
  /** The deferred commitments. */
  deferred: () => LaterThing[];
  /** The verb `defer` and its undo. A string is the reason of a 409, and false is a 404. */
  defer: (id: string, until: string) => boolean | string;
  undefer: (id: string) => boolean;
  /** Take back the answer to a commitment, when it is still the last one. */
  unanswer?: (entry: string) => unknown;
};

/** The body of a request as an object. Undefined: it is not JSON, or no object. */
export function bodyOf(text: string): Record<string, unknown> | undefined {
  try {
    const body = JSON.parse(text);
    return body && typeof body === "object" && !Array.isArray(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

/** An ID of the kind `p`, as `iris_store::parse_id`: its number is at most the highest `i64`. */
const isId = (p: "m" | "v", id: unknown): id is string => typeof id === "string" && new RegExp(`^${p}-[1-9]\\d{0,18}$`).test(id) && BigInt(id.slice(2)) < 2n ** 63n;
/** The IDs of mails (`seen`). The body of a request can hold anything. */
export const areMails = (list: unknown): list is string[] => Array.isArray(list) && list.every((m) => isId("m", m));
/** What Done with a bundle takes (`takes`): at most 1,000 numbers of letters with a comma between them, or nothing. */
export const isTakes = (text: unknown): text is string => typeof text === "string" && (!text || (text.split(",").length <= 1000 && areMails(text.split(",").map((n) => `m-${n}`))));

/** A real day, as `iris_changeset::is_date`: `Date` moves a day that is not there, so its text differs. */
export function isDay(text: unknown): text is string {
  if (typeof text !== "string" || !/^\d{4}-\d\d-\d\d$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === text;
}

const compare = (a: Key, b: Key) => {
  const i = a.findIndex((x, n) => x !== b[n]);
  return i < 0 ? 0 : a[i] < b[i] ? -1 : 1;
};
const hex = (key: Key) => [...JSON.stringify(key)].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
function unhex(token: string, like: string): Key | undefined {
  if (!/^([0-9a-f]{2})+$/.test(token)) return undefined;
  try {
    const key: unknown = JSON.parse(token.replace(/../g, (x) => String.fromCharCode(parseInt(x, 16))));
    return Array.isArray(key) && key.map((x) => typeof x).join() === like ? key : undefined;
  } catch {
    return undefined;
  }
}
/** One page of a sorted list. `like` is the types of a key. A string is the reason of a 400. */
function pageOf<T>(list: { key: Key; value: T }[], like: string, q: URLSearchParams): { values: T[]; next: string | null } | string {
  const [limit, after] = [q.get("limit") ?? "50", q.get("after")];
  if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) return "limit must be 1 to 200";
  const from = after === null ? undefined : unhex(after, like);
  if (after !== null && !from) return `after ${after} is not the next value of a page`;
  const rest = from ? list.filter((x) => compare(x.key, from) > 0) : list;
  const part = rest.slice(0, Number(limit));
  return { values: part.map((x) => x.value), next: rest.length > part.length ? hex(part[part.length - 1].key) : null };
}

/** A decision with no `at`. `entry` and `rule` are here only when it has one. */
type Said = Omit<Decided, "at" | "entry" | "rule"> & Partial<Pick<Decided, "entry" | "rule">>;
/** What a decision says now, or `null` when it left the list. */
type View = () => Said | null;
/** The order of two decisions with one time, as `sources` of the engine. */
const SOURCES: Decided["kind"][] = ["item", "sender", "change", "topic", "rule", "watch", "later"];

export function laterOf(world: World, seed: (Said & { at: string })[]) {
  const rows: Row[] = [];
  const log: { n: number; at: string; view: View }[] = [...seed].reverse().map(({ at, ...rest }, n) => ({ n, at, view: () => rest }));
  const record = (view: View, at = new Date().toISOString()) => void log.push({ n: log.length, at, view });

  /**
   * The row hides the thing now. A new event ends the row for good (`settle_later`), also when the mark falls
   * back. A mark that only falls is no event: a mail was deleted. A watch can match again on an older mail.
   */
  const hides = (r: Row) => {
    const seen = r.ended ? undefined : world.look(r.id);
    if (seen && (r.id.startsWith("w-") ? seen.mark !== r.mark : seen.mark > r.mark)) r.ended = true;
    return !!seen && !r.ended && seen.waits && (r.until === null || r.until > world.today());
  };
  const rowOf = (id: string) => rows.find((r) => r.id === id && hides(r));
  /** A decision on the thing ends its row (the triggers of migration 76). */
  const end = (id: string) => rows.filter((r) => r.id === id).forEach((r) => (r.ended = true));

  const dated = () => rows.filter((r): r is Row & { until: string } => !!r.until && hides(r));
  const list = () =>
    [
      ...dated().map((r) => ({ key: [r.until, 0, r.n], value: { id: r.id, title: world.look(r.id)!.title, until: r.until, since: r.since } as LaterThing })),
      ...world.deferred().map((t) => ({ key: [t.until, 1, Number(t.id.slice(2))], value: t })),
    ].sort((a, b) => compare(a.key, b.key));

  function later(q = new URLSearchParams()): [number, LaterPage | { error: string }] {
    const all = list();
    const got = pageOf(all, "string,number,number", q);
    return typeof got === "string" ? [400, { error: got }] : [200, { count: all.length, things: got.values, next: got.next }];
  }

  function decisions(q: URLSearchParams): [number, DecisionPage | { error: string }] {
    // The newest first: the time, then the source, then the row. Each part is negative, so the list rises.
    const all = log.flatMap(({ n, at, view }) => {
      const v = view();
      return v ? [{ key: [-Date.parse(at), -SOURCES.indexOf(v.kind), -n], value: { entry: null, rule: null, ...v, at } }] : [];
    });
    const got = pageOf(all.sort((a, b) => compare(a.key, b.key)), "number,number,number", q);
    return typeof got === "string" ? [400, { error: got }] : [200, { decisions: got.values, next: got.next }];
  }

  /** POST /api/later and /api/later/remove, for the text of the body. */
  function post(path: string, text: string): [number, unknown] {
    let body: { id?: unknown; until?: unknown; record?: unknown; seen?: unknown } | null;
    try {
      body = JSON.parse(text);
    } catch {
      return [400, { error: "The body is not JSON." }];
    }
    const { id, until, record: only, seen: saw } = body && typeof body === "object" ? body : {};
    if (typeof id !== "string") return [400, { error: "The body needs id." }];
    if (!/^(v|c|p|g|cs|j|rp|w)-[1-9]\d{0,17}$/.test(id)) return [400, { error: `"${id}" is not a thing that can go to Later` }];
    const missing: [number, unknown] = [404, { error: "Not found." }];
    if (path === "/later/remove") {
      const step = only == null ? undefined : rows[Number(only) - 1];
      if (only != null && step?.id !== id) return [400, { error: "record is not a record of this thing" }];
      if (id.startsWith("c-")) return world.undefer(id) ? [200, { id }] : missing;
      const row = rowOf(id);
      if (row && step && row !== step && !step.back) return [409, { error: "You set this aside again since then. Look at it again." }];
      // A conversation that ended with the answer to a task is one decision with it.
      if (row?.entry && (!step || row === step)) world.unanswer?.(row.entry);
      if (row && (!step || row === step)) Object.assign(row, { ended: true, back: true });
      return world.look(id) ? [200, { id }] : missing;
    }
    if (!isDay(until)) return [400, { error: "until must be a day (YYYY-MM-DD)" }];
    if (until <= world.today()) return [400, { error: "until must be a day after today" }];
    if (saw != null && !(areMails(saw) && /^[vp]-/.test(id))) return [400, { error: "seen is for a conversation or a sender, with messages (m-103)" }];
    if (id.startsWith("c-")) {
      const done = world.defer(id, until);
      if (typeof done === "string") return [409, { error: done }];
      return done ? [200, { ...world.deferred().find((t) => t.id === id), record: null }] : missing;
    }
    const seen = world.look(id);
    if (!seen) return missing;
    if (!seen.waits) return [409, { error: "This does not wait for you now. Look at the brief again." }];
    if (areMails(saw) && seen.mails?.some((m) => !saw.includes(m))) return [409, { error: "This has a mail that you did not see. Look at it first." }];
    const changed = rowOf(id)?.until !== until;
    const row = put(id, until, seen);
    return [200, { id, title: seen.title, until, since: row.since, record: changed ? row.n + 1 : null }];
  }
  /** The row of the thing until this day. A new one ends the row before it. */
  function put(id: string, until: string | null, seen: Seen, entry?: string): Row {
    const row = rowOf(id);
    if (row?.until === until) return row;
    end(id);
    const made: Row = { n: rows.length, id, until, since: new Date().toISOString(), mark: seen.mark, ended: false, back: false, entry };
    rows.push(made);
    // A part of an answer is no decision of its own.
    if (!entry) record(() => ({ kind: "later", decision: until ? "later" : "done", id, title: world.look(id)?.title ?? null, count: 1, until, undone: made.back, undo: hides(made) ? { path: "/api/later/remove", body: { id, record: made.n + 1 } } : null }), made.since);
    return made;
  }
  /** POST /api/items/{id}/done (R6-26), for the text of the body: the conversation is away until a new mail comes. */
  function done(id: string, text: string): [number, unknown] {
    const body = bodyOf(text);
    if (!body) return [400, { error: "The body is not a JSON object." }];
    const strange = Object.keys(body).find((name) => name !== "seen");
    if (strange !== undefined) return [400, { error: `unknown field \`${strange}\`` }];
    const saw = body.seen;
    if (!areMails(saw)) return [400, { error: "The body needs seen, with messages (m-103)." }];
    if (!isId("v", id)) return [400, { error: `"${id}" is not a conversation` }];
    const it = world.look(id);
    if (!it) return [404, { error: "Not found." }];
    // It is done already, or it does not wait.
    if (!it.waits || rowOf(id)?.until === null) return [200, { id, done: false, record: null }];
    if (it.mails?.some((m) => !saw.includes(m))) return [409, { error: "This conversation has a mail that you did not see. Look at it first." }];
    return [200, { id, done: true, record: put(id, null, it).n + 1 }];
  }

  /** The conversation of a commitment ends with it, but not when it has a mail that the person did not see. */
  function restWith(id: string, saw: string[], entry: string): void {
    const it = world.look(id);
    if (it?.waits && !rowOf(id) && !it.mails?.some((m) => !saw.includes(m))) put(id, null, it, entry);
  }
  /** The undo of an answer brings back what ended with it. */
  const undone = (entry: string) => rows.filter((r) => r.entry === entry && !r.ended).forEach((r) => Object.assign(r, { ended: true, back: true }));

  /** How the thing is away now, for its page. */
  const awayOf = (id: string) => {
    const row = rowOf(id);
    return row ? { until: row.until, record: row.n + 1 } : null;
  };

  /** `later` of the brief: the first 20 things, and the days that the client applies itself. */
  const inBrief = () => ({
    ...(later(new URLSearchParams("limit=20"))[1] as LaterPage),
    away: Object.fromEntries(dated().filter((r) => !r.id.startsWith("v-")).map((r) => [r.id, r.until])),
  });

  return { later, decisions, post, inBrief, record, end, done, restWith, undone, isAway: (id: string) => !!rowOf(id), awayOf };
}
