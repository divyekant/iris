// The words of a mail that someone wants to send for you: what it is, who gets it, and what to check before it
// leaves (docs/specs/2026-11-17-send-checks.md). Pure functions, so the tests need no page.
import type { Action, DraftContent, DraftView, FileView, Part, Recipient } from "../api";
import { FLAGS } from "../review";

/** The mail as its receiver gets it. */
export type Letter = {
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  files: FileView[];
  subject: Part[];
  body: Part[];
  /** Iris cannot read the draft, so you can only say no. */
  unreadable?: true;
  /** It answers a mail. */
  reply: boolean;
  /** The request does not name the subject, because an answer keeps the subject of its conversation. */
  keeps?: true;
  /** The draft that you can write further yourself (`d-N`). */
  yours?: string;
  /** A mail came into the conversation after this one was written. */
  late?: boolean;
  /** The newest mail of the conversation that it answers. */
  about?: { id: string; subject: string };
  /** The name of the receiver, from a mail of the address. Only for an address that you wrote to before. */
  name?: string;
};

const EMPTY = { to: [], cc: [], bcc: [], files: [], subject: [], body: [] };
export const fromView = (d: DraftView): Letter =>
  d.readable
    ? { to: d.to, cc: d.cc, bcc: d.bcc ?? [], files: d.attachments ?? [], subject: d.subject, body: d.body, reply: !!d.thread, yours: d.change && d.draft ? d.draft : undefined, late: d.newer_mail }
    : { ...EMPTY, unreadable: true, reply: !!d.thread };
const people = (list: unknown): Recipient[] => (Array.isArray(list) ? list.map((address) => ({ address: String(address) })) : []);
const text = (value: unknown): Part[] => (typeof value === "string" && value ? [{ text: value }] : []);
/** The same mail after the answer: the engine marks nothing in it any more. The arguments of a change have no subject for each answer to a conversation, and only for that (docs/specs/2026-11-25-draft-change.md). */
export const fromDraft = (d: Partial<DraftContent>, reply = !!d.thread || d.subject === undefined): Letter =>
  ({ ...(d.subject === undefined && { keeps: true as const }), to: people(d.to), cc: people(d.cc), bcc: people(d.bcc), files: d.attachments ?? [], subject: text(d.subject), body: text(d.body), reply });

/** The words of a marked text. */
export const plain = (parts: Part[]): string => parts.map((p) => p.text).join("");
const all = (l: Letter): Recipient[] => [...l.to, ...l.cc, ...l.bcc];

/** Who gets it: a name or an address, and how many more. */
export function whom(l: Letter): string {
  const [first, ...rest] = all(l);
  if (!first) return "";
  return (l.name ?? first.address) + (rest.length ? ` and ${rest.length} more` : "");
}
/** The name of the first receiver, when one of these senders has its address. A sender can give itself each name, so a mail to an address that is new to you keeps the address. */
export function named(a: Action, l: Letter, senders: { address: string; name: string }[]): string | undefined {
  const [first] = all(l);
  if (!first || a.flags.includes("new_recipient") || a.flags.includes("outside_thread")) return undefined;
  return senders.find((s) => s.address.toLowerCase() === first.address.toLowerCase())?.name;
}

/** "Send a reply to Dana Whitfield", "Save a draft to dana@acme.example". `past`: after Iris did it. */
export function writes(a: Action, l?: Letter, past = false): string {
  const what = a.verb === "draft" ? `${past ? "Saved" : "Save"} a draft` : `${past ? "Sent" : "Send"} a ${l?.reply ? "reply" : "mail"}`;
  return what + (l && whom(l) ? ` to ${whom(l)}` : "");
}

const short = (words: string) => ((flat) => ([...flat].length > 80 ? `${[...flat].slice(0, 80).join("").trim()}…` : flat))(words.replace(/\s+/g, " ").trim().replace(/\.$/, ""));
const SAYS: Record<string, (words: string) => string> = {
  new_recipient: (w) => `You never wrote to ${w} before.`,
  outside_thread: (w) => `${w} is not in this conversation.`,
  money: (w) => `It names an amount: “${w}”.`,
  date: (w) => `It names a date: “${w}”.`,
  attachment: (w) => `It says “${w}”, but it has no file.`,
  untrusted_content: (w) => `This part comes from another mail: “${w}”.`,
};
/** A flag that no part of the text shows, for example because Iris cannot read the mail. */
const ALONE: Record<string, string> = {
  new_recipient: "It goes to an address that you never wrote to.",
  outside_thread: "It goes to an address that is not in this conversation.",
  money: "It names an amount.",
  date: "It names a date.",
  attachment: "It speaks of a file, but it has no file.",
  untrusted_content: "It has words from another mail.",
};
/** The address that a recipient can stand for by mistake. `here`: that one is in the conversation, and the recipient is not. */
export const meant = (like: string, here: boolean): string => (here ? `But ${short(like)} is.` : `It looks like ${short(like)}.`);
/** What to look at before the mail leaves: each part that gave a flag, and each flag that no part shows. `source` is the mail of copied words. */
export function checks(a: Action, l?: Letter): { text: string; source?: string }[] {
  const out: { text: string; source?: string }[] = [];
  const on = new Set<string>();
  const add = (words: string, flags: string[] = [], source?: string) => {
    for (const flag of flags) (on.add(flag), out.push({ text: SAYS[flag]?.(short(words)) ?? `${FLAGS[flag] ?? flag}.`, ...(flag === "untrusted_content" && source && { source }) }));
  };
  if (l && !l.unreadable) {
    for (const r of all(l)) {
      add(r.address, r.flags);
      if (r.like && r.flags?.length) out[out.length - 1].text += ` ${meant(r.like, !r.flags.includes("new_recipient"))}`;
    }
    for (const p of [...l.subject, ...l.body]) add(p.text, p.flags, p.source);
  }
  for (const flag of a.flags) if (!on.has(flag)) out.push({ text: ALONE[flag] ?? `${FLAGS[flag] ?? flag}.` });
  return out;
}
