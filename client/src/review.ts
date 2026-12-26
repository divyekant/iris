// Words for the review screen (R2-06): a changeset of spec 2 section 5.1 in
// plain sentences. Pure functions, so the tests need no DOM.
import type { Action, Changeset } from "./api";
const arg = (a: Action, key: string) => (typeof a.args[key] === "string" ? (a.args[key] as string) : "");

/** What the action does, as the start of a sentence: "Archive", "Add the label Finance". */
export function verb(a: Action): string {
  switch (a.verb) {
    case "archive":
      return "Archive";
    case "inbox":
      return "Move to the inbox";
    case "label":
      return `Add the label “${arg(a, "label")}” to`;
    case "unlabel":
      return `Remove the label “${arg(a, "label")}” from`;
    case "read":
      return "Mark as read";
    case "unread":
      return "Mark as unread";
    case "trash":
      return "Move to the trash";
    case "untrash":
      return "Take out of the trash";
    case "restore":
      return "Undo";
    case "close":
      return "Close";
    case "decline":
      return "Decline";
    case "defer":
      return `Defer to ${arg(a, "until") || arg(a, "date")}`;
    case "correct":
      return `Correct ${arg(a, "field") || "a field of"}`;
    case "send":
      return "Send";
    case "draft":
      return "Write the draft of";
    default:
      return a.verb;
  }
}

/** The key of an action: its number starts at 1 again in each revision. */
export const key = (a: Action) => `${a.revision}.${a.n}`;

/** The IDs that an action changes: its items, or the messages that submit resolved. */
export const targets = (a: Action) => (a.targets.items?.length ? a.targets.items : a.resolved.messages);

/** Why a person must look (spec 2 section 5.3), in words. */
export const FLAGS: Record<string, string> = {
  // Spec 2 section 5.3: the action, its changeset or the recent actions of the author cross 500 messages.
  bulk: "Part of a change to more than 500 messages",
  first_contact: "The thread is with a sender you do not know",
  new_recipient: "Goes to an address you never wrote to",
  outside_thread: "Goes to an address that is not in the thread",
  money: "Names an amount of money",
  date: "Names a date",
  attachment: "Mentions an attachment",
  untrusted_content: "Holds text from another message",
};

/** A person decides an action in these states (spec 2 sections 5.2 and 5.4). */
export const waits = (a: Action) => a.decision?.state === "proposed" || a.decision?.state === "in_review";

const OPEN = ["proposed", "in_review", "approved", "held"];

/**
 * The actions to show: each submitted action of the newest revision, an
 * action of an older revision that is still open (spec 2 section 5.5), and
 * each action that a withdraw cancelled. A draft action has no decision yet,
 * and a replaced action is history.
 */
export function shown(c: Changeset): Action[] {
  return c.actions.filter((a) => a.decision && a.decision.state !== "replaced" && (a.revision === c.revision || OPEN.includes(a.decision.state) || a.decision.state === "cancelled"));
}


/** The verbs whose action holds a mail text: the review shows the draft (card R4-07). */
export const mail = (a: Action) => a.verb === "send" || a.verb === "draft";
