// Notices by rule (card R5-08): one notice for each new mail that a `notify` rule matched.
// Job notices (docs/specs/2026-11-25-job-notices.md): one notice for each move of a job to needs you.
import { get, post, type Summary } from "./api";

export type Notice = {
  id: string;
  /** The rule. Null for a job notice. */
  rule: number | null;
  /** The `j-` ID of the job of a job notice. Null or absent for a notice by rule. */
  job?: string | null;
  /** The name of the rule, or `Job due` or `Job question`. */
  rule_name: string;
  /** The sender, or the job ID, one line. */
  title: string;
  /** The subject, or the goal of the job, one line. */
  text: string;
  created: string;
  /** False: a model is set, and it did not read the mail. Then `title` and `text` are words of Iris. An older engine leaves it out. */
  checked?: boolean;
  /** The mail. Null for a job notice, and when the mail left the mailbox. */
  message: Summary | null;
};

/** One page of the notices. `count` is the count of all open notices. `next` is the `after` value of the next page. */
export type NoticePage = { count: number; notices: Notice[]; next: string | null };

/** The newest notices that are not done, newest first. An engine from before R5-08 has no route (404): no notices. */
export async function loadNotices(): Promise<Notice[]> {
  try {
    return (await get<NoticePage>("notices")).notices;
  } catch (e) {
    if ((e as { status?: number }).status === 404) return [];
    throw e;
  }
}

/** `changed`: this call did it. False: it was done already, for example in another window. */
export const doneNotice = (id: string) => post<{ done: string; changed: boolean }>(`notices/${encodeURIComponent(id)}/done`, {});

/** The engine adds notices each 10 seconds. */
export const NOTICE_POLL = 10_000;
