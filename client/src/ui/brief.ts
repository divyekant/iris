// What stands in the brief, and in which group (docs/specs/2026-12-25-new-look.md, "The groups of the
// brief"). Pure functions: from the answers of the engine to the rows of the list. A thing is in one
// group only. A source that has more things than it gave says how many.
import type { Action, Brief, Bundle, Changeset, DraftView, GatePage, Item, Job, LaterThing, MatterList, Party, Policy, Section, Status, Summary } from "../api";
import { capital, daysFrom, due, liveCode, money, other, party, PROVIDER, unexpired } from "../format";
import type { Aside, Idle } from "../jobs";
import type { NoticePage } from "../notices";
import { mail, verb, waits } from "../review";
import { list } from "../rules";
import type { Watch } from "../watches";
import { agentName, ago, clockTime, dueChip, number, suggests } from "./say";
import type { IconName } from "./icons";
import { face, firm, sender } from "./mail";
import type { ChipLook, FaceLook } from "./parts/types";
import type { Suspects } from "./suspect.svelte.ts";

/** The answers of the engine (read.ts). A source that did not answer yet, or that failed, is not there. */
export type Sources = {
  /** With all its alerts, and with each commitment that is late or due soon. */
  brief: Brief;
  status?: Status;
  policy?: Policy;
  /** Only while there is no brief. The brief has the new senders itself, in one answer with their count and with what is away. */
  gate?: GatePage;
  watches?: Watch[];
  notices?: Pick<NoticePage, "count" | "notices">;
  questions?: (Job & Aside)[];
  idle?: Idle[];
  changes?: Change[];
  matters?: MatterList;
  /** The mails that an open page found dangerous since the watches and the notices came (suspect.svelte.ts). */
  suspects?: { watches: Suspects; notices: Suspects };
};
/** A request to change the mailbox, with the drafts of its mails. */
export type Change = Changeset & Aside & { drafts?: DraftView[] };

/** One row of the brief. */
export type Thing = {
  /** The page that it opens. */
  id: string;
  title: string;
  sub: string;
  /** Who must do it, or waits for it: the full name. No code cuts a name out of `sub`. */
  who?: string;
  /** The second line is a sentence of a mail. */
  said?: boolean;
  /** What Iris says about the row itself, on a line of its own. In a search: the sentence of the mail, in quotes. */
  note?: string;
  face: FaceLook;
  chip?: ChipLook;
  /** A login code, to copy from the row. */
  code?: string;
  /** The notices (`n-3`) and the watches (`w-2`) that brought it. They end with the answer to the thing. */
  told?: string[];
  /** The question or the request that it is about. Another one under the same page needs a new answer. */
  version?: string;
  /** The person answered it, and its page is still open. */
  calm?: boolean;
  /** Its source, if that source can have more than it gave. */
  of?: Rest["of"];
  /**
   * What this row stands for, and Done ends no more than this. A thing to do: its mails, and those of each conversation in
   * the same row. A conversation: its mails. A new sender: the mail that came last. Each row: its notices and watches
   * (`told`).
   */
  holds?: string[];
  /** A bundle: what Done takes of it, as the engine gave it then. Empty: nothing. */
  takes?: string;
};
const NAMES = ["Iris needs you", "Now", "Just in", "Can wait", "You wait for", "Iris suggests", "To read", "Later"] as const;
export type GroupName = (typeof NAMES)[number];
/** What a source has more than it gave. */
export type Rest = { name: GroupName; of: "todo" | "conversations" | "senders" | "notices" | "promised" | "reading" | "later"; n: number };
export type Group = { name: GroupName; things: Thing[]; count: number; rest: Rest[] };

/** The groups that need the person. The number at the top counts them. */
export const NEED: readonly GroupName[] = ["Iris needs you", "Now", "Just in", "Can wait"];
export const needs = (group: Pick<Group, "name">): boolean => NEED.includes(group.name);

const count = (rows: Thing[], rest: Rest[]) => rows.filter((t) => !t.calm).length + rest.reduce((all, r) => all + r.n, 0);
/** The groups in their order. An empty group is not there. */
const grouped = (rows: (name: GroupName) => Thing[], rest: Rest[]): Group[] =>
  NAMES.map((name): Group => {
    const [mine, more] = [rows(name), rest.filter((r) => r.name === name)];
    return { name, things: mine, count: count(mine, more), rest: more };
  }).filter((g) => g.things.length || g.rest.length);

const things = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** A sender that is a thing and not a person: a shop, a bank, a letter. */
export const shop = (p: Party | undefined): FaceLook => face(p, true);
/** The face of the thing `item`. A letter, an alert and a receipt come from a thing. For a thing to do and for a conversation, the engine knows who the other side is. */
export const faceOf = (item: Item, who = other(item)): FaceLook => face(who, item.service || !["commitment", "conversation"].includes(item.form));
const trouble: FaceLook = { text: "!", square: true, tone: "fix" };
export const from = (address: { name?: string | null; address?: string | null }): Party => ({ kind: "sender", name: address.name ?? undefined, address: address.address ?? undefined });
const parts = (...words: (string | undefined | false)[]) => words.filter(Boolean).join(", ");
const time = (value: string | undefined | null) => (value ? Date.parse(value) || 0 : 0);
export const dueTime = (item: Item | Job) => {
  const value = typeof item.due === "string" ? item.due : (item.due?.date ?? item.due?.at);
  return value ? Date.parse(value) || Infinity : Infinity;
};
/** A date that is over is not yellow here: the person did nothing wrong. */
const calm = (chip: ChipLook | undefined): ChipLook | undefined => chip && { text: chip.text };

/** The last call of the model failed. Iris waits and tries again. A call that works, a new key or a new AI ends both. */
export const silent = (status: Status): boolean => !!status.model_retry_at || !!status.model_fails;

/**
 * "3 new mails wait for your answer", or "". With a model, this mail waits for the money that the person approves, also
 * while the model does not answer: the engine does not count a mail here that waits only for the next try.
 */
export const unpaid = (status: Status | undefined): string =>
  status?.waits_model && status.model !== false ? `${things(status.waits_model, "new mail waits", "new mails wait")} for your answer` : "";

// Trouble that stops a part of Iris.
function troubles({ brief, status, policy }: Sources): Thing[] {
  const out: Thing[] = [];
  for (const a of status?.accounts ?? []) {
    if (a.state !== "needs_sign_in") continue;
    out.push({ id: `account/${a.id}`, title: `Sign in to ${PROVIDER[a.provider] ?? "your mail server"} again`, sub: `${a.address} gets no new mail`, face: trouble });
  }
  const waiting = status?.waits_model ?? 0;
  if (waiting && status?.model === false) out.push({ id: "model", title: "Choose what reads your mail", sub: `Without it, Iris cannot read ${things(waiting, "mail")}`, face: trouble });
  else if (waiting) out.push({ id: "model", title: "Say how much Iris may spend", sub: unpaid(status), face: trouble });
  const file = policy?.file;
  const old = "Iris uses the old rules";
  const wrong = policy?.error ?? (file?.state === "invalid" ? file.error : null);
  if (wrong) out.push({ id: "rules", title: "The file with your rules has a mistake", sub: wrong.line ? `Line ${wrong.line}. ${old}` : old, face: trouble });
  else if (file?.state === "changed") out.push({ id: "rules", title: "Your rules changed outside Iris", sub: "Say yes or no to the change", face: trouble });
  else if (file?.state === "missing" && policy?.version !== null) out.push({ id: "rules", title: "The file with your rules is missing", sub: old, face: trouble });
  const { messages = 0, waiting: checks = 0, older = 0 } = brief.unconfirmed ?? {};
  const unsure = messages + checks + older;
  if (unsure) out.push({ id: "check", title: `Check ${things(unsure, "mail")} in your mailbox`, sub: "Iris could not confirm a change", face: trouble });
  return out;
}

const ready = (item: Item) => item.ready?.includes("draft");

function commitment(item: Item, now: Date): Thing {
  const who = party(other(item));
  // The amount and its currency stay on one line.
  const sub = parts(who, money(item.amount).replace(" ", "\u00a0"));
  const chip = dueChip(item.due, now);
  const mine = item.direction === "you_owe";
  return { id: item.id, title: item.title, who, sub: ready(item) ? [sub, mine ? "Draft ready" : "Reminder ready"].filter(Boolean).join(". ") : sub, face: faceOf(item), chip: mine ? chip : calm(chip), of: mine ? "todo" : "promised" };
}

/**
 * The conversation of a task: the thread of the mail that made it. A task can have a mail of another thread too. The page of
 * the task does not show that one, so it has a row of its own, and an answer to the task never ends it.
 */
export const root = (item: Item): string | undefined => item.sources.find((x) => x.role === "origin")?.thread;
const mailsOf = (...items: Item[]) => [...new Set(items.flatMap((i) => i.sources.map((x) => x.message)))];
function conversation(item: Item): Thing {
  const { latest } = item;
  return { id: item.id, title: item.title, holds: mailsOf(item), sub: latest ? `${party(latest.from)}: ${latest.snippet}` : party(other(item)), said: !!latest, face: faceOf(item), of: "conversations" };
}

/** If a letter of the row is still in the bundle. The engine knows which ones: `takes` of now can leave out an older one. */
const some = (takes: string, now: string): boolean => {
  const left = new Set(now && now.split(","));
  return takes.split(",").some((row) => left.has(row));
};
const signal = (item: Item): Thing => ({ id: item.id, title: item.title, sub: party(item.issuer), face: shop(item.issuer) });
const code = (item: Item): Thing => ({
  ...signal(item),
  title: item.issuer?.name ? `${item.issuer.name} code` : item.title,
  sub: item.expires ? `Ends at ${clockTime(item.expires)}` : "",
  code: item.code,
});

const letter = (item: Item, now: Date): Thing => ({ id: item.id, title: item.title, sub: parts(party(item.publisher), ago(item.published, now)), face: shop(item.publisher), of: "reading" });

const PICTURES: Record<string, IconName> = { receipt: "receipt", booking: "booking", statement: "invoice", ticket: "ticket", event: "booking" };
/** The row of one thing, the same in each list that shows it. */
export function row(item: Item, now = new Date()): Thing {
  if (item.form === "commitment") return commitment(item, now);
  if (item.form === "conversation") return conversation(item);
  if (item.form === "feed") return letter(item, now);
  if (item.form === "record") return { ...signal(item), face: { icon: PICTURES[item.type ?? ""] ?? "doc", square: true } };
  return liveCode(item, now) ? code(item) : signal(item);
}

/** What a job wants from the person now. `session`: the last one, when nobody works on it. */
export const jobVersion = (job: Pick<Job, "updated" | "state">, session?: string): string => (job.state === "working" ? `${job.updated} ${session ?? ""}` : job.updated);

/** The mails that a rule of the person puts together. */
export function bundle(b: Bundle): Thing {
  const names = [...new Set(b.items.map((i) => party(i.publisher ?? i.issuer ?? other(i))).filter(Boolean))];
  return { id: `bundle/${b.rule}`, title: b.name, takes: b.takes, sub: names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : list(names), face: { icon: "mail", square: true }, chip: { text: b.count.toLocaleString("en-US"), tone: "plain" } };
}

/** The day that brings back a thing that the person set aside. The engine opens it a moment after this day starts, so the day can be over here. */
export const back = (until: string, now: Date): ChipLook | undefined => (daysFrom(until, now) > 0 ? dueChip({ date: until }, now) : { text: "Today" });

/** The words that ask. An agent tells the story first, and the page has all of it. */
export const asks = (question: string) => question.trim().split(/(?<=[.?!])\s+/).filter((part) => part.endsWith("?")).at(-1) ?? question;
/** Iris asks this at the due date of each job (`DUE_QUESTION` of iris-job), so the row says which job it is. */
const DUE = "The due date passed. Answer to go on, or end the job.";
export const question = (job: Job, now: Date): Thing => ({ id: job.id, title: job.question && job.question !== DUE ? asks(job.question) : job.goal, sub: job.question === DUE ? "The due date passed" : job.goal, face: { icon: "agent", square: true }, chip: dueChip({ at: job.due }, now), version: jobVersion(job) });
export const stalled = ({ job, session }: Idle, now: Date): Thing => ({ id: job.id, title: job.goal, sub: "No agent works on it", face: { icon: "agent", square: true }, chip: dueChip({ at: job.due }, now), version: jobVersion(job, session) });

const DOES: Record<string, string> = {
  archive: "archive", inbox: "bring back", label: "label", unlabel: "remove a label from", read: "mark as read", unread: "mark as unread", trash: "trash", untrash: "bring back",
};
/** A request to change the mailbox: what it does, and who asks. */
export function change(c: Change): Thing | null {
  const open = c.actions.filter(waits);
  if (!open.length) return null;
  const iris = c.author.kind === "triage" || c.author.kind === "local" || c.author.name === "iris";
  const who = iris ? "Iris" : agentName(c.author.name);
  const version = `${c.revision}`;
  const look: FaceLook = { icon: iris ? "iris" : "agent", square: true };
  const sends = open.filter(mail);
  if (sends.length) {
    const drafts = (c.drafts ?? []).filter((d) => d.readable && sends.some((a) => a.n === d.n && a.revision === d.revision));
    const draft = drafts[0]?.readable ? drafts[0] : undefined;
    const to = draft?.to.map((t) => t.address) ?? [];
    const title = sends.length > 1 ? `Send ${things(sends.length, "mail")}` : `${sends[0].verb === "send" ? "Send" : "Save"} a mail${to.length ? ` to ${to[0]}${to.length > 1 ? ` and ${to.length - 1} more` : ""}` : ""}`;
    const subject = draft?.subject.map((p) => p.text).join("");
    return { id: c.id, title, sub: subject ? `${who} wrote “${subject}”` : `${who} asks to send it`, face: look, version };
  }
  const mails = new Set(open.flatMap((a) => a.resolved.messages)).size;
  const items = new Set(open.flatMap((a) => a.targets.items ?? [])).size;
  const what = mails ? things(mails, "mail") : things(items || open.length, "thing");
  const verbs = [...new Set(open.map((a) => a.verb))];
  const only: Action | false = verbs.length === 1 && new Set(open.map(verb)).size === 1 && open[0];
  if (c.author.kind === "triage" && !only) return { id: c.id, title: `Tidy ${what} in your inbox`, sub: `Iris asks to ${list(verbs.map((v) => DOES[v] ?? v))} them`, face: look, version };
  const title = only ? `${verb(only)} ${only.verb === "restore" ? things(only.targets.ledger?.length ?? 0, "earlier change") : what}` : `Change ${what}`;
  const short = !only && verbs.every((v) => DOES[v]) ? ` to ${list(verbs.map((v) => DOES[v]))} them` : "";
  return { id: c.id, title, sub: `${who} asks${short}`, face: look, version };
}

const DAY = 86_400_000;

/** What a thing in Later is, by its ID. The engine gives only its title and its day, and who owes a commitment. */
const ASIDE: Record<string, [sub: string, icon: IconName]> = {
  c: ["To do", "tick"], v: ["Conversation", "talk"], p: ["New sender", "mail"], cs: ["A change to approve", "iris"], j: ["Job", "agent"], g: ["Topic", "topic"], rp: ["Rule", "rules"], w: ["The mail that you waited for", "bell"],
};
function aside({ id, title, until, direction }: LaterThing, now: Date): Thing {
  const [kind, n] = id.split("-");
  const [sub, icon] = (direction === "owed_to_you" ? ["You wait for this", "clock"] as const : ASIDE[kind]) ?? ["", "clock"];
  return { id: kind === "rp" ? `suggested/${n}` : id, title: title || sub, sub: title ? sub : "", face: { icon, square: true }, chip: back(until, now), of: "later" };
}

/**
 * The sources without what the person set aside. The engine leaves it out of the brief, and the other lists still give it.
 * The brief says what is away, so a thing is in Later or in its group and never in both. Before the first brief, each
 * list says it itself.
 */
function without(s: Sources): Sources {
  const away = s.brief.later?.away;
  const here = (id: string, day?: string | null) => (away ? !Object.hasOwn(away, id) : !day);
  const notices = s.notices?.notices.filter((n) => !n.job || here(n.job, n.away)) ?? [];
  return {
    ...s,
    changes: s.changes?.filter((c) => here(c.id, c.away)),
    questions: s.questions?.filter((j) => here(j.id, j.away)),
    idle: s.idle?.filter((i) => here(i.job.id, i.job.away)),
    watches: s.watches?.filter((w) => here(w.id, w.away)),
    notices: s.notices && { notices, count: s.notices.count - (s.notices.notices.length - notices.length) },
    matters: s.matters && { ...s.matters, proposed: s.matters.proposed.filter((m) => here(m.id, s.matters?.away?.[m.id])) },
    policy: s.policy && { ...s.policy, proposals: s.policy.proposals?.filter((p) => here(`rp-${p.id}`, p.away)) },
  };
}

/** The row of each job that waits for the person. */
function jobRows(s: Sources, now: Date): { jobs: { thing: Thing; at: number }[]; idle: { thing: Thing; at: number; soon: boolean }[] } {
  // The engine answers for the questions, the notices and the jobs with no agent at different moments. So one job can be in
  // each of them, with another state. The newest state is the row, and with the same age, the question is.
  const newest = new Map<string, { job: Job; idle?: Idle; of?: Rest["of"] }>();
  const take = (job: Job, more: { idle?: Idle; of?: Rest["of"] } = {}) => {
    const old = newest.get(job.id);
    if (!old || time(job.updated) > time(old.job.updated)) newest.set(job.id, { job, ...more });
  };
  s.questions?.forEach((job) => take(job));
  s.notices?.notices.forEach((n) => n.asks && take(n.asks, { of: "notices" }));
  s.idle?.forEach((idle) => take(idle.job, { idle }));
  const jobs: { thing: Thing; at: number }[] = [];
  const stand: { thing: Thing; at: number; soon: boolean }[] = [];
  for (const { job, idle, of } of newest.values()) {
    if (idle) stand.push({ thing: stalled(idle, now), at: dueTime(job), soon: !!job.due && daysFrom(job.due, now) <= 2 });
    else jobs.push({ thing: { ...question(job, now), ...(of && !s.questions?.some((q) => q.id === job.id) && { of }) }, at: dueTime(job) });
  }
  // The notice of an older engine has no question.
  for (const n of s.notices?.notices ?? []) {
    if (!n.job || newest.has(n.job)) continue;
    jobs.push({ thing: { id: n.job, title: n.text, sub: "This job needs your answer", face: { icon: "agent", square: true }, of: "notices" }, at: Infinity });
  }
  return { jobs, idle: stand };
}

/** The line, the face and the chip of the row of a mail. The name in a dangerous mail proves nothing, so there it is only the address, as on its page. */
export function came(m: Summary, now: Date, suspects?: Suspects): Pick<Thing, "sub" | "face" | "chip"> {
  const bad = !!suspects?.has(m.id);
  const who = bad ? sender(m.from, false, true, firm(m)) : { name: party(from(m.from)), face: face(from(m.from), firm(m)) };
  // The day of the mail. The day when Iris made the row can be a later one, so with no day from the provider there is none.
  return { sub: parts(who.name, ago(m.received, now)), face: who.face, ...(suspects?.get(m.id) && { chip: { text: "Dangerous", tone: "bad" as const } }) };
}

/** Everything of the brief, group by group. An empty group is not there. */
export function groups(sources: Sources, now = new Date()): Group[] {
  const s = without(sources);
  const { brief } = s;
  const all = Object.fromEntries(NAMES.map((name) => [name, []])) as unknown as Record<GroupName, Thing[]>;
  all["Iris needs you"] = troubles(s);
  const rest: Rest[] = [];
  const over = (count: number, given: unknown[]) => Math.max(0, count - given.length);
  const more = (name: GroupName, of: Rest["of"], n: number) => void (n && rest.push({ name, of, n }));

  // What is due, and what the person or an agent waits for. `at` sorts a group: the first date comes first.
  const owed = brief.you_owe.items.map((item) => ({ item, thing: commitment(item, now), at: dueTime(item), soon: !!due(item, now)?.tone }));
  const { jobs, idle } = jobRows(s, now);

  // One conversation can bring a task, a new sender, a notice and a watched mail. They are one row: `byThread` finds it.
  // What others owe the person is not in it: that group is quiet, and a new mail must not go in there.
  const byThread = new Map<string, { thing: Thing; at: number }>();
  const own = (threads: (string | undefined)[], row: { thing: Thing; at: number }) => threads.forEach((t) => t && !byThread.has(t) && byThread.set(t, row));
  for (const row of owed) own([root(row.item)], row);
  const gate = brief.gate ?? s.gate;
  const people = (gate?.senders ?? []).map((g) => {
    const p = from(g);
    const first = g.items[0];
    const at = Math.min(Infinity, ...g.items.map(dueTime));
    // Null: no mail of this sender has a date. Only an older engine does not say it, and then the items do.
    const last = g.latest !== undefined ? g.latest : g.items.reduce<string | undefined>((a, i) => (time(i.latest?.at) > time(a) ? i.latest?.at : a), undefined);
    const asksFor = first ? `New sender. ${first.title}` : "New sender";
    const soonest = g.items.reduce((a, i) => (dueTime(i) < dueTime(a) ? i : a), first);
    const row = { thing: { id: g.id, title: party(p), holds: g.newest ? [g.newest] : [], sub: g.known_as ? parts("A new address", ago(last, now)) : asksFor, face: { ...face(p), tone: "new" as const }, chip: calm(dueChip(soonest?.due, now)), of: "senders" as const }, at, last: time(last) };
    own(g.items.map(root), row);
    return row;
  });
  const talks: { thing: Thing; at: number }[] = [];
  for (const { item, thing } of owed) thing.holds = mailsOf({ ...item, sources: item.sources.filter((x) => x.thread === root(item)) }, ...brief.conversations.items.filter((v) => v.thread && v.thread === root(item)));
  for (const item of brief.conversations.items) {
    if (item.thread && byThread.has(item.thread)) continue;
    const row = { thing: conversation(item), at: Infinity };
    talks.push(row);
    own([item.thread], row);
  }

  // What came by itself. A thing that is in the brief already goes up to "Just in", and is not a second row.
  // Without such a thing, each mail has its own row: two mails of one conversation can say different things.
  const fresh = new Map<Thing, number>();
  const byMail = new Map<string, Thing>();
  let alone = 0;
  const arrive = (told: string, message: Summary | null, at: string | null, bad: Suspects | undefined, make: () => Thing) => {
    const had = message && (byThread.get(message.thread)?.thing ?? byMail.get(message.id));
    const thing = had || (alone++, make());
    // A row that was there before says it too: the name in it can be the false one of this mail. The name of a new sender is its title.
    if (had && bad?.has(message.id)) {
      const { sub, ...look } = came(message, now, bad);
      Object.assign(thing, look, thing.of === "senders" ? { title: message.from.address } : { sub });
    }
    thing.told = [...(thing.told ?? []), told];
    thing.holds = [...(thing.holds ?? []), told];
    fresh.set(thing, Math.max(fresh.get(thing) ?? 0, time(message?.received ?? at)));
    if (message) byMail.set(message.id, thing);
  };
  for (const w of s.watches ?? []) {
    if (w.state !== "arrived") continue;
    const m = w.message;
    arrive(w.id, m, w.arrived, s.suspects?.watches, () => (m ? { id: w.id, title: m.subject || "(no subject)", ...came(m, now, s.suspects?.watches) } : { id: w.id, title: `A mail with “${w.text}” came`, sub: "It is not in your mailbox any more", face: { icon: "bell", square: true } }));
  }
  for (const n of s.notices?.notices ?? []) {
    if (n.job) continue; // `jobRows` has it.
    const m = n.message;
    // A mail that is gone does not say who sent it.
    const gone = from({ name: n.title });
    arrive(n.id, m, n.created, s.suspects?.notices, () => ({ id: n.id, title: (n.checked === false ? n.title : n.text) || "(no subject)", ...(m ? came(m, now, s.suspects?.notices) : { sub: parts(party(gone), ago(n.created, now)), face: face(gone, true) }), of: "notices" }));
  }

  // A code or an alert that is over is not there, also when the engine did not say it yet.
  const alerts = unexpired(brief.signals.items, now);
  // The date of the mail. The time when Iris made the alert gives another order: after a pause, Iris reads the newest thread first.
  // The time when an alert is over does too: a mail can say its own time.
  const mailed = (item: Item) => time(brief.signals.mailed?.[item.id] ?? item.created);
  const newest = (a: Item, b: Item) => mailed(b) - mailed(a);
  // The newest code comes first: the person asked for it a moment ago, and the older ones do not work any more.
  const codes = alerts.filter((i) => liveCode(i, now)).sort(newest);
  const other2 = alerts.filter((i) => !codes.includes(i));
  for (const item of other2) {
    // It stays "just in" until its time is over.
    if (item.kind === "security") fresh.set(signal(item), mailed(item));
  }

  const byDate = <T extends { at: number }>(rows: T[]) => rows.sort((a, b) => (a.at === b.at ? 0 : a.at - b.at));
  const isSoon = (r: { soon: boolean }) => r.soon;
  // A question with no date comes first: a job stands still until the answer.
  const today = byDate([...jobs.map((a) => ({ ...a, at: a.at === Infinity ? 0 : a.at })), ...owed.filter(isSoon), ...idle.filter(isSoon)]);
  all.Now = [...codes.map(code), ...today.map((r) => r.thing)];
  const urgent = new Set(all.Now);
  for (const p of people) if (p.last > now.getTime() - DAY) fresh.set(p.thing, Math.max(fresh.get(p.thing) ?? 0, p.last));
  all["Just in"] = [...fresh].filter(([thing]) => !urgent.has(thing)).sort((a, b) => b[1] - a[1]).map(([thing]) => thing);
  const changes = (s.changes ?? []).map(change).filter((t) => t !== null);
  all["Can wait"] = byDate([...owed.filter((r) => !r.soon), ...talks, ...people, ...changes.map((thing) => ({ thing, at: Infinity })), ...idle.filter((r) => !r.soon)]).map((r) => r.thing).filter((thing) => !fresh.has(thing));
  // The brief has each commitment that is late or due soon. So the others can wait.
  const left = {
    todo: over(brief.you_owe.count, owed),
    senders: over(gate?.count ?? 0, people),
    conversations: over(brief.conversations.count, brief.conversations.items),
    notices: over(s.notices?.count ?? 0, s.notices?.notices ?? []),
  };
  // Two of the others can be about one mail thread, or about one that has a row here. The engine knows how many rows all of
  // them make (`waits`), so the others are never more than that. The notices of jobs are not in this number. Each of them has its
  // row from the questions. When these did not load, each notice that did not come can be about a job, and none is hidden.
  const mine = owed.length + people.length + talks.length + alone;
  const known = brief.waits !== undefined && (s.questions || !left.notices);
  let twice = known ? Object.values(left).reduce((a, n) => a + n) - Math.max(0, brief.waits! - mine) : 0;
  for (const of of ["notices", "conversations", "senders", "todo"] as const) {
    const cut = Math.max(0, Math.min(left[of], twice));
    left[of] -= cut;
    twice -= cut;
  }
  more("Can wait", "todo", left.todo);
  more("Can wait", "conversations", left.conversations);
  more("Can wait", "senders", left.senders);
  more("Just in", "notices", left.notices);

  all["You wait for"] = byDate(brief.owed_to_you.items.map((item) => ({ thing: commitment(item, now), at: dueTime(item) }))).map((r) => r.thing);
  more("You wait for", "promised", over(brief.owed_to_you.count, brief.owed_to_you.items));

  all["Iris suggests"] = [
    ...(s.matters?.proposed ?? []).map((m): Thing => ({ id: m.id, title: suggests(m), sub: `These ${m.items.length} seem to belong together`, face: { icon: "topic", square: true } })),
    ...(s.matters?.confirmed ?? []).filter((m) => m.additions?.length).map((m): Thing => ({ id: m.id, title: `Add ${things(m.additions?.length ?? 0, "mail")} to ${m.title}?`, sub: "Iris found it in your mail", face: { icon: "plus", square: true } })),
    ...(s.policy?.proposals ?? []).map((p): Thing => ({ id: `suggested/${p.id}`, title: `${p.rule.name}?`, sub: `You ${p.kind === "choices" ? "skipped" : "approved"} this ${things(p.approvals, "time")}`, face: { icon: "rules", square: true } })),
  ];

  const bundles = (brief.bundles ?? []).filter((b) => b.count).map(bundle);
  const letters = [...brief.feed.items].sort((a, b) => time(b.published) - time(a.published));
  all["To read"] = [
    ...other2.filter((i) => i.kind !== "security").map(signal),
    ...bundles,
    ...letters.map((i) => letter(i, now)),
  ];
  more("To read", "reading", over(brief.feed.count, brief.feed.items));

  all.Later = (brief.later?.things ?? []).map((t) => aside(t, now));
  more("Later", "later", over(brief.later?.count ?? 0, brief.later?.things ?? []));

  // The engine answers for each source at another moment, so two sources can have one thing: a job that asks and that
  // no agent works on. The first group has it.
  const seen = new Set<string>();
  for (const name of NAMES) all[name] = all[name].filter((t) => !seen.has(t.id) && seen.add(t.id));
  return grouped((name) => all[name], rest);
}

const no: Section = { count: 0, items: [] };
/** A brief that did not come. */
export const NOTHING: Brief = { you_owe: no, owed_to_you: no, conversations: no, records: {}, feed: no, signals: no, strangers: no, hostile: 0, not_understood: 0 };
/** The first row with one of these pages, in some of the answers of the engine. */
export const find = (some: Partial<Sources>, pages: string[]): Thing | undefined =>
  groups({ ...some, brief: some.brief ?? NOTHING }).flatMap((g) => g.things).find((t) => pages.includes(t.id));

/** The words for what a source has more, and the list that shows it. Without a list, it shows when the person answers these, or at the next read. */
export function beyond({ of, n }: Rest): { text: string; list?: "todo" | "conversations" | "reading" } {
  if (of === "todo") return { text: `${things(n, "more thing")} to do`, list: "todo" };
  if (of === "conversations") return { text: things(n, "more conversation"), list: "conversations" };
  if (of === "promised") return { text: things(n, "more", "more"), list: "todo" };
  if (of === "reading") return { text: `${things(n, "more", "more")} to read`, list: "reading" };
  if (of === "later") return { text: `${things(n, "more thing")} did not load.` };
  return { text: `${things(n, of === "senders" ? "more new sender" : "more notice")} can wait. You see ${n === 1 ? "it" : "them"} when you answer these.` };
}

/** A row and its place in the list. A thing that is gone keeps its place, so that it comes back there. */
type Place = { name: GroupName; thing: Thing; here: boolean };
/** The list on the screen, from the first row to the last. */
export type Board = {
  places: Place[];
  rest: Rest[];
  /** What the person had answered when the list drew this. */
  own: string[];
};
export type Since = {
  /** What is on the screen now. */
  board?: Board;
  /** The open page. */
  page: string;
  /** The things that the person answered, with the words that their row says now. */
  answers: Record<string, { said: string; told?: string[] }>;
  /** Show each thing at its place of now: the person asked for it, or nothing is on the screen yet. "quiet": only in the quiet groups. */
  all?: boolean | "quiet";
};

/**
 * What the person sees of the things of now. The list never moves under the hand. So without `all`, only its words change:
 * - A row keeps its group and its place. If something new makes it more urgent, its new place waits.
 * - A new thing waits, but not when its page is open.
 * - No number grows. `news` says how many things that need the person wait.
 * - What needs the person no more goes away, for example when an agent did it.
 * - An answered thing keeps its place while its page is open. When the answer ends, the thing goes to its group of
 *   now: what the person set aside is in "Later" at once. Its old place ends too, so when it comes back it is new.
 */
export function arrange(fresh: Group[], { board: old = { places: [], rest: [], own: [] }, page, answers, all = false }: Since): { groups: Group[]; news: number; board: Board } {
  const answered = (t: Thing) => Object.hasOwn(answers, t.id);
  // A notice can come one time more, after the thing that it is about went away. It ended with the answer.
  const ended = new Set(Object.values(answers).flatMap((a) => a.told ?? []));
  const now = fresh.map((g) => ({ ...g, things: g.things.filter((t) => answered(t) || !ended.has(t.id)) }));
  // The answers of now, and those that ended since the last time.
  const own = new Set([...old.own, ...Object.keys(answers)]);
  const order = (name: GroupName) => NAMES.indexOf(name);
  const same: Place[] = old.places.map((p) => ({ ...p, here: false }));
  const anew = all ? now.filter((g) => all === true || !needs(g)).flatMap(({ name, things: rows }) => rows.map((thing): Place => ({ name, thing, here: false }))) : [];
  const places = all === true ? anew : [...same.filter((p) => !all || needs(p)), ...anew];
  const before = places.filter((p) => old.places[same.indexOf(p)]?.here);
  /** Put a thing in its group, after the last one of `above`. */
  const put = (name: GroupName, thing: Thing, above: Thing[]) => {
    const ids = new Set(above.map((t) => t.id));
    const last = places.reduce((at, p, n) => (p.name === name && ids.has(p.thing.id) ? n : at), -1);
    const next = last < 0 ? places.findIndex((p) => order(p.name) >= order(name)) : last + 1;
    places.splice(next < 0 ? places.length : next, 0, { name, thing, here: true });
  };

  const open = old.places.findIndex((p) => p.here && p.thing.id === page && answered(p.thing));
  if (open >= 0) {
    const place = places.find((p) => p === same[open]) ?? places.find((p) => p.thing.id === page && (all === true || !needs(p)));
    if (place) place.here = true;
    else put(old.places[open].name, old.places[open].thing, old.places.slice(0, open).map((p) => p.thing));
  }

  const ids = new Set(now.flatMap((g) => g.things.map((t) => t.id)));
  // A notice that became a task has the place of the notice.
  const became = (t: Thing, was: Thing) => !ids.has(was.id) && !!t.told?.some((id) => id === was.id || was.told?.includes(id));
  let up = 0;
  const waits: { group: Group; thing: Thing; known: boolean }[] = [];
  for (const group of now) {
    for (const thing of group.things) {
      if (answered(thing)) continue;
      const known = places.filter((p) => !p.here && (p.thing.id === thing.id || became(thing, p.thing)));
      const moves = own.has(thing.id);
      // After an answer, a quiet thing goes to its group of now: from "You wait for" to "Later".
      const mine = known.filter((p) => needs(p) === needs(group) && (needs(p) || !moves || p.name === group.name));
      const place = mine.find((p) => p.thing.id === thing.id) ?? mine[0];
      if (place) {
        // The words of a row can stay the same when a mail or a notice comes. So the row stands for what it had when the person
        // saw it. Only the words of a mail say that another one came.
        const { id, sub, holds, takes } = place.thing;
        const same = id === thing.id && !(thing.said && thing.sub !== sub);
        const { holds: _, takes: now, ...words } = thing;
        Object.assign(place, { thing: same ? { ...words, ...(holds && { holds }), ...(takes && { takes: some(takes, now ?? "") ? takes : "" }) } : thing, here: true });
        if (needs(group) && order(group.name) < order(place.name)) up++;
      } else if (moves || (thing.id === page && !known.length)) put(group.name, thing, group.things.slice(0, group.things.indexOf(thing)));
      else waits.push({ group, thing, known: !!known.length });
    }
  }

  // A source that has more than it gave has a number for the others. When this number gets smaller, the last new rows of
  // the same source were in it. When a row left its source, it can be in the number now, but not after an answer of the person.
  const rest: Rest[] = [];
  const more = now.flatMap((g) => g.rest);
  const had = all === true ? more : [...old.rest.filter((r) => !all || needs(r)), ...more.filter((r) => all && !needs(r))];
  const n = (list: Rest[], of: Rest["of"]) => list.find((r) => r.of === of)?.n ?? 0;
  for (const r of had) {
    const given = r.n - n(more, r.of);
    if (given > 0) for (const { group, thing } of waits.filter((w) => !w.known && w.thing.of === r.of).slice(-given)) put(group.name, thing, group.things.slice(0, group.things.indexOf(thing)));
  }
  for (const r of more) {
    const left = before.filter((p) => !p.here && p.thing.of === r.of && !own.has(p.thing.id)).length;
    const shown = Math.min(r.n, n(had, r.of) + left);
    if (shown) rest.push({ ...r, n: shown });
  }

  const drawn = (t: Thing): Thing => (answered(t) ? { ...t, sub: answers[t.id].said, said: false, chip: undefined, code: undefined, calm: true } : t);
  const groups = grouped((name) => places.filter((p) => p.here && p.name === name).map((p) => drawn(p.thing)), rest);
  const total = (list: Group[]) => list.filter(needs).reduce((sum, g) => sum + count(g.things.map(drawn), g.rest), 0);
  const stay = places.filter((p) => p.here || !own.has(p.thing.id) || answered(p.thing));
  return { groups, news: total(now) - total(groups) + up, board: { places: stay, rest, own: Object.keys(answers) } };
}

/** What a group that is closed holds, in a few words. */
export function sum({ name, things: [first], count }: Group): string {
  if (!first) return "";
  if (name === "Later" && count > 1) return `${count.toLocaleString("en-US")} things come back`;
  const late = name === "You wait for" && first.chip && / late$/.test(first.chip.text);
  if (late && first.who) return `${first.who} is ${first.chip?.text}`;
  return count > 1 ? `${first.title.replace(/\?$/, "")}, and ${count - 1} more` : first.title;
}

/** The title of the brief: "Twelve things wait for you." `news`: how many new things wait for a press. */
export const headline = (n: number, news = 0): string => (n ? `${capital(number(n))} ${n === 1 ? "thing waits" : "things wait"} for you.` : news ? "Something new came in." : "Nothing waits for you.");
