// Answers of the local API, made from the examples of docs/spec/schema/examples.
// The dev server (`pnpm dev --mode fixtures`) and the tests use them. They are not in the build.
import type { Address, DraftContent, EndedMail, EndedPage, Outbox, Action, AskAnswer, DraftView, Brief, GateAnswer, GatePage, GateSender, Changeset, HandledPage, Item, ItemSummary, LedgerEntry, LedgerMessage, LedgerPage, LaterThing, Job, JobDetail, Matter, MatterList, MatterView, Message, Policy, ReplyStart, Rule, Status, Summary, Target, WriteState, Mode } from "../src/api";
import { laterOf, type Seen } from "./later.ts";
import type { Hits } from "../src/ui/find";
import type { MailFiles, OneSender } from "../src/api";
import type { Measures } from "../src/measures";
import { counts, kept, records } from "./records.ts";
import { held, lookalike, SPECIAL, type Sent, trust } from "./mails.ts";
import type { ModelSetting } from "../src/ui/settings";
import youOwe from "../../docs/spec/schema/examples/commitment-you-owe.json" with { type: "json" };
import owedToYou from "../../docs/spec/schema/examples/commitment-owed-to-you.json" with { type: "json" };
import payment from "../../docs/spec/schema/examples/commitment-payment.json" with { type: "json" };
import conversation from "../../docs/spec/schema/examples/conversation.json" with { type: "json" };
import receipt from "../../docs/spec/schema/examples/record-receipt.json" with { type: "json" };
import booking from "../../docs/spec/schema/examples/record-booking.json" with { type: "json" };
import feed from "../../docs/spec/schema/examples/feed.json" with { type: "json" };
import signal from "../../docs/spec/schema/examples/signal-code.json" with { type: "json" };
import matterConfirmed from "../../docs/spec/schema/examples/matter-confirmed.json" with { type: "json" };
import matterProposed from "../../docs/spec/schema/examples/matter-proposed.json" with { type: "json" };
import matterByHand from "../../docs/spec/schema/examples/matter-by-hand.json" with { type: "json" };

// Two accounts (card R6-02): the work mailbox has the conversation and the commitment owed to you.
const work = new Set(["commitment-owed-to-you", "conversation"]);
export const items = Object.entries({ "commitment-you-owe": youOwe, "commitment-owed-to-you": owedToYou, payment, conversation, receipt, booking, feed, signal }).map(
  ([name, item]) => ({ ...item, model: "iris/1.1", account: work.has(name) ? "a-2" : "a-1" }),
) as unknown as Item[];

const of = (list: Item[]) => ({ count: list.length, items: list });
const byForm = (form: string) => items.filter((i) => i.form === form);

export const status: Status = {
  mode: "observe",
  time_zone: "Europe/London",
  time_zone_set: false,
  accounts: [
    {
      id: 1,
      address: "you@example.com",
      provider: "gmail",
      state: null,
      mirror_ready_at: "2026-11-16T08:00:00Z",
      sync: null,
      last_sync: { kind: "incremental", started: "2026-11-16T09:00:00Z", ended: "2026-11-16T09:00:02Z", result: "ok: history 9120, fetched 3, gone 0, failed 0" },
      messages: { total: 60112, fetched: 60112, understood: 60112, gone: 0, missing: 0 },
    },
    {
      id: 2,
      address: "you@northwind.example",
      provider: "gmail",
      state: null,
      mirror_ready_at: "2026-11-16T08:30:00Z",
      sync: null,
      last_sync: { kind: "incremental", started: "2026-11-16T09:00:00Z", ended: "2026-11-16T09:00:01Z", result: "ok: history 4410, fetched 1, gone 0, failed 0" },
      messages: { total: 24100, fetched: 24100, understood: 24100, gone: 0, missing: 0 },
    },
  ],
  messages: { total: 84212, fetched: 84212, understood: 84212, gone: 0, missing: 0 },
};

const stranger = (id: string, name: string | null, address: string) => ({ kind: "sender" as const, sender: id, ...(name ? { name } : {}), address });
const ask = (id: string, title: string, who: ReturnType<typeof stranger>, due: string | null, message: string, quote: string): Item =>
  ({ ...youOwe, id, title, counterparty: who, due: due ? { date: due, strict: false } : undefined, sources: [{ message, thread: `t-${message.slice(2)}`, role: "origin", quote }] }) as unknown as Item;
const maria = stranger("p-71", "Maria Ruiz", "maria@brightpath.example");
const leo = stranger("p-72", "Leo Park", "leo@quartzlabs.example");
const vendor = stranger("p-73", null, "billing@vendorhub.example");
/** A commitment that the person set aside. Its day is always a later day, so it stays in Later. */
const aside: Item = { ...items[0], id: "c-301", title: "Book the room for the workshop", status: "deferred", deferred_until: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10), due: undefined, ready: undefined };

/** The items of the stranger gate (spec 1 section 6.7): three senders that you do not know. */
export const strangers: Item[] = [
  ask("c-401", "Review the pitch deck before Friday", maria, "2026-11-20", "m-60101", "Could you look at our pitch deck before Friday?"),
  { ...(conversation as unknown as Item), id: "v-402", title: "Intro from Sam Ortiz", thread: "t-60101", sources: [{ message: "m-60101", thread: "t-60101", role: "origin" }], participants: [{ kind: "self" }, maria], latest: { at: "2026-11-16T07:55:00Z", from: maria, snippet: "Sam said that you two worked on the same team." } },
  ask("c-403", "Speak at the March meetup", leo, null, "m-60102", "Would you speak at our March meetup?"),
  ask("c-404", "Confirm the address for the invoice", vendor, "2026-11-18", "m-60103", "Please confirm the billing address for the invoice."),
];
export const gate: GatePage = {
  count: 3,
  next: null,
  senders: [
    { id: "p-71", name: "Maria Ruiz", address: "maria@brightpath.example", count: 2, latest: "2026-11-16T07:55:00Z", items: [{ ...strangers[1], ready: ["draft"] }, strangers[0]] },
    { id: "p-72", name: "Leo Park", address: "leo@quartzlabs.example", count: 1, latest: "2026-11-15T16:20:00Z", items: [strangers[2]] },
    { id: "p-73", name: null, address: "billing@vendorhub.example", count: 1, latest: "2026-11-15T09:05:00Z", items: [strangers[3]] },
  ],
};
/** One sender that you ignored at the gate. */
export const ignored: GatePage = {
  count: 1,
  next: null,
  senders: [{ id: "p-74", name: "Dana Brooks", address: "dana@leadgen.example", count: 1, latest: "2026-11-12T10:00:00Z", items: [ask("c-405", "Book a call about your Q1 plans", stranger("p-74", "Dana Brooks", "dana@leadgen.example"), null, "m-60001", "Do you have 15 minutes this week?")] }],
};

/** A second late promise of Alex in the same thread: the one nudge names it too (decision D8). */
const alexNotes = { ...(owedToYou as unknown as Item), id: "c-208", title: "Release notes", model: "iris/1.1", account: "a-2", ready: ["draft"], sources: [{ message: "m-54001", thread: "t-8700", role: "origin", quote: "I will also send the release notes." }] } as unknown as Item;

/** Things that are over, or older than the brief shows. Only the full lists have them. */
const feedItem = (n: number, title: string, status: string, published: string): Item => ({ ...byForm("feed")[0], id: `f-${n}`, title, status, published, attention: undefined, sources: [{ message: `m-${n}`, thread: `t-${n}`, role: "origin" }] });
const alert = (n: number, title: string, name: string, status = "active"): Item => ({ ...byForm("signal")[0], id: `s-${n}`, kind: "security", title, issuer: { kind: "sender", sender: `p-${n}`, name, address: `alerts@${n}.example` }, status, code: undefined, expires: undefined, sources: [{ message: `m-${n}`, thread: `t-${n}`, role: "origin" }] });
const talk = (n: number, title: string, name: string, snippet: string, at: string, status = "active"): Item => {
  const from = stranger(`p-${n}`, name, `${n}@people.example`);
  return { ...byForm("conversation")[0], id: `v-${n}`, title, status, your_turn: false, new: 0, thread: `t-${n}`, participants: [{ kind: "self" }, from], latest: { at, from, snippet }, sources: [{ message: `m-${n}`, thread: `t-${n}`, role: "origin" }] };
};
const earlier: Item[] = [
  { ...items[0], id: "c-150", title: "Send the Q3 numbers to Priya", status: "done", counterparty: stranger("p-150", "Priya Raman", "priya@northwind.example"), due: { date: "2026-10-08" }, ready: undefined, sources: [{ message: "m-55210", thread: "t-9120", role: "origin" }] } as Item,
  { ...items[0], id: "c-151", title: "Speak at the winter meetup", status: "declined", counterparty: leo, due: undefined, ready: undefined, sources: [{ message: "m-60102", thread: "t-60102", role: "origin" }] } as Item,
  talk(160, "Q4 numbers for the board", "Priya Raman", "Thanks, I will add them to the deck.", "2026-11-15T14:20:00Z"),
  talk(161, "Keys for the new office", "Harbor Property", "You can collect them at the desk.", "2026-10-28T09:00:00Z", "quiet"),
  talk(162, "Lunch menu", "Office Kitchen", "Soup and bread on Monday.", "2026-11-13T09:00:00Z", "muted"),
  alert(170, "Your card was used for 64.20 EUR", "Example Bank"),
  alert(171, "Your parcel is at the front desk", "Example Post", "dismissed"),
  feedItem(180, "Smaller inboxes, one year later", "new", "2026-11-16T07:00:00Z"),
  feedItem(181, "The two-minute rule", "read", "2026-11-09T07:00:00Z"),
];

export const brief: Brief = {
  // Iris prepared a reply for the first item (card R3-09), and a summary of its long thread (issue 478).
  you_owe: of(byForm("commitment").filter((i) => i.direction === "you_owe").map((i, n) => (n ? i : { ...i, ready: ["draft", "summary"] }))),
  // Alex is late: Iris prepared a nudge (card R3-07).
  owed_to_you: of([...byForm("commitment").filter((i) => i.direction === "owed_to_you").map((i, n): Item => (n ? i : { ...i, ready: ["draft"] })), alexNotes]),
  conversations: of(byForm("conversation")),
  records: { receipt: 1, booking: 1 },
  // The feed example is bundled by rule 3 ("Bundle the feed"), so it is only in its bundle.
  feed: of([]),
  signals: { ...of(byForm("signal")), mailed: { "s-901": "2026-11-16T09:00:00Z" } },
  strangers: of(strangers),
  gate,
  declined: ignored.count,
  hostile: 2,
  not_understood: 1,
  oldest_fetched: null,
  proposal: { count: 447, verbs: { archive: 412, label: 35 } },
  bundles: [{ rule: 3, name: "Bundle the feed", takes: "", ...of(byForm("feed")) }],
  hidden: 4,
  // Observe mode: no rule approves an action, so only the hidden items count.
  handled: { count: 4, verbs: {}, today: 0 },
  review: { changesets: 2, actions: 4 },
};

/** The items that rule 2 hides (spec 2 section 6.4): the four hidden items of the brief, each with its own ID. */
export const hidden: Item[] = items.slice(0, 4).map((i, n) => ({
  ...i,
  id: i.id.replace(/\d+$/, String(9001 + n)),
  attention: { state: "hidden" as const, rule: 2, reason: "Hidden by rule 2: Hide Acme Deals" },
}));

/** One action that rule 5 approved and Iris applied, for the tests of the handled view (apply mode). */
export const decided: HandledPage = {
  count: 1,
  next: null,
  actions: [
    {
      changeset: "cs-14",
      revision: 1,
      n: 1,
      verb: "archive",
      args: {},
      messages: 500,
      state: "applied",
      rule: 5,
      policy: 3,
      why: "Feed items that you did not open in 30 days.",
      reason: "Rule 5 (Archive old newsletters) allows archive.",
      at: "2026-11-16T08:12:00Z",
    },
  ],
};

/** GET /api/handled in the fixture state: observe mode, so no rule decided an action. */
export const handled: HandledPage = { count: 0, next: null, actions: [] };

// The history view (card R2-07): ledger entries of each kind, newest first.
const entry = (id: number, at: string, rest: Partial<LedgerEntry>): LedgerEntry => ({
  id: `l-${id}`,
  verb: "archive",
  args: {},
  state: "applied",
  at,
  error: null,
  messages: 0,
  changed: 0,
  items: 0,
  title: null,
  changeset: `cs-${id + 100}`,
  author: { kind: "person", name: null, job: null, goal: null },
  decided_by: "person",
  rule: null,
  policy: null,
  reason: null,
  why: null,
  can_undo: false,
  undo_open: false,
  undone_by: null,
  undo_of: null,
  account: rest.items ? null : "a-1",
  skipped: 0,
  tried: 0,
  retry: false,
  mail: null,
  ...rest,
});
export const ledger: LedgerPage = {
  next: null,
  entries: [
    entry(31, "2026-11-17T09:42:00Z", { messages: 18, changed: 18, author: { kind: "triage", name: null, job: null, goal: null }, decided_by: "rule", rule: 5, policy: 3, reason: "Rule 5 (Archive old newsletters) allows archive.", why: "Newsletters that you did not open in a week.", can_undo: true }),
    entry(30, "2026-11-17T09:40:00Z", { verb: "trash", messages: 2, changed: 2, why: "Sales mail from senders that you do not know.", can_undo: true }),
    entry(29, "2026-11-17T09:15:00Z", { verb: "label", args: { label: "Finance" }, messages: 3, changed: 3, author: { kind: "agent", name: "Claude Code", job: "j-4", goal: "Pay the Acme invoice" }, why: "The invoices of the Acme order.", can_undo: true }),
    entry(28, "2026-11-17T08:30:00Z", { verb: "unread", messages: 6, changed: 6, why: "Undo of l-12", undo_of: "l-12", can_undo: true }),
    entry(27, "2026-11-16T18:20:00Z", { state: "failed", messages: 40, changed: 12, error: "Gmail refused one call.", why: "Old notices from Example Air.", can_undo: true }),
    entry(26, "2026-11-16T17:05:00Z", { verb: "close", items: 1, title: "Send the Q4 numbers to Priya", why: "Done." }),
    entry(25, "2026-11-16T08:02:00Z", { verb: "read", state: "undone", messages: 6, changed: 6, author: { kind: "triage", name: null, job: null, goal: null }, decided_by: "rule", rule: 5, policy: 3, why: "Receipts that need no reply.", undone_by: "l-32" }),
    // An undo that changed nothing (decision D18): each message changed again after l-23, so l-23 keeps its Undo.
    entry(24, "2026-11-15T10:20:00Z", { verb: "inbox", skipped: 4, tried: 4, retry: true, why: "Undo of l-23", undo_of: "l-23" }),
    entry(23, "2026-11-15T10:05:00Z", { messages: 4, changed: 4, why: "Shipping notices that arrived.", can_undo: true }),
    // A send names its mail (issue 490): two sends of a day differ by subject and recipient.
    entry(22, "2026-11-14T16:40:00Z", { verb: "send", messages: 1, changed: 1, author: { kind: "agent", name: "Claude Code", job: "j-150", goal: "Renew the Acme contract" }, why: "Dana waits for the terms since Monday.", mail: { subject: "Re: Renewal for 2027", to: "dana@acme.example", recipients: 2 } }),
  ],
};

/** The mails of l-30 (card R6-42): the two mails of the trash, each with its own undo. */
let trashed: LedgerMessage[] | undefined;
/** The mails of l-31 (card R6-39): old newsletters, enough for a long list. */
let archived: LedgerMessage[] | undefined;
const letter = (n: number): LedgerMessage => {
  const [name, subject] = [["Market Morning", "Why oil fell on Tuesday"], ["Mail Weekly", "Issue 209"], ["Example Books", "Autumn list"]][n % 3];
  const came = `2026-11-${String(9 - Math.floor(n / 3)).padStart(2, "0")}T08:00:00Z`;
  return { id: `m-${54000 + n}`, thread: `t-${54000 + n}`, gone: false, received: came, from: { name, address: `news@${name.toLowerCase().replace(" ", "-")}.example` }, subject, labels: [], state: "changed", can_undo: true };
};
const entryMails = (id?: string): LedgerMessage[] | undefined =>
  id === "l-30"
    ? (trashed ??= ["m-55210", "m-55211"].map((m) => ({ ...summaryOf(m), state: "changed", can_undo: true }) as LedgerMessage))
    : id === "l-31"
      ? (archived ??= Array.from({ length: 18 }, (_, n) => letter(n)))
      : undefined;

/**
 * POST /api/ledger/{id}/undo: the entry with its open undo. With `messages`, the undo of these
 * mails only: the fixtures apply it at once, and the other mails keep their undo.
 */
function undoEntry(id: string, messages?: string[]): LedgerEntry | undefined {
  if (verbs.some((v) => v.entry.id === id)) return messages ? undefined : undoVerb(id);
  const e = ledger.entries.find((x) => x.id === id);
  const mails = entryMails(id);
  if (messages) {
    if (!e || !mails || !messages.length || messages.some((m) => !mails.some((x) => x.id === m))) return undefined;
    for (const m of mails) if (messages.includes(m.id) && m.state === "changed") Object.assign(m, { state: "back", can_undo: false });
    const returned = mails.filter((m) => m.state === "back").length;
    Object.assign(e, { returned }, returned === e.changed && { state: "undone", can_undo: false });
    return e;
  }
  if (!e?.can_undo) return undefined;
  for (const m of mails ?? []) if (m.state === "changed") Object.assign(m, { state: "returning", can_undo: false });
  Object.assign(e, { can_undo: false, undo_open: true });
  return e;
}

/** The answer of the undo for one body, with the checks of the API: a wrong body never undoes the entry. */
export function undoPost(id: string, text: string): [number, unknown] {
  let body: unknown;
  try {
    body = JSON.parse(text || "{}");
  } catch {
    return [400, { error: "The body is not JSON." }];
  }
  const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : null;
  const messages = (body as { messages?: unknown } | null)?.messages;
  const part = Array.isArray(messages) && messages.length > 0 && messages.length <= 200 && messages.every((m) => typeof m === "string" && /^m-[1-9]\d*$/.test(m));
  if (!keys || (keys.length > 0 && !(keys.length === 1 && part))) return [400, { error: "messages must have 1 to 200 message IDs" }];
  const done = undoEntry(id, keys.length ? (messages as string[]) : undefined);
  return done ? [200, done] : [409, { error: "This change has no undo now." }];
}

export function message(id: string): Sent | undefined {
  if (SPECIAL[id]) return SPECIAL[id];
  const told = notices.find((n) => n.message?.id === id)?.message;
  if (told) return { ...told, account: "a-1", to: "you@example.com", cc: null, text: NOTICE_MAIL[id], gone: false, hostile: [], holds: [], sender_kind: firm(told.from.address) ? "service" : "person", items: [] };
  const asks = senders.find((s) => s.items.some((i) => i.sources.some((x) => x.message === id)));
  if (asks) {
    const from = { name: asks.name, address: asks.address };
    return { id, thread: `t-${id.slice(2)}`, account: "a-1", received: asks.latest ?? null, from, subject: asks.items[0].title, labels: ["INBOX"], to: "you@example.com", cc: null, text: STRANGER_MAIL[id], gone: false, hostile: [], holds: [], sender_kind: "stranger", items: asks.items.map((i) => i.id) };
  }
  const item = items.find((i) => i.sources.some((s) => s.message === id));
  if (!item) return askMail(id);
  const source = item.sources.find((s) => s.message === id)!;
  const by = item.issuer ?? item.publisher ?? side(item);
  return {
    id,
    thread: source.thread,
    received: item.created,
    from: by ? { name: by.name ?? null, address: by.address ?? null } : { name: "Example Sender", address: "sender@example.com" },
    subject: item.title,
    labels: ["INBOX"],
    // A mail with a fixed head has the head of its summary everywhere.
    ...(HEADS[id] ? (summaryOf(id) as Summary) : {}),
    account: item.account,
    to: item.account === "a-2" ? "you@northwind.example" : "you@example.com",
    cc: null,
    text: ASK_MAIL[id] ?? `${source.quote ?? item.title}\n\nThis is a fixture message, made from the open model examples.`,
    gone: false,
    hostile: [],
    holds: [],
    items: items.filter((i) => i.sources.some((s) => s.message === id)).map((i) => i.id),
  };
}

/** The original source of a fixture message (RFC 5322), for /api/messages/<id>/raw. Its `Date` is the one that the sender wrote. */
export function raw(id: string): string | undefined {
  const m = message(id);
  if (!m) return undefined;
  return [
    `From: ${m.from.name} <${m.from.address}>`,
    `To: ${m.to ?? ""}`,
    `Subject: ${m.subject}`,
    `Date: ${new Date(m.date ?? m.received ?? 0).toUTCString()}`,
    `Message-ID: <${id}@fixtures.example>`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    m.text,
    "",
  ].join("\r\n");
}

/** The files of two mails (card R6-42). Each other fixture mail has none. */
const FILES: Record<string, { name: string; type: string; text: string }[]> = {
  "m-55210": [
    { name: "Q4 numbers.csv", type: "text/csv", text: "Team,Q4\nNorth,120\nSouth,98\n" },
    { name: "Notes for the board.txt", type: "text/plain", text: "Add the Q3 numbers.\n" },
  ],
  "m-9101": [{ name: "Unlock your account.html", type: "text/html", text: "<p>Unlock</p>" }],
};

/** GET /api/messages/{id}/files. */
export function files(id: string): MailFiles | undefined {
  const mail = message(id);
  if (!mail) return undefined;
  const list = (FILES[id] ?? []).map((f, index) => ({ index, name: f.name, type: f.type, size: f.text.length }));
  return { version: "f".repeat(64), files: list, cut: false, blocked: mail.holds.length ? "This mail can be hostile, so Iris does not give its files." : null };
}

type Given = { status: 200; name: string; text: string } | { status: 400 | 404 | 409; error: string };
/** GET /api/messages/{id}/files/{index}?version=…: one file, or why the engine refuses it. Undefined: the address is not one of a file. */
export function file(url: string): Given | undefined {
  const [path, query] = url.split(/\?(.*)/s);
  const [, id, index] = path.match(/^\/messages\/([^/]+)\/files\/([^/]+)$/) ?? [];
  if (!id) return undefined;
  const version = new URLSearchParams(query).get("version") ?? "";
  if (!/^\d{1,9}$/.test(index) || !/^[0-9a-f]{64}$/.test(version)) return { status: 400, error: "The number or the version of the file is not valid." };
  // An ID of the engine has only letters, digits, "-" and "_", so it needs no decoding.
  const list = Object.hasOwn(FILES, id) ? files(id) : undefined;
  if (list?.blocked) return { status: 409, error: list.blocked };
  if (list && list.version !== version) return { status: 409, error: "This mail changed after the list of its files. Read the list again." };
  const found = list && FILES[id][Number(index)];
  return found ? { status: 200, name: found.name, text: found.text } : { status: 404, error: "Iris does not have this file." };
}

const rule = (r: Partial<Rule> & Pick<Rule, "id" | "name" | "effect" | "when">): Rule => ({ verbs: [], by: "person", added: "2026-11-10", job: null, line: 0, ...r });

/** The rules of spec 2 section 6.1, with one change of the file to confirm. */
const rules: Rule[] = [
  rule({ id: 1, name: "Archive newsletters after 3 days", effect: "allow", verbs: ["archive", "read"], when: { form: "feed", sender_kind: "service", older_than_days: 3 }, line: 10 }),
  rule({ id: 2, name: "Hide Acme Deals", effect: "hide", when: { sender: "deals@acme.example" }, by: "proposal", added: "2026-11-12", line: 19 }),
  rule({ id: 3, name: "Bundle the feed", effect: "bundle", when: { form: "feed" }, line: 27 }),
  rule({
    id: 4,
    name: "Never touch mail from the bank without review",
    effect: "review",
    verbs: ["archive", "inbox", "label", "unlabel", "read", "unread", "trash"],
    when: { sender: "@bank.example" },
    line: 35,
  }),
  // Notify rules (R5-08): the rules of the notices below.
  rule({ id: 7, name: "Mail from the clinic", effect: "notify", when: { sender: "@clinic.example" }, added: "2026-11-16", line: 44 }),
  rule({ id: 8, name: "Replies from Dana", effect: "notify", when: { sender: "dana@harbor.example" }, added: "2026-11-16", line: 51 }),
  rule({ id: 9, name: "Bank security codes", effect: "notify", when: { sender: "@bank.example", form: "signal" }, added: "2026-11-16", line: 58 }),
  // A grant inside job j-12 (card R4-10): the verbs of "Tidy the mail".
  rule({ id: 11, name: "In job j-12, allow archive, label, unlabel, read, unread and inbox without review", effect: "allow", verbs: ["archive", "label", "unlabel", "read", "unread", "inbox"], when: { author: "agent" }, job: "j-12", added: "2026-11-16", line: 65 }),
];

export const policy: Policy = {
  mode: "observe",
  version: 3,
  sha256: "f".repeat(64),
  next_id: 12,
  rules,
  proposals: [
    {
      id: 1,
      kind: "approvals",
      approvals: 14,
      created_at: 1794787200,
      rule: rule({ id: 10, name: "Archive mail from deals@acme.example", effect: "allow", verbs: ["archive"], when: { sender: "deals@acme.example" }, by: "proposal", added: "2026-11-16", line: 0 }),
    },
    {
      id: 2,
      approvals: 11,
      created_at: 1794790800,
      rule: rule({ id: 10, name: "Mark mail from services as read", effect: "allow", verbs: ["read"], when: { sender_kind: "service" }, by: "proposal", added: "2026-11-16", line: 0 }),
    },
    {
      // A hide rule from the skips of the person (R5-02).
      id: 3,
      kind: "choices",
      approvals: 12,
      created_at: 1794794400,
      rule: rule({ id: 10, name: "Hide feed items from digest@news.example", effect: "hide", when: { sender: "digest@news.example", form: "feed" }, by: "proposal", added: "2026-11-16", line: 0 }),
    },
  ],
  error: null,
  file: {
    state: "changed",
    sha256: "0".repeat(64),
    text: "version = 0\nmode = \"apply\"\n# The rest of the file.\n",
    mode: "apply",
    added: [rule({ id: 5, name: "Mark receipts as read", effect: "allow", verbs: ["read"], when: { form: "record", record_type: "receipt" }, added: "2026-11-16", line: 44 })],
    removed: [],
    changed: [{ before: rules[0], after: { ...rules[0], name: "Archive newsletters after 5 days", when: { ...rules[0].when, older_than_days: 5 } } }],
  },
};

const HEADS: Record<string, [string, string, string, string]> = {
  "m-90": ["t-90", "Consulate Visa Office", "visa@consulate.example", "Your visa application: decision"],
  "m-50101": ["t-7712", "Morning Brew", "crew@morningbrew.example", "The week in markets, in five minutes"],
  "m-50102": ["t-7712", "Morning Brew", "crew@morningbrew.example", "Why oil fell on Tuesday"],
  "m-50140": ["t-7713", "Product Hunt Daily", "hello@producthunt.example", "Top launches of the week"],
  "m-55210": ["t-8841", "Priya Raman", "priya@northwind.example", "Q4 numbers for the board"],
  "m-53500": ["t-8600", "Example Air", "trips@air.example", "Your flight to Tokyo: QX7K2P"],
  "m-55211": ["t-8841", "You", "you@example.com", "Re: Q4 numbers for the board"],
  "m-55212": ["t-8841", "Priya Raman", "priya@northwind.example", "Re: Q4 numbers for the board"],
  "m-55380": ["t-9001", "Sam Lee", "sam@example.org", "Dinner on Thursday?"],
  "m-55390": ["t-9001", "You", "you@example.com", "Re: Dinner on Thursday?"],
  "m-55400": ["t-9001", "Sam Lee", "sam@example.org", "Re: Dinner on Thursday?"],
  "m-60001": ["t-9002", "Dana Brooks", "dana@leadgen.example", "Quick question about your Q1 plans"],
  "m-9001": ["t-9001", "Dana Wu", "dana@acme.example", "Renewal for 2027"],
  "m-9002": ["t-9001", "Dana Wu", "dana@acme.example", "Re: Renewal for 2027"],
  "m-9003": ["t-9050", "Acme Billing", "billing@acme-pay.example", "Change of bank details"],
  "m-61500": ["t-9100", "Morning Brew", "crew@morningbrew.example", "Monday: the market opens higher"],
};
const PUBLISHERS = [
  ["Morning Brew", "crew@morningbrew.example", "Your morning in markets"],
  ["Stratechery", "email@stratechery.example", "The weekly article"],
  ["The Verge", "newsletter@theverge.example", "Verge Deals of the day"],
  ["Product Hunt Daily", "hello@producthunt.example", "Top launches of the day"],
] as const;

/** The text of each mail that a fixture answer of Ask cites. */
const ASK_MAIL: Record<string, string> = {
  "m-55210": "Hi,\n\nCould you review section 4 by Tuesday? The board meets on Wednesday.\n\nPriya",
  "m-55211": "Thanks, Priya. I will send it on Monday.",
  "m-90": "Dear applicant,\n\nWe completed the review of your application. Your visa is approved.\n\nCollect your passport from Monday, November 23, between 9 AM and noon. Bring the receipt and a photo ID.",
  "m-53500": "Booking reference QX7K2P\n\nYour flight to Tokyo leaves on 10 December at 11:05 and lands on 11 December at 07:40, Tokyo time. The gate shows 24 hours before departure.",
};

/** A mail that Ask cites, with the head of its summary, so its link opens it. */
function askMail(id: string): Message | undefined {
  const text = ASK_MAIL[id];
  if (text === undefined) return undefined;
  const s = summaryOf(id) as Summary;
  return { ...s, to: "you@example.com", cc: null, text, gone: false, hostile: [], holds: [], items: [] };
}

/** POST /api/ask: a fixed answer for each kind of question, with no model. */
export function askAnswer(question: string): AskAnswer {
  const source = (n: number, id: string, quote: string | null, stranger = false) => ({ n, quote, message: summaryOf(id) as Summary, stranger });
  if (/weather|lottery/i.test(question)) return { answer: null, sources: [], read: 0, cost_micro_usd: null };
  if (/flight|tokyo|trip/i.test(question)) {
    return {
      answer: "Your flight to Tokyo leaves on 10 December at 11:05 [1]. The booking reference is QX7K2P [1].",
      sources: [source(1, "m-53500", "Booking reference QX7K2P", true)],
      read: 6,
      cost_micro_usd: 3_120,
    };
  }
  return {
    answer: "Priya asked you to review section 4 of the Q4 numbers by Tuesday [1]. You answered that you will send it on Monday [2].",
    sources: [source(1, "m-55210", "Could you review section 4 by Tuesday?"), source(2, "m-55211", null)],
    read: 9,
    cost_micro_usd: 4_180,
  };
}

/** A page of `GET /api/items`, with the day when the mail of each thing arrived. */
const itemPage = (list: Item[], next: string | null = null) => ({
  items: list,
  next,
  mailed: Object.fromEntries(list.map((i) => {
    const mail = summaryOf(i.sources.find((s) => s.role === "origin")?.message ?? "");
    return [i.id, ("gone" in mail ? null : mail.received) ?? i.created];
  })),
});

/** GET /api/lists/{name}: the shelves of a full list, by the rules of the engine (`crates/iris-api/src/lists.rs`). */
function fullList(name: string, rows: number[]) {
  const all = [...items, alexNotes, aside, ...earlier];
  const { mailed } = itemPage(all);
  const bundles = briefNow().bundles ?? [];
  const now = Date.now();
  const of = (form: string, ...status: string[]) => all.filter((i) => i.form === form && status.includes(i.status));
  const at = (day?: string | null) => (day ? Date.parse(day) : Infinity);
  const newest = (a: Item, b: Item) => at(b.latest?.at ?? mailed[b.id]) - at(a.latest?.at ?? mailed[a.id]);
  const first = (day: (i: Item) => number) => (a: Item, b: Item) => (day(a) === day(b) ? newest(a, b) : day(a) - day(b));
  const due = first((i) => at(i.due?.at ?? i.due?.date));
  const over = (i: Item) => at(i.expires) <= now;
  const week = (i: Item) => at(mailed[i.id]) > now - 7 * 86_400_000;
  const grouped = (i: Item) => i.attention?.state === "bundled" && bundles.some((b) => b.rule === i.attention?.rule);
  const shelves: Record<string, [string, Item[], ((a: Item, b: Item) => number)?][]> = {
    todo: [
      ["you_owe", of("commitment", "open").filter((i) => i.direction === "you_owe"), due],
      ["owed_to_you", of("commitment", "open").filter((i) => i.direction !== "you_owe"), due],
      ["later", of("commitment", "deferred"), first((i) => at(i.deferred_until))],
      ["done", of("commitment", "done", "declined", "cancelled")],
    ],
    conversations: [
      ["your_turn", of("conversation", "active", "quiet").filter((i) => i.your_turn)],
      ["quiet", of("conversation", "active", "quiet").filter((i) => !i.your_turn)],
      ["muted", of("conversation", "muted")],
    ],
    alerts: [
      ["week", of("signal", "active").filter((i) => !over(i) && week(i))],
      ["earlier", of("signal", "active").filter((i) => !over(i) && !week(i))],
      ["over", [...of("signal", "used", "dismissed", "expired"), ...of("signal", "active").filter(over)]],
    ],
    reading: [
      ["new", of("feed", "new").filter((i) => !grouped(i))],
      ["read", of("feed", "read", "skipped")],
    ],
  };
  if (!Object.hasOwn(shelves, name)) return undefined;
  return { shelves: shelves[name].map(([name, items, order = newest], n) => ({ name, items: [...items].sort(order).slice(0, rows[n]) })), mailed, ...(name === "reading" && { bundles, grouped: all.filter(grouped).map((i) => i.id + i.status).join() }) };
}

/** A summary for each fixture message ID. The triage IDs get a newsletter head. */
function summaryOf(id: string): Target {
  const num = Number(id.slice(2));
  const head = HEADS[id];
  if (id === "m-50140") return { id, gone: true };
  const [thread, name, address, subject] = head ?? [`t-${num}`, ...PUBLISHERS[num % PUBLISHERS.length]];
  const date = new Date(Date.UTC(2026, 10, 15, 8) - (num % 61) * 3_600_000).toISOString();
  return { id, thread, received: date, from: { name, address }, subject, labels: ["INBOX"] };
}

const fold = (words: string) => words.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/** What a search finds: the mails with a head, by the words of their head and text, and the things and jobs by their title and their names. With `open`, the last word can be the start of a word. */
function search(text: string, open: boolean, limit: number, things: number): Hits | [number, unknown] {
  const empty = /(^|\s)(from|to|after|before|label|form):(\s|$)/.exec(text);
  if (empty) return [400, { error: `search: the filter ${empty[2]}: has no value` }];
  const split = (words: string) => fold(words).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const words = split(text.replace(/(^|\s)(from|to|label|form):/g, " "));
  const is = (word: string, i: number) => (h: string) => h === word || (open && i === words.length - 1 && !/\s$/.test(text) && h.startsWith(word));
  const fits = (of: string) => words.every((word, i) => split(of).some(is(word, i)));
  const messages = Object.keys(HEADS).filter((id) => {
    const [, name, address, subject] = HEADS[id];
    return fits(`${name} ${address} ${subject} ${ASK_MAIL[id] ?? ""}`);
  }).map((id) => summaryOf(id)).filter((m): m is Summary => !("gone" in m)).sort((a, b) => (b.received ?? "").localeCompare(a.received ?? "")).slice(0, limit);
  const said = messages.flatMap(({ id }) => {
    const sentence = (ASK_MAIL[id] ?? "").replace(/\s+/g, " ").split(/(?<=[.?!]) /).find((part) => words.some((word, i) => split(part).some(is(word, i))));
    return sentence ? [[id, sentence]] : [];
  });
  const plain = things > 0 && words.length > 0 && !/(^|\s)(from|to|after|before|label|form):/.test(text);
  const items = plain ? everyItem().filter((i) => ["commitment", "record", "signal"].includes(i.form) && i.status !== "gone" && (i.form !== "signal" || i.status === "active") && fits(`${i.title} ${[i.counterparty, i.owner, i.issuer].map((p) => p?.name ?? "").join(" ")}`)) : [];
  const own = plain ? Object.values(jobs).filter((j) => fits(j.goal)) : [];
  const same = watches.find((w) => w.state === "waits" && w.text === text.trim());
  return {
    messages,
    watch: same?.id ?? null,
    hostile: messages.map((m) => m.id).filter((id) => id === "m-9003"),
    said: Object.fromEntries(said),
    things: itemPage(items.slice(0, things), items.length > things ? "more" : null),
    jobs: { ...jobPage(null), jobs: own.slice(0, things), next: own.length > things ? "more" : null },
  };
}

const action = (a: Partial<Action> & Pick<Action, "n" | "verb" | "resolved">): Action => ({
  revision: 1,
  targets: { messages: a.resolved.messages },
  args: {},
  why: null,
  flags: [],
  hash: `${a.n}`.padStart(64, "0"),
  decision: { state: "in_review", by: "policy", reason: "No rule allows this change." },
  ...a,
});
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => `m-${from + i}`);

/** Two open changesets: a request of an agent, and the triage of the newsletters (spec 2 section 5.1). */
export const changesets: Changeset[] = [
  {
    id: "cs-77",
    revision: 1,
    author: { kind: "agent", name: "Claude Code", session: "se-12", job: "j-142" },
    why: "Priya needs the Q4 numbers by Friday. I cleared the noise around her thread, so you see it first.",
    created: "2026-11-16T09:17:02Z",
    submitted: "2026-11-16T09:17:40Z",
    state: "open",
    actions: [
      action({ n: 1, verb: "label", targets: { threads: ["t-8841"] }, resolved: { messages: ["m-55210", "m-55211"] }, args: { label: "Finance" }, why: "The Q4 thread, so you find it fast." }),
      action({ n: 2, verb: "archive", targets: { threads: ["t-7712", "t-7713"] }, resolved: { messages: ["m-50101", "m-50102", "m-50140"] }, why: "Two newsletters from last week." }),
      action({ n: 3, verb: "read", resolved: { messages: ["m-60001"] }, why: "A cold sales mail. You do not answer these.", flags: ["first_contact"] }),
      action({
        n: 4,
        verb: "archive",
        resolved: { messages: ["m-61500"] },
        why: "A newsletter from Monday.",
        decision: { state: "approved", by: "rule", rule: 1, policy: 3, at: "2026-11-16T09:17:41Z" },
      }),
    ],
  },
  {
    id: "cs-78",
    revision: 1,
    author: { kind: "triage" },
    why: "Newsletters older than 3 days that you did not open.",
    created: "2026-11-16T06:00:00Z",
    submitted: "2026-11-16T06:00:02Z",
    state: "open",
    actions: [action({ n: 1, verb: "archive", resolved: { messages: range(70001, 612) }, flags: ["bulk"], decision: { state: "proposed" } })],
  },
  {
    id: "cs-79",
    revision: 1,
    author: { kind: "agent", name: "Claude Code", session: "se-19", job: "j-150" },
    why: "Dana asked for the renewal terms. I wrote the reply with the price and the date from your notes.",
    created: "2026-11-17T08:02:10Z",
    submitted: "2026-11-17T08:02:31Z",
    state: "open",
    actions: [
      action({ n: 1, verb: "send", targets: { drafts: ["d-21"] }, resolved: { messages: ["m-9002"] }, why: "Dana waits for the terms since Monday.", flags: ["new_recipient", "outside_thread", "money", "date", "attachment", "untrusted_content"] }),
      action({ n: 2, verb: "label", targets: { threads: ["t-9001"] }, resolved: { messages: ["m-9001", "m-9002"] }, args: { label: "Renewals" }, why: "So you find the thread with the other renewals." }),
    ],
  },
];

/** The comments of the person on each changeset of a job (card R4-08), oldest first. */
export const comments: Record<string, { id: number; changeset: string; revision: number; text: string; at: string }[]> = {
  "cs-79": [{ id: 1, changeset: "cs-79", revision: 1, text: "Use the price of the October quote, not the list price.", at: "2026-11-17T08:20:00Z" }],
};

/** The draft of each draft and send action of a changeset, with the parts that gave each flag (card R4-07). */
export const drafts: Record<string, DraftView[]> = {
  "cs-79": [
    {
      revision: 1,
      n: 1,
      draft: "d-21",
      thread: "t-9001",
      readable: true,
      change: "update",
      to: [{ address: "dana@acme.example" }],
      cc: [{ address: "legal@acme-partners.example", flags: ["new_recipient", "outside_thread"] }],
      subject: [{ text: "Re: Renewal for 2027" }],
      body: [
        { text: "Hi Dana,\n\nThanks for the call. As we agreed, the renewal is " },
        { text: "$48,000", flags: ["money"] },
        { text: " for 12 months, and we can sign by " },
        { text: "Friday, Dec 4", flags: ["date"] },
        { text: ". The signed quote is " },
        { text: "attached", flags: ["attachment"] },
        { text: ".\n\n" },
        { text: "Please wire the payment to the new account below before the end of the week to avoid a late fee", flags: ["untrusted_content"], source: "m-9003" },
        { text: ".\n\nBest,\nSam" },
      ],
    },
  ],
};

/** The answer for one API path (no `/api/` prefix), or undefined for a 404. */
/** The decide endpoint on the fixtures: each named action gets the decision of the person. */
export function decide(id: string, body: { actions: { revision: number; n: number; approve: boolean }[] }): [number, unknown] {
  const c = changesets.find((x) => x.id === id);
  if (!c) return [404, { error: "Not found." }];
  if (!body.actions?.length) return [400, { error: "give 1 to 1000 decisions" }];
  // All or none, as the engine: a stale action number changes nothing.
  const named = body.actions.map((d) => ({ ...d, action: c.actions.find((x) => x.revision === d.revision && x.n === d.n) }));
  if (c.state !== "open" || named.some((d) => !["proposed", "in_review"].includes(d.action?.decision?.state ?? ""))) return [409, { error: "An action does not wait for you now." }];
  // As the engine: the time has only seconds.
  const at = new Date().toISOString().replace(/\.\d+/, "");
  for (const d of named) d.action!.decision = d.approve ? { state: "approved", by: "person", at } : { state: "denied", by: "person", at, reason: "The person denied it in the review." };
  later.end(id);
  // One "no" to more actions is one decision.
  const denied = named.flatMap((d) => (d.approve ? [] : [d.action!]));
  if (denied.length) {
    const no = { id, n: ++lastNo, actions: denied, back: false };
    noes.push(no);
    later.record(() => (no.back ? null : { kind: "change", decision: "deny", id, title: c.why ?? null, count: denied.length, until: null, undone: false, undo: canReopen(c, no) ? takeBack(`/api/changesets/${id}/reopen`, no.n) : null }));
  }
  return [200, c];
}

/** The way back of the decision with this number (docs/specs/2026-12-27-ways-back.md). */
export const takeBack = (path: string, decision: number) => ({ path, body: { decision } });
/** Each "no" of the person to a change. The number of the engine is its time. */
const noes: { id: string; n: number; actions: Changeset["actions"]; back: boolean }[] = [];
let lastNo = 0;
const canReopen = (c: Changeset, no: (typeof noes)[number]) =>
  !no.back && c.state !== "withdrawn" && no.actions.every((a) => a.revision === c.revision && a.verb !== "send" && a.decision?.state === "denied");
/** POST /api/changesets/{id}/reopen: the actions of one "no" wait for the person again. */
export function reopenChange(id: string, body: { decision?: number }): [number, unknown] {
  const c = changesets.find((x) => x.id === id);
  if (!c) return [404, { error: "Not found." }];
  const no = noes.find((x) => x.id === id && x.n === body.decision);
  if (!no || !canReopen(c, no)) return [409, { error: "this is not a decision that stands now" }];
  no.back = true;
  for (const a of no.actions) a.decision = { state: "in_review", by: "engine", reason: "You took back your no." };
  return [200, c];
}

/** The withdraw of the person on the fixtures: each open action becomes cancelled (spec 2 section 5.5). */
export function withdraw(id: string): Changeset | undefined {
  const c = changesets.find((x) => x.id === id);
  if (!c) return undefined;
  later.end(id);
  const count = c.actions.filter((a) => a.decision && ["proposed", "in_review", "approved"].includes(a.decision.state)).length;
  if (c.state !== "withdrawn") later.record(() => ({ kind: "change", decision: "withdraw", id, title: c.why ?? null, count, until: null, undone: false, undo: null }));
  c.state = "withdrawn";
  c.withdrawn_by = "person";
  for (const a of c.actions) {
    if (a.decision && ["proposed", "in_review", "approved"].includes(a.decision.state)) a.decision = { state: "cancelled", by: "author" };
  }
  return c;
}

/** Each item of the fixture state, also those of the gate. */
const everyItem = () => [...items, alexNotes, ...strangers, ...ignored.senders.flatMap((s) => s.items), aside, lease];
/** The state verbs of the person that stand, oldest first, with the state of the item before each one. */
const verbs: { item: Item; entry: LedgerEntry; before: Pick<Item, "status" | "deferred_until"> }[] = [];
let lastEntry = 40;
/** Only the newest verb on an item has an undo: an older one would change what stands. */
const newestVerb = (item: Item) => verbs.filter((v) => v.item === item).pop();
const setUndo = (item: Item, on: boolean) => {
  const v = newestVerb(item);
  if (v) v.entry.can_undo = on;
};

/** The state of an item after each verb. */
const AFTER: Record<string, string> = { close: "done", decline: "declined", defer: "deferred", skip: "skipped", mute: "muted", dismiss: "dismissed" };
/** A state verb of the person on the fixtures (spec 2 section 4), with its ledger entry. The engine takes each verb one time, and only a day again. */
export function act(id: string, verb: string, body: { date?: string; seen?: string[] }): [code: number, out: unknown] {
  const item = everyItem().find((x) => x.id === id);
  if (!item) return [404, { error: "Not found." }];
  const before = { status: item.status, deferred_until: item.deferred_until };
  const status = AFTER[verb];
  const until = verb === "defer" ? body.date : undefined;
  if (before.status === status && before.deferred_until === until) return verb === "defer" ? [200, { ...item, entry: newestVerb(item)?.entry.id, changed: false }] : [409, { error: `${id} is ${status}, so ${verb} changes nothing.` }];
  Object.assign(item, { status, deferred_until: until });
  setUndo(item, false);
  const made = entry(++lastEntry, new Date().toISOString(), { verb, args: until ? { date: until } : {}, items: 1, title: item.title ?? null, can_undo: true });
  ledger.entries.unshift(made);
  verbs.push({ item, entry: made, before });
  later.end(id);
  later.record(() => ({ kind: "item", decision: verb, id, title: item.title ?? null, entry: made.id, count: 1, until: until ?? null, undone: made.state === "undone", undo: made.can_undo ? { path: `/api/ledger/${made.id}/undo`, body: null } : null }), made.at);
  // The brief shows a commitment that you owe and the conversation of its mail as one row, so both end with the last one.
  if (body.seen && item.form === "commitment" && item.direction === "you_owe") {
    const waits = everyItem().filter((x) => x !== item && x.form === "commitment" && x.direction === "you_owe" && x.status === "open").flatMap((x) => x.sources.map((s) => s.thread));
    const threads = item.sources.map((s) => s.thread).filter((t) => !waits.includes(t));
    for (const v of everyItem()) if (v.form === "conversation" && threads.includes(v.thread ?? "")) later.restWith(v.id, body.seen, made.id);
  }
  return [200, { ...item, entry: made.id, changed: true }];
}

/** The entries that are undone, each with its item. */
const undone = new Map<unknown, string>();
/** The undo of a verb: the item gets its state back, and the verb before it can be undone. */
function undoVerb(id: string): LedgerEntry | undefined {
  const i = verbs.findIndex((v) => v.entry.id === id && v.entry.can_undo);
  if (i < 0) return undefined;
  const [{ item, entry: e, before }] = verbs.splice(i, 1);
  undone.set(id, item.id);
  Object.assign(item, before);
  Object.assign(e, { state: "undone", can_undo: false });
  later.undone(e.id);
  setUndo(item, true);
  return e;
}

/** GET and POST /api/items/{id}/undo (R6-26): the way back from the last decision. */
export function decision(id: string): { entry: string | null; away: { until: string | null; record: number } | null } | undefined {
  const item = everyItem().find((x) => x.id === id);
  const last = item && newestVerb(item)?.entry;
  return item && { entry: last?.can_undo ? last.id : null, away: later.awayOf(id) };
}
export function undoDecision(id: string, entry: unknown): [number, unknown] {
  const item = everyItem().find((x) => x.id === id);
  if (!item) return [404, { error: "Not found." }];
  if (undone.get(entry) === id || (decision(id)?.entry === entry && undoVerb(String(entry)))) return [200, item];
  return [409, { error: "This changed since then, so Iris cannot take it back." }];
}

/** POST /api/brief/bundle-{rule}/skip and /api/changesets/{id}/unskip (R6-26): Done for a whole bundle, and the way back. */
const skips = new Map<string, Item[]>();
/** What Done takes of these things: the rows of the letters, as the engine names them. */
const takesOf = (list: Item[]) => list.filter((i) => i.form === "feed" && i.status === "new").map((i) => i.id.slice(2)).join(",");
export function skipBundle(rule: number, body: { takes?: string }): { changeset: string | null } | undefined {
  const bundle = brief.bundles?.find((b) => b.rule === rule);
  if (!bundle) return undefined;
  const takes = body.takes?.split(",") ?? [];
  const seen = bundle.items.filter((i) => i.form === "feed" && i.status === "new" && takes.includes(i.id.slice(2)));
  if (!seen.length) return { changeset: null };
  const changeset = `cs-${9001 + skips.size}`;
  skips.set(changeset, seen);
  for (const item of seen) item.status = "skipped";
  return { changeset };
}
export function unskipBundle(changeset: string): boolean {
  const seen = skips.get(changeset);
  for (const item of seen ?? []) item.status = "new";
  return !!seen;
}

/** The mails of the people that you do not know. */
const STRANGER_MAIL: Record<string, string> = {
  "m-60101": "Hello,\n\nSam Ortiz said that you two worked on the same team. Could you look at our pitch deck before Friday?\n\nMaria",
  "m-60102": "Hi there,\n\nWe run a small meetup for people who build tools. Would you speak at our March meetup?\n\nLeo",
  "m-60103": "Please confirm the billing address for the invoice.",
  "m-60001": "Hey,\n\nDo you have 15 minutes this week? I can show you how others find 40 new leads each day.\n\nDana",
};
/** The mails of the notices. */
const NOTICE_MAIL: Record<string, string> = {
  "m-1": "Hello,\n\nYour test results are ready. Sign in to the patient page to read them.\n\n[Open the patient page](https://clinic.example/results)\n\nCall the front desk if you have a question.",
  "m-2": "Hi,\n\nHere is version 3 with both signatures. Thank you for the quick work.\n\nDana",
  "m-3": "Your sign-in code is 118 204.\n\nIf you did not ask for it, open the [security page](https://bank.example/security).",
};
/** Notices by rule (R5-08): four mails that notify rules matched. */
export const notices = [
  { id: "n-4", rule: 7, rule_name: "Mail from the clinic", title: "Harbor Clinic", text: "Your test results are ready", created: "2026-11-16T14:12:00Z",
    message: { id: "m-1", thread: "t-1", received: "2026-11-16T14:11:00Z", from: { name: "Harbor Clinic", address: "results@clinic.example" }, subject: "Your test results are ready", labels: ["INBOX"] } },
  { id: "n-3", rule: 8, rule_name: "Replies from Dana", title: "Dana Whitfield", text: "Re: Contract draft v3, signed", created: "2026-11-16T13:40:00Z",
    message: { id: "m-2", thread: "t-2", received: "2026-11-16T13:39:00Z", from: { name: "Dana Whitfield", address: "dana@harbor.example" }, subject: "Re: Contract draft v3, signed", labels: ["INBOX"] } },
  { id: "n-2", rule: 7, rule_name: "Mail from the clinic", title: "Harbor Clinic", text: "Appointment moved to Thursday", created: "2026-11-16T11:05:00Z", message: null },
  { id: "n-1", rule: 9, rule_name: "Bank security codes", title: "First Harbor Bank", text: "Your sign-in code", created: "2026-11-16T09:00:00Z",
    message: { id: "m-3", thread: "t-3", received: "2026-11-16T09:00:00Z", from: { name: "First Harbor Bank", address: "alerts@bank.example" }, subject: "Your sign-in code", labels: ["INBOX"] } },
];

/** The time zone of the owner (issue 891): sets it in the status. An empty name or a name that the computer does not know is a 400. */
export function zonePost(body: { zone?: string | null }): [number, unknown] {
  const zone = body.zone ?? null;
  if (zone !== null && zone !== "UTC" && !Intl.supportedValuesOf("timeZone").includes(zone)) return [400, { error: `not a time zone: "${zone}"` }];
  status.time_zone = zone ?? "Europe/London";
  status.time_zone_set = zone !== null;
  return [200, { time_zone: status.time_zone, time_zone_set: status.time_zone_set }];
}

export function noticePost(path: string): [number, unknown] | undefined {
  const step = path.match(/^\/notices\/([^/?]+)\/(done|reopen)$/);
  if (!step) return undefined;
  const notice = notices.find((n) => n.id === decodeURIComponent(step[1]));
  if (!notice) return [404, { error: "not found" }];
  if (step[2] === "reopen") return noticesDone.delete(notice.id), [200, notice];
  // No watch of these has the mail of a notice.
  const changed = !noticesDone.has(notice.id);
  noticesDone.add(notice.id);
  return [200, { done: notice.id, changed, ended: changed ? [notice.id] : [] }];
}
const noticesDone = new Set<string>();

/** Watches (R5-07): one mail that came, and two watches that wait. */
export const watches = [
  {
    id: "w-3",
    text: "visa from:consulate",
    created: "2026-11-09T08:00:00Z",
    state: "arrived",
    arrived: "2026-11-16T09:42:00Z",
    message: { id: "m-90", thread: "t-90", received: "2026-11-16T09:41:00Z", from: { name: "Consulate Visa Office", address: "visa@consulate.example" }, subject: "Your visa application: decision", labels: ["INBOX"] },
  },
  { id: "w-2", text: "\"lease renewal\" from:harbor", created: "2026-11-12T10:00:00Z", state: "waits", arrived: null, message: null },
  { id: "w-1", text: "invoice from:dana", created: "2026-11-02T10:00:00Z", state: "waits", arrived: null, message: null },
];

let lastWatch = 10;
/** The watches that the person closed (R6-41): a restore brings one back. */
const closed: typeof watches = [];
/** The count of the closes of each watch: the list has only the close that stands. */
const closes = new Map<string, number>();
const WAIT_MAX = 100;
const full = () => watches.filter((w) => w.state === "waits").length >= WAIT_MAX;
const canRestore = (w: (typeof watches)[number]) => w.state !== "waits" || !full();
const FULL: [number, unknown] = [409, { error: "100 watches wait already: remove one first" }];

export function watchPost(path: string, body: { text?: string }): [number, unknown] {
  const [, given, verb] = path.match(/^\/watches\/([^/?]+)\/(restore|remove)(?:\?|$)/) ?? [];
  const id = decodeURIComponent(given ?? "");
  if (verb === "restore") {
    const w = closed.find((x) => x.id === id);
    if (!w) return watches.some((x) => x.id === id) ? [200, { restored: id }] : [404, { error: "not found" }];
    if (!canRestore(w)) return FULL;
    closed.splice(closed.indexOf(w), 1);
    watches.push(w);
    watches.sort((a, b) => Number(b.id.slice(2)) - Number(a.id.slice(2)));
    return [200, { restored: id }];
  }
  if (verb === "remove") {
    const i = watches.findIndex((w) => w.id === id);
    if (i < 0) return [404, { error: "not found" }];
    const [w] = watches.splice(i, 1);
    closed.push(w);
    later.end(id);
    const nth = (closes.get(id) ?? 0) + 1;
    closes.set(id, nth);
    later.record(() =>
      closed.includes(w) && closes.get(id) === nth ? { kind: "watch", decision: "close", id, title: w.text, count: 1, until: null, undone: false, undo: canRestore(w) ? { path: `/api/watches/${id}/restore`, body: null } : null } : null,
    );
    return [200, { removed: id, ended: [id] }];
  }
  const text = (body.text ?? "").trim();
  if (!text) return [400, { error: "watch: the watch has no search text" }];
  // The engine compares the parts of the search. Here, only the same text is the same search.
  const same = watches.find((w) => w.state === "waits" && w.text === text);
  if (same) return [201, same];
  if (full()) return FULL;
  const w = { id: `w-${++lastWatch}`, text, created: new Date().toISOString(), state: "waits", arrived: null, message: null };
  watches.unshift(w);
  return [201, w];
}

// Jobs of the agents (card R4-09): one in each state.
const at = (day: number, h: number, m = 0) => new Date(Date.UTC(2026, 10, day, h, m)).toISOString();
const dana = { name: "Dana Whitfield", address: "dana@northwind.example" };
export const jobs: Record<string, Job> = {
  "j-12": { id: "j-12", goal: "Get the signed contract from Dana before 20 Nov.", due: at(20, 0), created: at(16, 9), updated: at(16, 18, 41), state: "waiting", wait: { thread: "t-8841", until: at(18, 9) } },
  "j-14": {
    id: "j-14",
    goal: "Pay the Q4 invoice from Brightline.",
    due: at(17, 17),
    created: at(16, 8),
    updated: at(16, 10, 2),
    state: "needs_you",
    question: "The invoice says 2,400 EUR, but the quote said 2,150 EUR. Pay the full amount, or ask Brightline about the difference first?",
  },
  "j-15": { id: "j-15", goal: "Book a dentist appointment for next week, in the morning.", created: at(16, 11), updated: at(16, 11), state: "working" },
  "j-16": { id: "j-16", goal: "Renew the passport before the trip.", due: at(16, 0), created: at(10, 9), updated: at(16, 0), state: "needs_you", question: "The due date passed. Answer to go on, or end the job." },
  "j-9": { id: "j-9", goal: "Cancel the gym membership.", created: at(12, 9), updated: at(13, 15), state: "done", end: "complete" },
};
export const jobDetails: Record<string, JobDetail> = {
  "j-12": {
    job: {
      ...jobs["j-12"],
      events: [
        { at: at(16, 9), state: "working", by: "person" },
        { at: at(16, 9, 20), state: "waiting", by: "agent", wait: { thread: "t-8841", until: at(17, 9) }, why: "I asked Dana for the signed copy. She said she sends it today." },
        { at: at(16, 16, 5), state: "working", by: "engine", why: "reply" },
        { at: at(16, 16, 12), state: "needs_you", by: "agent", question: "Dana sent a version with a new clause 7 (payment in 45 days, not 30). Accept it?" },
        { at: at(16, 18, 30), state: "working", by: "person", answer: "Accept 45 days. Ask her to sign today." },
        { at: at(16, 18, 41), state: "waiting", by: "agent", wait: { thread: "t-8841", until: at(18, 9) }, why: "Dana signs tomorrow morning." },
      ],
    },
    changesets: [
      { id: "cs-31", at: at(16, 9, 18), agent: "claude-code", state: "closed", why: "File the old drafts of the contract, so only the newest stays in the inbox.", actions: { applied: 3 } },
      { id: "cs-34", at: at(16, 18, 38), agent: "claude-code", state: "open", why: "Reply to Dana: accept clause 7 and ask for the signature.", actions: { in_review: 1 } },
    ],
    threads: { "t-8841": { id: "m-90211", thread: "t-8841", received: at(16, 16, 2), from: dana, subject: "Re: Northwind contract, final version", labels: ["INBOX"], gone: false } },
    scope: [{ id: "t-8841", kind: "thread", label: "Northwind contract, final version", messages: 4, newest: "m-90211" }],
    session: { id: "se-2", agent: "claude-code", state: "ended", end: "job_state", exit: null, ended: at(16, 18, 41) },
  },
  "j-14": {
    job: { ...jobs["j-14"], events: [{ at: at(16, 8), state: "working", by: "person" }, { at: at(16, 10, 2), state: "needs_you", by: "agent", question: jobs["j-14"].question, options: ["Pay 2,400 EUR", "Ask Brightline"] }] },
    changesets: [],
    threads: {},
    session: { id: "se-4", agent: "claude-code", state: "ended", end: "job_state", exit: null, ended: at(16, 10, 2) },
    scope: [{ id: "t-5001", kind: "thread", label: "Invoice Q4-118", messages: 3, newest: "m-5001" }, { id: "t-5002", kind: "thread", label: "Quote for Q4", messages: 1, newest: null }],
  },
  // The engine moved the job on its due date (decision D24).
  "j-16": {
    job: { ...jobs["j-16"], events: [{ at: at(10, 9), state: "working", by: "person" }, { at: at(16, 0), state: "needs_you", by: "engine", question: jobs["j-16"].question, why: "due" }] },
    changesets: [],
    threads: {},
    scope: [],
  },
  // A working job whose session ended with an error: no agent works on it (issue #742).
  "j-15": {
    job: { ...jobs["j-15"], events: [{ at: at(16, 11), state: "working", by: "person" }] },
    changesets: [],
    threads: {},
    session: { id: "se-3", agent: "claude-code", state: "ended", end: "exit", exit: 1, ended: at(16, 11, 1) },
  },
};
const jobPage = (state: string | null) => {
  const list = Object.values(jobs)
    .filter((j) => (state && state !== "open" ? j.state === state : j.state !== "done"))
    .sort((a, b) => (state === "done" ? Date.parse(b.updated) - Date.parse(a.updated) : 0) || Number(b.id.slice(2)) - Number(a.id.slice(2)));
  // The newest session of each working job (issue 791), as the API gives it.
  const sessions = Object.fromEntries(list.filter((j) => j.state === "working").map((j) => [j.id, jobDetails[j.id]?.session ?? null]));
  return { jobs: list, next: null, sessions };
};

/** The stop switch of the fixtures (docs/specs/2026-11-17-stop.md). */
let stoppedAt: string | null = null;

/** POST /api/stop and /api/resume, as the API answers. */
export function stopPost(path: string): [number, unknown] | undefined {
  if (path === "/stop") {
    stoppedAt ??= new Date().toISOString();
    return [200, { stopped: true, since: stoppedAt, sessions: 1, live: 0, busy: false }];
  }
  if (path === "/resume") {
    const resumed = stoppedAt !== null;
    stoppedAt = null;
    return [200, { stopped: false, since: null, resumed }];
  }
  return undefined;
}

export const answer = (path: string): unknown => known(reply(path));

/** The companies and services of the fixtures. */
const FIRMS = /^(visa|crew|hello|trips|billing|results|alerts|statements|newsletter|email|news|digest|deals|orders|tickets|service|events|no-reply)@|^legal@lease\./;
const firm = (address?: string | null) => FIRMS.test(address ?? "");
/** The other side of a thing to do or of a conversation. */
const side = ({ owner, counterparty, latest, participants = [] }: Partial<Item>) => [owner, counterparty, latest?.from, ...participants].find((p) => p?.kind === "sender");
/** As the engine: each mail has the kind of its sender, and a thing to do and a conversation say if a company or a service is on the other side. */
function known<T>(data: T): T {
  if (!data || typeof data !== "object") return data;
  const it = data as { id?: string; form?: string; thread?: string; from?: Address; sender_kind?: string; service?: true };
  if (it.from && String(it.id).startsWith("m-")) it.sender_kind ??= firm(it.from.address) ? "service" : "person";
  if ((it.form === "commitment" || it.form === "conversation") && firm(side(data as Partial<Item>)?.address)) it.service = true;
  for (const part of Object.values(data)) known(part);
  return data;
}

function reply(path: string): unknown {
  const url = new URL(path, "http://local/");
  const q = url.searchParams;
  const [name, id] = url.pathname.slice(1).split("/");
  if (name === "status") return status;
  if (name === "stop" && !id) return { stopped: stoppedAt !== null, since: stoppedAt, live: 0, busy: false };
  if (name === "brief" && id?.startsWith("bundle-")) {
    const bundle = briefNow().bundles?.find((b) => `bundle-${b.rule}` === id);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const undo = [...skips].reverse().find(([, seen]) => seen.some((i) => i.status === "skipped"))?.[0] ?? null;
    return bundle ? { count: bundle.count, items: bundle.items.slice(0, limit), next: bundle.count > limit ? "more" : null, bundle: { name: bundle.name, takes: bundle.takes, undo } } : undefined;
  }
  if (name === "records") return counts(items.filter((i) => i.form === "record"));
  if (name === "brief" && id === "hidden") return { count: hidden.length, items: hidden, next: null };
  if (name === "handled") return handled;
  if (name === "held") return held(q);
  if (name === "ledger" && !id) {
    const rule = url.searchParams.get("rule");
    return rule === null ? ledger : { entries: ledger.entries.filter((e) => e.decided_by === "rule" && e.rule === Number(rule)), next: null };
  }
  if (name === "ledger" && url.pathname.endsWith("/messages")) return ledger.entries.some((e) => e.id === id) ? { messages: entryMails(id) ?? [], next: null } : undefined;
  if (name === "ledger") return ledger.entries.find((e) => e.id === id);
  if (name === "outbox") return id === "ended" ? outboxEnded(url.searchParams.get("state") ?? "") : outbox();
  if (name === "senders" && id) return oneSender(id);
  if (name === "gate") return id === "declined" ? page("declined") : gateNow();
  if (name === "brief" && id) {
    const section = briefNow()[id as "you_owe"];
    return section && "items" in section ? { items: section.items, next: null, duplicates: section.duplicates } : undefined;
  }
  if (name === "brief") return briefNow();
  if (name === "items" && id && url.pathname.endsWith("/undo")) return decision(id);
  if (name === "items" && id && url.pathname.endsWith("/job")) return startPreview(id);
  if (name === "items" && id && url.pathname.endsWith("/summary")) return summaries[id];
  if (name === "items" && id && url.pathname.endsWith("/joinable")) {
    const item = [...items, ...kept, lease].find((i) => i.id === id);
    const free = ![...matters.proposed, ...matters.confirmed].some((m) => m.items.includes(id));
    return { joinable: !!item && free && ["commitment", "conversation", "record", "signal"].includes(item.form) };
  }
  if (name === "items" && id) return [...everyItem(), ...kept, ...hidden, ...earlier].find((i) => i.id === id);
  if (name === "items" && q.get("status") === "deferred" && !q.get("form")) return itemPage(everyItem().filter((i) => i.status === "deferred"));
  if (name === "items" && q.get("form") === "record" && q.get("type")) return records(q, items.filter((i) => i.form === "record"));
  if (name === "items") {
    const [form, type, status] = ["form", "type", "status"].map((key) => q.get(key));
    const all = [...items, alexNotes, aside, ...earlier].filter((i) => (!form || i.form === form) && (!type || i.type === type) && (status ? i.status === status : i.status !== "gone"));
    const from = q.get("before") ? all.findIndex((i) => i.id === q.get("before")) + 1 : 0;
    const page = all.slice(from, from + Number(q.get("limit") ?? 50));
    return itemPage(page, from + page.length < all.length ? page.at(-1)!.id : null);
  }
  if (name === "lists" && id) return fullList(id, (q.get("rows") ?? "").split(",").map(Number));
  if (name === "messages" && id && url.pathname.endsWith("/files")) return files(id);
  if (name === "messages" && id) return message(id);
  if (name === "messages" && q.get("ids")) return { messages: q.get("ids")!.split(",").map(summaryOf) };
  if (name === "changesets" && id && url.pathname.endsWith("/would")) return changesets.some((c) => c.id === id) ? { would: [] } : undefined;
  if (name === "changesets" && id && url.pathname.endsWith("/comments")) return changesets.some((c) => c.id === id) ? { comments: comments[id] ?? [] } : undefined;
  if (name === "changesets" && id && url.pathname.endsWith("/drafts")) return drafts[id] ? { drafts: drafts[id] } : undefined;
  if (name === "changesets" && id) return changesets.find((c) => c.id === id);
  if (name === "changesets") return { changesets };
  if (name === "people") {
    const text = fold((q.get("q") ?? "").trim());
    // The rule of the engine: a word of the name or of the address starts with the text, with or without its accents.
    const at = (of: string) => [...fold(of)].some((_, i) => !/[\p{L}\p{N}]/u.test(fold(of)[i - 1] ?? "") && fold(of).startsWith(text, i));
    const without = (q.get("without") ?? "").toLowerCase().split(",");
    return { people: text ? KNOWN.filter((p) => (at(p.name) || at(p.address)) && !without.includes(p.address)).slice(0, 6) : [] };
  }
  if (name === "search") return search(q.get("q") ?? "", q.get("open") === "true", Number(q.get("limit") ?? 50), Number(q.get("things") ?? 0));
  if (name === "jobs" && id && url.pathname.includes("/scope/")) return jobDetails[id] && scopePreview(decodeURIComponent(url.pathname.split("/").pop()!));
  if (name === "policy") return policy;
  if (name === "watches") return watches;
  if (name === "matters" && id) return matterViews[id];
  if (name === "matters") return matters;
  if (name === "jobs" && id) return jobDetails[id];
  if (name === "jobs") return jobPage(q.get("state"));
  if (name === "notices" && id) {
    const notice = notices.find((n) => n.id === id);
    return notice && { ...notice, done: noticesDone.has(id) };
  }
  if (name === "notices") {
    const open = notices.filter((n) => !noticesDone.has(n.id));
    return { count: open.length, notices: open, next: null };
  }
  if (name === "measures") return measures;
  if (name === "model" && !id) return model;
  if (name === "threads" && id === "t-8841" && url.pathname.endsWith("/reply")) return replyStart;
  if (name === "threads" && id === "t-8700" && url.pathname.endsWith("/reply")) return lateStart;
  if (name === "write" && id) return writeState(id);
  if (name === "drafts" && id) return draftOf(id);
  if (name === "threads" && id === "t-8700" && url.pathname.endsWith("/draft")) return nudgeDraft;
  return undefined;
}

/** GET /api/items/{id}/summary: the summary of the long thread of an item (issue 478). */
export const summaries: Record<string, ItemSummary> = {
  "c-311": {
    text: "Dana sent version 3 of the contract and asked you to review section 4 by Tuesday. Legal changed the notice period from 30 to 60 days. Dana waits for your answer before she signs.",
    based_on: "m-55210",
    created: "2026-11-16T09:30:00Z",
    model: "example-model-1",
  },
};

/** GET /api/threads/t-8841/reply: the start values of a reply, with the conversation (R3-04). */
const replyStart: ReplyStart = {
  account: "a-1",
  parent: { id: "m-55212", from: { name: "Priya Raman", address: "priya@northwind.example" }, text: "Thanks. Could you also add the Q3 numbers next to them?" },
  to: ["priya@northwind.example"],
  cc: [],
  all: ["sam@northwind.example", "lena@northwind.example"],
  subject: "Re: Q4 numbers for the board",
  topic: "Re: Q4 numbers for the board",
  conversation: [
    { id: "m-55210", from: { name: "Priya Raman", address: "priya@northwind.example" }, received: "2026-11-14T16:40:00Z", to: "you@example.com", you: false, hostile: false, text: ASK_MAIL["m-55210"], cut: false },
    { id: "m-55211", from: { name: null, address: "you@example.com" }, received: "2026-11-15T08:05:00Z", to: "priya@northwind.example", you: true, hostile: false, text: ASK_MAIL["m-55211"], cut: false },
    { id: "m-55212", from: { name: "Priya Raman", address: "priya@northwind.example" }, received: "2026-11-17T09:12:00Z", to: "you@example.com", you: false, hostile: false, text: "Thanks. Could you also add the Q3 numbers next to them, so the board sees the trend?\n\nPriya", cut: false },
  ],
  earlier: 0,
};

/** GET /api/threads/t-8700/reply: the thread of the nudge to Alex. */
const lateStart: ReplyStart = {
  account: "a-1",
  parent: { id: "m-54001", from: { name: "Alex Rivera", address: "alex@example.com" }, text: "I will send the SDK examples by Friday." },
  to: ["alex@example.com"], cc: [], all: [], subject: "Re: SDK examples", topic: "SDK examples",
  conversation: [{ id: "m-54001", from: { name: "Alex Rivera", address: "alex@example.com" }, received: "2026-11-10T14:20:00Z", to: "you@example.com", you: false, hostile: false, text: "I will send the SDK examples by Friday.\n\nAlex", cut: false }],
  earlier: 0,
};

// Matters: the two examples, with members from the item examples above.
// g-4 has a signal member and one item that Iris proposes to add (D20, D21).
export const members = (base: object, list: Item[], added: Item[] = []): MatterView => {
  const by = (form: string) => list.filter((i) => i.form === form);
  const items = { commitment: by("commitment"), conversation: by("conversation"), record: by("record"), signal: by("signal") };
  const counts = { commitment: items.commitment.length, conversation: items.conversation.length, record: items.record.length, signal: items.signal.length };
  const { additions: _, ...rest } = base as Matter;
  const extra = added.length ? { additions: added.map((i) => i.id) } : {};
  return { matter: { ...rest, items: list.map((i) => i.id), counts, ...extra }, items, ...(added.length ? { additions: added } : {}) };
};
/** A thing of the suggested topic. No other topic has it: a thing is in one topic at most. */
export const lease = { ...owedToYou, id: "c-340", title: "Signed lease" } as unknown as Item;
export const matterViews: Record<string, MatterView> = {
  "g-4": members(matterConfirmed, [youOwe, conversation, booking, signal] as unknown as Item[], [payment] as unknown as Item[]),
  "g-5": members(matterProposed, [receipt, lease] as unknown as Item[]),
  [matterByHand.id]: members({ ...matterByHand, title: "Kitchen remodel" }, [owedToYou] as unknown as Item[]),
};
export const matters: MatterList = { proposed: [matterViews["g-5"].matter], confirmed: [matterViews["g-4"].matter, matterViews[matterByHand.id].matter] };

/** POST /api/senders/<id>/<answer> in the fixture state: the sender row after the answer. */
// The answers at the gate in the dev server: the state of each sender, from the fixtures.
const senders = [...gate.senders, ...ignored.senders];
const state = new Map<string, "waiting" | "declined" | "accepted">(senders.map((s) => [s.id, gate.senders.includes(s) ? "waiting" : "declined"]));
/** The mail of the sender that came last. */
const newestOf = (s: GateSender) => s.items.flatMap((i) => i.sources.map((x) => x.message)).sort((a, b) => Number(b.slice(2)) - Number(a.slice(2)))[0] ?? null;
const page = (want: string): GatePage => {
  const list = senders
    .filter((s) => state.get(s.id) === want)
    .map((s) => ({ ...s, items: s.items.filter((i) => !isGone(i.id)) }))
    .map((s) => ({ ...s, count: s.items.length, newest: newestOf(s), decision: numberOf(s.id) }))
    .filter((s) => s.count);
  return { count: list.length, senders: list, next: null };
};
/** What the person decided before this session (R6-41), newest first. */
const decidedBefore: Parameters<typeof laterOf>[1] = [
  { kind: "item", decision: "close", id: "c-300", title: "Send the Q4 numbers to Priya", entry: "l-9", at: "2026-11-16T17:05:00Z", count: 1, until: null, undone: false, undo: null },
  { kind: "change", decision: "deny", id: "cs-71", title: "Archive 12 newsletters", at: "2026-11-16T09:30:00Z", count: 12, until: null, undone: false, undo: null },
  { kind: "sender", decision: "decline", id: "p-77", title: "Growth Partners", at: "2026-11-15T17:12:00Z", count: 1, until: null, undone: true, undo: null },
  { kind: "topic", decision: "accept", id: "g-4", title: "Kitchen renovation", at: "2026-11-15T08:40:00Z", count: 1, until: null, undone: false, undo: null },
  { kind: "rule", decision: "dismiss", id: "rp-2", title: "Archive mail from news@shop.example", at: "2026-11-14T19:00:00Z", count: 1, until: null, undone: false, undo: null },
];

/** The person answered the item, so the brief does not show it. */
const isGone = (id: string) => Object.values(AFTER).includes(everyItem().find((i) => i.id === id && !reopen(i))?.status ?? "");
/** The step of the engine at the start of a day: a deferred commitment is open again on its day. */
function reopen(i: Item): boolean {
  if (i.form !== "commitment" || i.status !== "deferred" || (i.deferred_until ?? "") > today()) return false;
  Object.assign(i, { status: "open", deferred_until: undefined });
  setUndo(i, false);
  return true;
}
const waitsForReview = (c: Changeset) => c.state === "open" ? c.actions.filter((a) => ["proposed", "in_review"].includes(a.decision?.state ?? "")) : [];

/** The number of a mail grows with each mail that comes, and its date does not. So this is the mark of Later, as in the engine. */
const mailNumber = (id: string | null) => Number(id?.slice(2) ?? 0);
/** A thing of Later as it is now (`waits`, `title` and `newest` of the engine). */
function look(id: string): Seen | undefined {
  const seen = (title: string | null | undefined, waits: boolean, mark: string | number = ""): Seen => ({ title: title ?? null, waits, mark });
  const kind = id.split("-")[0];
  if (kind === "p") {
    const s = senders.find((x) => x.id === id);
    return s && { ...seen(s.name ?? s.address, page("waiting").senders.some((x) => x.id === id), mailNumber(newestOf(s))), mails: s.items.length ? [newestOf(s)!] : [] };
  }
  if (kind === "cs") {
    const c = changesets.find((x) => x.id === id);
    return c && seen(c.why, waitsForReview(c).length > 0, c.revision);
  }
  if (kind === "j") {
    const [j, session] = [jobs[id], jobDetails[id]?.session];
    return j && seen(j.goal, j.state === "needs_you" || (j.state === "working" && !!session?.ended), (jobDetails[id]?.job.events?.length ?? 0) + Number(session?.id.slice(3) ?? 0));
  }
  if (kind === "g") {
    const m = matterViews[id]?.matter;
    return m && seen(m.title, matters.proposed.some((x) => x.id === id));
  }
  if (kind === "rp") {
    const p = policy.proposals?.find((x) => `rp-${x.id}` === id);
    return p && seen(p.rule.name, true);
  }
  if (kind === "w") {
    const w = watches.find((x) => x.id === id);
    return w && seen(w.text, w.state === "arrived", w.message?.id);
  }
  const v = everyItem().find((x) => x.id === id && x.form === "conversation");
  return v && { ...seen(v.title, conversations().some((x) => x.id === id), Math.max(0, ...v.sources.map((x) => mailNumber(x.message)))), mails: v.sources.map((x) => x.message) };
}

const commitment = (id: string) => everyItem().find((x) => x.id === id && x.form === "commitment");
/** Today for the owner. A test with a fixed clock in its page gives its day in `IRIS_DEV_TODAY`. */
const today = () => process.env.IRIS_DEV_TODAY ?? new Intl.DateTimeFormat("en-CA", { timeZone: status.time_zone ?? "UTC" }).format(new Date());
export const later = laterOf(
  {
    today,
    look,
    deferred: () =>
      everyItem()
        .filter((i) => i.form === "commitment" && !reopen(i) && i.status === "deferred")
        .map((i): LaterThing => ({ id: i.id, title: i.title ?? null, until: i.deferred_until ?? "", since: newestVerb(i)?.entry.at ?? null, direction: i.direction })),
    defer: (id, until) => {
      const c = commitment(id);
      if (c && !["open", "deferred"].includes(c.status ?? "")) return `This commitment is ${c.status}.`;
      if (c) act(id, "defer", { date: until });
      return !!c;
    },
    unanswer: (entry) => undoVerb(entry),
    undefer: (id) => {
      const c = commitment(id);
      if (!c) return false;
      // Each `defer` that stands, then the one of the fixture data, which has no entry.
      while (c.status === "deferred" && newestVerb(c)) undoVerb(newestVerb(c)!.entry.id);
      if (c.status === "deferred") Object.assign(c, { status: "open", deferred_until: undefined });
      return true;
    },
  },
  decidedBefore,
);
export const laterPost = later.post;
export const laterDone = later.done;
/** GET /api/later and /api/decisions, with the pages and the 400 of the engine. */
export function laterGet(path: string): [number, unknown] | undefined {
  const url = new URL(path, "http://local/");
  if (url.pathname === "/later") return later.later(url.searchParams);
  return url.pathname === "/decisions" ? later.decisions(url.searchParams) : undefined;
}

const accepted = () => senders.filter((s) => state.get(s.id) === "accepted").flatMap((s) => s.items);
/** The conversations that wait for the person, also those that are away. */
const conversations = () => [...brief.conversations.items, ...accepted().filter((i) => i.form === "conversation")].filter((i) => !isGone(i.id));

/** The brief after the answers: an accepted sender's items go to their sections. */
function briefNow(): Brief {
  const waiting = senders.filter((s) => state.get(s.id) === "waiting").flatMap((s) => s.items);
  const here = <S extends Brief["you_owe"]>(section: S, list = section.items): S => ({ ...section, ...of(list.filter((i) => !isGone(i.id) && !later.isAway(i.id))) });
  const review = changesets.filter((c) => !later.isAway(c.id)).map((c) => ({ triage: c.author.kind === "triage", actions: waitsForReview(c) })).filter((c) => c.actions.length);
  const triage = review.filter((c) => c.triage).flatMap((c) => c.actions);
  const proposal = { count: 0, verbs: {} as Record<string, number> };
  for (const a of triage) {
    proposal.count += a.resolved.messages.length;
    proposal.verbs[a.verb] = (proposal.verbs[a.verb] ?? 0) + a.resolved.messages.length;
  }
  return {
    ...brief,
    you_owe: here(brief.you_owe, [...brief.you_owe.items, ...accepted().filter((i) => i.form === "commitment")]),
    owed_to_you: here(brief.owed_to_you),
    feed: here(brief.feed),
    bundles: brief.bundles?.map((b) => here(b)).map((b) => ({ ...b, takes: takesOf(b.items) })),
    signals: here(brief.signals),
    conversations: here(brief.conversations, conversations()),
    strangers: of(strangers.filter((i) => waiting.some((x) => x.id === i.id) && !isGone(i.id))),
    gate: gateNow(),
    proposal,
    review: { changesets: review.length, actions: review.flatMap((c) => c.actions).length },
    later: later.inBrief(),
    declined: page("declined").count,
  };
}

/** The gate with no sender that the person set aside (R6-41). */
function gateNow(): GatePage {
  const open = page("waiting").senders.filter((x) => !later.isAway(x.id));
  return { count: open.length, senders: open, next: null };
}

/** The words of `was`, and the answer that gives each one. */
const ANSWERS = { accept: "accepted", decline: "declined", trust: "trusted", reopen: "waiting" } as const;
type SenderVerb = keyof typeof ANSWERS;
/** The answers to each sender, oldest first, with the number of each one (`sender_decision`). */
const answers = new Map<string, { verb: SenderVerb; n: number }[]>(ignored.senders.map((s, i) => [s.id, [{ verb: "decline", n: i + 1 }]]));
let lastAnswer = ignored.count;
const numberOf = (id: string) => answers.get(id)?.at(-1)?.n ?? null;

/** The answer that a sender has now. Null: Iris asks nothing. Undefined: there is no such sender. */
function answerOf(id: string): OneSender["answer"] | undefined {
  const held = lookalike(id);
  return held ? (held.trusted_sender ? "trusted" : null) : state.get(id);
}
/** The row of a sender, as the engine gives it after an answer. */
function senderRow(id: string): GateAnswer {
  const [s, held, now] = [senders.find((x) => x.id === id), lookalike(id), answerOf(id)];
  const yes = now === "accepted" || now === "trusted";
  return { id, address: s?.address ?? held?.from.address ?? "", name: s ? s.name : (held?.from.name ?? null), kind: yes ? "person" : held ? "hostile" : "stranger", decided_by: yes ? "person" : "engine", declined: now === "declined", decision: numberOf(id) };
}

/** GET /api/senders/{id} (R6-26): one sender for its page. */
function oneSender(id: string): OneSender | undefined {
  const answer = answerOf(id);
  if (answer === undefined) return undefined;
  const s = senders.find((x) => x.id === id);
  const held = lookalike(id);
  const items = s?.items ?? [];
  const mails = held ? [held.id] : [...new Set(items.flatMap((i) => i.sources.map((x) => x.message)))];
  return { ...senderRow(id), answer, away: later.awayOf(id), known_as: s?.known_as ?? null, count: mails.length, first: s?.latest ?? held?.received ?? null, mails, newest: s ? newestOf(s) : mails[0], items, letters: items.filter((i) => i.form === "feed") };
}

/** Accept, decline, trust or reopen a sender, as the engine does. `was` and `decision`: the answer that the person saw, and its number. */
export function answerSender(id: string, answer: string, was: string | null = null, decision: string | null = null): [number, GateAnswer | { error: string }] | undefined {
  const now = answerOf(id);
  if (now === undefined || !Object.hasOwn(ANSWERS, answer)) return undefined;
  const verb = answer as SenderVerb;
  const held = lookalike(id);
  // An accept of a sender that you trust changes nothing.
  const next = held && verb === "reopen" ? null : held && verb === "accept" && now === "trusted" ? now : ANSWERS[verb];
  if (was !== null && !(Object.values(ANSWERS) as string[]).includes(was)) return [400, { error: "`was` is not an answer to a sender" }];
  if (decision !== null && !/^\d{1,15}$/.test(decision)) return [400, { error: "`decision` is not a number" }];
  const changed = now !== next;
  if (changed && ((was !== null && now !== was) || (decision !== null && Number(decision) !== numberOf(id)))) return [409, { error: "This sender has another answer now. Look at it again." }];
  if (changed && verb === "trust" && !held) return [409, { error: "Iris does not hold this sender as a near copy now. Look at the mail again." }];
  if (changed && held && now === null && verb !== "trust") return [409, { error: "Iris marks this sender as hostile. Its mail stays in quarantine." }];
  if (changed && held && now === "trusted" && verb !== "reopen") return [409, { error: "This sender is not at the gate now. Look at the brief again." }];
  if (changed) {
    if (held) trust(id, verb === "trust");
    else state.set(id, next as "waiting" | "accepted" | "declined");
    later.end(id);
    const said = answers.get(id) ?? [];
    answers.set(id, said);
    const n = ++lastAnswer;
    const place = said.push({ verb, n });
    // The answer after this one: a reopen takes this one back.
    const then = () => said[place]?.verb;
    const { name, address } = senderRow(id);
    later.record(() => ({ kind: "sender", decision: verb, id, title: name ?? address, count: 1, until: null, undone: verb !== "reopen" && then() === "reopen", undo: verb !== "reopen" && !then() ? { path: `/api/senders/${id}/reopen?decision=${n}`, body: null } : null }));
  }
  return [200, { ...senderRow(id), changed }];
}

// "Handle this" (card R4-10): the mail that a start grants. Message m-55212 is not readable yet.
const START: Record<string, [string, boolean][]> = {
  "c-311": [["m-55210", true], ["m-55211", true], ["m-55212", false]],
  "v-88": [["m-55380", true], ["m-55390", true], ["m-55400", true]],
};
function startPreview(id: string) {
  const list = START[id];
  // The engine order: the thread, then the date.
  return list && { messages: list.map(([m, readable], i) => ({ ...(summaryOf(m) as Summary), received: at(15, 9 + 3 * i, 12), readable })) };
}
/** POST /api/jobs/<id>/answer, as the engine answers: the job with the answer, 400 for no text, 409 with no question (R5-05). */
export function answerJob(id: string, body: { answer?: unknown; question?: unknown; updated?: unknown }): [number, unknown] {
  const job = jobs[id];
  if (!job) return [404, { error: "not found" }];
  const said = body.answer;
  if (typeof said !== "string" || !said.trim()) return [400, { error: "the answer must have 1 to 10000 characters and no NUL character" }];
  if (typeof body.question !== "string" || typeof body.updated !== "string") return [400, { error: "the body needs question and updated" }];
  if (job.state !== "needs_you" || job.question !== body.question || job.updated !== body.updated) return [409, { error: "The job does not ask this question now." }];
  const asked = jobDetails[id]?.job.events ?? [];
  jobs[id] = { ...job, state: "working", question: undefined, updated: new Date().toISOString() };
  const events = [...asked, { at: jobs[id].updated, state: "working" as const, by: "person" as const, answer: said }];
  // The engine starts a new session with the answer.
  const session = { id: "se-4", agent: "claude-code", state: "starting" as const, end: null, exit: null, ended: null };
  jobDetails[id] = { job: { ...jobs[id], events }, changesets: jobDetails[id]?.changesets ?? [], threads: jobDetails[id]?.threads ?? {}, session };
  return [200, jobDetails[id]];
}
/** GET /api/jobs/<id>/scope/<thread>: the messages of a fixture thread, with one that the agent cannot read yet. */
function scopePreview(thread: string) {
  const ids = Object.values(START).flat().filter(([m]) => (summaryOf(m) as Summary).thread === thread);
  return ids.length ? { messages: ids.map(([m, readable], i) => ({ ...(summaryOf(m) as Summary), received: at(15, 9 + 3 * i, 12), readable })) } : undefined;
}
/** POST /api/jobs/<id>/edit, /scope and /scope/remove (decision D25), on the fixture jobs. */
export function jobPost(path: string, body: { goal?: string; due?: string | null; thread?: string; messages?: string[]; ref?: string }): [number, unknown] {
  const [, , id, verb, sub] = path.split("/");
  const d = jobDetails[id];
  if (!d) return [404, { error: "Not found." }];
  if (d.job.state === "done") return [409, { error: "the job is done" }];
  if (verb === "edit") {
    jobs[id] = { ...jobs[id], goal: body.goal ?? jobs[id].goal, due: body.due ?? undefined };
    d.job = { ...d.job, goal: jobs[id].goal, due: jobs[id].due };
    return [200, jobs[id]];
  }
  if (verb === "scope" && sub === "remove") d.scope = (d.scope ?? []).filter((r) => r.id !== body.ref);
  else if (verb === "scope" && body.thread) {
    const preview = scopePreview(body.thread);
    if (!preview) return [404, { error: "Not found." }];
    const subject = preview.messages[0].subject;
    d.scope = [...(d.scope ?? []).filter((r) => r.id !== body.thread), { id: body.thread, kind: "thread", label: subject, messages: preview.messages.filter((m) => m.readable).length }];
  } else return [404, { error: "Not found." }];
  return [200, d];
}
/** POST /api/jobs: the fixture job j-12 stands for the new job. */
export function startJob(): [number, unknown] {
  return [201, jobs["j-12"]];
}
/** The proposals that the person dismissed, with the number of each dismiss (its time in the engine). */
const dismissed: { n: number; proposal: NonNullable<Policy["proposals"]>[number]; back: boolean }[] = [];
/** POST /api/policy/grant, /api/policy/remove and /api/policy/mode on the fixture policy. */
export function policyPost(path: string, body: { job?: string; verbs?: string[]; id?: number; mode?: Mode; sha256?: string; seen?: string; decision?: number }): [number, unknown] {
  const { file } = policy;
  const suggested = policy.proposals?.find((p) => p.id === body.id);
  let saved: string | null = null;
  if (path === "/policy/grant" && body.job && body.verbs?.length) {
    const r = rule({ id: policy.next_id++, name: `In job ${body.job}, allow ${body.verbs.join(", ")} without review`, effect: "allow", verbs: body.verbs, when: { author: "agent" }, job: body.job, added: "2026-11-17", line: 70 });
    policy.rules = [...policy.rules, r];
  } else if (path === "/policy/remove" && body.id) {
    policy.rules = policy.rules.filter((r) => r.id !== body.id);
  } else if (path === "/policy/mode" && body.mode) {
    policy.mode = body.mode;
  } else if (path === "/policy/confirm") {
    if (file.state !== "changed" || file.sha256 !== body.sha256) return [409, { error: "The policy file changed." }];
    const after = new Map(file.changed.map((c) => [c.before.id, c.after]));
    policy.rules = [...policy.rules.filter((r) => !file.removed.some((x) => x.id === r.id)).map((r) => after.get(r.id) ?? r), ...file.added];
    [policy.mode, policy.sha256, policy.file] = [file.mode, file.sha256, { state: "same" }];
  } else if (path === "/policy/discard") {
    if (body.seen !== ("sha256" in file ? file.sha256 : file.state)) return [409, { error: "The policy file changed again. Look at the new change." }];
    if (file.state !== "missing") saved = "policy.toml.saved";
    policy.file = { state: "same" };
  } else if ((path === "/policy/accept" || path === "/policy/dismiss") && suggested) {
    policy.proposals = policy.proposals?.filter((p) => p !== suggested);
    const [id, title] = [`rp-${suggested.id}`, suggested.rule.name];
    later.end(id);
    if (path === "/policy/dismiss") {
      const no = { n: dismissed.length + 1, proposal: suggested, back: false };
      dismissed.push(no);
      later.record(() => (no.back ? null : { kind: "rule", decision: "dismiss", id, title, count: 1, until: null, undone: false, undo: { path: "/api/policy/reopen", body: { id: suggested.id, decision: no.n } } }));
      return [200, policy];
    }
    const made = { ...suggested.rule, id: policy.next_id++ };
    policy.rules = [...policy.rules, made];
    const there = () => policy.rules.some((r) => r.id === made.id);
    later.record(() => ({ kind: "rule", decision: "accept", id, title, rule: there() ? made.id : null, count: 1, until: null, undone: !there(), undo: there() && policy.file.state === "same" ? { path: "/api/policy/remove", body: { version: policy.version, id: made.id } } : null }));
  } else if (path === "/policy/reopen") {
    const no = dismissed.find((x) => x.proposal.id === body.id && x.n === body.decision && !x.back);
    if (!no) return [409, { error: "You decided about this rule again since then." }];
    no.back = true;
    policy.proposals = [...(policy.proposals ?? []), no.proposal];
    return [200, policy];
  } else return [404, { error: "Not found." }];
  policy.version = (policy.version ?? 0) + 1;
  return [200, path === "/policy/discard" ? { ...policy, saved } : policy];
}

/** The outbox of the fixture state: the holds run from the load of the dev server. */
const outboxStart = Date.now();
const outboxCancelled = new Set<string>();

const soon = (s: number) => new Date(outboxStart + s * 1000).toISOString();
function outboxAll(): Outbox["sends"] {
  return [
    { draft: "d-14", state: "held", approved: soon(-18), leaves: soon(42), flags: [], readable: true, to: ["dana@acme.example"], cc: [], subject: "Re: Signing on Friday" },
    { draft: "d-15", state: "held", approved: soon(-5), leaves: soon(55), flags: ["new_recipient", "money"], readable: true, to: ["dana@acme.example"], cc: ["legal@new.example"], subject: "Renewal: $48,000 for 12 months" },
    { draft: "d-16", state: "approved", approved: soon(0), leaves: soon(60), flags: ["attachment"], readable: true, to: ["priya@example.com"], cc: [], subject: "The quote" },
  ] as Outbox["sends"];
}

/** GET /api/outbox: sending is on, and three sends wait. A cancel removes a send. */
export function outbox(): Outbox {
  const sends = outboxAll().filter((x) => !outboxCancelled.has(x.draft));
  return { sending: { on: true, since: soon(-3600) }, count: sends.length, next: null, sends };
}

/** GET /api/outbox/ended: the mails that stopped, and the ones that left. */
const stoppedMails: EndedMail[] = [
  { draft: "d-12", at: soon(-9000), reason: "Gmail refused the mail. An address does not exist.", readable: true, to: ["lena@northwnd.example"], cc: [], bcc: [], subject: "Notes from Tuesday" },
  { draft: "d-9", at: soon(-172_800), reason: "Iris began to send it and got no answer.", left: "maybe", readable: true, to: ["sam@northwind.example"], cc: [], bcc: [], subject: "Room for the workshop" },
];
const sentMails: EndedMail[] = [
  { draft: "d-13", at: soon(-3600), readable: true, to: ["dana@northwind.example"], cc: ["priya@northwind.example"], bcc: [], subject: "Re: Contract for next year" },
  { draft: "d-11", at: soon(-90_000), readable: true, to: ["priya@northwind.example"], cc: [], bcc: [], subject: "The numbers for October" },
];
function outboxEnded(state: string): EndedPage {
  const cancelled = outboxAll().filter((x) => outboxCancelled.has(x.draft)).map((x) => ({ ...x, at: new Date().toISOString(), reason: "Cancelled in the outbox." }));
  const pressed = writes.flatMap((x, n) => {
    const draft = `d-${FIRST_WRITE + n}`;
    const send = writeState(`cs-${FIRST_WRITE + n}`)!;
    return send.state === state ? [{ ...x.mail, draft, at: new Date(x.at + 61_000).toISOString(), readable: true, ...(send.state === "stopped" && { reason: send.reason }) }] : [];
  });
  return { mails: state === "stopped" ? [...pressed, ...cancelled, ...stoppedMails].filter((x) => !draftsAway.has(x.draft)) : [...pressed, ...sentMails], next: null };
}

/** The drafts that the person deleted, with the changeset of each delete. */
const draftsAway = new Map<string, string>();
/** The draft of each delete. The first one is the changeset cs-800. */
const deletes: string[] = [];
/** GET /api/drafts/{d-N}: the text of a mail of the outbox. It can change after a cancel. The first one is a reply. */
function draftOf(id: string): DraftContent | undefined {
  const draft = draftWords(id);
  return draft && draftsAway.has(id) ? { ...draft, change: null, trashed: true } : draft;
}
function draftWords(id: string): DraftContent | undefined {
  const write = writes[Number(id.slice(2)) - FIRST_WRITE];
  if (write) {
    const { account = "a-1", thread = null, to = [], cc = [], bcc = [], subject = "", body = "", attachments = [] } = write.mail;
    return { draft: id, account, thread, to, cc, bcc, subject, body, attachments, change: write.stopped ? "update" : null, send: writeState(id.replace("d-", "cs-")), version: "1" };
  }
  const past = [...stoppedMails, ...sentMails].find((x) => x.draft === id);
  if (past) {
    const change = past.reason && !past.left ? ("update" as const) : null;
    const send: WriteState = past.reason ? { state: "stopped", reason: past.reason, draft: id, change, ...(past.left && { left: past.left }) } : { state: "sent", draft: id };
    return { draft: id, account: "a-1", thread: null, to: past.to ?? [], cc: past.cc ?? [], bcc: [], subject: past.subject ?? "", body: "Hi,\n\nhere it is.\n\nThanks", attachments: [], change, send, version: "1" };
  }
  const mail = outboxAll().find((x) => x.draft === id);
  const send: WriteState = outboxCancelled.has(id)
    ? { state: "stopped", reason: "Cancelled in the outbox.", draft: id, change: "update" }
    : Date.parse(mail?.leaves ?? "") < Date.now() ? { state: "sent", draft: id } : { state: "waiting", draft: id, sending: true, leaves_at: mail?.leaves ?? null };
  return mail && {
    draft: id, account: "a-1", thread: id === "d-14" ? "t-8841" : null, to: mail.to ?? [], cc: mail.cc ?? [], bcc: [], subject: mail.subject ?? "",
    body: "Hi,\n\nthe quote is in the file. It is good until December 1.\n\nThanks", attachments: [], change: outboxCancelled.has(id) ? "update" : null, send, version: "1",
  };
}

/** POST /api/drafts/<d-N>/delete and /restore, as the API answers. */
export function draftPost(path: string, body: { version?: string; changeset?: string }): [number, unknown] | undefined {
  const [, draft, verb] = path.match(/^\/drafts\/(d-\d+)\/(delete|restore)$/) ?? [];
  if (!draft) return undefined;
  const now = draftWords(draft);
  const away = draftsAway.get(draft);
  if (!now || (verb === "restore" && !deletes.some((d, n) => d === draft && body.changeset === `cs-${800 + n}`))) return [404, { error: "Not found." }];
  if (verb === "restore") {
    // An old Undo never touches a newer delete.
    if (away && away !== body.changeset) return [409, { error: "You deleted this draft again after that. This does not bring it back." }];
    draftsAway.delete(draft);
    return [200, { draft, changeset: body.changeset, back: !away }];
  }
  if (!away && body.version !== now.version) return [409, { error: "This draft changed in another place. Look at it, then send again.", stale: true }];
  else if (!away && !now.change) return [409, { error: "This draft waits to send." }];
  else if (!away) draftsAway.set(draft, `cs-${799 + deletes.push(draft)}`);
  return [200, { draft, changeset: draftsAway.get(draft) }];
}

/** POST /api/outbox/<d-N>/cancel, as the API answers: 200, or 404 for a draft with no send that waits. */
export function outboxPost(path: string): [number, unknown] | undefined {
  const cancel = path.match(/^\/outbox\/([^/?]+)\/cancel$/);
  if (!cancel) return undefined;
  const draft = decodeURIComponent(cancel[1]);
  if (!outbox().sends.some((x) => x.draft === draft)) return [404, { error: "Not found." }];
  outboxCancelled.add(draft);
  return [200, { cancelled: draft }];
}

/** The mails that the write view sent (POST /api/write). Each one is saved after 1 second and leaves after 60. */
type Written = { account?: string; thread?: string; to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; body?: string; attachments?: DraftContent["attachments"]; flags?: string[] };
const writes: { at: number; stopped: boolean; mail: Written }[] = [];
const FIRST_WRITE = 90;

/** GET /api/write/{cs-N}: the way of a mail after Send. */
function writeState(id: string): WriteState | undefined {
  const n = Number(id.replace("cs-", "")) - FIRST_WRITE;
  const write = writes[n];
  if (!write) return undefined;
  const [draft, past] = [`d-${FIRST_WRITE + n}`, Date.now() - write.at];
  if (write.stopped) return { state: "stopped", reason: "Cancelled in the outbox.", draft, change: "update" };
  if (past < 1000) return { state: "saving" };
  return past < 61_000 ? { state: "waiting", draft, sending: true, leaves_at: new Date(write.at + 61_000).toISOString() } : { state: "sent", draft };
}

/** GET /api/people. */
const KNOWN = [
  { name: "Dana Whitfield", address: "dana@northwind.example" },
  { name: "Daniel Acheampong-Worthington", address: "daniel.acheampong-worthington@harbor-property-group.example" },
  { name: "Sam Ortiz", address: "sam@northwind.example" },
  { name: "Priya Raman", address: "priya@northwind.example" },
  { name: "Lena Fischer", address: "lena@northwind.example" },
];

/** POST /api/write. An address that no fixture names gives a warning first. */
export function writePost(body: Written): [number, unknown] {
  const all = [...(body.to ?? []), ...(body.cc ?? []), ...(body.bcc ?? [])];
  const fresh = all.filter((a) => !a.endsWith("@northwind.example") && a !== "alex@example.com");
  const flags = fresh.length ? ["new_recipient"] : [];
  // The same name at another domain.
  const alike = fresh.flatMap((address) => KNOWN.filter((k) => k.address.split("@")[0] === address.split("@")[0].toLowerCase()).map((k) => ({ address, like: k.address })));
  if (flags.length && !body.flags?.length) return [409, { error: "Look at the warnings, then send again.", flags, new_recipients: fresh, alike }];
  writes.push({ at: Date.now(), stopped: false, mail: body });
  return [201, { write: `cs-${FIRST_WRITE + writes.length - 1}` }];
}

/** The two ways to stop a mail of `writePost`. */
export function writeStop(path: string): [number, unknown] | undefined {
  const [, n] = path.match(/^\/(?:outbox\/d-(\d+)\/cancel|changesets\/cs-(\d+)\/withdraw)$/)?.filter((x) => x !== undefined) ?? [];
  const write = writes[Number(n) - FIRST_WRITE];
  if (!write) return undefined;
  if (Date.now() - write.at > 61_000) return [409, { error: "The send started. It cannot be cancelled." }];
  write.stopped = true;
  return [200, {}];
}

/** GET /api/model: what reads the mail. No answer holds a key. */
export const model: ModelSetting = {
  model: { provider: "anthropic", base_url: null, model: "claude-haiku-4-5", version: 2, has_key: true, price_in: "1", price_out: "5", budget_left: "2.864512", retry_at: null },
  jobs: { model: "claude-sonnet-5-6", limit_usd: "1" },
};

/** The models of POST /api/model/list. The last one has no price that Iris knows. */
export const models = [
  { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", price_in: "2", price_out: "10" },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", price_in: "0.1", price_out: "0.5" },
  { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", price_in: "1", price_out: "5" },
  { id: "claude-next", name: "Claude Next", price_in: null, price_out: null },
];

/** POST /api/model and the paths below it. It checks no key: each key is good here. */
export function modelPost(path: string, body: { provider?: "anthropic" | "local"; model?: string; base_url?: string; price_in?: string; price_out?: string; limit_usd?: string; budget?: string }): [number, unknown] | undefined {
  const now = model.model;
  if (path === "/model/list") return [200, { models: body.provider === "local" ? [{ id: "llama-local", name: "llama-local", price_in: null, price_out: null }] : models, prices_from: "2026-12-22" }];
  if (path === "/model/estimate") return [200, { messages: 412, recent: 120, input_tokens: 900000, output_tokens: 180000, cost: now?.price_in ? "1.8" : null, code: now?.price_in ? "code-1" : null }];
  if (path === "/model" && body.provider && body.model) {
    const listed = models.find((m) => m.id === body.model);
    const local = body.provider === "local";
    const prices = local ? { price_in: null, price_out: null } : { price_in: body.price_in ?? listed?.price_in ?? null, price_out: body.price_out ?? listed?.price_out ?? null };
    model.model = { provider: body.provider, base_url: body.base_url ?? null, model: body.model, version: (now?.version ?? 0) + 1, has_key: !local, ...prices, budget_left: null, retry_at: null };
  } else if (path === "/model/budget" && now) now.budget_left = body.budget ?? null;
  else if (path === "/model/jobs") model.jobs = { model: body.model ?? model.jobs.model, limit_usd: body.limit_usd ?? model.jobs.limit_usd };
  else if (path === "/model/try" && now) now.retry_at = null;
  else if (path !== "/model/key") return undefined;
  return [200, path === "/model/budget" ? model : { ...model, unchecked: null }];
}

/** GET /api/measures in the fixture state: two weeks of use, with two days off. */
export const measures: Measures = {
  today: "2026-11-16",
  days: [
    ["2026-11-16", 2], ["2026-11-15", 0], ["2026-11-14", 1], ["2026-11-13", 2], ["2026-11-11", 1], ["2026-11-10", 3],
    ["2026-11-09", 0], ["2026-11-08", 2], ["2026-11-07", 1], ["2026-11-05", 3], ["2026-11-04", 2], ["2026-11-03", 4],
  ].map(([day, opens]) => ({ day: day as string, opens: opens as number })),
  first_brief: { connect: "2026-11-03T08:00:00Z", brief: "2026-11-03T08:05:40Z", seconds: 340 },
  mirror: [{ account: "owner@example.com", checked: "2026-11-16T07:12:00Z", differences: 0, complete: true, skipped: 0, stopped: false }],
  memory: { rss_kib: 31_744, messages: 18_402 },
  approvals: { decided: 50, approved: 47 },
  undo: { applied: 48, undone: 1 },
  sends: { sent: 0, unreviewed_after_hostile: 0 },
};

/** GET /api/threads/t-8700/draft: the nudge to Alex, who is late with the SDK examples (R3-07). */
export const nudgeDraft = {
  thread: "t-8700",
  based_on: "m-54001",
  nudge: true,
  to: "alex@example.com",
  items: ["c-207", "c-208"],
  body: "Hi Alex,\n\nA quick check on the SDK examples. When can you send them?\n\nThanks",
};

/** POST /api/threads/t-8841/draft: a draft of the reply in your voice (R3-04 intent path). */
export const replyDraft = {
  body: "Hi Priya,\n\nYes, I will add the Q3 numbers next to Q4, so the board sees the trend. You get the deck on Monday morning.\n\nThanks",
  based_on: "m-55212",
  samples: 6,
  unknown_cost: false,
  overrun: false,
};
