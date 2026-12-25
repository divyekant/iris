// The questions of one talk with Iris. Each answer costs money, so the same question is asked one time
// only (docs/specs/2026-12-25-new-look.md, "Find").
import { ask, thread } from "../ask.svelte.ts";
import { change } from "./motion";

/** The same question again costs nothing: its answer in this talk becomes the newest one. Gives false if there is none. */
export function told(question: string): boolean {
  const turn = thread.turns.find((t) => t.question === question && t.answer);
  if (turn && turn !== thread.turns.at(-1)) thread.turns = [...thread.turns.filter((t) => t !== turn), turn];
  return !!turn;
}

/** The next question, on the page of the answer. A question that failed does not stay above it. */
export function goOn(text: string): void {
  const question = text.trim();
  if (!question || thread.busy) return;
  change(() => {
    thread.turns = thread.turns.filter((turn) => !turn.error);
    // "Try again" sends the old question. Another one in the field stays there.
    if (thread.draft.trim() === question) thread.draft = "";
    if (!told(question)) void ask(question);
  });
}
