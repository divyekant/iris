// Each change of what the screen shows goes through here, so that one module can show the way
// from the state before to the state after. Card R6-23 adds the motion.

/** Where the new page comes from: `left` for a step back, `right` for a step on. */
export type Way = { from?: "left" | "right" };

/** Change the state of the screen. */
export function change(step: () => void, _way: Way = {}): void {
  step();
}
