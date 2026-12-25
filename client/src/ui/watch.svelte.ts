// The words that Iris watches for: start, stop, and the way back. Find and the page of a watch share it.
import { wrote } from "../api";
import { addWatch, removeWatch, type Watch } from "../watches";
import { held, hold, unhold } from "./hold.svelte.ts";
import type { Live } from "./load.svelte";
import { change } from "./motion";
import { watchFor } from "./find";
import { nav, pick } from "./nav.svelte.ts";
import { tell } from "./notice.svelte.ts";
import { settle } from "./settled.svelte.ts";

type Watches = Pick<Live<Watch[]>, "write" | "data" | "since" | "again" | "error">;

export const watching = $state({
  /** The watch that the person stopped, with its page still open. */
  ended: null as Watch | null,
  /** The words that Iris starts to watch for now. */
  starts: [] as string[],
});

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

const words = (text: string) => text.trim().toLowerCase();
/** Iris starts a watch for these words now. */
export const starts = (text: string): boolean => watching.starts.includes(words(text));

let turn: Promise<unknown> = Promise.resolve();
/** Start a watch, one after the other. A second press for the same words does nothing while the first one runs. */
async function begin(all: Watches, text: string): Promise<string> {
  if (starts(text)) return "";
  change(() => watching.starts.push(words(text)));
  const run = turn.then(() => add(all, text));
  turn = run;
  const id = await run;
  change(() => (watching.starts = watching.starts.filter((w) => w !== words(text))));
  return id;
}

/** Add the watch, and give its ID, or nothing when it failed. It never throws. */
async function add(all: Watches, text: string): Promise<string> {
  let id = "";
  const there = (now: Watch[] = []) => {
    // A stop that did not go out yet is taken back: the same words are the same watch.
    for (const w of now) if (stopped(w.id) === "waits" && watchFor([w], text)) keep(w.id);
    id = watchFor(now.filter((w) => !stopped(w.id)), text)?.id ?? "";
    return !!id;
  };
  try {
    // The engine keeps one watch for the same words. The list of now says if a stop of it still waits here.
    const { since } = all;
    await all.again();
    if (all.since === since) throw new Error(all.error);
    if (there(all.data)) return id;
    await send(all, async () => {
      const made = await addWatch(text);
      id = made.id;
      return [made, ...(all.data ?? []).filter((w) => w.id !== id)];
    }, there);
  } catch (e) {
    const about = wrote(e, "started the watch", "Try again.");
    if (about) tell({ text: "Iris could not start the watch", about, bad: true });
    id = "";
  }
  return id;
}

/** Watch for these words. */
export const start = async (all: Watches, text: string): Promise<void> => void (await begin(all, text.trim()));

const key = (id: string) => `watch:${id}`;
/** How far the stop of a watch is, or undefined when the person did not stop it, or when it failed. */
export function stopped(id: string): "waits" | "runs" | "done" | undefined {
  const state = held(key(id))?.state;
  return state === "failed" ? undefined : state;
}

/**
 * Stop a watch. The engine forgets the watch and the mail that came for it, so it gets the step after 5 seconds.
 * Until then, Undo keeps the same watch, and no mail falls in between. A watch that is gone already (another tab, or
 * the command) is stopped too.
 */
export function stop(all: Watches, watch: Watch): void {
  if (stopped(watch.id)) return;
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
/** The person takes the stop back. */
export const keep = (id: string): void => unhold(key(id));

/** Watch for the same words again. The engine makes a new watch, and its page opens in place of the old one. */
export async function again(all: Watches, watch: Watch): Promise<void> {
  const id = await begin(all, watch.text);
  if (id && nav.page === watch.id) pick(id);
}

/** The page of a stopped watch closed. */
export const forgetEnded = (id: string): void => void (watching.ended?.id === id && (watching.ended = null));
