// How to read each thing that more than one view shows, from the engine to the answers of `Sources` (brief.ts).
import { get, loadBrief, readStatus, type Brief, type Changeset, type DraftView, type GatePage, type Item, type MatterList, type Page, type Policy, type Status } from "../api";
import { addPage } from "../format";
import { loadIdle, loadQuestions } from "../jobs";
import type { NoticePage } from "../notices";
import { mail, waits } from "../review";
import { loadWatches } from "../watches";
import type { Change } from "./brief";

/** The pages of a list, 200 things at a time: all of them, or those until `enough`. */
async function pages(path: string, cursor: "after" | "before", enough: (all: Item[]) => boolean = () => false): Promise<Item[]> {
  let all: Item[] = [];
  for (let next: string | null = ""; next !== null && !(all.length && enough(all)); ) {
    const page: Page = await get<Page>(`${path}limit=200${next && `&${cursor}=${encodeURIComponent(next)}`}`);
    all = addPage(all, page.items);
    next = page.next;
  }
  return all;
}

const DAY = 86_400_000;
/**
 * The brief, with all its alerts, and with each commitment that is late or due in 2 days or less. The engine gives the
 * commitments in the order of their dates, and a date with no time is midnight UTC. In each time zone, the last moment of
 * "in 2 days" is less than 3 days from now. So the brief reads on until a date is 3 days away, whatever the zone is.
 */
async function brief(): Promise<Brief> {
  const first = await loadBrief();
  const { count, items } = first.you_owe;
  const enough = (all: Item[]) => {
    const { due } = all.at(-1)!;
    return !(Date.parse(due?.at ?? due?.date ?? "") < Date.now() + 3 * DAY);
  };
  if (items.length >= count || enough(items)) return first;
  const all = await pages("brief/you_owe?", "after", enough);
  // A commitment that came in between the calls makes the pages longer than the first count.
  return { ...first, you_owe: { ...first.you_owe, count: Math.max(count, all.length), items: all } };
}

/** The open requests. A request that sends mail comes with its drafts, because a row says who gets the mail. */
async function changes(): Promise<Change[]> {
  const { changesets } = await get<{ changesets: Changeset[] }>("changesets");
  return Promise.all(
    changesets.map(async (c) => {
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
  /** The commitments that the person set aside. The engine gives the newest mail first, and the brief needs the first day first, so it reads all of them. */
  later: () => pages("items?form=commitment&status=deferred&", "before"),
};
