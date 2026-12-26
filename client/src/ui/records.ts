// The things that Iris keeps from the mail, such as a receipt or a booking (spec 1, section 6.4): their names, their fields in words.
import { access } from "../access.svelte.ts";
import { today } from "../act";
import type { Item } from "../api";
import { capital, field, party, RECORD_FIELDS } from "../format";
import type { IconName } from "./icons";
import { ago, clockTime, shortDay } from "./say";

type Kind = {
  /** Many of them, and one with its article. */
  name: string;
  one: string;
  icon: IconName;
  /** The field that says what it is. Without it, the title of the item does. */
  main?: string;
  /** One to three more fields, for the table of all. */
  table: string[];
};
export const KINDS: Record<string, Kind> = {
  receipt: { name: "Receipts", one: "A receipt", icon: "receipt", main: "vendor", table: ["date", "amount", "order"] },
  booking: { name: "Bookings", one: "A booking", icon: "booking", table: ["start", "location", "reference"] },
  statement: { name: "Statements", one: "A statement", icon: "invoice", main: "issuer_name", table: ["period_end", "balance", "due_date"] },
  ticket: { name: "Tickets", one: "A ticket", icon: "ticket", main: "event", table: ["start", "venue", "seat"] },
  contract: { name: "Contracts", one: "A contract", icon: "doc", main: "name", table: ["effective", "expires", "parties"] },
  event: { name: "Events", one: "An event", icon: "booking", main: "name", table: ["start", "location"] },
  other: { name: "Files", one: "A file", icon: "doc", table: ["summary"] },
};
/** A newer engine can know more types. */
export const kindOf = (type = "other"): Kind => (Object.hasOwn(KINDS, type) ? KINDS[type] : KINDS.other);

const NAMES: Record<string, string> = {
  vendor: "Shop", amount: "Amount", date: "Date", order: "Order", items: "Bought",
  kind: "Kind", reference: "Booking code", start: "Starts", end: "Ends", location: "Place",
  issuer_name: "From", period_start: "First day", period_end: "Last day", balance: "Balance", due_date: "Due",
  event: "Event", venue: "Place", seat: "Seat", name: "Name", parties: "Between", effective: "Starts", expires: "Ends", summary: "What it says",
};
/** The name of a field in the words of Iris. */
export const label = (key: string): string => (Object.hasOwn(NAMES, key) ? NAMES[key] : capital(key.replaceAll("_", " ")));

// These say what they are without their name.
const CLEAR = ["date", "start", "amount", "balance", "location", "venue", "summary"];
/** The same for a line with no names above it: "Ends: Dec 31". */
export function short(item: Item, key: string, now = new Date()): string {
  const text = cell(item, key, now);
  return text && !CLEAR.includes(key) ? `${label(key)}: ${text}` : text;
}

/** "2026-02-30" has the form of a day and is none. The clock of the browser makes March 2 of it. */
function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(value);
}
const TIME = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i;
/**
 * A time as the mail gives it. "11:05+01:00" is 11:05 on the clock at that place, also when the person is far away.
 * A time in UTC has no place, so it shows on the clock of the person.
 * A value that is no time stays as the mail has it.
 */
function local(value: string): { day: string; time: string; there: boolean } | undefined {
  const [, day, time, zone] = TIME.exec(value) ?? [];
  if (!day || !isDay(day) || Number.isNaN(Date.parse(value))) return undefined;
  const mine = { day: today(new Date(value), access.zone), time: clockTime(value), there: false };
  if (/^z$/i.test(zone)) return mine;
  const words = clockTime(`${day}T${time}:00Z`, "UTC");
  return { day, time: words, there: words !== mine.time || day !== mine.day };
}
// Two of these on one day differ only by the clock.
const CLOCK = ["start"];
/** The value of a field in a table. Only the start of a thing has its time there. */
export function cell(item: Item, key: string, now = new Date()): string {
  const value = item.fields?.[key];
  if (typeof value !== "string") return field(value);
  const at = local(value);
  if (at) return CLOCK.includes(key) ? `${ago(at.day, now)}, ${at.time}${at.there ? " local time" : ""}` : ago(at.day, now);
  return isDay(value) ? ago(value, now) : value;
}

/** What the thing is, in a table: the shop of a receipt, or its title. */
export const main = (item: Item): string => field(item.fields?.[kindOf(item.type).main ?? ""]) || item.title;

/** The title without the kind, which stands above it: "Receipt: Example Books, 24.50 EUR" is "Example Books, 24.50 EUR". */
export function heading(item: Item): string {
  const start = `${item.type}: `;
  const rest = item.title.slice(start.length).trim();
  return item.title.toLowerCase().startsWith(start) && rest ? rest : item.title;
}

/** What was bought: "2 × Notebook, 8.00 EUR". */
function thing(value: unknown): string {
  const { name, quantity, amount } = (value ?? {}) as { name?: unknown; quantity?: unknown; amount?: unknown };
  return [`${Number(quantity) > 1 ? `${quantity} × ` : ""}${field(name)}`, field(amount)].filter(Boolean).join(", ");
}

/** Each field with a value, in the order of its type: its name, and its lines. */
export function facts(item: Item, now = new Date()): { name: string; lines: string[] }[] {
  const keys = Object.hasOwn(RECORD_FIELDS, item.type ?? "") ? RECORD_FIELDS[item.type as string] : Object.keys(item.fields ?? {});
  const says = (key: string): string[] => {
    const value = item.fields?.[key];
    if (key === "items" && Array.isArray(value)) return value.map(thing);
    if (Array.isArray(value)) return value.map((one) => field(one));
    if (typeof value !== "string") return [field(value)];
    const at = local(value);
    if (at) return [`${year(at.day, now)}, ${at.time}${at.there ? " local time" : ""}`];
    return [isDay(value) ? year(value, now) : key === "kind" ? capital(value) : value];
  };
  const from = { name: "Mail from", lines: [party(item.issuer)] };
  return [...keys.map((key) => ({ name: label(key), lines: says(key) })), from].map(({ name, lines }) => ({ name, lines: lines.filter(Boolean) })).filter(({ lines }) => lines.length);
}
/** "Fri, Nov 20", with the year when it is another one on the calendar of the person. */
const year = (day: string, now: Date): string => (day.slice(0, 4) === today(now, access.zone).slice(0, 4) ? shortDay(day) : `${shortDay(day)}, ${day.slice(0, 4)}`);
