// The words of a request to change your mailbox (`cs-`): what it asks, what you answered, and what Iris did
// (docs/spec/02-changeset-policy-ledger.md, section 5). Pure functions, so the tests need no page.
import type { Action, Changeset, Item, LedgerEntry, Target } from "../api";
import { capital, daysFrom, other, party } from "../format";
import { key, mail, shown, waits } from "../review";
import { faceOf } from "./brief";
import { type Letter, writes } from "./letter";
import { firm, sender } from "./mail";
import type { FaceLook } from "./parts/types";
import { clockTime, shortDay } from "./say";

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const arg = (a: Action, name: string) => (typeof a.args[name] === "string" ? (a.args[name] as string) : "");

/** The request as the engine has it, with the entry of the history for each change that you approved, and each mail that it writes, by the key of the change. */
export type Asked = { c: Changeset; entries: Record<string, LedgerEntry>; letters?: Letters };
export type Letters = Record<string, Letter>;
/** Why Iris does not make an approved change now: you stopped it, it only looks (observe mode), or your 5 seconds of Undo run (`soon`). */
export type Halt = "stopped" | "looks" | "soon" | "";

/** Who asks. The page never names a model. */
export function who(c: Changeset): string {
  const { kind, name } = c.author;
  if (kind === "triage" || name === "iris") return "Iris";
  return name || { person: "You", agent: "An agent", local: "A program on your computer" }[kind];
}
// These change what Iris says of a mail, not your mailbox, so Iris does them also while it only looks (spec 2, section 4).
const INSIDE = ["close", "decline", "defer", "correct", "skip", "mute", "dismiss"];
/** Iris only looks: does an approval of these changes wait? An undo names the step that it takes back, and Iris does not hold it (spec 2, section 7.4). */
export const looks = (mode: string | undefined, actions: Action[]): boolean => mode === "observe" && actions.some((a) => !a.targets.ledger?.length && !INSIDE.includes(a.verb));
/** The author reads your words and writes a new version. The rules of Iris do not read, and you do not write to yourself. */
export const listens = (c: Changeset): boolean => c.author.kind === "agent" || c.author.kind === "local";

/** What the changes touch: mails, or things that Iris made from them. Two changes of one mail count it once. */
function size(actions: Action[]): string {
  if (actions.every((a) => a.verb === "restore")) return count(actions.reduce((n, a) => n + (a.targets.ledger?.length ?? 0), 0), "earlier change");
  const things = new Set(actions.flatMap((a) => a.targets.items ?? [])).size;
  const mails = new Set(actions.flatMap((a) => (a.targets.items?.length ? [] : a.resolved.messages))).size;
  return [mails && count(mails, "mail"), things && count(things, "thing")].filter(Boolean).join(" and ") || count(0, "mail");
}

/** What Iris asks for, and what it did: the words before and after what the change touches. */
type Says = { ask: [string, string?]; did: [string, string?] };
const says = (ask: string, did: string, end = ""): Says => ({ ask: [ask, end], did: [did, end] });
function words(a: Action): Says {
  const label = `“${arg(a, "label")}”`;
  const day = arg(a, "until") || arg(a, "date");
  const field = arg(a, "field") || "a detail";
  switch (a.verb) {
    case "archive": return says("Archive", "Archived");
    case "inbox": return says("Move", "Moved", "to the inbox");
    case "label": return says(`Add the label ${label} to`, `Added ${label} to`);
    case "unlabel": return says(`Remove the label ${label} from`, `Removed ${label} from`);
    case "read": return says("Mark", "Marked", "as read");
    case "unread": return says("Mark", "Marked", "as unread");
    case "trash": return says("Move", "Moved", "to the trash");
    case "untrash": return says("Take", "Took", "out of the trash");
    case "restore": return says("Undo", "Undid");
    case "close": case "dismiss": return says("Close", "Closed");
    case "decline": return says("Decline", "Declined");
    case "defer": return says("Set", "Set", `aside until ${day ? shortDay(day) : "later"}`);
    case "correct": return says(`Correct ${field} of`, `Corrected ${field} of`);
    case "skip": return says("Skip", "Skipped");
    case "mute": return says("Mute", "Muted");
    default: return says(capital(a.verb), `Did “${a.verb}” for`);
  }
}
const letter = (a: Action, letters?: Letters) => letters?.[key(a)];
const phrase = ([before, after]: [string, string?], a: Action) => [before, size([a]), after].filter(Boolean).join(" ");
/** "Archive 412 mails". */
export const asks = (a: Action, letters?: Letters): string => (mail(a) ? writes(a, letter(a, letters)) : phrase(words(a).ask, a));
/** "Archived 412 mails". */
export const did = (a: Action, letters?: Letters): string => (mail(a) ? writes(a, letter(a, letters), true) : phrase(words(a).did, a));

/** The title of the request. It stays the same after your answer. */
export function title(c: Changeset, letters?: Letters): string {
  const all = asked(c);
  if (all.length === 1) return asks(all[0], letters);
  // The author writes a new version, and nobody decided a part of the old one.
  if (!all.length) return "A change to your mailbox";
  const mails = all.filter(mail);
  const rest = all.filter((a) => !mail(a));
  if (mails.length) {
    const some = `${mails.every((a) => a.verb === "send") ? "Send" : "Write"} ${count(mails.length, "mail")}`;
    return rest.length ? `${some} and change ${size(rest)}` : some;
  }
  const only = new Set(all.map((a) => words(a).ask.join())).size === 1;
  if (only) return [words(all[0]).ask[0], size(all), words(all[0]).ask[1]].filter(Boolean).join(" ");
  return c.author.kind === "triage" ? `Tidy ${size(all)} in your inbox` : `Change ${size(all)}`;
}

// Your rules (`policy` is their default) and Iris itself (`limit`, `engine`) decide without you.
const RULES = ["rule", "policy"];
const REFUSES = ["limit", "engine"];
const alone = (a: Action): boolean => !waits(a) && [...RULES, ...REFUSES].includes(a.decision?.by ?? "");

/** The part of the request that is for you. With nothing for you, it is the full request. */
export const asked = (c: Changeset): Action[] => ((mine) => (mine.length ? mine : shown(c)))(shown(c).filter((a) => !alone(a)));
/** What was decided without a question, beside the part for you. */
export const ruled = (c: Changeset): Action[] => ((mine) => shown(c).filter((a) => !mine.has(a)))(new Set(asked(c)));

const end = (text?: string | null) => (text ? `: ${text.replace(/[.\s]*$/, "")}` : "");
/** What became of a change, who decided it and why. Empty while it waits. */
export function fate(a: Action): string {
  const { state, by = "", reason } = a.decision ?? {};
  const rules = RULES.includes(by);
  switch (state) {
    case "denied": return by === "person" ? "You said no to this" : `${rules ? "Your rules said no to this" : "Iris refused this"}${end(reason)}`;
    case "approved": case "held": return rules ? "Your rules allow this" : "You approved this";
    case "applied": return a.verb === "send" ? "Sent" : rules ? "Your rules allowed this" : "Iris did this";
    case "failed": return `It did not work${end(reason)}`;
    case "undone": return "Undone";
    case "cancelled": return "Taken back";
    case "expired": return "It had no answer for 14 days";
    default: return "";
  }
}

// The arguments that `words` says. Each other one is in `detail`.
const TOLD: Record<string, string[]> = { label: ["label"], unlabel: ["label"], defer: ["until", "date"], correct: ["field"] };
/** The rest of what a change does, so that you approve nothing that you did not see: a new value, a reason. */
export const detail = (a: Action): string[] =>
  Object.entries(a.args).filter(([name]) => !TOLD[a.verb]?.includes(name)).map(([name, value]) => `${name === "value" ? "New value" : capital(name)}: ${typeof value === "string" ? value : JSON.stringify(value)}`);

const WAITS = ["proposed", "in_review", "approved", "held"];
/** What your rules allowed and Iris did not start: the end of the request takes it back too. */
export const along = (c: Changeset): Action[] => ruled(c).filter((a) => WAITS.includes(a.decision?.state ?? ""));
/** The request after you ended it: each change that Iris did not start is cancelled. */
export const ended = (c: Changeset): Changeset => ({ ...c, state: "withdrawn", withdrawn_by: "person", actions: c.actions.map((a) => (WAITS.includes(a.decision?.state ?? "") ? { ...a, decision: { state: "cancelled", by: "author" } } : a)) });

/** Why you must look at a change (spec 2 section 5.3). The flags of the words of a mail are on the page of that mail. */
export const LOOK: Record<string, string> = {
  bulk: "It is a part of a change to more than 500 mails",
  first_contact: "You do not know this sender",
};

/** The words of the next step: what you ticked, out of all. */
export function approve(yes: number, all: number): string {
  if (yes === 0) return "No";
  if (yes < all) return `Approve ${yes.toLocaleString("en-US")} of ${all.toLocaleString("en-US")}`;
  return all === 1 ? "Approve" : all === 2 ? "Approve both" : `Approve all ${all.toLocaleString("en-US")}`;
}

const YES = ["approved", "held", "applied", "failed", "undone"];
const both = (n: number) => (n === 1 ? "this" : n === 2 ? "both" : `all ${n.toLocaleString("en-US")}`);
const at = (value: string, now: Date) => (daysFrom(value, now) === 0 ? `at ${clockTime(value)}` : `on ${shortDay(value)}`);

/** Approved, and Iris did not do it yet. */
export const waited = (a: Action): boolean => ["approved", "held"].includes(a.decision?.state ?? "");
/** You approved this mail and stopped it in its minute. The store takes a no to an approved mail only with this reason. */
const stopped = (a: Action): boolean => a.verb === "send" && a.decision?.state === "denied" && a.decision.by === "person" && !!a.decision.reason?.startsWith("Cancelled in the outbox");
/** Who took the request back: "You", or its author. Empty when nobody did, or when the engine does not say who. */
const taker = (c: Changeset): string => (c.state !== "withdrawn" ? "" : c.withdrawn_by === "person" || c.author.kind === "person" ? "You" : c.withdrawn_by ? who(c) : "");
/** What became of a mail that you approved, in its request `c`. Empty while it waits to leave. */
export function became(a: Action, c: Changeset, entry?: LedgerEntry, now = new Date()): string {
  const { state, reason } = a.decision ?? {};
  if (stopped(a)) return "You stopped it, so it did not leave";
  if (waited(a)) return "";
  if (state === "applied") return `Sent${entry?.at ? ` ${at(entry.at, now)}` : ""}`;
  const why = entry?.error ?? reason;
  if (state === "failed") return why?.startsWith("unknown") ? "Iris does not know if this mail left" : `It did not leave${end(why)}`;
  if (state === "cancelled") return taker(c) ? `${taker(c)} took it back, so it did not leave` : "It did not leave";
  return `It did not leave${end(why)}`;
}
/** What a no does. Another change of the same request can be done: a rule allowed it, or you did. */
export function nothing(c: Changeset): string {
  const all = asked(c);
  const done = shown(c).filter((a) => YES.includes(a.decision?.state ?? ""));
  const other = done.some(mail) ? "other " : "";
  if (all.length && all.every(mail)) return `No ${other}mail leaves.`;
  return `Nothing ${done.length ? "else " : ""}changes in your mailbox${all.some(mail) ? `, and no ${other}mail leaves` : ""}.`;
}

/** What you answered and what it does. `settings`: the way out is in Settings. `undo`: what still takes it back. "all": the step ends more than what you see in this answer. */
export type Answer = { title: string; text: string; settings?: true; undo?: "stop" | "all" | "back"; yes: Action[]; no: Action[] };

/** The answer to the request, or null while it waits for you. What a mail does after your yes is in `became`, and not here. */
export function answer({ c, entries, letters }: Asked, halt: Halt, now = new Date()): Answer | null {
  const all = asked(c);
  const none = nothing(c);
  const others = ruled(c).some((a) => YES.includes(a.decision?.state ?? ""));
  const mine = all.filter((a) => a.decision?.by === "person");
  const yes = mine.filter((a) => YES.includes(a.decision?.state ?? "") || stopped(a));
  const no = mine.filter((a) => a.decision?.state === "denied" && !stopped(a));
  const of = (a: Action): LedgerEntry | undefined => (a.ledger ? entries[a.ledger] : undefined);
  const plain = yes.filter((a) => a.verb !== "send");
  const made = plain.filter((a) => a.decision?.state === "applied");
  const back = plain.filter((a) => a.decision?.state === "undone");
  const undo = plain.some((a) => of(a)?.can_undo) ? "back" as const : undefined;
  const parts = { yes, no };

  if (c.state === "withdrawn") {
    const title = taker(c) ? `${taker(c)} took this back` : "This request is over";
    const sent = yes.some((a) => a.verb === "send" && a.decision?.state === "applied");
    return { title, text: made.length || sent || others ? "What Iris did before stays." : back.length ? "Your mailbox is as it was." : none, undo, ...parts };
  }
  if (all.some(waits)) return null;
  if (!yes.length && !no.length) {
    if (c.state === "draft") return null;
    if (all.some((a) => a.decision?.state === "expired")) return { title: "This request is over", text: `It had no answer for 14 days. ${none}`, ...parts };
    const refused = all.filter((a) => REFUSES.includes(a.decision?.by ?? ""));
    const changed = all.some((a) => YES.includes(a.decision?.state ?? ""));
    const title = refused.length === all.length ? "Iris refused this" : !all.every(alone) ? "This request is over" : refused.length ? "This needed no answer from you" : "Your rules answered this";
    return { title, text: changed ? "" : none, ...parts };
  }
  const refused = no.length > 2 ? `You said no to ${no.length.toLocaleString("en-US")} changes.` : no.map((a) => `You said no to “${asks(a, letters)}”.`).join(" ");
  if (!yes.length) return { title: "You said no", text: none + (c.author.job ? ` ${who(c)} goes on with the job without ${all.length === 1 ? "it" : "them"}.` : ""), ...parts };
  if (back.length === yes.length) return { title: `You undid ${both(yes.length)}`, text: others ? "The changes that your rules allowed stay." : "Your mailbox is as it was.", ...parts };

  const wait = plain.filter(waited);
  // Iris only looks: it holds a change of the mailbox, and does each other one.
  const kept = halt === "looks" ? wait.filter((a) => looks("observe", [a])) : [];
  const failed = plain.filter((a) => a.decision?.state === "failed");
  const it = plain.length === 1 ? "the change" : "the changes";
  const text: string[] = [];
  let settings: true | undefined;
  if (plain.some((a) => of(a)?.undo_open)) text.push("Iris takes it back now.");
  else if (yes.some(waited) && halt === "soon") text.push("Iris starts in 5 seconds.");
  else if (wait.length && halt === "stopped") text.push("Iris is stopped, so this waits until you press Resume.");
  else if (kept.length) (text.push(`Iris only looks now, so ${kept.length === plain.length ? "this waits" : `${count(kept.length, "change")} ${kept.length === 1 ? "waits" : "wait"}`} until you choose “Follow my rules”.`), (settings = true));
  else if (wait.length) text.push(`Iris makes ${it} now.`);
  else if (made.length) {
    const last = made.map((a) => of(a)?.at ?? "").sort().at(-1);
    text.push(`Iris made ${made.length === plain.length ? it : count(made.length, "change")}${last ? ` ${at(last, now)}` : ""}.`);
  }
  for (const a of failed.slice(0, 2)) {
    const e = of(a);
    const some = e && e.changed > 0 ? ` Iris changed ${e.changed.toLocaleString("en-US")} of ${count(e.messages, "mail")}.` : "";
    text.push(`“${asks(a, letters)}” did not work${end(e?.error ?? a.decision?.reason)}.${some}`);
  }
  if (failed.length > 2) text.push(`${count(failed.length - 2, "more change")} did not work.`);
  if (refused) text.push(refused);
  // The end of a request ends each part of it that Iris did not start.
  const more = along(c).length;
  const mails = yes.filter((a) => a.verb === "send" && waited(a)).length;
  const too = wait.length && halt !== "soon" ? [more ? `ends ${count(more, "change")} that your rules allowed` : "", mails ? `stops the ${mails === 1 ? "mail" : "mails"}` : ""].filter(Boolean) : [];
  if (too.length) text.push(`“Take it all back” also ${too.join(" and ")}.`);
  const name = back.length ? `You undid ${back.length} of ${yes.length}` : no.length ? "You approved a part" : `You approved ${both(yes.length)}`;
  return { title: name, text: text.join(" "), settings, undo: wait.length ? too.length ? "all" : "stop" : undo, ...parts };
}

const lastBefore = (c: Changeset) => (c.comments ?? []).filter((k) => k.revision < c.revision).at(-1);
const lastHere = (c: Changeset) => (c.comments ?? []).filter((k) => k.revision === c.revision).at(-1);
/** Your last words on the version before this one: this version is the answer to them. */
export const replied = (c: Changeset): string => lastBefore(c)?.text ?? "";
/** Your words on this version: the author writes a new one. */
export const wanted = (c: Changeset): string => lastHere(c)?.text ?? "";
/** All your other words to the author, the oldest first. `lead` and `here`: the page shows the words of `replied` or `wanted` already. */
export const earlier = (c: Changeset, lead: boolean, here: boolean): NonNullable<Changeset["comments"]> =>
  (c.comments ?? []).filter((k) => !(lead && k === lastBefore(c)) && !(here && k === lastHere(c)));

/** A mail or a thing that a change touches, as one line that opens it. */
export type Lined = { id: string; title: string; sub: string; address?: string; date?: string | null; face: FaceLook; gone?: true };
const gone = (id: string, title: string): Lined => ({ id, title, sub: "", face: { icon: "mail", square: true }, gone: true });
export function mailLine(m: Target): Lined {
  if (m.gone) return gone(m.id, "A mail that is not in your mailbox any more");
  const from = sender(m.from, false, false, firm(m));
  return { id: m.id, title: from.name, sub: m.subject || "No subject", address: m.from.address ?? undefined, date: m.received, face: from.face };
}
export function thingLine(id: string, item: Item | null): Lined {
  if (!item || item.status === "gone") return gone(id, "A thing that is not in Iris any more");
  const from = other(item);
  return { id, title: item.title, sub: from ? party(from) : "", face: faceOf(item) };
}
/** The senders of a change in a few words: "Market Morning, Mail Weekly and more". */
export function some(lines: Lined[], total: number): string {
  const names = [...new Set(lines.filter((l) => !l.gone).map((l) => l.title))].slice(0, 2);
  return names.join(", ") + (names.length && total > names.length ? " and more" : "");
}
