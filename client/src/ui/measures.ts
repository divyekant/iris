// The words of the page "How much Iris helps". The numbers and the targets come from ../measures.
import { average, bars, rows, since, type Measures, type Row } from "../measures";
import { monthDay } from "./say";
import { some } from "./settings";

/** What the bars show: the mails that you opened today, and on the first of these days on which you used Iris. */
export function opening(m: Measures): string {
  const today = m.days.find((d) => d.day === m.today)?.opens ?? 0;
  const first = bars(m).slice(0, -1).find((b) => b.opens !== null);
  const then = first ? ` On ${monthDay(first.day)} it was ${first.opens?.toLocaleString("en-US")}.` : "";
  return `You opened ${today ? some(today, "mail") : "no mail"} today.${then} A low number is good: with a good brief, you seldom need the mail itself.`;
}

/** The days since your first day on which you did not open Iris, or "". */
export function away(m: Measures): string {
  // Today is not over, so it is no such day.
  const days = since(m, bars(m)).slice(0, -1).filter((b) => b.opens === null).map((b) => monthDay(b.day));
  if (days.length > 3) return `On ${days.length} of these days you did not open Iris.`;
  return days.length ? `On ${days.join(", ").replace(/, (?=[^,]*$)/, " and ")} you did not open Iris.` : "";
}

/** The rows about you, and the technical ones. A row says in words that it misses its target. */
export function split(m: Measures): { you: Row[]; technical: Row[] } {
  // The new look says "dangerous mail". The mail of an account can be at Outlook or at another server too, not only at Gmail.
  const say = (text: string) => text.replaceAll("hostile", "dangerous").replaceAll("Gmail", "your mail server");
  const miss = (r: Row) => (r.tone === "missed" ? " It misses the target." : "");
  const all = rows(m, (day) => monthDay(day)).map((r) => ({ ...r, name: say(r.name), detail: say(r.detail) + miss(r) }));
  const yours = (r: Row) => /^(Days|Changes) /.test(r.name);
  const { perDay, days } = average(m);
  const used = days ? `On the ${days === 1 ? "day" : `${days} days`} of the bars on which you used Iris.` : "No use on the days of the bars.";
  const mean: Row = { name: "Mails that you opened a day", value: days ? perDay : "Not yet", detail: `${used} Lower is better.`, tone: "flat" };
  return { you: [mean, ...all.filter(yours)], technical: all.filter((r) => !yours(r)) };
}
