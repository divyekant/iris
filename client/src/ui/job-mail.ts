// The words of a conversation that a job can read. Pure functions.
import type { DatedMail } from "../api";
import { subjectOf, type StartMessage } from "../start";
import { mailLine, type Lined } from "./change";
import { ago } from "./say";

/** How many of these the job can read now. Iris hides a mail that it did not read yet, and a dangerous one. */
export const readable = (mails: StartMessage[]): number => mails.filter((m) => m.readable).length;

/** "Dana Whitfield, 5 mails, Aug 12 to Sep 1. The job cannot read 1 of them now." `hits`: these are only the mails that the search found. */
export function found(mails: StartMessage[], hits = false, now = new Date()): string {
  // A mail that the job cannot read can be dangerous, so its name says nothing.
  const people = [...new Set(mails.map((m) => (m.readable && m.from.name) || m.from.address || "An unknown sender"))];
  const who = people.length > 2 ? `${people[0]} and ${people.length - 1} others` : people.join(" and ");
  // The sender chooses the date of a mail, so the page says when it came to the mailbox.
  const days = mails.flatMap((m) => (m.received ? [m.received] : [])).sort((a, b) => Date.parse(a) - Date.parse(b));
  const [first, last] = [days[0], days.at(-1)].map((day) => (day ? ago(day, now) : ""));
  const when = first === last ? first : `${first} to ${last}`;
  const n = mails.length;
  const count = hits ? "" : `${n.toLocaleString("en-US")} ${n === 1 ? "mail" : "mails"}`;
  const hidden = n - readable(mails);
  const line = [who, count, when].filter(Boolean).join(", ");
  return !hidden ? line : `${line}. The job cannot read ${n === hidden ? (n === 1 ? "it" : "them") : `${hidden.toLocaleString("en-US")} of them`} now.`;
}

/** The name of a conversation. A mail that the job cannot read can be dangerous, so its subject names nothing. */
export const title = (mails: StartMessage[], none: string): string => ((m) => (m ? subjectOf(m) : none))(mails.find((m) => m.readable));

/** A conversation that the search found. `first`: the mail to read. */
export type Hit = { thread: string; subject: string; note: string; first: string };
/** The conversations of a search, in the order of the list. `bad`: the dangerous mails. Iris never quotes one, so its subject names nothing. */
export function hits(messages: DatedMail[], bad: string[] = [], now = new Date()): Hit[] {
  const threads = new Map<string, StartMessage[]>();
  for (const m of messages) threads.set(m.thread, [...(threads.get(m.thread) ?? []), { ...m, readable: !bad.includes(m.id) }]);
  return [...threads].map(([thread, mails]) => {
    const safe = mails.find((m) => m.readable);
    return { thread, subject: title(mails, "A dangerous mail"), note: found(mails, true, now), first: (safe ?? mails[0]).id };
  });
}

/** The mails of one conversation, in the order in which they came. A mail with no such time is last. */
export function inOrder(mails: StartMessage[]): StartMessage[] {
  const came = (m: StartMessage) => (m.received ? Date.parse(m.received) : Infinity);
  return [...mails].sort((a, b) => came(a) - came(b) || 0);
}

/** One of them, as a line. A mail that the job cannot read can be dangerous, so its name says nothing. */
export function mailOf(m: StartMessage): Omit<Lined, "address"> {
  const { address, ...line } = mailLine({ ...m, date: m.received, gone: false });
  return m.readable ? line : { ...line, title: address ?? "An unknown sender", sub: "The job cannot read this mail now", face: { icon: "mail", square: true } };
}
