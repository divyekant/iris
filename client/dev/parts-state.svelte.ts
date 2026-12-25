// The things that are done in the sample list: their rows are gone.
import { change, leaves } from "../src/ui/motion";
import { pick } from "../src/ui/nav.svelte.ts";

export const gone: string[] = $state([]);

// The things with an answer, in the order of the list.
const THINGS = ["s-1", "c-1", "c-2", "v-1", "c-3", "c-4", "g-1"];

/** The row of `id` leaves the list, and the next thing opens. After the last thing in the list comes the first one, and after all of them the list. */
export const goOn = (id: string): void =>
  change(() => {
    leaves(id, "done");
    gone.push(id);
    const at = THINGS.indexOf(id);
    pick([...THINGS.slice(at), ...THINGS.slice(0, at)].find((x) => !gone.includes(x)) ?? "");
  });
