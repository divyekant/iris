// The answer of the person to one thing of the brief, and the way back. The page and the row show an answer at once.
// The engine says when there is a way back, so a page offers Undo only then. A step goes on when its page closes.
import { onDestroy } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { get, own, post, silence, type Item } from "../api";
import type { Verb } from "../act";
import { doneNotice, type Notice } from "../notices";
import { removeWatch, restoreWatch } from "../watches";
import { find } from "./brief";
import { KEEP, moment, type Live } from "./load.svelte.ts";
import { change } from "./motion";
import { nav, open } from "./nav.svelte.ts";
import { tell } from "./notice.svelte.ts";
import { mailOf, settle, toldNow, unsettle } from "./settled.svelte.ts";
import { known } from "./sources";

type As = { is: string; day?: string };
type Step = {
  /** `goes`: the engine gets the answer now. `back`: it takes it back now. */
  now: "goes" | "back" | "";
  /** What the page shows of the last step, until a read that started at or after `at`. */
  shows: "goes" | "back" | "";
  /** The `moment` when the engine had it. */
  at: number;
  /** True: the person gave the answer that the thing has, since Iris opened. False: they gave it, and the thing had it already. */
  yours?: boolean;
  /** The `moment` when the engine refused the way back. */
  refused: number;
  /** Why the last step did not work. */
  wrong: string;
  /** What the engine said about the last answer. */
  made?: Made;
  /** The answer itself, when a thing can have more than one, and the day of Later. */
  as?: As;
  /** What brought the thing to the brief, and ended with this answer: notices and watches. The way back brings back only these. */
  told: string[];
};
/** The steps of the last pages, the newest at the end. */
export const steps = new SvelteMap<string, Step>();
/** The end of the step of each page, while it runs. */
const runs = new Map<string, Promise<unknown>>();
/** What the page of the thing reads. */
type Doc = Pick<Live<unknown>, "since" | "write">;

/**
 * What the person does with the thing of this page, which reads `doc`. Call it while the page starts: a page that opens
 * again does not say what went wrong before.
 * - `now`: a step runs.
 * - `shows`: the page shows the answer (`goes`), or the thing with no answer (`back`), and not what `doc` says. So it shows
 *   a step at once, and it never goes back to an older state when the engine has the answer and the next read fails.
 * - `as`: the answer that shows, when `answer` got it. It lives here, so that a page that opens again has it too.
 * - `yours`: the answer is from the person, since Iris opened. A rule, an agent or another window can answer a thing too, so
 *   the page says "You" only then.
 * - `made`: what the engine said about the answer, while `doc` does not have the answer yet. The way back in `doc` is older.
 * - `back`: the page can offer the way back, from `made` or from `doc`. It is not there while a step runs, when the last
 *   answer changed nothing, and after the engine refused it, until `doc` has it again.
 * - `brings`: the same for a thing that is away now. It is also there when the last answer changed nothing, because the thing
 *   is away all the same.
 * - `late`: that read failed.
 */
export function step(page: string, doc: Doc): Pick<Step, "now" | "shows" | "wrong" | "as" | "made"> & { late: boolean; yours: boolean; back: boolean; brings: boolean } {
  const shows = () => {
    const it = steps.get(page);
    return it && doc.since < it.at ? it.shows : "";
  };
  onDestroy(() => {
    const it = steps.get(page);
    if (it && !it.now) it.wrong = "";
  });
  return {
    get now() { return steps.get(page)?.now ?? ""; },
    get shows() { return shows(); },
    get as() { return shows() === "goes" ? steps.get(page)?.as : undefined; },
    get made() { return shows() === "goes" ? steps.get(page)?.made : undefined; },
    get yours() { return steps.get(page)?.now === "goes" || !!steps.get(page)?.yours; },
    get back() { return this.brings && steps.get(page)?.yours !== false; },
    get brings() {
      const it = steps.get(page);
      return !it || (!it.now && shows() !== "back" && doc.since >= it.refused);
    },
    get late() { return !!shows() && !steps.get(page)?.now; },
    get wrong() { return steps.get(page)?.wrong || (this.late ? `Iris ${shows() === "goes" ? "has your answer" : "took your answer back"}, but it could not read this again. It tries again in a minute.` : ""); },
  };
}

/** What the engine says about an answer. With `changed` false or no `record`, the thing had it already, for example from another window. */
export type Made = { changed?: boolean; entry?: string; record?: number | null; changeset?: string; decision?: number | null; ended?: string[] } | null | undefined;

/** Why a step did not work, for the person. `read`: the page has a newer answer of the engine, so it shows what is true. */
export function why(error: unknown, otherwise: string, read = false): string {
  if (silence(error)) return `Iris got no answer from its engine. ${read ? "This is what Iris has now." : "Look at this again before you go on."}`;
  return own(error) || otherwise;
}

/** Run one step of `page`. Its end is the end of the promise, and only the last step of a page says how it ended. */
function run(page: string, now: "goes" | "back", told: string[], doc: Doc | undefined, work: () => Promise<unknown>, ends: (id: string) => Promise<unknown>, otherwise: string, as?: As): Promise<unknown> {
  // Its name of now: when the step fails, the lists can be without it.
  const about = find(known(), [page])?.title;
  const was = steps.get(page);
  const mine: Step = $state({ now, shows: now, at: Infinity, yours: was?.yours, refused: 0, wrong: "", told, as });
  change(() => {
    steps.delete(page);
    steps.set(page, mine);
    // An old one goes away. A step that runs stays, and so does the one of the open page.
    for (const [old, { now }] of steps) if (steps.size > KEEP && !now && old !== page && old !== nav.page) steps.delete(old);
  });
  const from = moment();
  const all = async () => {
    const made = (await work().catch((e: { status?: number }) => {
      if (now === "back" && (e.status ?? 0) >= 400 && (e.status ?? 0) < 500) mine.refused = moment();
      throw e;
    })) as Made;
    // The way back leaves a thing with no answer.
    mine.yours = now === "goes" ? made?.changed !== false && made?.record !== null : undefined;
    mine.made = now === "goes" ? made : undefined;
    mine.at = moment();
    // What brought the thing goes with it. If that fails, it is a row of its own again, so nothing is lost. An answer that
    // changed nothing has no way back, so it ends nothing.
    if (mine.yours === false) return void (mine.told = []);
    const ended = await Promise.allSettled(told.map(ends));
    // One that was done already belongs to another window, so the way back does not touch it.
    if (now === "goes") mine.told = told.filter((_, i) => ended[i].status === "fulfilled" && (ended[i].value as Made)?.changed !== false);
  };
  const end = doc ? doc.write(all) : all();
  const over = () => runs.get(page) === end && runs.delete(page);
  end.then(
    () => {
      over();
      change(() => (mine.now = ""));
    },
    (e: unknown) => {
      over();
      const wrong = why(e, otherwise, !!doc && doc.since > from);
      // The page shows what it had before this step. That can be an earlier step, which `doc` does not have yet.
      change(() => Object.assign(mine, { now: "", wrong, shows: was?.shows ?? "", at: was?.at ?? 0, as: was?.as, made: was?.made, told: was?.told ?? [] }));
      // The person is on another page, so this one cannot say it. When it opens again, it says it too.
      if (nav.page !== page) tell({ text: wrong, about, step: { label: "Open", act: () => open(page, { place: "brief" }) }, bad: true });
    },
  );
  runs.set(page, end);
  return end;
}

/**
 * The person answered the thing of `page`. `said`: what its row says now. `work` gives the answer to the engine. A push of
 * a row has no `doc`. `side`: where the row goes. `as`: for `step`. `all`: what brought the thing, and ends with it. Gives
 * the end of the step, or undefined when another one still runs.
 */
export function answer(page: string, said: string, doc: Doc | undefined, work: () => Promise<unknown>, side: "done" | "later" = "done", as?: As, all = toldNow(page)): Promise<unknown> | undefined {
  if (steps.get(page)?.now === "back") {
    // The thing comes back now, so this press counts a moment later. If it did not come back, there is nothing to answer.
    const next = runs.get(page)?.then(() => answer(page, said, doc, work, side, as, all) ?? Promise.reject(new Error("Another answer was first.")));
    next?.catch(() => {});
    return next;
  }
  if (steps.get(page)?.now) return undefined;
  // The engine ends a notice with all that its mail came with.
  const told = page.startsWith("n-") ? [] : all.filter((id) => id !== page);
  const over = [page];
  const ended = async (step: Promise<unknown>) => {
    const made = await step;
    over.push(...((made as Made)?.ended ?? []));
    return made;
  };
  const mails = new Map(told.map((id) => [id, mailOf(id)]));
  const ends = (id: string) => ended(id.startsWith("n-") ? doneNotice(id) : removeWatch(id, mails.get(id)));
  const end = run(page, "goes", told, doc, () => ended(work()), ends, "Iris could not save your answer. Try again.", as);
  settle(page, said, side, end.then(() => over), undefined, all);
  return end;
}

/** The person takes the answer back. Its notices and its watches come back with it. */
export function takeBack(page: string, doc: Doc | undefined, work: () => Promise<unknown>): void {
  if (steps.get(page)?.now) return;
  const told = steps.get(page)?.told ?? [];
  unsettle(page, run(page, "back", told, doc, work, (id) => (id.startsWith("n-") ? reopenNotice(id) : restoreWatch(id)), "Iris could not take this back. Try again."));
}

/**
 * An item, and the entry of the ledger that takes back its last decision, when there is one. `away`: the person set
 * the conversation aside until this day, or until a new mail comes (null).
 */
export type Decided = { item: Item; undo: string | null; away?: { until: string | null; record: number } | null };
export async function decided(id: string): Promise<Decided> {
  const [item, { entry, away }] = await Promise.all([
    get<Item>(`items/${id}`),
    // Without it the page has no Undo, and it still shows the thing.
    get<{ entry: string | null; away?: Decided["away"] }>(`items/${id}/undo`).catch(() => ({ entry: null, away: null })),
  ]);
  return { item, undo: entry, away };
}
/** The state of an item after an answer that the engine takes one time only. */
const AFTER: Partial<Record<Verb, Item["status"]>> = { close: "done", decline: "declined", skip: "skipped", mute: "muted", dismiss: "dismissed" };
/**
 * Give an answer to an item. `entry`: the ledger entry of this answer, for `undecide`. Without `changed` the item had this
 * answer already: the engine refuses a second one, so Iris looks if that is the reason.
 */
export async function decide(id: string, verb: Verb, body: object = {}): Promise<Item & { entry?: string; changed: boolean }> {
  try {
    return await post(`items/${id}/${verb}`, body);
  } catch (e) {
    const item = (e as { status?: number }).status === 409 && AFTER[verb] ? await get<Item>(`items/${id}`).catch(() => undefined) : undefined;
    if (item && item.status === AFTER[verb]) return { ...item, changed: false };
    throw e;
  }
}
/** Take back the decision `entry`. The engine refuses it when something changed since then. The same call again changes nothing. */
export const undecide = (id: string, entry: string): Promise<Item> => post<Item>(`items/${id}/undo`, { entry });
/** Set a thing aside until the day `until`. `record`: this decision, for `bring`. Null: it was away until this day already. `seen`: what the person saw of a conversation (each mail) or of a sender (`newest`). The engine refuses it when there is another one. */
export const later = (id: string, until: string, seen: string[]): Promise<{ record: number | null }> => post("later", { id, until, seen });
/** A conversation is done until a new mail comes. `seen`: the mails that the person saw. The engine refuses it when there is another one. `record`: this decision, for `bring`. Null: it was done already. */
export const rest = (id: string, seen: string[]): Promise<{ record: number | null }> => post(`items/${id}/done`, { seen });
/** Bring back what `later` or `rest` set aside. The same call again changes nothing. With `record`, the engine refuses it when a later decision set the thing aside. */
export const bring = (id: string, record?: number): Promise<unknown> => post("later/remove", { id, record });

/** One notice, also after it is done. */
export type OneNotice = Notice & { done: boolean };
export const reopenNotice = (id: string): Promise<Notice> => post<Notice>(`notices/${id}/reopen`, {});
