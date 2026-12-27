// The mails that an open page found dangerous since the lists came. A page reads its mail again, so it can know the danger
// up to a minute before its row does. A new read of the list at that moment can take the row and the page away while the
// person reads the warning. So the page tells it here, and the row changes only its words (issue 1408).
import { SvelteMap } from "svelte/reactivity";
import type { Message } from "../api";
import { danger } from "./danger";

/** By the ID of the mail. True: it is dangerous. False: Iris only did not check its links yet. */
export const suspects = new SvelteMap<string, boolean>();

/** What the engine says about this mail now. A mail that the person let in is a normal mail again. */
export function learn(mail: Message): void {
  const { held, waits } = danger(mail);
  if (!held) suspects.delete(mail.id);
  else if (suspects.get(mail.id) !== !waits) suspects.set(mail.id, !waits);
}
