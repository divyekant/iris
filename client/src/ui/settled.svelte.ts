// What the person answered. The row of the thing gets quiet, says the answer, and keeps its place as
// long as the page is open. Then it goes away, to the side of the answer.
import { UNREACHABLE } from "../api";
import { find } from "./brief";
import { moment } from "./load.svelte.ts";
import { change, leaves } from "./motion";
import { nav } from "./nav.svelte.ts";
import { known, patient, refresh } from "./sources";

type Answer = {
  /** What the row says now: "Done", "Back on Friday". */
  said: string;
  /** The notices and the watches that end with it. */
  told: string[];
  /** The `moment` when the engine had the answer, after all lists had the time to read again. A list from before it is old. */
  at?: number;
  /** The person set it aside. Only the brief says that, so a brief from before the answer is old too. */
  aside: boolean;
};
export const answers: Record<string, Answer> = $state({});
/** The engine gave no answer. It can have done the work, so only a read says what is true. */
export const lost = (error: unknown): boolean => (error as Error | undefined)?.message === UNREACHABLE;

/**
 * The person answered the thing of `page`. `work` ends when the engine has the answer. If it fails,
 * the thing comes back, and the page says why.
 */
export function settle(page: string, said: string, side: "done" | "later", work: Promise<unknown>): void {
  const told = find(known(), [page])?.told ?? [];
  leaves(page, side);
  change(() => (answers[page] = { said, told, aside: side === "later" }));
  const mine = answers[page];
  const still = () => answers[page] === mine;
  work.then(
    async () => {
      const at = moment();
      await patient(refresh());
      if (still()) mine.at = at;
    },
    async (e: unknown) => {
      // If the engine has the answer, the lists know it before the row says the thing again.
      if (lost(e)) await patient(refresh());
      if (still()) change(() => delete answers[page]);
    },
  );
}

/**
 * The person takes the answer back. `work` ends when the engine did that. The thing is at its place then. If it fails, the answer stays.
 * An answer of an earlier visit is not here any more. So the thing gets one for this moment: then the list knows that the
 * person brought it back, and it is not new.
 */
export function unsettle(page: string, work: Promise<unknown>): void {
  const had = Object.hasOwn(answers, page);
  if (!had) change(() => (answers[page] = { said: "Comes back", told: [], aside: false }));
  const mine = answers[page];
  const end = () => answers[page] === mine && change(() => delete answers[page]);
  work.then(
    async () => {
      await patient(refresh());
      end();
    },
    async (e: unknown) => {
      if (lost(e)) await patient(refresh());
      // A list that has the thing again says that the engine took the answer back.
      if (!had || (lost(e) && find(known(), [page]))) end();
    },
  );
}

/** The page has something new that the answer does not cover, so its row asks again. */
export const reopen = (page: string): void => void (answers[page] && change(() => delete answers[page]));

// Forget an answer when no old list has the thing any more. As long as one has it, only this answer knows better:
// a list that did not load tries again by its own clock. The open page keeps its row.
$effect.root(() => {
  $effect(() => {
    for (const [page, { told, at, aside }] of Object.entries(answers)) {
      if (!at || nav.page === page) continue;
      const old = known(at);
      if (!(aside && old.brief) && !find(old, [page, ...told])) delete answers[page];
    }
  });
});
