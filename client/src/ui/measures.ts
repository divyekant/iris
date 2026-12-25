// The words of the page "How much Iris helps". The numbers and the targets come from ../measures.
import { bars, localDay, rows, since, type Measures, type Row } from "../measures";
import { monthDay } from "./say";
import { some } from "./settings";

/** What the bars show: the mails that you opened today, and on the first of these days on which you used Iris. */
export function opening(m: Measures, now = new Date()): string {
  const today = m.days.find((d) => d.day === localDay(now))?.opens ?? 0;
  const first = bars(m, now).slice(0, -1).find((b) => b.opens !== null);
  const then = first ? ` On ${monthDay(first.day)} it was ${first.opens?.toLocaleString("en-US")}.` : "";
  return `You opened ${today ? some(today, "mail") : "no mail"} today.${then} A low number is good: then your brief is enough, and you seldom need the mail itself.`;
}

/** The days since your first day on which you did not open Iris, or "". */
export function away(m: Measures, now = new Date()): string {
  // You look at this page now, so today is no such day.
  const days = since(m, bars(m, now)).slice(0, -1).filter((b) => b.opens === null).map((b) => monthDay(b.day));
  if (days.length > 3) return `On ${days.length} of these days you did not open Iris.`;
  return days.length ? `On ${days.join(", ").replace(/, (?=[^,]*$)/, " and ")} you did not open Iris.` : "";
}

/** The rows about you, and the technical ones. A technical row says in words that it misses its target. */
export function split(m: Measures, now = new Date()): { you: Row[]; technical: Row[] } {
  // The new look says "dangerous mail".
  const say = (text: string) => text.replaceAll("hostile", "dangerous");
  const all = rows(m, now, (day) => monthDay(day)).map((r) => ({ ...r, name: say(r.name), detail: say(r.detail) }));
  const yours = (r: Row) => /^(Days|Changes) /.test(r.name);
  return {
    // To use Iris each day is no duty, so this row has no target here.
    you: all.filter(yours).map((r) => ({ ...r, detail: r.detail.replace(" Target: each day.", "") })),
    technical: all.filter((r) => !yours(r)).map((r) => (r.tone === "missed" ? { ...r, detail: `${r.detail} It misses the target.` } : r)),
  };
}
