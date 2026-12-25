// The time for a view with things that end, such as a login code.
import type { Item } from "../api";
import { watch } from "../clock";
import { nextExpiry } from "../format";

/** The time of now. It moves on when the first of these things ends. For the script of a component. */
export function ticking(items: () => Item[]): { readonly now: Date } {
  let now = $state.raw(new Date());
  const until = $derived(nextExpiry(items(), now));
  $effect(() => (until ? watch(until, (d) => (now = d)) : undefined));
  return {
    get now() {
      return now;
    },
  };
}
