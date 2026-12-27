// The two states of trouble that change each page: Iris is stopped, and Iris does not answer. This finds the one
// band for the state of now (docs/specs/2026-12-25-new-look.md, "The places"). Other trouble is a row in the brief.
import { iris } from "../access.svelte.ts";
import { SIGN_IN, SIGN_IN_FAILED, SIGN_IN_RETRY, UNREACHABLE } from "../api";
import { agoAt } from "./say";

/** What a button of the band does. */
export type Fix = "stop" | "resume" | "check" | "copy" | "reload";
export type Trouble = {
  title: string;
  /** Fixed words of Iris. `parts` gives its commands for the terminal. */
  text: string;
  /** The words for a small window, where they are shorter. */
  short?: string;
  /** The buttons, with the main one at the end. */
  fixes: Fix[];
};

export type Now = {
  /** Why the API cannot answer now, or "". */
  problem: string;
  stop: { stopped: boolean; since: string | null; live: number; busy: boolean; known: boolean; busyAction: "" | "stop" | "resume" };
  /** The step that the person took, until a read of the engine shows it. */
  wanted: "" | "stop" | "resume";
  /** The engine answers, but it does not say if Iris is stopped. */
  lost: boolean;
  /** How many approved mails leave after Resume. Undefined: not known. */
  mails: number | undefined;
};

// Around each command. The folder in a command can have each character other than this one.
const MARK = "\0";
const code = (words: string) => `${MARK}${iris(words)}${MARK}`;
/** The words of a band: each second part is a command. */
export const parts = (text: string): string[] => text.split(MARK);

const terminal = (words: string) => `Open Terminal on the machine that runs Iris, type ${code(words)} and press Enter.`;
/** The words for each reason of `api.ts`. */
const PROBLEM: Record<string, () => Trouble> = {
  // The engine can be away, or it runs and is stuck. The first command starts it in each case. The second one works with no engine.
  [UNREACHABLE]: () => {
    const text = `On the machine that runs Iris, type ${code("service install")} in Terminal to start it, or ${code("stop")} to stop its work.`;
    return { title: "Iris does not answer.", text: `${text} This page tries again by itself.`, short: text, fixes: ["copy"] };
  },
  [SIGN_IN]: () => ({ title: "Iris does not know this browser.", text: `${terminal("open")} Iris then opens in a new tab.`, fixes: ["copy"] }),
  [SIGN_IN_FAILED]: () => ({ title: "This address to sign in is not valid any more.", text: `${terminal("open")} Iris then opens in a new tab.`, fixes: ["copy"] }),
  [SIGN_IN_RETRY]: () => ({ title: "Iris could not sign you in.", text: "Load this page again.", fixes: ["reload"] }),
};
const why = (problem: string): Trouble => PROBLEM[problem]?.() ?? { title: problem, text: "", fixes: [] };

const count = (n: number, one: string, many: string) => `${n === 1 ? "1" : n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** "1 mail leaves", "3 mails leave". */
export const leave = (n: number): string => count(n, "mail leaves", "mails leave");

/** What still runs after a Stop: "1 job still runs." With nothing, the stop is complete. */
export const runs = ({ live, busy }: { live: number; busy: boolean }): string =>
  [live ? `${count(live, "job still runs", "jobs still run")}.` : "", busy ? "A change of your mailbox still runs." : ""].filter(Boolean).join(" ");

/**
 * The band of now, or null. A Stop or a Resume with no confirmed answer comes first: the engine can have done it, or
 * not. A band about work that can run has Stop, because a stop must always be possible. What follows from a stop ("no mail leaves") is said only at the end, when a read showed a complete stop.
 */
export function trouble({ problem, stop, wanted, lost, mails }: Now, now = new Date()): Trouble | null {
  // The step has no confirmed answer. With no sign-in, a second press gets the same refusal, so the sign-in is the way out.
  const open = (title: string, still: string, command: string, fixes: Fix[]): Trouble => {
    if (problem && problem !== UNREACHABLE) {
      const more = why(problem);
      return { title, text: [still, more.title, more.text].filter(Boolean).join(" "), fixes: more.fixes };
    }
    const also = problem ? ` You can also type ${code(command)} in Terminal on the machine that runs Iris.` : "";
    return { title, text: still + also, short: still, fixes };
  };
  if (stop.busyAction === "stop") return { title: "Iris stops now.", text: "This can take 20 seconds.", fixes: [] };
  if (stop.busyAction === "resume") return { title: "Iris starts again now.", text: "", fixes: ["stop"] };
  if (!stop.known && wanted === "stop") {
    const still = `A job can still run, and ${mails ? count(mails, "mail", "mails") : "a mail"} can leave.`;
    return open("Iris did not confirm the stop.", still, "stop", ["stop"]);
  }
  if (!stop.known && wanted === "resume") {
    return open("Iris did not confirm that it runs again.", "Mails can leave now, or they can still wait.", "resume", ["stop", "resume"]);
  }
  if (problem) return why(problem);
  // One read can fail. But after a stop, the old answer is not enough to say that nothing leaves.
  if (!stop.known && !lost && !stop.stopped) return null;
  if (!stop.known) return { title: "Iris does not know if it is stopped.", text: "A job can run, and a mail can leave.", fixes: ["stop", "check"] };
  if (!stop.stopped) return null;
  const still = runs(stop);
  if (still) return { title: "The stop is not complete.", text: still, fixes: ["stop", "resume"] };
  const calm = "No job runs, no mail leaves and your mailbox does not change.";
  const after = mails ? `After Resume, ${leave(mails)} in one minute.` : "";
  const since = agoAt(stop.since, now).replace("Yesterday", "yesterday");
  return { title: `Iris is stopped${since && ` since ${since}`}.`, text: [calm, after].filter(Boolean).join(" "), short: after || calm, fixes: ["resume"] };
}
