// A step that the engine cannot take back waits 5 seconds, so that Undo can stop it
// (docs/specs/2026-12-25-new-look.md, "A page"). The step is here and not in the page: it goes on
// when the person opens another page. A reload or a closed tab in that time sends nothing.
import { change } from "./motion";

export const HOLD = 5000;
/** `waits`: Undo still stops it. `runs`: the engine has it. `failed`: `why` says what is wrong, and the thing can start again. */
export type Held = { state: "waits" | "runs" | "done" | "failed"; why: string };

const all: Record<string, Held> = $state({});
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** The step of the thing `key`, or undefined when none began. */
export const held = (key: string): Held | undefined => all[key];

/** Start a step. `words` gives the reason of a failure for the person. A step that waits or runs does not start a second time. */
export function hold(key: string, work: () => Promise<unknown>, words: (error: unknown) => string): void {
  if (all[key] && all[key].state !== "failed") return;
  const set = (state: Held["state"], why = "") => change(() => (all[key] = { state, why }));
  set("waits");
  timers.set(key, setTimeout(async () => {
    timers.delete(key);
    set("runs");
    try {
      await work();
      set("done");
    } catch (e) {
      set("failed", words(e));
    }
  }, HOLD));
}

/** Undo: the step does not run. It does nothing after the 5 seconds. */
export function unhold(key: string): void {
  if (all[key]?.state !== "waits") return;
  clearTimeout(timers.get(key));
  timers.delete(key);
  change(() => delete all[key]);
}

/** Forget how a step ended, for example when the person starts another one on the same thing. */
export const forgetHeld = (key: string): void => void (all[key]?.state === "waits" || all[key]?.state === "runs" || delete all[key]);
