// The days that a text names. Iris can choose a day that no mail names, and the person must see that
// before the mail leaves. This finds words to compare. It does not read them as dates.
const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const YEAR = ",?\\s+(?:19|20)\\d{2}";
const DAY = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:" +
    "today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day" +
    `|(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:${YEAR})?|\\d{1,2}(?:st|nd|rd|th|\\.)?\\s+(?:of\\s+)?(?:${MONTHS})(?:\\.?${YEAR})?` +
    "|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}" +
    ")(?![\\p{L}\\p{N}])",
  "giu",
);

/** One form for each way to write a day, and its year: "Nov. 20th, 2026" and "20 November 2026" are "nov 20" of "2026". */
function form(day: string): [day: string, year: string] {
  const [, month] = new RegExp(`(${MONTHS})`, "i").exec(day) ?? [];
  const number = /\d{1,2}/.exec(day);
  return month && number ? [`${month.slice(0, 3)} ${Number(number[0])}`.toLowerCase(), /\d{4}$/.exec(day)?.[0] ?? ""] : [day.toLowerCase(), ""];
}

/** The days that `text` names and no text of `known` names, as `text` writes them. Each one comes once. A year that no text of `known` gives makes another day. */
export function newDays(text: string, known: readonly string[]): string[] {
  const seen = known.flatMap((t) => t.match(DAY) ?? []).map(form);
  return (text.match(DAY) ?? []).filter((name) => {
    const [day, year] = form(name);
    return !seen.some(([d, y]) => d === day && (!year || y === year)) && seen.push([day, year]);
  });
}
