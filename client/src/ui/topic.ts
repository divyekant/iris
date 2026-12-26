// The things of a topic, in words and in the order of its page. The engine calls a topic a matter.
import { own, wrote, type Item, type Matter, type MatterList, type MatterView } from "../api";
import { capital, count, other, party } from "../format";
import { hold, held } from "./hold.svelte.ts";
import { nav } from "./nav.svelte.ts";
import { tell } from "./notice.svelte.ts";
import { ago, dueChip, shortDay } from "./say";
import { settle } from "./settled.svelte.ts";
import { refresh } from "./sources";

/** "Seven items". */
export const items = (n: number): string => capital(count(n, "item", "items"));

/** The due words of a chip inside a sentence: "due today", "due Friday", and "2 days late" as it is. */
function due(item: Item, now: Date): string {
  const chip = dueChip(item.due, now);
  if (!chip) return "";
  return chip.tone === "late" ? chip.text.toLowerCase() : `due ${chip.text.replace(/^To/, "to")}`;
}
const day = (value: string | undefined, now: Date) => ago(value, now).replace("Yesterday", "yesterday");
// What no longer waits for the person. Such a thing stays in its topic, and its line says why it is quiet.
const ENDED: Record<string, string> = {
  done: "done", declined: "you said no", cancelled: "not needed any more", muted: "you muted it", used: "used", dismissed: "you dismissed it", expired: "over", gone: "its mail is gone",
};

/**
 * The line under a thing of a topic: who it is from, and its day. "Dana Whitfield, due today".
 * `created` is the moment when Iris made the item, and not the day of its mail, so it is not here.
 */
export function about(item: Item, now = new Date()): string {
  const who = item.form === "record" ? (item.type && item.type !== "other" ? capital(item.type) : "File") : party(other(item));
  const when =
    ENDED[item.status] ??
    (item.status === "deferred" && item.deferred_until ? `set aside until ${shortDay(item.deferred_until)}` : undefined) ??
    (item.form === "commitment" ? due(item, now) : day(item.latest?.at, now));
  return [who, when].filter(Boolean).join(", ");
}

/** The parts of a topic: what waits for you first. An empty part is not there. */
export function parts({ items: all }: MatterView): { title: string; items: Item[] }[] {
  return [
    { title: "To do", items: all.commitment.filter((i) => i.direction === "you_owe") },
    { title: "Conversations", items: all.conversation },
    { title: "Receipts and files", items: all.record },
    { title: "You wait for", items: all.commitment.filter((i) => i.direction !== "you_owe") },
    { title: "Alerts", items: all.signal ?? [] },
  ].filter((part) => part.items.length);
}

export const LONGEST = 80;
/** The name of a topic as the engine takes it. A pasted name can have a tab or another control character, and the engine refuses these. */
export const clean = (name: string): string => name.replace(/\p{Cc}+/gu, " ").trim();
/** What is wrong with the name of a topic, or "". The engine takes 1 to 80 characters. */
export function wrongName(name: string): string {
  const n = [...clean(name)].length;
  return !n ? "A topic needs a name." : n > LONGEST ? `This name is too long. Take away ${count(n - LONGEST, "letter", "letters")} or more.` : "";
}

/** Why a change of a topic failed. A topic changes when one of its mails goes, so an old page can ask for what is not there. */
export function failed(e: unknown, what: string): string {
  const status = (e as { status?: number }).status;
  if (status === 404) return "Iris does not have this topic any more, because its mails changed.";
  if (status === 409) return own(e) || "This topic changed in the meantime. Look at it again.";
  return wrote(e, what, "Iris could not save this. Try again.");
}

/** The topics on the list. Each one keeps its place while the list is open, also after a decision. */
export type Board = { suggested: Matter[]; yours: Matter[] };
export function place(board: Board, { proposed, confirmed }: MatterList): Board {
  const now = new Map([...proposed, ...confirmed].map((m) => [m.id, m]));
  const there = new Set([...board.suggested, ...board.yours].map((m) => m.id));
  const keep = (old: Matter[], more: Matter[]) => [...old.map((m) => now.get(m.id) ?? m), ...more.filter((m) => !there.has(m.id))];
  return { suggested: keep(board.suggested, proposed), yours: keep(board.yours, confirmed) };
}

/**
 * A decision about the topic `id` that the engine cannot take back: it waits 5 seconds for Undo.
 * The page of the topic shows how it ends while it `asks`. Without that, and on another page, a failure comes as a notice.
 * `said` is what the row of the topic says in the brief from now on, when this step answers all of it.
 * It gives true when the engine did it.
 */
export async function decide(key: string, id: string, about: string, what: string, said: string, work: () => Promise<unknown>, asks = () => true): Promise<boolean> {
  const step = hold(key, work, (e) => failed(e, what));
  if (said) settle(id, said, "done", step.then((ok) => ok || Promise.reject()));
  const ok = await step;
  const end = held(key);
  // Undo changes nothing. Each other end does, and a failure can be only a lost answer.
  if (end) void refresh();
  if (!ok && end?.state === "failed" && !(nav.page === id && asks())) tell({ text: end.why, about, bad: true });
  return ok;
}
