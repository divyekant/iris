// The days that a text names. Iris can choose a day that no mail names, and the person must see that
// before the mail leaves. This finds words to compare. It does not read them as dates.
const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAY = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:" +
    "today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day" +
    `|(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:st|nd|rd|th|\\.)?\\s+(?:of\\s+)?(?:${MONTHS})` +
    "|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}" +
    ")(?![\\p{L}\\p{N}])",
  "giu",
);

/** One form for each way to write a day: "Nov. 20th" and "20 November" are "nov 20". */
function form(day: string): string {
  const [, month] = new RegExp(`(${MONTHS})`, "i").exec(day) ?? [];
  const number = /\d{1,2}/.exec(day);
  return month && number ? `${month.slice(0, 3)} ${Number(number[0])}`.toLowerCase() : day.toLowerCase();
}

/** The days that `text` names and no text of `known` names, as `text` writes them. Each one comes once. */
export function newDays(text: string, known: readonly string[]): string[] {
  const seen = new Set(known.flatMap((t) => t.match(DAY) ?? []).map(form));
  return (text.match(DAY) ?? []).filter((day) => !seen.has(form(day)) && seen.add(form(day)));
}
