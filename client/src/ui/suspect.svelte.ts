// The mails that an open page found dangerous since the lists came. A page reads its mail again, so it can know the danger
// up to a minute before its row does. So the page tells it here, and the row changes its words at once (issue 1408).
// The next read of the list knows better: the engine gives no notice and no arrived watch of a mail that it holds. So a
// list that has the mail after that says that it is a normal mail again, for example after another window let it in.
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { Message } from "../api";
import { danger } from "./danger";
import { moment } from "./load.svelte.ts";

/** By the ID of the mail. True: it is dangerous. False: Iris only did not check its links yet. */
export type Suspects = ReadonlyMap<string, boolean>;
const found = new SvelteMap<string, { held: boolean; bad: boolean; from: number; at: number }>();

/** What the engine says about this mail, in a read that started at the moment `from`. A later read knows more, so a late answer changes nothing. */
export function learn(mail: Message, from: number): void {
  const { held, waits } = danger(mail);
  if (from >= (untrack(() => found.get(mail.id))?.from ?? 0)) found.set(mail.id, { held, bad: !waits, from, at: moment() });
}

/**
 * What the pages found after the last read of `list` started. When a page and the list read at the same time, nobody knows which
 * answer is newer. Then the danger counts, because a false name is worse than a minute with a wrong warning (issue 1447).
 */
export const suspects = (list: { since: number }): Suspects => new Map([...found].filter(([, { held, at }]) => held && at > list.since).map(([id, { bad }]) => [id, bad]));
