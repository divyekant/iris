// Fixtures: the mails that the page of a mail shows in its own way, and the answers that change them.
import type { GateAnswer, Message, Summary } from "../src/api";

/** A mail as the engine gives it. The sender writes `date`, so the type of the client does not have it (issue 1372). */
export type Sent = Message & { date?: string | null };

const at = (day: number, h: number, m = 0) => new Date(Date.UTC(2026, 10, day, h, m)).toISOString();
/** Mails that the page of a mail shows in its own way: a dangerous one, a sender that looks like a known one, and mails that left the mailbox. */
const TO = { account: "a-1", to: "you@example.com", cc: null, gone: false, hostile: [], holds: [], released: [], sender_kind: "stranger", near_copy: null, trusted_sender: null, labels: ["INBOX"], items: [] } as const;
export const SPECIAL: Record<string, Sent> = Object.fromEntries(
  [
    { id: "m-9101", date: at(17, 6, 20), from: { name: "Example Bank", address: "help@examp1e-bank.example" }, subject: "Your account is locked", hostile: ["dmarc", "link"], text: "Dear customer,\n\nYour account is locked. Open the link below in 24 hours to keep your money.\n\n[example-bank.example/unlock](https://unlock.examp1e-bank.example/a)" },
    { id: "m-9102", date: "2031-01-01T00:00:00Z", received: at(16, 17, 2), from: { name: "Northwind Finance", address: "billing@northwlnd.example" }, subject: "New bank details for the contract", sender_kind: "hostile", near_copy: { sender: "p-9102", of: "northwind.example" }, text: "Hello,\n\nPlease use the new bank details in this mail for the next payment." },
    { id: "m-9103", date: "2026-08-20T09:00:00Z", from: { name: "Lamp & Co", address: "news@lamp.example" }, subject: "Summer sale", sender_kind: "service", gone: true, text: null },
    { id: "m-9104", date: at(12, 9, 0), from: { name: "Lamp & Co", address: "news@lamp.example" }, subject: "Last days of the sale", sender_kind: "service", gone: true, text: "The sale ends on Sunday." },
    { id: "m-9105", date: at(16, 11, 0), from: { name: null, address: "you@example.com" }, subject: "Re: Contract draft v3", labels: ["SENT"], to: "Dana Whitfield <dana@northwind.example>", cc: "legal@northwind.example", text: "Hi Dana,\n\nI read section 4 on Monday." },
    { id: "m-9106", date: at(16, 12, 0), from: { name: "A shop", address: "win@prize.example" }, subject: "You won", labels: ["SPAM"], hostile: ["spam", "link"], text: "Open https://prize.example/now" },
    { id: "m-9107", account: "a-2", date: at(16, 15, 20), from: { name: "Dana Whitfield", address: "dana@northwind.example" }, subject: "Contract draft v3", sender_kind: "person", to: Array.from({ length: 40 }, (_, i) => `person${i + 1}@northwind.example`).join(", "), cc: "legal@northwind.example", items: ["c-311", "c-999999", "r-1201"], text: "Hi, version 3 is here. Legal changed the notice period in section 4 from 30 to 60 days. The rest is the same.\n\nCan you review section 4 by Tuesday? I sign on Wednesday.\n\nDana" },
    { id: "m-9109", date: at(17, 9, 5), from: { name: "Sam Lee", address: "sam@example.org" }, subject: "The pictures", text: "They are here: https://example.org/pictures", holds: ["check"] },
    { id: "m-9110", date: at(16, 8, 0), from: { name: "Northwind Finance", address: "pay@northwlnd.example" }, subject: "Pay this today", sender_kind: "hostile", near_copy: { sender: "p-9110", of: "northwind.example" }, hostile: ["link", "phishing"], text: "Pay at https://northwlnd.example/pay" },
    { id: "m-9108", date: at(17, 9, 0), from: { name: "Sam Lee", address: "sam@example.org" }, subject: null, text: null },
  ].map((m) => [m.id, holding({ ...TO, received: m.date, thread: `t-${m.id.slice(2)}`, ...m } as unknown as Sent)]),
);
/** A mail with the reasons that hold it now, as the engine makes them. */
function holding(m: Sent): Sent {
  const marks = m.hostile.filter((mark) => !m.released?.includes(mark));
  return { ...m, holds: [...marks, ...(m.sender_kind === "hostile" ? ["sender"] : []), ...m.holds.filter((reason) => reason === "check")] };
}
/** POST /api/messages/{id}/release and /unrelease, as the engine answers. */
export function releasePost(id: string, verb: string): [number, unknown] {
  const m = SPECIAL[id];
  if (!m) return [404, { error: "Not found." }];
  const now = verb === "release" ? m.hostile.filter((mark) => ["dmarc", "spoof", "link"].includes(mark)) : [];
  if (m.gone) return [409, { error: "This mail is gone." }];
  if (verb === "release" && !now.length) return [409, { error: "Iris holds this mail for a reason that you cannot release here." }];
  if (verb === "unrelease" && !m.released?.length) return [409, { error: "You did not release this mail." }];
  SPECIAL[id] = holding({ ...m, released: now });
  // Iris reads the mail again after each of them. The next look at it comes after that.
  return [200, { ...SPECIAL[id], reading: true }];
}
/** The trust of the look-alike senders p-9102 and p-9110, and its end. */
export function trust(sender: string, answer: string): GateAnswer {
  const on = answer === "trust";
  const id = `m-${sender.slice(2)}`;
  const m = SPECIAL[id];
  const changed = on !== !!m.trusted_sender;
  SPECIAL[id] = holding({ ...m, sender_kind: on ? "person" : "hostile", near_copy: on ? null : { sender, of: "northwind.example" }, trusted_sender: on ? sender : null });
  return { id: sender, address: m.from.address ?? "", name: "Northwind Finance", kind: on ? "person" : "hostile", decided_by: on ? "person" : "engine", declined: false, changed };
}
/** GET /api/held: the mails that Iris keeps out now, newest first. */
export function held(query: URLSearchParams): { count: number; messages: Summary[]; next: string | null } {
  const all = Object.values(SPECIAL).filter((m) => !m.gone && m.holds.some((reason) => reason !== "check")).map((m) => ({ ...m, received: m.received ?? "" }));
  const newest = all.sort((a, b) => b.received.localeCompare(a.received));
  const from = newest.findIndex((m) => m.id === query.get("after")) + 1;
  const messages = newest.slice(from, from + Number(query.get("limit") ?? 50));
  return { count: all.length, messages, next: from + messages.length < all.length ? messages[messages.length - 1].id : null };
}
