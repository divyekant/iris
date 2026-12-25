// The first start: which of its steps is the one of now. The engine knows most of it, so a page load, or a command in the
// terminal, always goes on at the right step (docs/specs/2026-12-25-new-look.md, "The places").
import type { Account, Status } from "../api";
import { unfinished } from "../format";
import { money, type ModelSetting } from "./settings";

/**
 * What the engine cannot know. `begun`: this browser showed the first start. `read`: the person went on from the copy
 * to the AI. `done`: the person opened the brief, or Iris had its mail before this browser came.
 */
export type Kept = "" | "begun" | "read" | "done";
export type At = "connect" | "copy" | "model" | "cost" | "ready";

/** The accounts that stay. One that Iris removes now is not a mailbox of the person any more. */
export const stay = (status: Pick<Status, "accounts">): Account[] => status.accounts.filter((a) => a.state !== "removing");

/**
 * The status with only the accounts that stay. The engine counts the mails of all accounts together. So while it removes
 * one of them, nobody knows how many mails the others have, and the counts are 0.
 */
export function ours(status: Status): Status {
  const accounts = stay(status);
  return accounts.length === status.accounts.length ? status : { ...status, accounts, messages: { ...status.messages, total: 0, fetched: 0, understood: 0 } };
}

/** Must the person see the first start? Undefined: not known yet. */
export function due(status: Pick<Status, "accounts" | "model"> | undefined, kept: Kept): boolean | undefined {
  if (!status) return kept === "begun" || kept === "read" ? true : kept === "done" ? false : undefined;
  // Without a mailbox there is nothing else to show.
  if (!stay(status).length) return true;
  if (kept) return kept !== "done";
  // The person connected the mailbox in the terminal, and opens Iris now for the first time.
  return status.model === false && !stay(status).some((a) => a.mirror_ready_at);
}

/** The step of now. Undefined: the setting of the AI is not known yet. */
export function step(status: Pick<Status, "accounts">, setting: ModelSetting | undefined, kept: Kept): At | undefined {
  if (!stay(status).length) return "connect";
  if (kept !== "read") return "copy";
  if (!setting) return undefined;
  if (!setting.model) return "model";
  // Also when the money is used up, or is 0 USD: the AI reads nothing then.
  return money(setting) ? "cost" : "ready";
}

/** An account whose sign-in ended before its first copy was complete. Only the person can help it, also while other accounts copy. */
export const halted = (status: Status): Account | undefined => unfinished(status).find((a) => a.state === "needs_sign_in");

/** How much of the mail is on this machine, from 0 to 1. It is 1 only when each copy is complete. */
export function copied(status: Status): number {
  if (!stay(status).length) return 0;
  if (!unfinished(status).length) return 1;
  const { fetched, total } = status.messages;
  // The count of a copy that runs can be too low: new mail comes in.
  return total ? Math.min(0.99, fetched / total) : 0;
}
