// The way from one thing to the next. The list says which things come one after the other. "Next",
// the arrows at the top of the phone and a push to the side all go this way.
import { nav, pick, shut } from "./nav.svelte.ts";

export type Lane = {
  /** The pages of the rows, in the order of the list, with the open one. */
  pages: string[];
  /** The name of the group, when these are the rows of one group only. */
  name?: string;
  /** The person answered the open one. The others wait. */
  done?: boolean;
};

let from = $state.raw<() => Lane | undefined>(() => undefined);
// A page that you opened from another page is not a step of this way.
const lane = $derived(nav.trail.length ? undefined : from());
const at = $derived(lane?.pages.indexOf(nav.page) ?? -1);

/** Say what the list shows. Call it while the component of the list starts. */
export function walks(get: () => Lane | undefined): void {
  $effect(() => {
    from = get;
    return () => {
      if (from === get) from = () => undefined;
    };
  });
}

/** The page of the next thing (`1`) or of the one before (`-1`). After the last one, the way goes on with those that you did not answer. */
export function near(step: 1 | -1): string {
  if (!lane || at < 0) return "";
  return lane.pages[at + step] ?? (step > 0 && lane.done ? lane.pages.find((page) => page !== nav.page) : "") ?? "";
}

/** Go there. */
export function walk(step: 1 | -1): void {
  const page = near(step);
  if (page) pick(page, { from: step > 0 ? "right" : "left" });
}

/** After an answer: go on with the next thing, or close the page when this was the last one. */
export const goOn = (): void => (near(1) ? walk(1) : shut());

/** The step of a page that is answered: "Next", while another thing waits. It is calm: the person did what the page asked. */
export const next = () => (near(1) ? { main: { label: "Next", act: goOn } } : undefined);

/** Where the person is on this way, or null when there is only one thing. */
export function spot(): { name?: string; text: string; done: boolean } | null {
  const count = lane?.pages.length ?? 0;
  if (!lane || at < 0 || (count < 2 && !lane.done)) return null;
  if (lane.done) return { text: count > 1 ? `${count - 1} left` : "All done", done: true };
  return { name: lane.name, text: `${at + 1} of ${count}`, done: false };
}

/**
 * After "Show more", the keyboard goes on with the first new row: the page `next`. `from` had the keyboard at the press.
 * When the person moved it since then, it stays there.
 */
export function onward(list: HTMLElement, next: string | undefined, from: Element | null): void {
  const now = document.activeElement;
  if (next && (now === from || now === document.body)) list.querySelector<HTMLElement>(`[data-k="r:${next}"] .row`)?.focus({ preventScroll: true });
}
