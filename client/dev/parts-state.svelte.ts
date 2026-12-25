// The things of the sample list: which ones are done, and what a push of a row does.
import { change, leaves } from "../src/ui/motion";
import { nav, pick } from "../src/ui/nav.svelte.ts";
import { tell } from "../src/ui/notice.svelte.ts";
import type { Push } from "../src/ui/parts/types";

export const gone: string[] = $state([]);
/** What the person answered on the page of a thing. Its row keeps its place while the page is open, and then it is gone, as after a push. */
export const said: Record<string, string> = $state({});
/** Those of `ids` that are in the list. */
export const here = (...ids: string[]): string[] => ids.filter((id) => !gone.includes(id) && (!said[id] || nav.page === id));

// The things with an answer, in the order of the list.
const THINGS = ["s-1", "c-1", "c-2", "v-1", "c-3", "c-4", "g-1"];

/** The row of `id` leaves the list, and the next thing opens. After the last thing in the list comes the first one, and after all of them the list. */
export const goOn = (id: string): void =>
  change(() => {
    leaves(id, "done");
    gone.push(id);
    const at = THINGS.indexOf(id);
    pick([...THINGS.slice(at), ...THINGS.slice(0, at)].find((x) => here(x).length) ?? "");
  });

const away = (id: string, title: string, to: "done" | "later") => {
  leaves(id, to);
  gone.push(id);
  if (nav.page === id) nav.page = "";
  tell({ text: to === "done" ? "Done" : "Back tomorrow", about: title, undo: () => change(() => gone.splice(gone.indexOf(id), 1)) });
};
/** What a push of the row does, as the page of the thing. `asks`: it needs an answer, so it has no Done. `late`: the engine needs a moment. `fails`: it says no the first time. */
export const push = (id: string, title: string, { asks = false, late = false, fails = false } = {}): Push => {
  const go = (to: "done" | "later") => () => {
    if (!late) return away(id, title, to);
    const again = () => change(() => away(id, title, to));
    return new Promise<void>((end) => setTimeout(() => (fails ? tell({ text: "Iris could not save that", about: title, bad: true, step: { label: "Try again", act: again } }) : away(id, title, to), end()), 300));
  };
  return { done: asks ? undefined : go("done"), later: go("later") };
};
