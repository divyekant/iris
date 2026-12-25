// "Handle this" (card R4-10, docs/specs/2026-11-17-start-job.md): the start
// of a job from a commitment or a conversation, and the grants inside a job.
import type { DatedMail, Item, Rule, Summary } from "./api";
import { access } from "./access.svelte.ts";
import { instantOf, offsetOf, today, ymd } from "./act";

/** One message that a start grants (GET /api/items/{id}/job). */
export type StartMessage = DatedMail & { readable: boolean };
export type Preview = { messages: StartMessage[] };

/** The statuses of an item that can start a job: the same as the engine checks. */
export function canStart(item: Item): boolean {
  return (item.form === "commitment" && item.status === "open") || (item.form === "conversation" && (item.status === "active" || item.status === "quiet"));
}

/**
 * The end of the day `date` (`YYYY-MM-DD`) in the time zone of the owner (decision D1,
 * issue 892), as RFC 3339 with the offset of that zone. With no zone, or a zone that
 * the browser does not know, the end of the day of the browser. Throws for a day
 * that the zone skipped (issue 987): no instant of that day exists.
 */
export function endOfDay(date: string, zone: string | null | undefined = access.zone): string {
  const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, "0");
  const offset = (off: number) => `${off < 0 ? "-" : "+"}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`;
  const skipped = () => new Error(`${date} does not exist in the time zone ${zone || "of this browser"}. Pick another day.`);
  const end = instantOf(date, 86_399_999, zone, true);
  if (end !== null) {
    if (today(new Date(end), zone) !== date) throw skipped();
    return `${date}T23:59:59.999${offset(Math.round((offsetOf(end, zone) ?? 0) / 60_000))}`;
  }
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(2000, 0, 1, 23, 59, 59, 999);
  t.setFullYear(y, m - 1, d);
  if (ymd(t) !== date) throw skipped();
  return `${ymd(t)}T23:59:59.999${offset(-t.getTimezoneOffset())}`;
}

/** The day of the instant `at` in the time zone of the owner, as `YYYY-MM-DD`. */
export const dayOf = (at: string, zone: string | null | undefined = access.zone) => today(new Date(at), zone);

/** The date of the due field of the form: the day of the due date of a commitment in the zone of the owner, or "". */
export function dueDate(item: Item, zone: string | null | undefined = access.zone): string {
  if (item.due?.at) return dayOf(item.due.at, zone);
  return item.due?.date ?? "";
}

/** The `due` of the start: the instant of the commitment if the person kept its day, else the end of the picked day, or null. */
export function dueValue(item: Item, field: string, zone: string | null | undefined = access.zone): string | null {
  if (!field) return null;
  if (item.due?.at && field === dueDate(item, zone)) return item.due.at;
  return endOfDay(field, zone);
}

/** The subject of a message as the person reads it: "(no subject)" for none, empty or blank, as in the workspace. */
export function subjectOf(m: { subject?: string | null }): string {
  return m.subject?.trim() || "(no subject)";
}

/** The messages of a start, grouped by thread, in the order of the list. */
export function byThread(messages: StartMessage[]): { thread: string; subject: string; messages: StartMessage[] }[] {
  const out: { thread: string; subject: string; messages: StartMessage[] }[] = [];
  for (const m of messages) {
    const last = out[out.length - 1];
    if (last && last.thread === m.thread) last.messages.push(m);
    else out.push({ thread: m.thread, subject: subjectOf(m), messages: [m] });
  }
  return out;
}

/** "3 messages in 2 threads". */
export function reads(messages: StartMessage[]): string {
  const threads = new Set(messages.map((m) => m.thread)).size;
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  return `${n(messages.length, "message")} in ${n(threads, "thread")}`;
}

/** The groups of verbs that the job page offers as grants. */
export const GRANTS = [
  { key: "tidy", title: "Tidy the mail", note: "Archive, add or remove labels, mark as read or unread, move back to the inbox", verbs: ["archive", "label", "unlabel", "read", "unread", "inbox"] },
  { key: "commitments", title: "Update commitments", note: "Mark as done, put off to a later day, decline", verbs: ["close", "defer", "decline"] },
  { key: "trash", title: "Move mail to the trash", note: "You can take it back from the trash for 30 days", verbs: ["trash"] },
  { key: "replies", title: "Write reply drafts", note: "Only to the people in the thread and your own addresses. Each send still waits for you", verbs: ["draft"] },
] as const;

/** The grants of `job` in the active policy: the allow rules with this job. */
export function grantsOf(rules: Rule[], job: string): Rule[] {
  return rules.filter((r) => r.job === job && r.effect === "allow");
}

type Group = (typeof GRANTS)[number];

/** True if `rule` is the rule that the switch of `group` adds: the verbs of the group, `author = "agent"` and no other condition. A draft grant also has `recipients = "thread"` (decision D3). */
export function isSwitch(rule: Rule, group: { verbs: readonly string[] }): boolean {
  const same = (a: readonly string[]) => [...a].sort().join();
  const want: Record<string, string> = group.verbs.includes("draft") ? { author: "agent", recipients: "thread" } : { author: "agent" };
  const when = (rule.when ?? {}) as Record<string, unknown>;
  const keys = Object.keys(when);
  return same(rule.verbs) === same(group.verbs) && keys.length === Object.keys(want).length && keys.every((k) => when[k] === want[k]);
}

/**
 * What the job page shows of the policy for `job`. Each switch has the first
 * rule of the job that it adds. Each other grant of the job (other verbs, a
 * condition, a second copy) is its own line, so the person sees and can
 * remove each grant. `general` holds the allow rules of the whole policy that
 * can also apply to an agent: no job, and no author or the author agent.
 */
export function grantView(rules: Rule[], job: string): { switches: Record<Group["key"], Rule | undefined>; others: Rule[]; general: Rule[] } {
  const mine = grantsOf(rules, job);
  const taken = new Set<number>();
  const switches = {} as Record<Group["key"], Rule | undefined>;
  for (const g of GRANTS) {
    const r = mine.find((r) => !taken.has(r.id) && isSwitch(r, g));
    if (r) taken.add(r.id);
    switches[g.key] = r;
  }
  const general = rules.filter((r) => r.effect === "allow" && !r.job && (r.when?.author == null || r.when.author === "agent"));
  return { switches, others: mine.filter((r) => !taken.has(r.id)), general };
}

/** The `due` of a typed goal or an edit (decision D25): the old instant if the person kept its day, else the end of the picked day, or null. */
export function keepDue(old: string | undefined, field: string, zone: string | null | undefined = access.zone): string | null {
  if (!field) return null;
  if (old && dayOf(old, zone) === field) return old;
  return endOfDay(field, zone);
}

/** The threads of the messages of a search, in the order of the list: one line for each thread, with the subject of its first hit. */
export function threadsOf(messages: Summary[]): { thread: string; subject: string; hits: number }[] {
  const out = new Map<string, { thread: string; subject: string; hits: number }>();
  for (const m of messages) {
    const t = out.get(m.thread);
    if (t) t.hits++;
    else out.set(m.thread, { thread: m.thread, subject: subjectOf(m), hits: 1 });
  }
  return [...out.values()];
}
