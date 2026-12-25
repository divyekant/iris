// What the page of a request reads from the engine: the request, what its changes touch, and what Iris did with them.
import { get, type Action, type Changeset, type Item, type LedgerEntry, type LedgerPage, type Target, type Would } from "../api";
import { key, targets } from "../review";
import { asked, mailLine, thingLine, type Asked, type Lined } from "./change";

export type Read = Asked & {
  /** The first mails of each change, by the key of the change. */
  lines: Record<string, Lined[]>;
  /** In observe mode: what a rule of you would decide, by the key of the change. */
  would: Record<string, Would>;
};

// GET /api/messages takes at most 200 IDs.
const PAGE = 200;
const ids = (list: string[]) => list.map(encodeURIComponent).join(",");

/** The mails or the things with these IDs, at most 200, in this order. */
export async function lines(list: string[], things: boolean): Promise<Lined[]> {
  if (!list.length) return [];
  if (things) {
    // Only a 404 says that the thing is gone. Each other failure is a problem to show.
    const read = (id: string) => get<Item>(`items/${encodeURIComponent(id)}`).catch((e) => ((e as { status?: number }).status === 404 ? null : Promise.reject(e)));
    return Promise.all(list.map(async (id) => thingLine(id, await read(id))));
  }
  const { messages } = await get<{ messages: Target[] }>(`messages?ids=${ids(list)}`);
  const by = new Map(messages.map((m) => [m.id, m]));
  return list.map((id) => mailLine(by.get(id) ?? { id, gone: true }));
}

/** How many mails of a change show before you ask for more. */
export const few = (c: Changeset): number => (asked(c).length > 1 ? 2 : 3);

/** The first mails of each change. A request with very many changes shows them for the first ones only: each other one opens its own. */
async function first(c: Changeset): Promise<Record<string, Lined[]>> {
  const some = asked(c).slice(0, Math.floor(PAGE / few(c)));
  const of = (a: Action) => targets(a).slice(0, few(c));
  const read = async (list: Action[], things: boolean) => new Map((await lines([...new Set(list.flatMap(of))], things)).map((l) => [l.id, l]));
  const [mails, items] = await Promise.all([read(some.filter((a) => !a.targets.items?.length), false), read(some.filter((a) => !!a.targets.items?.length), true)]);
  return Object.fromEntries(some.map((a) => [key(a), of(a).flatMap((id) => mails.get(id) ?? items.get(id) ?? [])]));
}

/** The entries of the history with these IDs. `after` is the row ID that the page of the engine starts below. */
async function history(list: string[]): Promise<Record<string, LedgerEntry>> {
  const out: Record<string, LedgerEntry> = {};
  let rest = [...new Set(list.map((id) => Number(id.slice(2))))].sort((a, b) => b - a);
  while (rest.length) {
    const top = rest[0];
    const near = rest.filter((n) => n > top - PAGE);
    const { entries } = await get<LedgerPage>(`ledger?limit=${top - (near.at(-1) as number) + 1}&after=${top + 1}`);
    for (const e of entries) if (list.includes(e.id)) out[e.id] = e;
    rest = rest.slice(near.length);
  }
  return out;
}

/** Read the request. `had` is the answer before: the first mails of a version do not change. */
export async function load(id: string, had?: Read): Promise<Read> {
  const c = await get<Changeset>(`changesets/${encodeURIComponent(id)}`);
  const mine = asked(c).filter((a) => a.decision?.by === "person" && a.ledger).map((a) => a.ledger as string);
  // A hint only. Without it, the page works as before.
  const hints = asked(c).some((a) => a.decision?.state === "proposed") ? get<{ would: Would[] }>(`changesets/${encodeURIComponent(id)}/would`).then((w) => w.would, () => []) : [];
  const [entries, would, shows] = await Promise.all([history(mine), hints, had?.c.revision === c.revision ? had.lines : first(c)]);
  return { c, entries, lines: shows, would: Object.fromEntries(would.map((w) => [`${w.revision}.${w.n}`, w])) };
}

/** The decisions of one answer, in batches of the engine (at most 500). Each batch is one transaction. */
export function batches<T>(list: T[], most = 500): T[][] {
  return Array.from({ length: Math.ceil(list.length / most) }, (_, i) => list.slice(i * most, (i + 1) * most));
}
