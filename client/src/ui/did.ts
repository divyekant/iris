// The page of one change that Iris made: who did it, what stands on its card, and its mails (card R6-39).
import type { HandledAction, Item, LedgerEntry, LedgerMessage, LedgerUnknown, ListedMail } from "../api";
import { capital, other, party } from "../format";
import { day, did, keptRow, nothing, rule, things, who, type Group } from "./activity";
import { faceOf } from "./brief";
import { firm, sender } from "./mail";
import { AGAIN } from "./mailed";
import type { MailRow } from "./parts/Mails.svelte";
import type { ChipLook } from "./parts/types";
import { agentName, ago, clockTime } from "./say";

/** The line above the title: "Iris did this, by your rule". */
export function top(e: LedgerEntry): string {
  if (e.undo_of) return "You undid an earlier change";
  const by = e.author.kind === "agent" ? agentName(e.author.name) : e.author.kind === "local" ? (e.author.name ?? "A tool on your computer") : e.author.kind === "triage" || e.decided_by === "rule" ? "Iris" : "You";
  const how = by === "You" ? "" : e.decided_by === "rule" ? ", by your rule" : e.decided_by === "person" ? ", and you approved it" : "";
  return `${by} did this${how}`;
}

/** What a change means for the mails. It tells what Iris did then: a later change can move the same mails again. */
const MEANS: Record<string, string> = {
  archive: "An archived mail stays in your mailbox.",
  inbox: "Iris moved the mails to your inbox.",
  trash: "Your mail service deletes what is in the trash after some time.",
  send: "A mail that left cannot come back.",
  draft: "Iris wrote the draft to your mailbox, and it did not send it.",
};
const STATE = "This changed only your brief, not your mailbox.";
const some = (n: number, of: number) => (n === of ? (of === 1 ? "The mail" : `All ${of.toLocaleString("en-US")} mails`) : `${n.toLocaleString("en-US")} of ${things(of, "mail")}`);
/** "3 of 14 mails went back to your inbox." */
const went = (e: LedgerEntry) => `${some(e.returned ?? 0, e.changed)} ${e.verb === "trash" ? "came out of the trash" : e.verb === "archive" ? "went back to your inbox" : "went back"}.`;

/**
 * The words of the way back from an undo, while there is one. After some undos of a part, the last one holds
 * only its own mails, so the words say how many go along.
 */
export function redoLabel(e: LedgerEntry, later?: LedgerEntry): string | undefined {
  if (e.state !== "undone" || !later?.can_undo || later.id !== e.undone_by) return undefined;
  const mails = later.changed - (later.returned ?? 0);
  if (mails === (e.returned ?? 0) && later.items === e.items) return "Do it again";
  return `Do it again for ${later.items > 0 ? things(later.items, "thing") : things(mails, "mail")}`;
}

/** The card: what was decided, and what it does now. `later` is the step that did the undo. */
export function card(e: LedgerEntry, later?: LedgerEntry): { title: string; text: string } {
  const back = e.returned ?? 0;
  const unsure = (e.unknown ?? 0) > 0 ? `Iris could not confirm ${things(e.unknown!, "mail")}. Look at ${e.unknown === 1 ? "it" : "them"} in your mailbox.` : "";
  const says = (title: string, ...text: (string | null | undefined | false)[]) => ({ title, text: [...text, unsure].filter(Boolean).join(" ") });
  if (e.state === "writing") return says("Iris does this now", "This can take a minute.");
  if (e.undo_open) return says("Iris undoes this now", `${e.items > 0 ? "A thing" : "A mail"} that changed again, or that is gone, stays as it is. This can take a minute.`);
  if (later?.undo_open) return says("Iris does this again now", "A mail that changed again, or that is gone, stays as it is. This can take a minute.");
  // `back` counts the mails of now: a mail that Iris changed again is not back any more.
  if (later?.state === "undone") return back ? says("You did a part of this again", went(e)) : says("You did this again", "You undid it first.");
  if (e.state === "undone") {
    const rest = e.changed - back;
    const mails = e.changed > 0 && e.returned !== undefined && went(e);
    return says("You undid this", mails, mails && rest > 0 && "The others changed again, or they are gone, so they stayed as they were.", e.decided_by === "rule" && "Your rule goes on for new mail.");
  }
  if (e.state === "failed") return says(e.changed ? "Iris did only a part of this" : "Iris could not do this", e.changed > 0 && `Iris changed ${e.changed.toLocaleString("en-US")} of ${things(e.messages, "mail")}.`, back > 0 && went(e), e.error);
  if (nothing(e)) return says("Nothing changed", `${e.items > 0 ? "Each thing" : "Each mail"} changed again before, or it is gone.`, e.retry && "The earlier change still has its Undo.");
  if (back) return says("You undid a part of this", went(e));
  const skipped = e.undo_of && e.skipped > 0 ? `${things(e.skipped, e.items > 0 ? "thing" : "mail")} stayed as ${e.skipped === 1 ? "it was" : "they were"}, because ${e.skipped === 1 ? "it" : "they"} changed again or ${e.skipped === 1 ? "is" : "are"} gone.` : "";
  const title = e.undo_of ? "You undid an earlier change" : e.decided_by === "rule" ? "Your rule allows this" : e.author.kind === "person" ? "You decided this" : e.decided_by === "person" ? "You approved this" : "Iris did this";
  // A done change can have a note of the engine, for example a draft that stays in Outlook after the send.
  return says(title, skipped || (e.items > 0 ? STATE : (MEANS[e.verb] ?? "The mails stay where they are.")), e.error);
}

/** The words of the Undo of the whole change. */
export function undoLabel(e: LedgerEntry): string {
  if (e.returned || e.undo_open) return "Undo the rest";
  return e.changed > 1 ? `Undo all ${e.changed.toLocaleString("en-US")}` : "Undo";
}

export type Fact = { name: string; value: string; opens?: string };
/** Around the page. `opens` is the page of the value. */
export function facts(e: LedgerEntry, now = new Date()): Fact[] {
  const out: Fact[] = [{ name: "Done", value: `${day(e.at, now)}, ${clockTime(e.at)}` }];
  if (e.decided_by === "rule") out.push({ name: "Decided by", value: rule(e), ...(e.rule && { opens: `rule/${e.rule}` }) });
  else out.push({ name: "Decided by", value: e.decided_by === "person" || e.author.kind === "person" ? "You" : capital(who(e).replace(/ did this$/, "")) });
  if (e.author.job) out.push({ name: "Job", value: e.author.goal ?? "The job of this change", opens: e.author.job });
  if (e.verb === "send" && e.mail?.to) out.push({ name: "To", value: `${e.mail.to}${e.mail.recipients > 1 ? ` and ${e.mail.recipients - 1} more` : ""}` });
  if (e.undo_of) out.push({ name: "It undid", value: "An earlier change", opens: e.undo_of });
  if (e.undone_by) out.push({ name: "Undone by", value: "A later change", opens: e.undone_by });
  return out;
}

const SAYS: Partial<Record<LedgerMessage["state"], MailRow["chip"]>> = {
  returning: { text: "Goes back now", tone: "plain" },
  back: { text: "Back", tone: "plain" },
  unchanged: { text: "Not changed", tone: "plain" },
  unknown: { text: "Check it", tone: "late" },
};
/** A mail of the change, as a line. */
export function mailRow(m: LedgerMessage, now = new Date()): MailRow {
  const chip = SAYS[m.state];
  return { ...line(m, now), chip };
}
function line(m: ListedMail, now: Date): MailRow {
  if (m.gone) return { id: m.id, shut: true, name: "This mail is not in Iris any more", sub: "It was moved or deleted", face: { icon: "mail", square: true } };
  // Iris never repeats the words of a dangerous mail: not its name, and not its subject.
  const who = sender(m.from, false, m.hostile, firm(m));
  return { id: m.id, name: who.name, sub: m.hostile ? "This mail looks dangerous" : m.subject?.trim() || "(no subject)", face: who.face, when: ago(m.received, now) };
}

// A change that Iris could not confirm.

/** The thread of the mail at Gmail, in the mailbox that has it. */
const atGmail = ({ account, thread }: { account: string; thread: string }) => `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#all/${encodeURIComponent(thread)}`;
type Unsure = LedgerUnknown["messages"][number];
/** Where the mail is on the web, and its address there. A mailbox at IMAP has none. */
const web = (m: Unsure): MailRow["at"] => (m.gmail ? { name: "Gmail", href: atGmail(m.gmail) } : m.outlook ? { name: "Outlook", href: m.outlook } : undefined);
/** A mail to check, with the way to it in the mailbox. */
export const unsureRow = (m: Unsure, now = new Date()): MailRow => ({ ...line(m, now), ...(m.gone && { sub: "Look for it in your mailbox" }), at: web(m) });
/** What the person has to know before they look at these mails of one change. */
export function doubt(e: LedgerEntry, mails: Unsure[]): string {
  const n = e.unknown ?? 0;
  const wish = did({ ...e, state: "writing" });
  const at = mails.map(web);
  const it = n > 1 ? "these" : e.messages > 1 ? "this one" : "it";
  // Outlook can give an address for one mail and none for another. So only the full list says that all have one, or none has.
  const all = at.length >= n;
  const way = all && at.every(Boolean) ? "" : !all || at.some(Boolean) ? " If a mail has no link here, look for it in your mail app." : ` Iris has no link to ${n > 1 ? "them" : "it"}, so look in your mail app.`;
  return `${at.find(Boolean)?.name ?? "Your mailbox"} did not answer when Iris wanted to ${wish[0].toLowerCase()}${wish.slice(1)}. Look if ${it} changed.${way}`;
}

// What Iris did without the person.

const HANDLED: Partial<Record<HandledAction["state"], ChipLook>> = {
  approved: { text: "Waits", tone: "plain" },
  held: { text: "On hold", tone: "plain" },
  failed: { text: "Failed", tone: "late" },
  undone: { text: "Undone", tone: "plain" },
  denied: { text: "Not done", tone: "plain" },
};
/** A row of an open page that the list of now does not have at its place. Iris does not know why, so it does not repeat the old words: the mail can be dangerous now. */
export const oldRow = (id: string): MailRow => ({ id, name: "This moved or changed", sub: "You find it in the new list, if it is still there", face: { icon: "mail", square: true }, shut: true });
/** A change that a rule decided, with only its time, because the day stands above it. It has a page after Iris started it. */
export function handledRow(a: HandledAction): MailRow {
  const done = a.state === "applied" || a.state === "undone";
  const e = { verb: a.verb, args: a.args, messages: a.messages, changed: a.messages, items: a.items ?? 0, title: a.title ?? null, mail: null, skipped: 0, state: done ? "applied" : "writing" } as unknown as LedgerEntry;
  // An approved action with an entry of the ledger is at work. A failed one can have changed some of its mails.
  const [chip, note]: [ChipLook | undefined, string] = !a.ledger || (a.state !== "approved" && a.state !== "failed") ? [HANDLED[a.state], ""] : a.state === "approved" ? [{ text: "Started", tone: "plain" }, ""] : [HANDLED.failed, `Some ${a.items ? "things" : "mails"} can have changed. `];
  return { id: a.ledger ?? `${a.changeset}/${a.revision}/${a.n}`, name: did(e), sub: `${note}${rule(a)}${a.at ? `, ${clockTime(a.at)}` : ""}`, face: { icon: "iris", square: true }, chip, shut: !a.ledger };
}

export const KEPT = "Kept out of your brief";
/** What the rules decided, one group for each day, and what they hide. An action keeps its ID here when it gets its entry of the ledger. */
export function decided(actions: HandledAction[], hidden = 0, now = new Date()): Group[] {
  const days = new Map<string, Group>();
  for (const a of actions) {
    const name = a.at ? day(a.at, now) : "Earlier";
    const group = days.get(name) ?? { name, things: [] };
    group.things.push({ id: `${a.changeset}/${a.revision}/${a.n}`, title: "", sub: "", face: {}, did: a });
    days.set(name, group);
  }
  return [...days.values(), ...(hidden ? [{ name: KEPT, things: [keptRow(hidden)] }] : [])];
}

/** The name of the rule that hides a thing. The engine writes "Hidden by rule 2: No shop alerts". */
export function hides(item: Item): string {
  const name = /^Hidden by rule \d+: (.+)$/s.exec(item.attention?.reason ?? "")?.[1];
  return name ? `Your rule “${name}”` : item.attention?.rule ? `Your rule ${item.attention.rule}` : "Your rule";
}
/** The newer things that can be the same as `item`. They are not in the list, so each one stands under it (specification 1, section 7.5). */
export const twinRows = (item: Item, ids: string[] = []): MailRow[] => ids.map((id) => ({ id, name: AGAIN, sub: `Like “${item.title}”`, face: { icon: "mail", square: true } }));
/** A thing that a rule keeps out of the brief. `why`: the rule stands in the row, because the things have more than one rule. */
export function hiddenRow(item: Item, why: boolean): MailRow {
  const who = other(item);
  const name = who ? party(who) : item.title;
  return { id: item.id, name, sub: [who && item.title, why && hides(item)].filter(Boolean).join(". "), face: faceOf(item) };
}
