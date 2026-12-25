// What the page of a request reads from the engine: the request, what its changes touch, and what Iris did with them.
import { get, type Action, type Changeset, type DraftContent, type DraftView, type Item, type LedgerEntry, type LedgerPage, type Target, type Would } from "../api";
import { key, mail, shown, targets, waits } from "../review";
import { asked, mailLine, thingLine, type Asked, type Letters, type Lined } from "./change";
import { fromDraft, fromView, named, type Letter } from "./letter";

export type Read = Asked & {
  /** The first mails of each change, by the key of the change. */
  lines: Record<string, Lined[]>;
  /** In observe mode: what a rule of you would decide, by the key of the change. */
  would: Record<string, Would>;
  /** The reason of each version that has a change which still waits. */
  reasons: Record<number, string | null>;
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
const FEW = 2;
/** How many mails of a conversation give the name of the receiver of an answer. */
const LAST = 5;

/** The first mails of each change, also of a request with very many changes: you decide each one of them. */
async function first(c: Changeset): Promise<Record<string, Lined[]>> {
  const of = (a: Action) => (mail(a) ? targets(a).slice(-LAST) : targets(a).slice(0, FEW));
  const all = shown(c);
  const by = new Map<string, Lined>();
  for (const things of [false, true]) {
    const wanted = new Set(all.filter((a) => !!a.targets.items?.length === things).flatMap(of));
    // One thing is one call, so only some go out at a time.
    for (const some of batches([...wanted], things ? 20 : PAGE)) for (const l of await lines(some, things)) by.set(l.id, l);
  }
  return Object.fromEntries(all.map((a) => [key(a), of(a).flatMap((id) => by.get(id) ?? [])]));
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

const draftOf = (a: Action): string | undefined => a.targets.drafts?.[0];

/** A draft that waits in the Outbox or left cannot change (docs/specs/2026-11-25-draft-change.md). Each other draft can, so its words of now can be other words than you decided. */
const FIXED = ["approved", "held", "applied"];
/**
 * The mails that the request writes. While a mail waits for you, the engine gives it with what to check, and the
 * page asks again each time, because a new mail in the conversation can come. After your answer, the text stays.
 */
async function letters(c: Changeset, shows: Record<string, Lined[]>, had: Letters = {}): Promise<Letters> {
  const all = shown(c).filter(mail);
  if (!all.length) return had;
  const { drafts } = all.some(waits) ? await get<{ drafts: DraftView[] }>(`changesets/${encodeURIComponent(c.id)}/drafts`) : { drafts: [] };
  const views = new Map(drafts.map((d) => [`${d.revision}.${d.n}`, fromView(d)]));
  const read = async (a: Action): Promise<Letter | undefined> => {
    const draft = draftOf(a);
    // The request changed between the two reads: the next read has it, and until then nobody can approve it.
    if (waits(a)) return views.get(key(a));
    if (had[key(a)]) return had[key(a)];
    if (a.verb === "draft") return fromDraft(a.args as Partial<DraftContent>);
    if (!draft || !FIXED.includes(a.decision?.state ?? "")) return undefined;
    return get<DraftContent>(`drafts/${encodeURIComponent(draft)}`).then((d) => fromDraft(d), (e) => ((e as { status?: number }).status === 404 ? undefined : Promise.reject(e)));
  };
  // A mail of an older version is gone from the request after it left. Its card on the page still has its words.
  const out: Letters = Object.fromEntries(Object.entries(had).filter(([k]) => !all.some((a) => key(a) === k)));
  for (const a of all) {
    const letter = await read(a);
    if (!letter) continue;
    const mails = (shows[key(a)] ?? []).filter((l) => !l.gone);
    const last = mails.at(-1);
    out[key(a)] = { ...letter, name: letter.name ?? named(a, letter, mails.map((l) => ({ address: l.address ?? "", name: l.title }))), about: letter.reply && last ? { id: last.id, subject: last.sub } : undefined };
  }
  return out;
}

/** Read the request. `had` is the answer before: the first mails of a version do not change. */
export async function load(id: string, had?: Read): Promise<Read> {
  const c = await get<Changeset>(`changesets/${encodeURIComponent(id)}`);
  // A mail of an older version leaves the request when it left. Its card on the page still says when.
  const mine = [...asked(c), ...c.actions.filter((a) => a.verb === "send")].filter((a) => a.decision?.by === "person" && a.ledger).map((a) => a.ledger as string);
  // A hint only. Without it, the page works as before.
  const hints = asked(c).some((a) => a.decision?.state === "proposed") ? get<{ would: Would[] }>(`changesets/${encodeURIComponent(id)}/would`).then((w) => w.would, () => []) : [];
  // A change of an older version can wait again (spec 2, section 5.5). The reason of the newest version is not about it.
  const old = asked(c).some((a) => waits(a) && a.revision < c.revision);
  const reasons = had?.c.revision === c.revision && Object.keys(had.reasons).length ? had.reasons : old ? get<{ revisions: { revision: number; why: string | null }[] }>(`changesets/${encodeURIComponent(id)}/revisions`).then((r) => Object.fromEntries(r.revisions.map((v) => [v.revision, v.why]))) : {};
  const [entries, would, shows, versions] = await Promise.all([history(mine), hints, had?.c.revision === c.revision ? had.lines : first(c), reasons]);
  return { c, entries, lines: shows, letters: await letters(c, shows, had?.letters), reasons: versions, would: Object.fromEntries(would.map((w) => [`${w.revision}.${w.n}`, w])) };
}

/** The decisions of one answer, in batches of the engine (at most 500). Each batch is one transaction. */
export function batches<T>(list: T[], most = 500): T[][] {
  return Array.from({ length: Math.ceil(list.length / most) }, (_, i) => list.slice(i * most, (i + 1) * most));
}
