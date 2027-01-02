// What stands in Activity: the jobs, the mails that leave, and what Iris did (card R6-39). Pure
// functions: from the answers of the engine to the rows of the lists.
import type { HandledAction, Item, Job, JobPage, JobState, LedgerEntry, LedgerPage, EndedMail, Outbox, OutboxSend } from "../api";
import { capital, daysFrom } from "../format";
import { idle } from "../jobs";
import { FLAGS } from "../review";
import { change, question, stalled, type Change, type Thing } from "./brief";
import { SOON, wait } from "./leaving.svelte";
import { byYou } from "./sending.svelte.ts";
import { agentName, ago, clockTime, dueChip, number, shortDay } from "./say";
import type { FaceLook } from "./parts/types";

/** A row. `job`: the job that asks, because one job can have two requests. `did`: the action of a rule that it shows. `item`: what a rule hides. `why`: why this mail does not leave now. */
export type Row = Thing & { job?: string; did?: HandledAction; item?: Item; why?: string };
/** The rows under one title. `asks`: each row of it waits for the person. `over`: its things do not wait any more. */
export type Group = { name: string; things: Row[]; asks?: boolean; over?: boolean };

/** The one row of what the rules keep out of the brief. */
export const keptRow = (n: number): Row => ({ id: "hidden", title: `${things(n, "thing")} hidden from your brief`, sub: "By your rules", face: { icon: "mail", square: true } });
export const things = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const iris: FaceLook = { icon: "iris", square: true };
const agent: FaceLook = { icon: "agent", square: true };
const you: FaceLook = { text: "Y" };

// The jobs.

/** A job that goes on by itself, or that ended. */
export function job(j: Job, page: Pick<JobPage, "sessions">, now = new Date()): Thing {
  if (idle(page, j)) return stalled({ job: j, said: "" }, now);
  const by = page.sessions?.[j.id]?.agent;
  const row = { id: j.id, title: j.goal, face: by === "iris" ? iris : agent };
  if (j.state === "done") return { ...row, sub: `${j.end === "cancel" ? "You ended it" : "Done"}, ${ago(j.updated, now)}` };
  const chip = dueChip({ at: j.due }, now);
  // A wait that is over ends in the next minutes, so its time says nothing.
  const until = j.wait && Date.parse(j.wait.until) > now.getTime() ? `, until ${soon(j.wait.until, now)}` : "";
  if (j.state === "waiting") return { ...row, sub: `Waits${j.wait?.thread ? " for a reply" : ""}${until}`, chip };
  return { ...row, sub: `${agentName(by)} works on it`, chip };
}
/** A time that comes: "2:30 PM" for today, and else the day. */
const soon = (at: string, now: Date) => (daysFrom(at, now) === 0 ? clockTime(at) : daysFrom(at, now) === 1 ? "tomorrow" : shortDay(at));

/**
 * The jobs in groups. `open` is one answer with each job that goes on, so a job has one state in it, and `done` has those that ended.
 * `still`: it is to work, but no agent does. A job that asks to change something waits for the person, whatever it does now, and
 * its request is the row.
 */
export function jobs(open?: JobPage, done?: JobPage, changes: Change[] = [], now = new Date()): Record<JobState | "still", Row[]> {
  const asks = new Map<string, Row[]>();
  for (const c of changes) {
    const row = c.author.job && change(c);
    if (row) asks.set(c.author.job!, [...(asks.get(c.author.job!) ?? []), { ...row, job: c.author.job! }]);
  }
  // A job never goes on after its end, so the end is true when a job is in both answers.
  const ended = new Set(done?.jobs.map((j) => j.id));
  const all = open?.jobs.filter((j) => !ended.has(j.id)) ?? [];
  const first = (j: Job) => Date.parse(j.due ?? "") || Infinity;
  const waits = all.filter((j) => j.state === "needs_you").sort((a, b) => (first(a) === first(b) ? 0 : first(a) - first(b)));
  const rest = (state: JobState, fits: (j: Job) => unknown = () => true) => all.filter((j) => j.state === state && !asks.has(j.id) && fits(j)).map((j) => job(j, open!, now));
  const still = (j: Job) => idle(open!, j);
  return {
    needs_you: [...waits.map((j) => question(j, now)), ...[...asks.values()].flat()],
    still: rest("working", still),
    working: rest("working", (j) => !still(j)),
    waiting: rest("waiting"),
    // A request can stay open after the end of its job: then both are true.
    done: done?.jobs.map((j) => job(j, done, now)) ?? [],
  };
}

// The mails that leave.

/** Why a mail does not leave by itself now, or "". Its page says the same words. `halt`: why no mail shows a time (`halted`). */
function waits(send: OutboxSend, box: Outbox, now: Date, halt = ""): string {
  const it = wait({ ...send, sending: box.sending.on }, now.getTime(), halt);
  return it.part === undefined && it.note !== SOON ? it.note : "";
}
/** The time until a mail leaves: "0:42". */
export function left(leaves: string, now: number): string {
  const s = Math.max(0, Math.ceil((Date.parse(leaves) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
/** The heaviest warning about a mail. The page of the mail has each one. */
function warning(flags: string[]): string {
  const [first] = [...Object.keys(FLAGS).filter((f) => flags.includes(f)), ...flags];
  return first ? `. ${FLAGS[first] ?? first}${flags.length > 1 ? `, and ${things(flags.length - 1, "more warning")}` : ""}` : "";
}
/** What a mail is about, and who gets it. */
function mail(s: Pick<OutboxSend, "draft" | "readable" | "to" | "cc" | "bcc" | "subject">): Row {
  // The first address says how it gets the mail: nobody else sees a Bcc address.
  const [first, ...more] = (["to", "cc", "bcc"] as const).flatMap((how) => (s[how] ?? []).map((address) => `${capital(how)} ${address}`));
  const to = !s.readable ? "Iris cannot read this draft" : first ? `${first}${more.length ? ` and ${more.length} more` : ""}` : "To nobody";
  return { id: s.draft, title: s.readable ? s.subject?.trim() || "(no subject)" : "A mail", sub: to, face: you };
}
function send(s: OutboxSend, now: Date, why: string, halt: string): Row {
  const row = mail(s);
  // While Iris is stopped, one title says so for all mails. A mail that waits also after that says why. The words above the list say that sending is off.
  const { also } = wait({ ...s, sending: true }, now.getTime(), halt);
  return {
    ...row,
    sub: (also ? `${also.note}. ` : "") + row.sub + warning(s.flags),
    ...(why ? { why } : halt === "again" ? { chip: { text: "Soon", tone: "soon" as const } } : s.leaves && { chip: Date.parse(s.leaves) > now.getTime() ? { text: left(s.leaves, now.getTime()), tone: "soon" as const } : { text: "Leaves now" } }),
  };
}
/**
 * The mails that leave soon come first, then the ones that wait, one group for each reason. While no mail leaves at all, a
 * mail keeps its group and has no time: that reason is one title above all of them (`Steady`). `halt`: see `halted`.
 */
export function outbox(box: Outbox, now = new Date(), halt = ""): Group[] {
  const out = new Map<string, Row[]>([["", []]]);
  for (const s of box.sends) {
    const own = waits(s, box, now);
    out.set(own, [...(out.get(own) ?? []), send(s, now, waits(s, box, now, halt), halt)]);
  }
  return [...out].filter(([, rows]) => rows.length).map(([own, rows]) => ({ name: own || SOON, things: rows }));
}
/** The titles of the mails that do not wait any more. */
export const [STOPPED, SENT] = ["Stopped", "Sent"];
/** The mails that stopped and the ones that left. Each row says what happened first, also at its place among the mails that wait. One that Iris could not send says why. */
export function closed(stopped: EndedMail[] = [], sent: EndedMail[] = [], now = new Date()): Group[] {
  const how = (m: EndedMail) => (m.left === "yes" ? "It left" : m.left ? "Iris does not know if it left" : byYou(m.reason) ? "You stopped it" : "It did not leave");
  const cause = (m: EndedMail) => (m.reason && !m.left && !byYou(m.reason) ? ` ${capital(m.reason.trim().replace(/\.$/, ""))}.` : "");
  const rows = (mails: EndedMail[], say: (m: EndedMail) => string) => mails.map((m) => ((row) => ({ ...row, sub: `${say(m)}, ${ago(m.at, now)}.${cause(m)} ${row.sub}` }))(mail(m)));
  return [{ name: STOPPED, things: rows(stopped, how), over: true }, { name: SENT, things: rows(sent, () => "Sent"), over: true }];
}
/**
 * The groups of the Outbox with each mail in one group. The three answers come one after the other, so one of them can be old. A mail
 * that left stays gone. A mail that stopped can wait again, so the answer with the mails that wait has the word before the one with
 * the mails that stopped.
 */
export function once(waits: Group[], over: Group[]): Group[] {
  const of = (groups: Group[]) => new Set(groups.flatMap((g) => g.things.map((t) => t.id)));
  const sent = of(over.filter((g) => g.name === SENT));
  const left = (g: Group, ...before: Set<string>[]) => ({ ...g, things: g.things.filter((t) => !before.some((ids) => ids.has(t.id))) });
  const still = waits.map((g) => left(g, sent)).filter((g) => g.things.length);
  return [...still, ...over.map((g) => (g.name === SENT ? g : left(g, sent, of(still))))];
}
/** The same mails in one list. */
export const leaving = (box: Outbox, now = new Date(), halt = ""): Row[] => outbox(box, now, halt).flatMap((g) => g.things);
/** The one reason of all mails that are still in this list, or "". It stands one time, above them. */
export function reason(rows: Row[]): string {
  const [first, ...more] = rows.filter((t) => !t.calm);
  return (more.every((t) => t.why === first?.why) && first?.why) || "";
}
/** The rows below the words `title`. A mail that waits for another reason says it itself, so no title is wrong for its rows. */
export const below = (rows: Row[], title: string): Row[] => rows.map((t) => (t.why && t.why !== title ? { ...t, sub: `${t.sub}. ${t.why}` } : t));

// What happened.

const arg = (e: LedgerEntry, key: string) => (typeof e.args?.[key] === "string" ? (e.args[key] as string) : "");
/** Each verb: what Iris did, and what it was to do. `x` is what it changed. */
const VERBS: Record<string, (x: string, e: LedgerEntry) => [did: string, todo: string]> = {
  archive: (x) => [`Archived ${x}`, `Archive ${x}`],
  inbox: (x) => [`Moved ${x} to your inbox`, `Move ${x} to your inbox`],
  label: (x, e) => [`Added “${arg(e, "label")}” to ${x}`, `Add “${arg(e, "label")}” to ${x}`],
  unlabel: (x, e) => [`Removed “${arg(e, "label")}” from ${x}`, `Remove “${arg(e, "label")}” from ${x}`],
  read: (x) => [`Marked ${x} as read`, `Mark ${x} as read`],
  unread: (x) => [`Marked ${x} as unread`, `Mark ${x} as unread`],
  trash: (x) => [`Moved ${x} to the trash`, `Move ${x} to the trash`],
  untrash: (x) => [`Took ${x} out of the trash`, `Take ${x} out of the trash`],
  close: (x) => [`Marked ${x} as done`, `Mark ${x} as done`],
  decline: (x) => [`Said no to ${x}`, `Say no to ${x}`],
  defer: (x, e) => {
    const day = arg(e, "until") || arg(e, "date");
    const until = day && `, until ${shortDay(day)}`;
    return [`Moved ${x} to Later${until}`, `Move ${x} to Later${until}`];
  },
  correct: (x) => [`Corrected ${x}`, `Correct ${x}`],
  skip: (x) => [`Skipped ${x}`, `Skip ${x}`],
  mute: (x) => [`Muted ${x}`, `Mute ${x}`],
  dismiss: (x) => [`Removed ${x} from your brief`, `Remove ${x} from your brief`],
  restore: (x) => [`Brought ${x} back`, `Bring ${x} back`],
  send: (x) => [`Sent ${x}`, `Send ${x}`],
  draft: (x, e) => (e.change ? (e.undo_of ? [`Brought back the old text of ${x}`, `Bring back the old text of ${x}`] : [`Changed ${x}`, `Change ${x}`]) : [`Wrote ${x}`, `Write ${x}`]),
};
/** What the entry changed. An undo counts each mail that the change before it changed, also one that is gone (decision D18). */
function what(e: LedgerEntry): string {
  const subject = e.mail?.subject.trim();
  if (e.verb === "draft") return subject ? `the draft “${subject}”` : "a draft";
  if (e.verb === "send") return subject ? `“${subject}”` : "a mail";
  if (e.items === 1 && e.title) return `“${e.title}”`;
  return e.items > 0 ? things(e.items, "thing") : things(e.undo_of && e.tried > 0 ? e.tried : e.messages, "mail");
}
/** An undo that changed nothing: each mail changed again before, or is gone. */
export const nothing = (e: LedgerEntry) => !!e.undo_of && e.state === "applied" && e.skipped > 0 && e.skipped >= e.tried;
const unsure = (e: LedgerEntry) => (e.unknown ?? 0) > 0;

/** The entry as a sentence: "Archived 12 mails". What did not happen has the words of the request. */
export function did(e: LedgerEntry): string {
  const x = what(e);
  const [done, todo] = VERBS[e.verb]?.(x, e) ?? [`Did “${e.verb}” for ${x}`, `Do “${e.verb}” for ${x}`];
  return e.state === "failed" || e.state === "writing" || nothing(e) ? todo : done;
}

/** The name that a rule had when it decided (spec 2, section 6.3). The engine writes "Rule 5 (Old newsletters) allows archive." */
export const rule = (e: { reason: string | null; rule: number | null }): string => {
  const name = /^Rule \d+ \((.+)\) (?:allows|denies) [a-z_]+\.$/.exec(e.reason ?? "")?.[1];
  return name ? `Your rule “${name}”` : `Your rule ${e.rule ?? ""}`.trim();
};
/** Who decided it. */
export function who(e: LedgerEntry): string {
  if (e.undo_of) return "Undo of an earlier change";
  if (e.decided_by === "rule") return rule(e);
  if (e.author.kind === "person") return "You did this";
  if (e.decided_by === "person") return "You approved it";
  return e.author.kind === "agent" ? `${agentName(e.author.name)} did this` : e.author.kind === "triage" ? "Iris did this" : (e.author.name ?? "A tool on your computer");
}

/** One change that Iris made. It has only the time of day, because the day stands above it. */
export function step(e: LedgerEntry): Thing {
  const at = clockTime(e.at);
  const mail = e.verb === "send" ? e.mail : null;
  const to = mail?.to ? `To ${mail.to}${mail.recipients > 1 ? ` and ${mail.recipients - 1} more` : ""}` : "";
  const some = e.messages > 0 && e.changed < e.messages ? `${e.changed.toLocaleString("en-US")} of ${things(e.messages, "mail")} changed` : "";
  const face = e.author.kind === "person" && e.decided_by !== "rule" ? you : e.author.kind === "agent" && e.author.name !== "iris" ? agent : iris;
  const row = { id: e.id, title: mail?.subject.trim() || did(e), sub: `${to || who(e)}, ${at}`, face };
  if (unsure(e)) return { ...row, sub: `Iris could not confirm ${things(e.unknown!, "mail")}, ${at}`, chip: { text: "Check it", tone: "late" } };
  if (e.state === "writing") return { ...row, sub: "Iris does this now" };
  if (e.state === "failed") return { ...row, sub: `${some || to || who(e)}, ${at}`, chip: { text: "Failed", tone: "late" } };
  if (e.undo_open) return { ...row, sub: "Iris undoes this now" };
  if (e.state === "undone") return { ...row, chip: { text: "Undone", tone: "plain" } };
  if (nothing(e)) return { ...row, chip: { text: "Nothing changed", tone: "plain" } };
  if (e.returned) return { ...row, sub: `${e.returned.toLocaleString("en-US")} of ${things(e.changed, "mail")} went back, ${at}` };
  return e.verb === "send" ? { ...row, chip: { text: "Sent", tone: "plain" } } : row;
}

/** The day over the rows: "Today", "Yesterday", "Fri, Nov 13", or "Nov 9, 2025" for another year. */
export function day(at: string, now = new Date()): string {
  const days = daysFrom(at, now);
  if (days >= 0) return "Today";
  if (days === -1) return "Yesterday";
  const text = ago(at, now);
  return /\d{4}$/.test(text) ? text : shortDay(at);
}
/** A job that ended, as a step of its day. It has only the time of day, as `step`. */
const ended = (j: Job): Thing => ({ id: j.id, title: j.goal, sub: `${j.end === "cancel" ? "You ended this job" : "Job done"}, ${clockTime(j.updated)}`, face: agent });
/**
 * What happened, one group for each day: the changes, and the jobs that ended (`done`). `hidden` is the count of what the rules
 * keep out of the brief now. Both lists come in parts, and one more part only adds rows below: the rows stop where one of the
 * lists stops. The engine gives the changes in the order in which it made them. When its clock went back, a change can have a
 * later time than the one after it. So the place of a row is never later than the place of the row before it in its list, or now.
 */
export function history(steps?: Pick<LedgerPage, "entries" | "next">, done?: Pick<JobPage, "jobs" | "next">, hidden = 0, now = new Date()): Group[] {
  const placed = <T>(all: T[] = [], at: (t: T) => string, row: (t: T) => Thing) => {
    let place = now.getTime();
    return all.map((t) => ({ place: (place = Math.min(place, Date.parse(at(t)))), row: row(t) }));
  };
  const [changes, ends] = [placed(steps?.entries, (e) => e.at, step), placed(done?.jobs, (j) => j.updated, ended)];
  const [last, first] = [(steps?.next && changes.at(-1)?.place) || -Infinity, (done?.next && ends.at(-1)?.place) || -Infinity];
  // At one time, the changes stand above the jobs. A change that is not there yet can have the time of the last one.
  const rows = [...changes.filter((r) => r.place >= first), ...ends.filter((r) => r.place > last)].sort((a, b) => b.place - a.place);
  const out: Group[] = [];
  for (const { place, row } of rows) {
    const name = day(new Date(place).toISOString(), now);
    if (out.at(-1)?.name !== name) out.push({ name, things: [] });
    out.at(-1)!.things.push(row);
  }
  if (hidden) {
    if (out[0]?.name !== "Today") out.unshift({ name: "Today", things: [] });
    out[0].things.push(keptRow(hidden));
  }
  return out;
}

// The title.

/** "Three jobs wait for you. One mail leaves soon." It counts the rows that the person sees, and a job with two requests is one job. A mail that leaves has a chip. `current`: nothing new waits for a press. */
export function headline(asks: Row[], sends: Row[], current = true): string {
  const [jobs, mails] = [asks, sends].map((rows) => rows.filter((t) => !t.calm));
  const going = mails.filter((t) => t.chip).length;
  const said = (n: number, one: string, many: string) => (n ? `${capital(number(n))} ${n === 1 ? one : many}` : "");
  const wait = said(new Set(jobs.map((t) => t.job ?? t.id)).size, "job waits for you.", "jobs wait for you.");
  const leave = said(going, "mail leaves soon.", "mails leave soon.") || (mails.length ? "No mail leaves now." : "");
  return [wait, leave].filter(Boolean).join(" ") || (current ? "All is quiet." : "Something new came in.");
}

// What stays in its place.

/**
 * What the person sees of `now`. The list does not move under the hand: a row keeps its place and changes only its words.
 * A row that has another group now stays too, and is quiet if its old group asks something of the person. A row that is gone stays, and says so. `cut` says that a thing of a group can be missing in `now` because the list is long: such
 * a row stays as it was. The row of what the rules hide has a count, so with nothing hidden it says that. `news` says how many new things wait for a press, and `moved` how many have another group.
 */
export function hold(shown: Group[], now: Group[], cut: (id: string, group: string) => boolean = () => false): { groups: Group[]; news: number; moved: number } {
  const next = new Map(now.flatMap((g) => g.things.map((t) => [t.id, { t, group: g.name }] as const)));
  const known = new Set(shown.flatMap((g) => g.things.map((t) => t.id)));
  const asking = new Set(now.flatMap((g) => (g.asks ? g.things.map((t) => t.job) : [])));
  const end = (id: string) => (asking.has(id) ? "It waits for you now" : id.startsWith("j-") ? "This job ended" : "It does not wait any more");
  const gone = (t: Row, group: string): Row => (t.id === "hidden" ? { ...t, title: "Nothing is hidden from your brief now", calm: true } : cut(t.id, group) ? t : { ...t, sub: end(t.id), said: false, chip: undefined, why: undefined, calm: true });
  let moved = 0;
  const row = (t: Row, g: Group): Row => {
    const to = next.get(t.id);
    if (!to) return gone(t, g.name);
    if (to.group === g.name) return to.t;
    moved++;
    return g.asks ? { ...to.t, calm: true } : to.t;
  };
  const groups = shown.map((g) => ({ ...g, things: g.things.map((t) => row(t, g)) }));
  return { groups, news: [...next.keys()].filter((id) => !known.has(id)).length, moved };
}
