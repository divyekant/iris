// The mails that an open page found dangerous since the lists came. A page reads its mail again, so it can know the danger
// up to a minute before its row does. So the page tells it here, and the row changes its words at once (issue 1408).
// The next read of the list knows better: the engine gives no notice and no arrived watch of a mail that it holds. So a
// list that has the mail after that says that it is a normal mail again, for example after another window let it in.
import { SvelteMap } from "svelte/reactivity";
import type { Message } from "../api";
import { danger } from "./danger";
import { moment } from "./load.svelte.ts";

/** By the ID of the mail. True: it is dangerous. False: Iris only did not check its links yet. */
export type Suspects = ReadonlyMap<string, boolean>;
const found = new SvelteMap<string, { bad: boolean; at: number }>();

/** What the engine says about this mail now. */
export function learn(mail: Message): void {
  const { held, waits } = danger(mail);
  if (held) found.set(mail.id, { bad: !waits, at: moment() });
  else found.delete(mail.id);
}

/** What the pages found after the last read of `list` started. */
export const suspects = (list: { since: number }): Suspects => new Map([...found].filter(([, { at }]) => at > list.since).map(([id, { bad }]) => [id, bad]));
