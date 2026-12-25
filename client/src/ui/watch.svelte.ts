// The words that Iris watches for: start, stop, and the way back. Find and the page of a watch share it.
import { wrote } from "../api";
import { addWatch, removeWatch, type Watch } from "../watches";
import { held, hold, unhold } from "./hold.svelte.ts";
import type { Live } from "./load.svelte";
import { change } from "./motion";
import { nav, pick } from "./nav.svelte.ts";
import { tell } from "./notice.svelte.ts";
import { settle } from "./settled.svelte.ts";

type Watches = Pick<Live<Watch[]>, "write" | "data" | "since" | "again" | "error">;

export const watching = $state({
  /** The watch that the person stopped, with its page still open. */
  ended: null as Watch | null,
  /** The words that Iris starts to watch for now. */
  starts: [] as string[],
  /** The watch that the engine named for each text, in a search or for a new watch. It can have other words, such as "visa" for "Visa,". */
  gave: {} as Record<string, string>,
  /** How many stops of each watch are over. A watch can come back, and its next stop is a new step. */
  stops: {} as Record<string, number>,
});

/**
 * The watch of these that waits for this text. Only the engine knows when two texts are the same search. So the client
 * goes by the same text and by what the engine said, and it never takes the watch of another search for this one.
 */
export const watchFor = (all: Watch[], text: string): Watch | undefined => all.find((w) => w.state === "waits" && (w.text === text.trim() || w.id === watching.gave[text.trim()]));

/**
 * Send `work`, which gives the new list. An answer can get lost after the engine did the step. The list that comes after a failure says what is
 * true: when `did` finds the new state in it, the step is done.
 */
async function send(all: Watches, work: () => Promise<Watch[]>, did: (now: Watch[]) => boolean): Promise<void> {
  const { since } = all;
  try {
    await all.write(work);
  } catch (e) {
    if (all.since === since || !did(all.data ?? [])) throw e;
  }
}

/** Iris starts a watch for these words now. */
export const starts = (text: string): boolean => watching.starts.includes(text.trim());

let turn: Promise<unknown> = Promise.resolve();
/** Start a watch, one after the other. A second press for the same words does nothing while the first one runs. */
async function begin(all: Watches, given: string): Promise<string> {
  const text = given.trim();
  if (starts(text)) return "";
  change(() => watching.starts.push(text));
  const run = turn.then(() => add(all, text));
  turn = run;
  const id = await run;
  change(() => (watching.starts = watching.starts.filter((w) => w !== text)));
  return id;
}

/** Add the watch, and give its ID, or nothing when it failed. It never throws. */
async function add(all: Watches, text: string): Promise<string> {
  let id = "";
  const there = (now: Watch[] = []) => {
    // A stop that did not go out yet is taken back: the same words are the same watch.
    for (const w of now) if (stopped(w.id, true) === "waits" && watchFor([w], text)) keep(w.id);
    id = watchFor(now.filter((w) => !stopped(w.id, true)), text)?.id ?? "";
    return !!id;
  };
  try {
    // The engine keeps one watch for the same words. The list of now says if a stop of it still waits here.
    const { since } = all;
    await all.again();
    if (all.since === since) throw new Error(all.error);
    if (there(all.data)) return id;
    const make = () =>
      send(all, async () => {
        const made = await addWatch(text);
        id = made.id;
        watching.gave[text] = id;
        // The newest is first. A watch that was there keeps its place.
        const now = all.data ?? [];
        return now.some((w) => w.id === id) ? now.map((w) => (w.id === id ? made : w)) : [made, ...now];
      }, there);
    await make();
    // The engine can give a watch with other words, and its stop waits here: the person wants it now.
    if (stopped(id, true) === "waits") keep(id);
    // That stop is on its way and comes after this answer. So Iris asks once more after it.
    else if (stopped(id, true)) await make();
  } catch (e) {
    const about = wrote(e, "started the watch", "Try again.");
    if (about) tell({ text: "Iris could not start the watch", about, bad: true });
    id = "";
  }
  return id;
}

/** Watch for these words. When a stop of this watch did not go out yet, this is its Undo, at once and with no question to the engine. */
export async function start(all: Watches, text: string): Promise<void> {
  const mine = stopping(all.data ?? [], text);
  if (mine) keep(mine.id);
  else await begin(all, text);
}
/** The watch for these words that the person stopped, while the engine still has it. */
export const stopping = (all: Watch[], text: string): Watch | undefined => watchFor(all.filter((w) => stopped(w.id, true) === "waits"), text);

const key = (id: string) => `watch:${id}:${watching.stops[id] ?? 0}`;
/**
 * How far the stop of a watch is, or undefined when the person did not stop it, or when it failed. `there`: the list of
 * the engine has the watch now. After the end of a stop, the list has it only when it came back.
 */
export function stopped(id: string, there: boolean): "waits" | "runs" | "done" | undefined {
  const state = held(key(id))?.state;
  return state === "failed" || (state === "done" && there) ? undefined : state;
}

/**
 * Stop a watch. The engine forgets the watch and the mail that came for it, so it gets the step after 5 seconds.
 * Until then, Undo keeps the same watch, and no mail falls in between. A watch that is gone already (another tab, or
 * the command) is stopped too.
 */
export function stop(all: Watches, watch: Watch): void {
  if (stopped(watch.id, true)) return;
  if (held(key(watch.id))?.state === "done") watching.stops[watch.id] = (watching.stops[watch.id] ?? 0) + 1;
  watching.ended = watch;
  const work = () =>
    send(all, async () => (await removeWatch(watch.id), (all.data ?? []).filter((w) => w.id !== watch.id)), (now) => !now.some((w) => w.id === watch.id));
  const why = (e: unknown) => wrote(e, "stopped the watch", "Try again.");
  const end = hold(key(watch.id), work, why).then((ok) => {
    const now = held(key(watch.id));
    if (now?.state === "failed") tell({ text: "Iris could not stop the watch", about: now.why, bad: true });
    if (!ok) throw new Error("The watch stays.");
  });
  // A mail that came has its row in the brief too.
  settle(watch.id, watch.state === "arrived" ? "Done" : "You stopped this watch", "done", end);
}
/** What the row of a watch says that does not go on. */
export const ending = (id: string): string => (stopped(id, false) ? "You stopped this watch" : "This watch is over");
/** The watches on a list that is open: each one keeps its place, also when it is over, and a new one comes at the end. */
export function placed(old: Watch[], now: Watch[]): Watch[] {
  const there = new Map(now.map((w) => [w.id, w]));
  return [...old.map((w) => there.get(w.id) ?? w), ...now.filter((w) => !old.some((o) => o.id === w.id))];
}
/** The person takes the stop back. */
export const keep = (id: string): void => unhold(key(id));

/** Watch for the same words again. The engine makes a new watch, and its page opens in place of the old one. */
export async function again(all: Watches, watch: Watch): Promise<void> {
  const id = await begin(all, watch.text);
  if (id && nav.page === watch.id) pick(id);
}

/** The page of a stopped watch closed. */
export const forgetEnded = (id: string): void => void (watching.ended?.id === id && (watching.ended = null));
