// The start of a job: the form that the person fills in, the program that they chose, and the day that the goal names.
import { plus, today } from "../act";
import { access } from "../access.svelte.ts";

const WEEK = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
/** These words can move a day by some weeks, from each place in the goal: "Friday in two weeks", "Friday after next", "last week on Friday". */
const FAR = /(?<![\p{L}\p{N}])(?:weeks?|wks?|weekends?|fortnights?|months?|years?|days|after\s+next|from\s+now)(?![\p{L}\p{N}])/iu;
/** Before a day, these say that it is not the next one, or not the end: "last Friday", "since May 1". "Next Friday" can be two days. */
const OTHER = "last|past|previous|prior|next|following|every|each|other|since|after|from|first|second|third|fourth|fifth";
const SAID = new RegExp(`(?<![\\p{L}\\p{N}])((?:${OTHER})\\s+(?:the\\s+)?)?(?:(today|tonight)|(tomorrow)|(${WEEK.join("|")})|(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?|(\\d{1,2})(?:st|nd|rd|th|\\.)?\\s+(?:of\\s+)?(${MONTH}))(?![\\p{L}\\p{N}])(?:\\.?,?\\s+(?:of\\s+|in\\s+)?(\\d{4}(?![\\p{L}\\p{N}])|['’]\\d\\d|(?:next|last|after|from)(?![\\p{L}\\p{N}])))?`, "giu");

/**
 * The one day that a goal names, as `YYYY-MM-DD`: "today", "Friday", "December 1", "1 Dec". A weekday or a date is the next one
 * from today on, and a year in the words counts. With two different days, with none, or with words that can mean another day ("last Friday", "Friday in two weeks"), it gives nothing. The page asks before it becomes the due day, so
 * this does not need to know what the day means.
 */
export function dayIn(goal: string, now = new Date(), zone: string | null | undefined = access.zone): { said: string; day: string } | undefined {
  if (FAR.test(goal)) return undefined;
  const start = today(now, zone);
  const all = [...goal.matchAll(SAID)].flatMap((m) => {
    const [said, other, one, next, week, monthA, dayA, dayB, monthB, more] = m;
    // "The Friday after", "Dec 1 '27": the words say which one, and this does not read them.
    if (other || (more && !/^\d{4}$/.test(more))) return [{ said, day: "" }];
    const near = one ? 0 : next ? 1 : week ? (WEEK.indexOf(week.toLowerCase()) - plus(start, 0).weekday + 7) % 7 : undefined;
    if (near !== undefined) {
      const day = plus(start, near).date;
      // "Friday, 2027" is another Friday. "Friday, 2400 EUR" is not a year.
      const year = Math.abs(Number(more ?? 0) - Number(start.slice(0, 4))) <= 20 ? more : undefined;
      return [{ said: (one ?? next ?? week)!, day: !year || day.startsWith(year) ? day : "" }];
    }
    const month = MONTHS.indexOf((monthA ?? monthB).slice(0, 3).toLowerCase()) + 1;
    const date = `-${`${month}`.padStart(2, "0")}-${(dayA ?? dayB).padStart(2, "0")}`;
    // February 29 can be 8 years away.
    const from = Number(more ?? start.slice(0, 4));
    for (let y = from, last = more ? from : from + 8; y <= last && y <= Number(start.slice(0, 4)) + 8; y++) {
      const day = `${`${y}`.padStart(4, "0")}${date}`;
      if (day >= start && plus(day, 0).date === day) return [{ said, day }];
    }
    return more ? [{ said, day: "" }] : [];
  });
  return new Set(all.map((d) => d.day)).size === 1 && all[0].day ? all[0] : undefined;
}

/** What the person wrote for a new job, and did not start. */
export type Form = {
  goal: string;
  /** A day as `YYYY-MM-DD`. Undefined: the person did not choose. */
  due?: string;
  /** Undefined: Iris, as usual. "": the person must say it. */
  who?: string;
  /** The person chose `who`. */
  picked?: boolean;
  /** USD, as the person wrote it. */
  limit?: string;
  /** The engine starts one job for this, also when the person sends it twice. */
  request: string;
  /** The due moment of the first request, until the person picks another day. */
  until?: string | null;
  /** A request went out, and the engine did not say no. These are its mails, or none for typed words. */
  asked?: string[];
  /** The job that the engine made for this form. Its start did not end. */
  made?: string;
  /** The words and the day (`markOf`) that this request sent first. */
  sent?: string;
  /** The words and the day (`markOf`) that the person saw in a job of this request, when the job is not as they chose. Other words make another job. */
  shown?: string;
};
function parsed(storage: () => Storage, key: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(storage().getItem(key) ?? "null");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    // The browser gives no storage, or somebody changed the text.
    return undefined;
  }
}
function put(storage: () => Storage, key: string, value: unknown): void {
  try {
    if (value === undefined) storage().removeItem(key);
    else storage().setItem(key, JSON.stringify(value));
  } catch {
    // Without a storage, the form and the program stay until the page loads again.
  }
}
export const markOf = (goal: string, due: string): string => `${due} ${goal}`;
const FORM = (page: string) => `iris.job.${page}`;
const text = (v: unknown): v is string => typeof v === "string";
const maybe = (v: unknown): v is string | undefined => v === undefined || text(v);
/** The programs of the form. A name from the browser goes into a command for the Terminal, so no other text gets there. */
const isProgram = (v: unknown): v is string => v === "claude-code" || v === "codex";
/** The form of `page` from before a reload. Somebody can change what the browser keeps, so each part has its check. */
export function formOf(page: string): Form | undefined {
  const { goal, due, who: kept, picked, limit, request, asked, made, until, shown, sent } = parsed(() => sessionStorage, FORM(page)) ?? {};
  if (!text(goal) || !request || !text(request) || !maybe(due) || (kept !== undefined && kept !== "" && kept !== "iris" && !isProgram(kept)) || !maybe(limit) || !maybe(shown) || !maybe(sent)) return undefined;
  // An older Iris kept Claude Code here by itself when it had no key, so nobody knows if the person chose it. They say it
  // again. A form that went out keeps who it went out for.
  const who = kept === "claude-code" && picked !== true && sent === undefined ? "" : kept;
  return { goal, due, who, picked: picked === true || undefined, limit, request, shown, sent, asked: Array.isArray(asked) && asked.every(text) ? asked : undefined, made: text(made) && /^j-\d+$/.test(made) ? made : undefined, until: until === null || text(until) ? until : undefined };
}
export const keepForm = (page: string, form?: Form): void => put(() => sessionStorage, FORM(page), form);

const PROGRAMS = "iris.job.programs";
// A browser that gives no storage has the choices of this page load.
const chosen: Record<string, string> = {};
/** The program that the person chose for a job, or "". */
export const programOf = (job: string): string => ((name) => (isProgram(name) ? name : ""))(chosen[job] ?? parsed(() => localStorage, PROGRAMS)?.[job]);
/** The engine knows the program only after its first start. The browser keeps the last 20 choices. */
export function keepProgram(job: string, name: string): void {
  chosen[job] = name;
  const { [job]: _, ...rest } = parsed(() => localStorage, PROGRAMS) ?? {};
  put(() => localStorage, PROGRAMS, Object.fromEntries([...Object.entries(rest), [job, name]].slice(-20)));
}
