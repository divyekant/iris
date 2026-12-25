// The two states of trouble that change each page: Iris is stopped, and Iris does not answer. This finds the one
// band for the state of now (docs/specs/2026-12-25-new-look.md, "The places"). Other trouble is a row in the brief.
import { SIGN_IN, SIGN_IN_FAILED, SIGN_IN_RETRY, UNREACHABLE } from "../api";
import { agoAt } from "./say";

/** What a button of the band does. */
export type Fix = "stop" | "resume" | "check" | "copy" | "reload";
export type Trouble = {
  title: string;
  /** Fixed words of Iris. A part between two ` is a command for the terminal. */
  text: string;
  /** The words for a small window, where they are shorter. */
  short?: string;
  /** The buttons, with the main one at the end. */
  fixes: Fix[];
  /** This step runs now. */
  busy?: Fix;
};

export type Now = {
  /** Why the API cannot answer now, or "". */
  problem: string;
  stop: { stopped: boolean; since: string | null; live: number; busy: boolean; known: boolean; busyAction: "" | "stop" | "resume" };
  /** The step that the person took, until a read of the engine shows it. */
  wanted: "" | "stop" | "resume";
  /** The engine answers, but it does not say if Iris is stopped. */
  lost: boolean;
  /** How many approved mails wait to leave. Undefined: not known. */
  mails: number | undefined;
};

const terminal = (command: string) => `Open Terminal on the machine that runs Iris, type \`${command}\` and press Enter.`;
/** The words for each reason of `api.ts`. */
const PROBLEM: Record<string, Trouble> = {
  [UNREACHABLE]: { title: "Iris does not answer.", text: `${terminal("iris service install")} This page tries again by itself.`, fixes: ["copy"] },
  [SIGN_IN]: { title: "Iris does not know this browser.", text: `${terminal("iris open")} Iris then opens in a new tab.`, fixes: ["copy"] },
  [SIGN_IN_FAILED]: { title: "This address to sign in is not valid any more.", text: `${terminal("iris open")} Iris then opens in a new tab.`, fixes: ["copy"] },
  [SIGN_IN_RETRY]: { title: "Iris could not sign you in.", text: "Load this page again.", fixes: ["reload"] },
};

const count = (n: number, one: string, many: string) => `${n === 1 ? "1" : n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** "1 mail leaves", "3 mails leave". */
export const leave = (n: number): string => count(n, "mail leaves", "mails leave");

/** The band of now, or null. A stop that the person asked for comes first: a job can still run. */
export function trouble({ problem, stop, wanted, lost, mails }: Now, now = new Date()): Trouble | null {
  const away = problem === UNREACHABLE;
  if (stop.busyAction === "stop") return { title: "Iris stops now.", text: "This can take 20 seconds.", fixes: [] };
  if (!stop.known && wanted === "stop") {
    const still = `A job can still run, and ${mails ? count(mails, "mail", "mails") : "a mail"} can leave.`;
    return { title: "Iris did not confirm the stop.", text: away ? `${still} You can also type \`iris stop\` in Terminal on the machine that runs Iris.` : still, short: still, fixes: ["stop"] };
  }
  if (problem) return PROBLEM[problem] ?? { title: problem, text: "", fixes: [] };
  if (!stop.known && wanted === "resume" && !(stop.stopped && stop.busyAction))
    return { title: "Iris did not confirm that it runs again.", text: "Jobs and mails can still wait.", fixes: ["resume"], busy: stop.busyAction || undefined };
  if (!stop.known && lost) return { title: "Iris does not know if it is stopped.", text: "A job can run, and a mail can leave.", fixes: ["check"] };
  if (!stop.stopped) return null;
  const busy = stop.busyAction || undefined;
  if (stop.live || stop.busy) {
    const jobs = stop.live ? `${count(stop.live, "job still runs", "jobs still run")}.` : "";
    return { title: "The stop is not complete.", text: [jobs, stop.busy ? "A change of your mailbox still runs." : ""].filter(Boolean).join(" "), fixes: ["stop", "resume"], busy };
  }
  const calm = "No job runs, no mail leaves and your mailbox does not change.";
  const after = mails ? `After Resume, ${leave(mails)} in one minute.` : "";
  const since = agoAt(stop.since, now).replace("Yesterday", "yesterday");
  return { title: `Iris is stopped${since && ` since ${since}`}.`, text: [calm, after].filter(Boolean).join(" "), short: after || calm, fixes: ["resume"], busy };
}
