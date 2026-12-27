// How to read each thing that more than one view shows, from the engine to the answers of `Sources` (brief.ts).
import { get, loadBrief, readStatus, type Brief, type Changeset, type DraftView, type GatePage, type Item, type LaterPage, type MatterList, type Page, type Policy, type Status } from "../api";
import { addPage } from "../format";
import { aside, loadIdle, loadQuestions } from "../jobs";
import type { NoticePage } from "../notices";
import { mail, waits } from "../review";
import { loadWatches } from "../watches";
import type { Change } from "./brief";

/** The things of a list, 200 at a time, until `enough`. `read` gives one page. */
async function pages<T extends { id: string }>(path: string, read: (url: string) => Promise<{ things: T[]; next: string | null }>, enough: (all: T[]) => boolean = () => false): Promise<T[]> {
  let all: T[] = [];
  for (let next: string | null = ""; next !== null && !(all.length && enough(all)); ) {
    const page = await read(`${path}?limit=200${next && `&after=${encodeURIComponent(next)}`}`);
    all = addPage(all, page.things);
    next = page.next;
  }
  return all;
}

const DAY = 86_400_000;
/**
 * The brief, with all its alerts, all that the person set aside, and each commitment that is late or due in 2 days or
 * less. The engine gives the commitments in the order of their dates, and a date with no time is midnight UTC. In each
 * time zone, the last moment of "in 2 days" is less than 3 days from now. So the brief reads on until a date is 3 days
 * away, whatever the zone is.
 */
async function brief(): Promise<Brief> {
  const enough = (all: Item[]) => {
    const { due } = all.at(-1)!;
    return !(Date.parse(due?.at ?? due?.date ?? "") < Date.now() + 3 * DAY);
  };
  for (let tries = 4, last = ""; ; tries--) {
    const now = await loadBrief();
    const { you_owe, later } = now;
    const due = you_owe.items.length < you_owe.count && !enough(you_owe.items);
    if (!due && !later?.next) return now;
    // Without the rest of Later, `later` keeps its `next`, and the brief says that a part is missing. Without a commitment
    // that is due, the brief could say that it can wait, so then this read fails and the last whole brief stays.
    const [items, things] = await Promise.all([
      due ? pages("brief/you_owe", (url) => get<Page>(url).then((p) => ({ things: p.items, next: p.next })), enough) : you_owe.items,
      later?.next ? pages("later", (url) => get<LaterPage>(url)).catch(() => null) : (later?.things ?? []),
    ]);
    if (!things) return { ...now, you_owe: { ...you_owe, items } };
    // Another window can answer a thing between these requests. When the same answers came two times, nothing did.
    const all = JSON.stringify([you_owe.count, items.map((i) => i.id), things]);
    if (all === last || tries === 1) {
      const away = new Set(things.map((t) => t.id));
      return { ...now, you_owe: { ...you_owe, items: items.filter((i) => !away.has(i.id)) }, later: later && { ...later, count: things.length, things, next: null } };
    }
    last = all;
  }
}

/** The open requests. A request that sends mail comes with its drafts, because a row says who gets the mail. */
async function changes(): Promise<Change[]> {
  const { changesets, away } = await get<{ changesets: Changeset[]; away?: Record<string, string> }>("changesets");
  return Promise.all(
    aside(changesets, away).map(async (c) => {
      if (!c.actions.some((a) => waits(a) && mail(a))) return c;
      // Without the drafts the row has fewer words, and it stays.
      return get<{ drafts: DraftView[] }>(`changesets/${encodeURIComponent(c.id)}/drafts`).then(({ drafts }) => ({ ...c, drafts }), () => c);
    }),
  );
}

/** The newest status. `readStatus` gives null when a newer one came first, for example the answer to a change. Then it reads again. */
const status = async (): Promise<Status> => (await readStatus()) ?? status();

export const READ = {
  brief,
  status,
  changes,
  notices: () => get<NoticePage>("notices?limit=200"),
  watches: loadWatches,
  questions: loadQuestions,
  idle: loadIdle,
  policy: () => get<Policy>("policy"),
  matters: () => get<MatterList>("matters"),
  gate: () => get<GatePage>("gate?limit=200"),
};
