// The things that are done in the sample list: their rows are gone.
import { change, leaves } from "../src/ui/motion";
import { pick } from "../src/ui/nav.svelte.ts";

export const gone: string[] = $state([]);

/** Go on to the thing `next`. The row of `id` leaves the list. */
export const goOn = (id: string, next: string): void => change(() => (leaves(id, "done"), gone.push(id), pick(next)));
