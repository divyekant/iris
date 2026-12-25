// Each change of what the screen shows goes through `change`. It looks where each part stands,
// changes the state, and moves each part from its old place to its new one (moves.ts). The views
// write no motion of their own (docs/specs/2026-12-25-new-look.md, "Motion").
import { flushSync } from "svelte";
import { look, play } from "./moves";
export { moves as moving } from "./glide";
export { early, leaves } from "./moves";

export type Way = {
  /** Where the new page comes from: `left` for a step back, `right` for a step on. */
  from?: "left" | "right";
  /** How far the finger pushed the row that leaves the list, in px. It goes on from there. */
  push?: number;
  /** Only the band over the page changes. All below it moves with it. */
  band?: boolean;
  /** Runs when the new state is on the page, still in the press itself. A field that gets the focus here opens the keyboard of a phone. */
  then?: () => void;
};

// The way of the change that runs now. A change inside of it is a part of it, and can add its way.
let now: Way | null = null;

/** The motion only shows a change. A fault in it must not stop the change. */
function tryTo<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch (e) {
    console.error("The motion failed.", e);
  }
}

/** Change the state of the screen, and show the way there. A press on a shared part (`parts/`) runs in here already. */
export function change(step: () => void, way: Way = {}): void {
  // Without a window there is nothing to move.
  if (typeof document === "undefined") return step();
  if (now) return Object.assign(now, way), step();
  const all: Way = (now = { ...way });
  let was: ReturnType<typeof look> | undefined;
  try {
    was = tryTo(look);
    flushSync(step);
  } finally {
    now = null;
  }
  all.then?.();
  if (was) tryTo(() => play(was, all));
}
