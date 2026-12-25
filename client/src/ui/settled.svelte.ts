// What the person answered. The row of the thing gets quiet, says the answer, and keeps its place as
// long as the page is open. Then it goes away, to the side of the answer.
import { silence } from "../api";
import { find, type Thing } from "./brief";
import { moment } from "./load.svelte.ts";
import { change, leaves } from "./motion";
import { nav, open } from "./nav.svelte.ts";
import { tell } from "./notice.svelte.ts";
import { known, patient, refresh } from "./sources";

type Answer = {
  /** What the row says now: "Done", "Back on Friday". */
  said: string;
  /** The notices and the watches that end with it. */
  told: string[];
  /** The `moment` when the engine had the answer, after all lists had the time to read again. A list from before it is old. */
  at?: number;
};
export const answers: Record<string, Answer> = $state({});

/**
 * The person answered the thing of `page`. `work` ends when the engine has the answer. If it fails,
 * the thing comes back, and the page says why. If that page is closed, a notice has the way to it.
 */
export function settle(page: string, said: string, side: "done" | "later", work: Promise<unknown>): void {
  const thing = find(known(), [page]);
  const told = thing?.told ?? [];
  leaves(page, side);
  change(() => (answers[page] = { said, told }));
  const mine = answers[page];
  const still = () => answers[page] === mine;
  work.then(
    async () => {
      const at = moment();
      await patient(refresh());
      if (still()) mine.at = at;
    },
    (e) => {
      // A newer answer, or an Undo, says more than this one.
      if (!still()) return;
      change(() => delete answers[page]);
      lost(page, thing, silence(e) ? "Iris does not know if it saved your answer" : "Not saved");
    },
  );
}

/** A step of a page that is closed did not work, or Iris does not know it: `text` says which. An open page says so itself. */
function lost(page: string, thing: Thing | undefined, text: string): void {
  if (nav.page !== page) tell({ text, about: `Look at ${thing ? `“${thing.title}”` : "it"} again.`, step: { label: "Open", act: () => open(page, { place: "brief", list: "" }) }, bad: true });
}

/** The person takes the answer back. `work` ends when the engine did that. The thing is at its place then. If it fails, the answer stays, and the page or a notice says so. */
export function unsettle(page: string, work: Promise<unknown>): void {
  const mine = answers[page];
  work.then(
    async () => {
      await patient(refresh());
      if (answers[page] === mine) change(() => delete answers[page]);
    },
    (e) => {
      if (answers[page] && answers[page] !== mine) return;
      lost(page, find(known(), [page]), silence(e) ? "Iris does not know if Undo worked" : "Undo did not work. Your answer stays");
    },
  );
}

// Forget an answer when no old list has the thing any more. As long as one has it, only this answer knows better:
// a list that did not load tries again by its own clock. The open page keeps its row.
$effect.root(() => {
  $effect(() => {
    for (const [page, { told, at }] of Object.entries(answers)) if (at && nav.page !== page && !find(known(at), [page, ...told])) delete answers[page];
  });
});
