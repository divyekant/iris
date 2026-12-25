// What Iris says after a step that leaves no trace on the page, such as a row that you pushed away.
import { change } from "./motion";
import type { Step } from "./parts/types";

export type Notice = {
  /** What happened: "Back tomorrow". */
  text: string;
  /** The thing that it is about. */
  about?: string;
  /** Takes the step back. */
  undo?: () => void;
  /** One more step, such as "Try again". */
  step?: Step;
  /** Trouble. It stays until the person closes it. */
  bad?: boolean;
};

// The person sees the newest, at the end. Behind it stand those that still have an Undo, and each trouble.
let all = $state.raw<Notice[]>([]);
let timer: ReturnType<typeof setTimeout> | undefined;
// What keeps the notice there: the pointer or the keyboard of the person is on it.
const held = new Set<"pointer" | "focus">();

/** The notice that the person sees now. */
export const notice = (): Notice | null => all.at(-1) ?? null;

/** The time of the newest notice starts, if the person is not at it. Undo has more time. */
function wait(): void {
  clearTimeout(timer);
  const now = notice();
  if (now && !now.bad && !held.size) timer = setTimeout(hush, now.undo || now.step ? 7000 : 4000);
}

/**
 * Say it. The same trouble again takes the place of the old one.
 * It gives a function that closes this notice, for a step that Undo cannot take back from now on.
 */
export function tell(next: Notice): () => void {
  const same = (n: Notice) => n.text === next.text && n.about === next.about;
  change(() => (all = [...all.filter((n) => (n.bad ? !(next.bad && same(n)) : n.undo)), next]));
  wait();
  return () => {
    if (!all.includes(next)) return;
    change(() => (all = all.filter((n) => n !== next)));
    wait();
  };
}

/** Close the notice that the person sees. Those with an Undo behind it are older, so their time is over too. Trouble stays. */
export function hush(): void {
  change(() => (all = notice()?.bad ? all.slice(0, -1) : all.filter((n) => n.bad)));
  wait();
}

/** Take a step of this notice. The one behind it shows again, so a second Undo takes that step back too. */
function take(step: (now: Notice) => (() => void) | undefined): void {
  const now = notice();
  change(() => (all = all.slice(0, -1)));
  if (now) step(now)?.();
  wait();
}
export const undo = (): void => take((now) => now.undo);
/** Its own step, such as "Try again". */
export const goOn = (): void => take((now) => now.step?.act);

/** Keep the notice while the person is at it: the pointer, the keyboard, or both. */
export function hold(by: "pointer" | "focus", on: boolean): void {
  if (on) held.add(by);
  else held.delete(by);
  wait();
}
