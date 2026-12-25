// How the new look says a time: one form for each kind, on each page. Iris speaks English, so the
// words are English in each browser. The day is the day of the owner (access.zone).
import { access } from "../access.svelte.ts";
import { first, nextWeek, plus, today } from "../act";
import { daysFrom } from "../format";
import type { ChipLook } from "./parts/types";

type Zone = string | null | undefined;
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

function words(value: string, options: Intl.DateTimeFormatOptions, zone: Zone = access.zone): string {
  // A day has no time, so no zone moves it.
  const date = new Date(isDay(value) ? `${value}T12:00:00Z` : value);
  if (Number.isNaN(date.getTime())) return value;
  const format = (timeZone?: string) => date.toLocaleString("en-US", { ...options, timeZone });
  if (isDay(value)) return format("UTC");
  try {
    return format(zone ?? undefined);
  } catch {
    return format(); // The browser does not know the zone.
  }
}

/** "November". */
export const month = (value: string): string => words(value, { month: "long" });
/** The months of these days, for the title of the calendar: "January, February and March". */
export const months = (days: string[]): string => [...new Set(days.map(month))].join(", ").replace(/, (?=[^,]*$)/, " and ");
/** "November 20", or "Nov 20". */
export const monthDay = (value: string, month: "long" | "short" = "long"): string => words(value, { month, day: "numeric" });
/** "Fri, Nov 20". */
export const shortDay = (value: string): string => words(value, { weekday: "short", month: "short", day: "numeric" });
/** "Friday, November 20". */
export const fullDay = (value: string): string => words(value, { weekday: "long", month: "long", day: "numeric" });
/** What the person set aside until this day: "Back tomorrow", "Back on Friday, November 20". */
export const backOn = (day: string, now = new Date(), zone: Zone = access.zone): string => (day === first(now, zone) ? "Back tomorrow" : `Back on ${fullDay(day)}`);
/** How Iris calls a sender in a sentence: the first name, when it looks like one. The sender chose these words, so nothing else of them goes into a sentence of Iris. */
export function calls(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0] ?? "";
  return /^\p{L}[\p{L}\p{M}'’-]{0,23}$/u.test(first) ? first : "";
}
/** "November 12", or "November 12, 2025" for another year: a day in the facts of a page. */
export function factDay(value: string, now = new Date(), zone: Zone = access.zone): string {
  const year = (at: string) => words(at, { year: "numeric" }, zone);
  return words(value, { month: "long", day: "numeric", ...(year(value) !== year(now.toISOString()) && { year: "numeric" }) }, zone);
}
/** "9:41 AM". */
export const clockTime = (value: string, zone?: Zone): string => words(value, { hour: "numeric", minute: "2-digit" }, zone);

const NUMBERS = "no one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
/** A count in a title: "twelve", and from 21 the digits. */
export const number = (n: number): string => NUMBERS[n] ?? n.toLocaleString("en-US");

const AGENTS: Record<string, string> = { iris: "Iris", "claude-code": "Claude Code", codex: "Codex" };
/** The name of the agent of a job. A name from `agents.toml` that Iris does not know stays as it is. */
export const agentName = (name: string | null | undefined): string => (name ? (Object.hasOwn(AGENTS, name) ? AGENTS[name] : name) : "An agent");

/** When a mail came, in a row: "9:41 AM", "Yesterday", "Nov 9", or "Nov 9, 2025" for another year. */
export function ago(value: string | null | undefined, now = new Date(), zone: Zone = access.zone): string {
  if (!value) return "";
  const days = daysFrom(value, now, zone);
  if (days === 0) return isDay(value) ? "Today" : clockTime(value, zone);
  if (days === -1) return "Yesterday";
  const same = words(value, { year: "numeric" }, zone) === words(now.toISOString(), { year: "numeric" }, zone);
  return words(value, { month: "short", day: "numeric", ...(!same && { year: "numeric" }) }, zone);
}

/** The same with the time of day, over a mail: "Yesterday, 3:20 PM". */
export function agoAt(value: string | null | undefined, now = new Date(), zone: Zone = access.zone): string {
  const day = ago(value, now, zone);
  return !value || isDay(value) || day === value || daysFrom(value, now, zone) === 0 ? day : `${day}, ${clockTime(value, zone)}`;
}

/** The chip of a due date: "2 days late", "Today", "Tomorrow", "Friday", then "Nov 30". */
export function dueChip(due: { date?: string; at?: string } | undefined, now = new Date(), zone: Zone = access.zone): ChipLook | undefined {
  const value = due?.date ?? due?.at;
  if (!value || Number.isNaN(Date.parse(value))) return undefined;
  const days = daysFrom(value, now, zone);
  if (days < 0) return { text: days === -1 ? "1 day late" : `${(-days).toLocaleString("en-US")} days late`, tone: "late" };
  if (days === 0) return due?.at && Date.parse(due.at) <= now.getTime() ? { text: "Late", tone: "late" } : { text: "Today", tone: "soon" };
  if (days === 1) return { text: "Tomorrow" };
  return { text: days < 7 ? words(value, { weekday: "long" }, zone) : ago(value, now, zone) };
}

/** The days that Later offers first. The first two are never the same day. */
export function quickDays(now: Date, zone: Zone = access.zone): [name: string, day: string][] {
  const tomorrow = first(now, zone);
  const { weekday } = plus(tomorrow, 0);
  // From Sunday to Wednesday there is a Friday in between. Later in the week, Monday is the next good day.
  const friday: [string, string][] = weekday >= 1 && weekday <= 4 ? [["Friday", plus(tomorrow, 5 - weekday).date]] : [];
  const monday = nextWeek(now, zone);
  return [["Tomorrow", tomorrow], ...friday, ...(monday === tomorrow ? [] : [["Next week", monday] as [string, string]])];
}

/** Five full weeks for the calendar, from the Monday of this week. A day is open from tomorrow on. */
export function weeks(now: Date, zone: Zone = access.zone, turn = 0): { day: string; open: boolean }[] {
  const from = first(now, zone);
  const day = today(now, zone);
  const monday = plus(day, -((plus(day, 0).weekday + 6) % 7)).date;
  return Array.from({ length: 35 }, (_, i) => plus(monday, turn * 35 + i).date).map((d) => ({ day: d, open: d >= from }));
}

/** The title of a topic that Iris suggests, on each list and on its page: a question, because the person decides. */
export const suggests = (topic: { title: string }): string => `Make “${topic.title}” a topic?`;

/** The mails of a conversation that a page counts and does not show. */
export const hiddenMails = (n: number): string => `${n === 1 ? "1 more mail is" : `${n} more mails are`} not shown here.`;
