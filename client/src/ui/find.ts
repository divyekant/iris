// What Find shows for the words that the person typed: from the answers of the engine to the rows
// of the list (docs/specs/2026-12-25-new-look.md, "Find").
import { access } from "../access.svelte.ts";
import { today } from "../act";
import { get, type AskSource, type Item, type JobPage, type Matter, type Page, type Summary } from "../api";
import { unexpired } from "../format";
import { parts, type Turn } from "../ask.svelte.ts";
import type { Watch } from "../watches";
import { job } from "./activity";
import { came, question, row, type Thing } from "./brief";
import { firm, sender } from "./mail";
import { byMail, dated, listed, type Mailed } from "./mailed";
import { ago, suggests } from "./say";
import { thing } from "./shelves";
import type { Suspects } from "./suspect.svelte.ts";
import { items as count } from "./topic";

const STARTS = "when what where who whose whom how why which did does do is are am can could was were will would shall should has have had".split(" ");
const START = new RegExp(`^(${STARTS.join("|")})(n?['’][a-z]{1,2})?\\s`, "i");
/** Iris answers a question first, and Enter asks it. The person does not choose between a search and a question. */
export const isQuestion = (text: string): boolean => /\?\s*$/.test(text) || START.test(text.trim());

// These words are in a question, and they say nothing about the mail. Each word that starts a question is one of them.
const SMALL = new Set([
  ...STARTS,
  ..."a about all an and any ask at be been by find for from get give he her his i if in it its last list mail mails email emails many me much must my need new next of on or our say says send sent she show tell that the their there they this to up we with you your".split(" "),
]);
const FILTER = /(^|\s)(from|to|after|before|label|form):/;

const INSIDE = /[\p{L}\p{N}\p{M}]$/u;
/**
 * What the engine searches for: the text as it is, and of a question the words that say what it is about. The person
 * can still type the last word only while the text ends with it. Else a space at the end says that it is complete.
 */
export function wanted(text: string): string {
  if (!isQuestion(text)) return text;
  const words = (text.match(/([a-z]+:)?"[^"]*"|\S+/g) ?? []).flatMap((part) => {
    // The person wrote quotes and filters on purpose. Only the end of the sentence is not a part of them.
    if (part.includes('"')) return part;
    if (FILTER.test(part)) return part.replace(/[?!.,;]+$/, "");
    const words = part.split(/[?!.,;:]+/).filter((word) => !/n['’]t$/i.test(word));
    // "When's Dana's flight": the end after the mark is a word for the engine, and no mail has to have it.
    return words.map((word) => word.replace(/['’](s|re|ll|ve|d|m)$/i, "")).filter((word) => word && !SMALL.has(word.toLowerCase()));
  });
  const last = words.at(-1);
  if (!last) return "";
  const typed = text.endsWith(last) && !INSIDE.test(text.slice(0, -last.length));
  return words.join(" ") + (typed ? "" : " ");
}

/**
 * The answer of `GET /api/search`: the newest mail first. `hostile` has the IDs of the dangerous ones. `watch` is the watch
 * that waits for the same search. `said` has the sentence with the words, by the ID of its mail. `things` and `jobs` are
 * what the person has with these words, the newest first.
 */
export type Hits = { messages: Summary[]; hostile?: string[]; watch?: string | null; said?: Record<string, string>; things?: Page; jobs?: JobPage };
/** How many mails Find shows first, and how many the engine gives at most. */
export const FIRST = 12;
export const MOST = 200;
/** How many topics, jobs and things together stand beside so many mails. */
export const beside = (rows: number): number => Math.ceil((rows * 5) / FIRST);

/** The row of a mail. A dangerous mail says so, and shows its address, because its name proves nothing. */
export function mailRow(mail: Summary, bad = false, now = new Date()): Thing {
  const who = sender(mail.from, mail.labels.includes("SENT"), bad, firm(mail));
  return {
    id: mail.id,
    title: mail.subject || "(no subject)",
    sub: [who.name, ago(mail.received, now)].filter(Boolean).join(", "),
    face: bad ? { ...who.face, tone: "new" } : who.face,
    chip: bad ? { text: "Dangerous", tone: "bad" } : undefined,
  };
}

/** The row of a mail that a search found. The sentence with the words says why, so it is in quotes: it is of the mail, and not of Iris. */
export function hit(mail: Summary, hits: Pick<Hits, "hostile" | "said">, now = new Date()): Thing {
  const bad = !!hits.hostile?.includes(mail.id);
  const said = !bad && hits.said?.[mail.id];
  return { ...mailRow(mail, bad, now), ...(said && { note: `“${said}”` }) };
}

/** What the person has with these words: the jobs, and then the things to do, the receipts and the alerts. A code that is over is not there. */
export function kept({ jobs, things }: Hits, now = new Date()): Thing[] {
  const work = jobs?.jobs.map((j) => (j.state === "needs_you" ? question(j, now) : job(j, jobs, now))) ?? [];
  const items = things ? unexpired(listed(things), now) : [];
  // A row of the full list "Done" stands under that word. Here, the row says it.
  return [...work, ...items.map((i) => ({ ...thing(i, things!.mailed ?? {}, now), ...(i.status === "done" && { chip: { text: "Done" } }) }))];
}

/**
 * The rows of a search. The first mail is what Enter opens. Some of `others` (the topics, the jobs and the things) come next,
 * so that a long list of mails does not hide them. "Show more" (`rows`) puts the next of them, and the next mails, below: no row moves.
 */
export function laid(mails: Thing[], others: Thing[], rows: number): Thing[] {
  const out = mails.slice(0, 1);
  for (let [last, n] = [0, FIRST]; ; [last, n] = [n, Math.min(MOST, n * 4)]) {
    out.push(...others.slice(last && beside(last), beside(n)), ...mails.slice(last || 1, n));
    if (n >= rows) return out;
  }
}

/**
 * The next answer for the same words, after "Show more". What the person sees (`stood`, from the answer `before`) comes
 * first, so no row goes away: new mails can push an older one behind the end of `next`. A row that `next` has takes all
 * its data from there, and only the other rows keep their old data. A list has at most `most` mails.
 */
export function joined(next: Hits, before: Hits, stood: string[], most: number): Hits {
  const fresh = new Set([...next.messages, ...(next.things?.items ?? []), ...(next.jobs?.jobs ?? [])].map((t) => t.id));
  const stays = (id: string) => stood.includes(id) && !fresh.has(id);
  const old = <T>(by: Record<string, T> = {}): Record<string, T> => Object.fromEntries(Object.entries(by).filter(([id]) => stays(id)));
  const all = <T extends { id: string }>(now: T[] = [], was: T[] = []): T[] => {
    const seen = was.filter((t) => stood.includes(t.id)).map((t) => now.find((n) => n.id === t.id) ?? t);
    return [...seen, ...now.filter((n) => !seen.includes(n))];
  };
  const [things, jobs] = [next.things ?? before.things, next.jobs ?? before.jobs];
  // The keys of `duplicates` are other things. A row reads only the values.
  const again = Object.values(before.things?.duplicates ?? {}).flat().filter(stays);
  return {
    ...next,
    messages: all(next.messages, before.messages).slice(0, most),
    hostile: [...(next.hostile ?? []), ...(before.hostile ?? []).filter(stays)],
    said: { ...old(before.said), ...next.said },
    things: things && {
      next: things.next,
      items: all(next.things?.items, before.things?.items),
      duplicates: { ...next.things?.duplicates, "": again },
      mailed: { ...old(before.things?.mailed), ...next.things?.mailed },
    },
    jobs: jobs && {
      next: jobs.next,
      jobs: all(next.jobs?.jobs, before.jobs?.jobs),
      sessions: { ...old(before.jobs?.sessions), ...next.jobs?.sessions },
      away: { ...old(before.jobs?.away), ...next.jobs?.away },
    },
  };
}

/** The rows with those of `before` first, each in its place. What came since then, such as a new job, stands below them. */
export function steady(rows: Thing[], before: string[]): Thing[] {
  const stay = before.flatMap((id) => rows.find((t) => t.id === id) ?? []);
  return [...stay, ...rows.filter((t) => !stay.includes(t))];
}

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The topics with each of these words in the title. As in the mail, only the word that the person still types can be the start of a longer one. A topic has no sender and no date, so a filter finds none. A topic that Iris suggests is a question, as in the list of the topics. */
export function topics(all: Matter[], text: string): Thing[] {
  const words = FILTER.test(text) ? [] : plain(text);
  if (!words.length) return [];
  const fits = all.filter((m) => {
    const title = plain(m.title);
    return words.every((word, i) => title.some((t) => t === word || (i === words.length - 1 && INSIDE.test(text) && t.startsWith(word))));
  });
  return fits.map((m) => ({ id: m.id, title: m.status === "proposed" ? suggests(m) : m.title, sub: `${count(m.items.length)}${m.status === "proposed" ? " that can belong together" : ""}`, face: { icon: "topic", square: true } }));
}

/** One thing for each conversation, the first one. A code or an alert that is over is not there: its time is over, or somebody ended it. */
function single(items: Item[], now: Date): Item[] {
  const seen = new Set<string>();
  return unexpired(items, now).filter((item) => {
    if (item.form === "signal" && item.status !== "active") return false;
    const thread = item.thread ?? (item.sources.find((s) => s.role === "origin") ?? item.sources[0])?.thread ?? item.id;
    return !seen.has(thread) && seen.add(thread);
  });
}

/** The rows of the newest things, one for each conversation. */
export const lately = (items: Item[], now = new Date(), most = 5): Thing[] => single(items, now).slice(0, most).map((item) => row(item, now));

/**
 * The newest things of the engine, as many as `lately` needs, and as many again for the codes that end. The engine
 * gives the things by their first mail, and one long conversation can fill a page. So the conversations with the newest
 * replies come from a list of their own.
 */
export async function newest(most = 5): Promise<Item[]> {
  const talks = get<Page>(`items?form=conversation&sort=latest&limit=${most}`);
  talks.catch(() => {});
  let all: Item[] = [];
  let next: string | null = "";
  const mailed: Mailed = {};
  // shortcut: Iris looks at the newest 630 things only, so that a mailbox with thousands of old codes opens as fast.
  // Read more when a mailbox shows fewer than 5 rows.
  for (let page = 0; page < 4 && next !== null && all.length < most; page += 1) {
    const got: Page = await get<Page>(`items?limit=${page ? 200 : 30}${next && `&before=${encodeURIComponent(next)}`}`);
    all = single([...all, ...got.items], new Date());
    Object.assign(mailed, got.mailed);
    next = got.next;
  }
  const things = [...new Map([...all.slice(0, 2 * most), ...(await talks).items].map((item) => [item.id, item])).values()];
  return byMail(things, mailed).map((item) => dated(item, mailed));
}

/** A day in a sentence: "today", "yesterday", "Nov 12". */
export function dayWord(value: string | null, now = new Date()): string {
  const day = value ? ago(today(new Date(value), access.zone), now) : "";
  return day === "Today" || day === "Yesterday" ? day.toLowerCase() : day;
}

/** The row of a watch: what Iris watches for, and since when, or when the mail came. Then the row has the face of the sender, as its page and the row in the brief. */
export function watchRow({ id, text: title, state, message, arrived, created }: Watch, now = new Date(), suspects?: Suspects): Thing {
  // The day of the mail, and the day when Iris found it only for a mail that is gone.
  const sub = state === "arrived" ? `The mail came ${dayWord(message ? message.received : arrived, now)}`.trim() : `Since ${dayWord(created, now)}`;
  if (!message) return { id, title, sub, face: { icon: "bell", square: true } };
  const row = came(message, now, suspects);
  // The words of the watch are no warning. So the row of a dangerous mail has its address, as in the brief.
  return { id, title, ...row, sub: suspects?.has(message.id) ? row.sub : sub };
}

/** What a watch finds. It takes the words as they are, but the search takes "vis" for "visa" too, so the row says it. */
export function watchHint(text: string): string {
  // A filter has its own rule. What stands beside it are words, as the engine reads them.
  const beside = text.replace(/(^|\s)(from|to|after|before|label|form):("[^"]*"?|\S*)/g, " ");
  const words = plain(beside);
  if (!words.length) return "One notice, in your brief";
  if (beside !== text || text.includes('"')) return "One notice, for full words only";
  return `One notice, for the full ${words.length === 1 ? "word" : "words"} “${text.trim()}”`;
}

/** A piece of an answer: words, and the mails that say it. `last` is the last word, which stays on one line with its marks. */
export type Piece = { text: string; last: string; marks: AskSource[] };
/** The answer in pieces. The engine writes "at 11:05 [1]." and the mark stands after the point: "at 11:05. 1". */
export function saying(answer: string, from: AskSource[]): Piece[] {
  const out: Piece[] = [];
  for (const part of parts(answer, from)) {
    const piece = out.at(-1);
    if ("source" in part) {
      if (piece) piece.marks.push(part.source);
      else out.push({ text: "", last: "", marks: [part.source] });
      continue;
    }
    const end = piece ? (/^[.,;:!?]+/.exec(part.text)?.[0] ?? "") : "";
    if (piece) piece.text += end;
    if (part.text.length > end.length) out.push({ text: part.text.slice(end.length), last: "", marks: [] });
  }
  for (const piece of out) {
    if (piece.marks.length) piece.last = /\S{1,24}$/.exec(piece.text)?.[0] ?? "";
    piece.text = piece.text.slice(0, piece.text.length - piece.last.length);
  }
  return out;
}

/** The mails of all answers, one time each, in the order that the person asked. The place in this list, from 1, is the number of its mark. A stranger can write words that mislead an answer, so the mail says who it is from. */
export function sources(turns: Turn[], now = new Date()): { id: string; title: string; sub: string }[] {
  const mails = new Map([...turns].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).flatMap((t) => t.answer?.sources ?? []).map((s) => [s.message.id, s]));
  return [...mails.values()].map(({ message, stranger }) => {
    const { id, title, sub } = mailRow(message, false, now);
    return { id, title, sub: `${sub}${stranger ? ". You do not know this sender" : ""}` };
  });
}
