// The questions of one talk with Iris. Each answer costs money, so the same question is asked one time
// only (docs/specs/2026-12-25-new-look.md, "Find").
import { ask, thread, type Turn } from "../ask.svelte.ts";
import { change } from "./motion";

/** The same question again costs nothing: its answer in this talk becomes the newest one. Gives false if there is none. */
export function told(question: string): boolean {
  const turn = thread.turns.find((t) => t.question === question && t.answer);
  if (turn && turn !== thread.turns.at(-1)) thread.turns = [...thread.turns.filter((t) => t !== turn), turn];
  return !!turn;
}

// The end of the last question that went to the engine, and its place in the talk.
let run: Promise<unknown> = Promise.resolve();
let runs: Turn | undefined;
function go(question: string): void {
  run = ask(question);
  runs = thread.turns.at(-1);
}

/**
 * A question from Find starts a new talk, also while Iris reads for another one. Iris takes one question at a time, so
 * the page shows the new one at once, and it goes to the engine after the other one.
 */
export function begin(question: string): void {
  // A question that failed came back to the field of its own talk. Words that the person wrote there stay.
  if (thread.turns.some((turn) => turn.error && turn.question === thread.draft.trim())) thread.draft = "";
  if (!thread.busy) {
    thread.turns = [];
    return go(question);
  }
  thread.turns = [runs?.question === question ? runs : { question }];
  const mine = thread.turns[0];
  if (runs !== mine) void run.then(() => thread.turns[0] === mine && begin(question));
}

/** The next question, on the page of the answer. A question that failed does not stay above it. */
export function goOn(text: string): void {
  const question = text.trim();
  if (!question || thread.busy) return;
  change(() => {
    thread.turns = thread.turns.filter((turn) => !turn.error);
    // "Try again" sends the old question. Another one in the field stays there.
    if (thread.draft.trim() === question) thread.draft = "";
    if (!told(question)) go(question);
  });
}
