// The full lists of Find: To do, Conversations, Alerts and To read. A list is a few shelves, and a
// shelf is one group of rows. This file says what stands on each shelf, and reads it from the engine
// (docs/specs/2026-12-25-new-look.md, "Find").
import { get, type Brief, type Item, type Page } from "../api";
import { unexpired } from "../format";
import { back, bundle, dueTime, row, type Thing } from "./brief";
import { AGAIN, byMail, dated, listed, mailDate, type Listed, type Mailed } from "./mailed";
import { ago } from "./say";

/** How many rows a shelf shows first. */
export const FIRST = 12;
/** How many things one answer of the engine has. */
const PAGE = 100;
/** The most things of one state that Iris reads for a list, so that a mailbox of many years opens as fast as a new one. */
// shortcut: the engine has no order by the date of a thing. Read page after page when it has one.
export const MOST = 1000;
const WEEK = 7 * 86_400_000;

type Shelf = {
  /** Fixed words of Iris. */
  title: string;
  /** The things with these statuses, the newest mail first. */
  of: string[];
  keep?: (item: Item, now: Date) => boolean;
  /** Another order than the newest mail first. It needs all things of the status. */
  order?: (item: Item) => number;
  /** What is over: one quiet line until the person opens it. */
  fold?: boolean;
  /** The things of the last 7 days stand here, and the older ones on a shelf of their own with this title. */
  older?: string;
};
type List = { form: Item["form"]; none: string; shelves: Shelf[] };

/** The engine can still say "active" some time after the time of a code. */
const over = (item: Item, now: Date) => !unexpired([item], now).length;

export const LISTS: Record<string, List> = {
  todo: {
    form: "commitment",
    none: "You have nothing to do, and you wait for nobody.",
    shelves: [
      { title: "For you", of: ["open"], keep: (i) => i.direction === "you_owe", order: dueTime },
      { title: "You wait for", of: ["open"], keep: (i) => i.direction !== "you_owe", order: dueTime },
      { title: "Later", of: ["deferred"], order: (item) => dueTime({ ...item, due: { date: item.deferred_until } }) },
      { title: "Done", of: ["done", "declined", "cancelled"] },
    ],
  },
  conversations: {
    form: "conversation",
    none: "You have no conversations yet.",
    // The engine calls a conversation quiet after some days with no mail. When it is your turn, it still waits for you.
    shelves: [
      { title: "Your turn", of: ["active", "quiet"], keep: (i) => !!i.your_turn },
      { title: "Quiet", of: ["active", "quiet"], keep: (i) => !i.your_turn },
      { title: "Muted", of: ["muted"], fold: true },
    ],
  },
  alerts: {
    form: "signal",
    none: "You have no alerts.",
    shelves: [{ title: "This week", of: ["active"], older: "Earlier" }, { title: "Over", of: ["used", "dismissed", "expired", "active"], keep: (i, now) => i.status !== "active" || over(i, now), fold: true }],
  },
  reading: {
    form: "feed",
    none: "You have nothing to read.",
    // The brief gives what a rule puts together, under "Grouped". It is not in "New" (`read`).
    shelves: [{ title: "New", of: ["new"] }, { title: "Read before", of: ["read", "skipped"], fold: true }],
  },
};

type Bundles = NonNullable<Brief["bundles"]>;
/** A shelf with all things that Iris read for it, in their order. The first `most` of them are the rows, and one more says that there are more. */
export type Shown = { title: string; items: Item[]; most: number; fold: boolean; /** Rows that are no items. */ things?: Thing[] };
/** `mailed`: the day when the mail of each thing arrived. `bundles`: what the rules put together when Iris read the list, and `together`: the IDs of the letters of them that Iris read. `moving`: a thing can be missing, because it moved while Iris read. `many`: the rows need more things than `MOST`. */
export type Answer = { shelves: Shown[]; mailed: Mailed; bundles: Bundles; together: string[]; moving?: boolean; many?: boolean };

/** Reads one page of the engine, or the groups of the brief. */
type Ask = <T = Page>(path: string) => Promise<T>;
const BRIEF = "brief";
const look = async (path: string): Promise<unknown> => (path === BRIEF ? ((await get<Brief>(path)).bundles ?? []) : get(path));

/** The things of one status, the newest mail first, page after page until `enough` or `MOST`. `many`: the rows need more than that. The dates go to `mailed`. */
async function pull(ask: Ask, form: string, status: string, mailed: Mailed, enough: (all: Item[]) => boolean, many: () => void): Promise<Item[]> {
  const all = new Map<string, Item>();
  const path = `items?form=${form}&status=${status}&limit=${PAGE}${form === "conversation" ? "&sort=latest" : ""}`;
  let next: string | null = "";
  for (;;) {
    const page: Page = await ask(path + (next && `&before=${encodeURIComponent(next)}`));
    for (const item of listed(page)) all.set(item.id, item);
    Object.assign(mailed, page.mailed);
    next = page.next;
    const items = [...all.values()];
    if (next === null || enough(items)) return items;
    if (all.size >= MOST) {
      many();
      return items;
    }
  }
}

/**
 * Read the list `name`. `rows` says how many rows each shelf shows.
 *
 * A list comes from many answers, and a thing can go from one to another between them: new mail moves a conversation to
 * the first page, and a done thing is open again. So Iris asks for each answer a second time. When all are the
 * same as before, nothing moved, and no thing is missing. Else it reads the list again. A mailbox that never
 * stands still, such as in the first copy, gives the third list, and `moving` says that a thing can be missing.
 * `old` is the list that the person sees now. With groups of letters, Iris reads "New" at least as far as its rows.
 */
export async function read(name: string, rows: Record<string, number>, now = new Date(), old?: Answer): Promise<Answer> {
  for (let turn = 1; ; turn += 1) {
    const got = new Map<string, Promise<unknown>>();
    // Two shelves can need the same page. Both get the same answer.
    const answer = await put(name, rows, now, old, <T>(path: string) => (got.get(path) ?? got.set(path, look(path)).get(path)) as Promise<T>);
    const same = await Promise.all([...got].map(async ([path, was]) => JSON.stringify(await look(path)) === JSON.stringify(await was)));
    const moving = !same.every(Boolean);
    if (!moving) return answer;
    if (turn === 3) return { ...answer, moving: true };
  }
}

/** One try to put the list together. */
async function put(name: string, rows: Record<string, number>, now: Date, old: Answer | undefined, ask: Ask): Promise<Answer> {
  const { form, shelves } = LISTS[name];
  const mailed: Mailed = {};
  // A thing stands on the first shelf that has it. So the shelves come one after the other, and each one reads on until
  // it has its rows without the things of the shelves above.
  const above = new Set<string>();
  // What a rule puts together is one row, also when it has other things than letters: the brief shows it as reading too.
  const bundles = name === "reading" ? await ask<Bundles>(BRIEF) : [];
  const grouped = (item: Item) => item.status === "new" && item.attention?.state === "bundled" && bundles.some((b) => b.rule === item.attention?.rule);
  const together = new Set<string>();
  const most = (title: string) => rows[title] ?? FIRST;
  let full = false;
  const many = () => (full = true);
  // New letters can come before the rows that the person sees. Only a read as far as these rows says which ones a rule has now.
  const last = old && bundles.length ? Math.min(...letters(old).map((i) => Date.parse(mailDate(i, old.mailed)))) : Infinity;
  const passed = (status: string, all: Item[]) => status !== "new" || !all.length || Date.parse(mailDate(all[all.length - 1], mailed)) < last;

  /** Two shelves of one status. The engine gives the newest mail first, so the first shelf is complete when the second one has its rows. */
  const byWeek = async (status: string, title: string, older: string): Promise<Shown[]> => {
    const past = (item: Item) => Date.parse(mailDate(item, mailed)) <= now.getTime() - WEEK;
    const mine = (items: Item[]) => items.filter((i) => !over(i, now));
    const all = mine(await pull(ask, form, status, mailed, (items) => mine(items).filter(past).length > most(older), many));
    for (const { id } of all) above.add(id);
    const sorted = byMail(all, mailed);
    return [
      { title, items: sorted.filter((i) => !past(i)), most: most(title), fold: false },
      { title: older, items: sorted.filter(past), most: most(older), fold: false },
    ];
  };

  const one = async ({ title, of, keep = () => true, order, fold = false, older }: Shelf): Promise<Shown[]> => {
    if (older) return byWeek(of[0], title, older);
    const mine = (all: Item[]) => {
      for (const item of all) if (grouped(item)) together.add(item.id);
      return all.filter((i) => keep(i, now) && !above.has(i.id) && !together.has(i.id));
    };
    const from = of.map(async (status) => mine(await pull(ask, form, status, mailed, (all) => !order && mine(all).length > most(title) && passed(status, all), many)));
    let items = [...new Map((await Promise.all(from)).flat().map((i) => [i.id, i])).values()];
    if (order) {
      // Two things with no date are both at the end: Infinity - Infinity is no number.
      items.sort((a, b) => (order(a) === order(b) ? 0 : order(a) - order(b)));
    } else items = byMail(items, mailed);
    for (const { id } of items) above.add(id);
    return [{ title, items, most: most(title), fold }];
  };

  const shown: Shown[] = [];
  for (const shelf of shelves) shown.push(...(await one(shelf)));
  if (name === "reading") {
    // What the rules of the person put together stands before what is over.
    const title = "Grouped";
    shown.splice(shown.findIndex((s) => s.fold), 0, { title, items: [], things: bundles.filter((b) => b.count).map(bundle), most: most(title), fold: false });
  }
  return { shelves: shown, mailed, bundles, together: [...together], many: full };
}

/** The time of a code can end while the list is open. Then it goes to the shelf of what is over, to its place by the date of its mail. */
function ended({ shelves, mailed }: Answer, now: Date): Shown[] {
  const gone = shelves.flatMap((s) => (s.fold ? [] : s.items.filter((i) => i.form === "signal" && over(i, now))));
  if (!gone.length) return shelves;
  const at = (item: Item) => Date.parse(mailDate(item, mailed));
  return shelves.map((s) => {
    if (!s.fold) return { ...s, items: s.items.filter((i) => !gone.includes(i)) };
    // The rows that are there keep their order.
    const items = [...s.items];
    for (const code of byMail(gone, mailed)) {
      const next = items.findIndex((i) => at(i) < at(code));
      items.splice(next < 0 ? items.length : next, 0, code);
    }
    return { ...s, items };
  });
}

/** The new letters that the person sees as rows. */
const letters = ({ shelves }: Answer): Item[] => shelves.flatMap((s) => s.items.slice(0, s.most)).filter((i) => i.form === "feed" && i.status === "new");

/**
 * A group has other letters now. The engine names 20 letters of a group at most, so a group can look the same with
 * other ones. Then a letter that stood as a row is in a group, or one that was in a group is new on a shelf. A letter
 * that somebody read since is no reason.
 */
function regrouped(old: Answer, fresh: Answer): boolean {
  // The words of a thing can change, and the group is still the same.
  const same = ({ bundles }: Answer) => JSON.stringify(bundles.map((b) => [b.rule, b.count, b.items.map((i) => i.id).sort()]));
  if (same(old) !== same(fresh)) return true;
  if (!old.bundles.length) return false;
  const free = fresh.shelves.flatMap((s) => s.items).filter((i) => i.status === "new");
  return letters(old).some((i) => fresh.together.includes(i.id)) || free.some((i) => old.together.includes(i.id));
}

/**
 * The list with more rows on one shelf, from a newer answer. Each row that the person sees keeps its place, also when
 * its thing changed since. The new rows go to the end of their shelf, and no other shelf gets a row.
 *
 * When a rule put other things together since, a letter can be on another shelf now. Then the shelves fit together
 * only in the newer answer, so the press shows that one.
 */
export function grown(old: Answer, fresh: Answer, title: string, now = new Date()): Answer {
  const mine = fresh.shelves.find((s) => s.title === title);
  if (regrouped(old, fresh)) return fresh;
  const before = ended(old, now);
  const seen = new Set(before.flatMap((s) => s.items.slice(0, s.most).map((i) => i.id)));
  const added = mine?.items.filter((i) => !seen.has(i.id)) ?? [];
  const shelves = before.map((s) => {
    // A thing that is on this shelf now is not one of the next rows of another shelf.
    if (s.title !== title) return { ...s, items: s.items.filter((i) => !added.some((a) => a.id === i.id)) };
    return { ...s, items: [...s.items.slice(0, s.most), ...added], things: mine?.things ?? s.things, most: mine?.most ?? s.most };
  });
  return { ...old, moving: fresh.moving, many: fresh.many, shelves, mailed: { ...fresh.mailed, ...old.mailed } };
}

const ENDS: Record<string, string> = { declined: "You said no", cancelled: "Not needed" };
/** The row of a thing on its shelf. */
function thing(item: Listed, mailed: Mailed, now: Date): Thing {
  // The mark has a line of its own, so the row keeps its person, its day and its chip.
  if (item.again) return { ...thing({ ...item, again: false }, mailed, now), note: AGAIN };
  if (item.status === "deferred") return { ...row(item, now), chip: back(item.deferred_until ?? "", now) };
  const it = row(dated(item, mailed), now);
  if (item.form === "signal" && !it.code) return { ...it, sub: [it.sub, ago(mailDate(item, mailed), now)].filter(Boolean).join(", ") };
  // A date that is over says nothing about a thing that is over.
  if (item.form === "commitment" && item.status !== "open") return { ...it, chip: ENDS[item.status] ? { text: ENDS[item.status] } : undefined };
  return it;
}

export type Group = { title: string; things: Thing[]; more: boolean; fold: boolean };
/** The groups of a list, from its shelves. An empty one is not there. */
export const groups = (answer: Answer, now = new Date()): Group[] =>
  ended(answer, now)
    .map(({ title, items, things, most, fold }) => ({
      title,
      things: (things ?? items.slice(0, most).map((item) => thing(item, answer.mailed, now))).slice(0, most),
      more: (things ?? items).length > most,
      fold,
    }))
    .filter((g) => g.things.length);
