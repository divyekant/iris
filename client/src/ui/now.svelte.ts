// The time for a view with things that end, such as a login code.
import type { Item } from "../api";
import { watch } from "../clock";
import { nextDay, nextExpiry } from "../format";

/** The time of now. It moves on when new things come, when the first of them ends, and at midnight, because each "Today" is over then. For the script of a component. */
export function ticking(items: () => Item[]): { readonly now: Date } {
  let now = $state.raw(new Date());
  const until = $derived([nextExpiry(items(), now), nextDay(now)].filter((t) => t !== undefined).sort((a, b) => Date.parse(a) - Date.parse(b))[0]);
  // A thing can end while Iris still reads it.
  $effect(() => {
    if (items().length) now = new Date();
  });
  $effect(() => watch(until, (d) => (now = d)));
  return {
    get now() {
      return now;
    },
  };
}
