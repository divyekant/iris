// The full lists of Find: To do, Conversations, Alerts and To read. A list is a few shelves, and a
// shelf is one group of rows. The engine says what stands on each shelf, and in which order
// (`GET /api/lists/{name}`, docs/specs/2026-12-25-new-look.md, "Find").
import { get, type Bundle, type FullList, type Item } from "../api";
import { unexpired } from "../format";
import { back, bundle, row, type Thing } from "./brief";
import { AGAIN, byMail, dated, listed, mailDate, type Listed, type Mailed } from "./mailed";
import { ago } from "./say";

/** How many rows a shelf shows first. */
export const FIRST = 12;
/** The rows of a shelf after one more press on "Show more". */
export const further = (most: number): number => Math.min(most * 4, most + 200);

/** `name`: the shelf of the engine. `title`: fixed words of Iris. `fold`: what is over is one quiet line until the person opens it. */
type Shelf = { name: string; title: string; fold?: boolean };
/** What the rules of the person put together. The engine gives them as `bundles`, not as a shelf. */
const GROUPED = "bundles";

export const LISTS: Record<string, { none: string; shelves: Shelf[] }> = {
  todo: {
    none: "You have nothing to do, and you wait for nobody.",
    shelves: [
      { name: "you_owe", title: "For you" },
      { name: "owed_to_you", title: "You wait for" },
      { name: "later", title: "Later" },
      { name: "done", title: "Done" },
    ],
  },
  conversations: {
    none: "You have no conversations yet.",
    shelves: [
      { name: "your_turn", title: "Your turn" },
      { name: "quiet", title: "Quiet" },
      { name: "muted", title: "Muted", fold: true },
    ],
  },
  alerts: {
    none: "You have no alerts.",
    shelves: [
      { name: "week", title: "This week" },
      { name: "earlier", title: "Earlier" },
      { name: "over", title: "Over", fold: true },
    ],
  },
  reading: {
    none: "You have nothing to read.",
    shelves: [
      { name: "new", title: "New" },
      { name: GROUPED, title: "Grouped" },
      { name: "read", title: "Read before", fold: true },
    ],
  },
};

/** A shelf with the things that Iris read for it. The first `most` of them are the rows. `more`: the engine has more than these. */
export type Shown = { title: string; items: Item[]; most: number; more: boolean; fold: boolean; /** Rows that are no items. */ things?: Thing[] };
/** `mailed`: the day when the mail of each thing arrived. `bundles`: what the rules put together when Iris read the list. */
export type Answer = { shelves: Shown[]; mailed: Mailed; bundles: Bundle[] };

/** Read the list `name`. `rows` says how many rows each shelf shows. All shelves come from one answer, so a thing stands on one of them only. */
export async function read(name: string, rows: Record<string, number>): Promise<Answer> {
  const { shelves } = LISTS[name];
  const most = ({ title }: Shelf) => rows[title] ?? FIRST;
  // One thing more than the rows says that there are more.
  const ask = shelves.filter((s) => s.name !== GROUPED).map((s) => most(s) + 1);
  const { shelves: got, mailed, duplicates, bundles = [] } = await get<FullList>(`lists/${name}?rows=${ask.join(",")}`);
  const shown = shelves.map((s): Shown => {
    const things = s.name === GROUPED ? bundles.map(bundle) : undefined;
    const items = listed({ items: got.find((g) => g.name === s.name)?.items ?? [], duplicates });
    return { title: s.title, items, things, most: most(s), more: (things ?? items).length > most(s), fold: !!s.fold };
  });
  return { shelves: shown, mailed, bundles };
}

/** The time of a code can end while the list is open. Then it goes to the shelf of what is over, to its place by the date of its mail. */
function ended({ shelves, mailed }: Answer, now: Date): Shown[] {
  const gone = shelves.flatMap((s) => (s.fold ? [] : s.items.filter((i) => i.form === "signal" && !unexpired([i], now).length)));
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
    return { ...s, items, more: s.more || items.length > s.most };
  });
}

/**
 * The shelves that lost a thing at its time, and have more things in the engine. Their next rows are not here, so the
 * list needs them from the engine (`grown`). Without them, "Show more" can stand under a shelf that has no more.
 */
export const short = (answer: Answer, now: Date): string[] => {
  const after = ended(answer, now);
  return answer.shelves.filter((s, i) => !s.fold && s.more && s.items.length > after[i].items.length).map((s) => s.title);
};

/** What stands in each group: `takes` names its letters. The words of a thing can change, and the group is still the same. */
const together = ({ bundles }: Answer) => JSON.stringify(bundles.map((b) => [b.rule, b.count, b.takes]));

/**
 * The list with the next rows of these shelves, from a newer answer. Each row that the person sees keeps its place, also
 * when its thing changed since. The new rows go to the end of their shelf, and no other shelf gets a row.
 *
 * When a rule put other things together since, a letter can be on another shelf now. Then the shelves fit together
 * only in the newer answer, so the press shows that one.
 */
export function grown(old: Answer, fresh: Answer, titles: string[], now = new Date()): Answer {
  if (together(old) !== together(fresh)) return fresh;
  const before = ended(old, now);
  const seen = new Set(before.flatMap((s) => s.items.slice(0, s.most).map((i) => i.id)));
  // The clock of the engine can be late, and then a code that is over here is still on its shelf there.
  const later = ended(fresh, now);
  const shelves = before.map((s, i) => {
    const mine = later[i];
    const grows = titles.includes(s.title);
    // Each row of it is here, and it gets none.
    if (!grows && !s.more) return s;
    // The next rows come from the newer answer, also when they stay behind "Show more". So a thing that went to another
    // shelf since then is not there two times, and "Show more" stands only where there is more.
    const items = [...s.items.slice(0, s.most), ...mine.items.filter((i) => !seen.has(i.id))];
    return { ...(grows ? mine : s), items, more: mine.more || items.length > mine.most };
  });
  return { ...old, shelves, mailed: { ...fresh.mailed, ...old.mailed } };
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
    .map(({ title, items, things, most, more, fold }) => ({
      title,
      things: (things ?? items.slice(0, most).map((item) => thing(item, answer.mailed, now))).slice(0, most),
      more,
      fold,
    }))
    .filter((g) => g.things.length);
