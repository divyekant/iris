// What the person answered. The row of the thing gets quiet, says the answer, and keeps its place as
// long as the page is open. Then it goes away, to the side of the answer.
import { silence } from "../api";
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
  /** The question or the request that it answers. */
  version?: string;
  /** The `moment` when the engine had the answer, after all lists had the time to read again. A list from before it is old. */
  at?: number;
  /** The person set it aside. Only the brief says that, so a brief from before the answer is old too. */
  aside: boolean;
};
export const answers: Record<string, Answer> = $state({});

/** The watches and the notices of now that a mail came with. */
const came = () => {
  const { watches = [], notices } = known();
  return [...watches.filter((w) => w.state === "arrived"), ...(notices?.notices ?? [])];
};
/** The mail that a watch or a notice of now came with. */
export const mailOf = (id: string): string | undefined => came().find((t) => t.id === id)?.message?.id;
/** The watches and the notices of now that one mail came with. For the person, they are one notice. */
export const toldOf = (mail: string): string[] => came().filter((t) => t.message?.id === mail).map((t) => t.id);
/**
 * What brought the thing of `page` to the brief, in the answers of now. The page of a watch or of a notice is about its
 * mail, also when the brief has the mail in the row of a task.
 */
export function toldNow(page: string): string[] {
  const mail = mailOf(page);
  return mail ? toldOf(mail) : (find(known(), [page])?.told ?? []);
}

/**
 * The person answered the thing of `page`. `version`: the question or the request that the page shows, because the lists can come later. `told`: what ends with it.
 * `work` ends when the engine has the answer. If it fails, the thing comes back, and the page says why.
 * When it gives a list of IDs, only these ended with the answer.
 */
export function settle(page: string, said: string, side: "done" | "later", work: Promise<unknown>, version?: string, told = toldNow(page)): void {
  leaves(page, side);
  change(() => (answers[page] = { said, told, version, aside: side === "later" }));
  const mine = answers[page];
  const still = () => answers[page] === mine;
  work.then(
    async (ended) => {
      const at = moment();
      // What did not end is a row of its own at once, also when the next read of the lists fails.
      if (Array.isArray(ended) && still()) change(() => (mine.told = ended));
      await patient(refresh());
      if (still()) mine.at = at;
    },
    async (e: unknown) => {
      // If the engine has the answer, the lists know it before the row says the thing again.
      if (silence(e)) await patient(refresh());
      if (still()) change(() => delete answers[page]);
    },
  );
}

/**
 * The person takes the answer back. `work` ends when the engine did that. The thing is at its place then. If it fails, the answer stays.
 * The thing gets an answer of its own for this moment, also when the one of before is not here any more: then the list knows
 * that the person brought it back, and it is not new. It has no `at`, so a list from before the way back cannot end it.
 */
export function unsettle(page: string, work: Promise<unknown>): void {
  const was: Answer | undefined = answers[page];
  change(() => (answers[page] = { ...(was ?? { said: "Comes back", told: [], aside: false }), at: undefined }));
  const mine = answers[page];
  const end = () => answers[page] === mine && change(() => delete answers[page]);
  work.then(
    async () => {
      await patient(refresh());
      end();
    },
    async (e: unknown) => {
      if (silence(e)) await patient(refresh());
      // A list that has the thing again says that the engine took the answer back.
      if (!was || (silence(e) && find(known(), [page]))) end();
      // The answer stays, and a list from before this moment can still be without it.
      else mine.at = moment();
    },
  );
}

/** The page has something new that the answer does not cover, so its row asks again. */
export const reopen = (page: string): void => void (answers[page] && change(() => delete answers[page]));

// Forget an answer when no old list has the thing any more. As long as one has it, only this answer knows better:
// a list that did not load tries again by its own clock. The open page keeps its row, until the thing asks something new.
$effect.root(() => {
  $effect(() => {
    for (const [page, { told, at, version, aside }] of Object.entries(answers)) {
      if (!at) continue;
      const old = known(at);
      // With a brief, nobody reads or shows the list of the new senders.
      if (known().brief) delete old.gate;
      // Only a list from after the answer can have a new question. An old list can have an older one than the page had.
      const fresh = Object.fromEntries(Object.entries(known()).filter(([name]) => !old[name as keyof typeof old]));
      // The notice of a job has its question too, so the row asks again also when the list of the questions does not load.
      // The notice of an older engine has no version. The engine closes it with the answer, so it is about a new question.
      const next = version ? find(fresh, [page]) : undefined;
      const over = nav.page !== page && !(aside && old.brief) && !find(old, [page, ...told]);
      if ((next && next.version !== version) || over) delete answers[page];
    }
  });
});
