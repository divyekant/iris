// The hold of a step that the engine cannot take back, such as the delete of a draft
// (docs/specs/2026-12-25-new-look.md, "The answers"). The person has 5 seconds for Undo. The time runs
// here and not in a page, so another page of Iris does not stop it. A reload does: then nothing goes out.
import { HOLD } from "../act";
import { change } from "./motion";

/** `waits`: Undo still stops it. `runs`: the engine gets it now. `failed`: `why` says what is wrong. */
export type Held = { state: "waits" | "runs" | "done" | "failed"; why: string };
type Step = Held & { end: Promise<boolean>; stop: () => void };

const steps: Record<string, Step> = $state({});
function set(key: string, next: Step): void {
  change(() => {
    steps[key] = next;
  });
}

/** A step always ends, also when its page has no words for this failure. */
function reason(error: unknown, words: (error: unknown) => string): string {
  try {
    return words(error);
  } catch {
    return "This did not work. Look at it again.";
  }
}

/** The last step of the thing `key`: what it does now, or how it ended. Undefined after Undo, and when none began. */
export const held = (key: string): Held | undefined => steps[key];

/**
 * Do `work` after 5 seconds. `key` names one step of one thing, and that step runs one time: a second press
 * changes nothing, also after the end. Only a failed step can run again. A new step of the same thing, such as the
 * answer to its next version, needs its own key. `words` gives the reason of a failure to the person: the page
 * takes it from `held`, or `tell` says it when no page of the thing is open.
 * The promise gives true when the step is done, and false after Undo or a failure. It never throws.
 */
export function hold(key: string, work: () => Promise<unknown>, words: (error: unknown) => string, ms = HOLD): Promise<boolean> {
  const now = steps[key];
  if (now && now.state !== "failed") return now.end;
  let stop = () => {};
  const end = new Promise<boolean>((give) => {
    const timer = setTimeout(async () => {
      const to = (state: Held["state"], why = "") => set(key, { state, why, end, stop });
      to("runs");
      try {
        await work();
        to("done");
        give(true);
      } catch (e) {
        to("failed", reason(e, words));
        give(false);
      }
    }, ms);
    stop = () => (clearTimeout(timer), give(false));
  });
  set(key, { state: "waits", why: "", end, stop });
  return end;
}

/** Undo: the step does not go out. After the 5 seconds it changes nothing. */
export function unhold(key: string): void {
  const now = steps[key];
  if (now?.state !== "waits") return;
  now.stop();
  change(() => void delete steps[key]);
}

/** The engine took the step `key` back, so the person can do it again. A step that waits or runs stays. */
export function forgo(key: string): void {
  if (steps[key] && !["waits", "runs"].includes(steps[key].state)) change(() => void delete steps[key]);
}

/** The end of a hold as `settle` needs it: Undo and a failure bring the thing back. */
export const sure = (end: Promise<boolean>): Promise<void> => end.then((gone) => {
  if (!gone) throw new Error("The step did not go out.");
});
