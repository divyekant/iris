// Each change of what the screen shows goes through `change`. It looks where each part stands,
// changes the state, and moves each part from its old place to its new one (moves.ts). The views
// write no motion of their own (docs/specs/2026-12-25-new-look.md, "Motion").
import { flushSync } from "svelte";
import { look, play } from "./moves";
export { early, leaves } from "./moves";

/** Where the new page comes from: `left` for a step back, `right` for a step on. */
export type Way = { from?: "left" | "right" };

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

/** Change the state of the screen, and show the way there. A press on a shared part (Btn, Row, Way, Menu, Group) runs in here already. */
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
  if (was) tryTo(() => play(was, all));
}
