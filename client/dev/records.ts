// Fixtures: more things that Iris keeps from the mail, so that a table has more than one page.
import type { Item } from "../src/api";

const day = (n: number) => new Date(Date.UTC(2026, 10, 16 - n, 9)).toISOString();
const one = (n: number, type: string, title: string, from: string, fields: Record<string, unknown>, at = n): Item => ({
  id: `r-${n + 2000}`,
  form: "record",
  status: "kept",
  title,
  type,
  issuer: { kind: "sender", sender: `p-${n + 200}`, address: from },
  fields,
  sources: [{ message: "m-55210", thread: "t-8700", role: "origin" }],
  created: day(at),
  updated: day(at),
  derived: { by: "rule", rule: 3 },
  matter: null,
  account: "a-1",
});

const SHOPS = [["Example Books", "EB"], ["Rail Pass", "RP"], ["Harbor Clinic", "HC"], ["Corner Garden", "CG"], ["Paint & Brush", "PB"]];
const receipts = Array.from({ length: 34 }, (_, i) => {
  const [shop, code] = SHOPS[i % 5];
  const amount = { value: (9.8 + ((i * 737) % 260)).toFixed(2), currency: i % 7 === 4 ? "USD" : "EUR" };
  return one(i, "receipt", `Receipt: ${shop}, ${amount.value} ${amount.currency}`, `orders@${code.toLowerCase()}.example`, { vendor: shop, amount, date: day(i * 3).slice(0, 10), ...(i % 6 !== 5 && { order: `${code}-${20431 - i * 13}` }) }, i * 3);
});
/** Newest first, as the engine gives them. */
export const kept: Item[] = [
  ...receipts,
  one(40, "statement", "Statement of Example Bank", "statements@bank.example", { issuer_name: "Example Bank", period_start: "2026-10-01", period_end: "2026-10-31", balance: { value: "2310.55", currency: "EUR" }, due_date: "2026-11-30" }, 10),
  one(41, "ticket", "Winter concert", "tickets@hall.example", { event: "Winter concert", start: "2026-12-18T20:00:00+01:00", venue: "Harbor Hall", seat: "Row 7, seat 12" }, 6),
  one(42, "contract", "Office lease", "legal@lease.example", { name: "Office lease", parties: [{ kind: "sender", sender: "p-9", name: "Harbor Offices", address: "legal@lease.example" }, { kind: "self" }], effective: "2027-01-01", expires: "2029-12-31" }, 8),
  one(43, "event", "Team day", "events@northwind.example", { name: "Team day", start: "2026-11-27T09:00:00Z", location: "Harbor Park" }, 4),
  one(44, "other", "Warranty of your bike", "service@bikes.example", { summary: "The frame has a warranty of 10 years, until August 2036." }, 90),
];

/** `/items?form=record&type=…`: `limit` things after `before`. */
export function records(q: URLSearchParams, more: Item[]) {
  const all = [...kept, ...more].filter((i) => i.type === q.get("type")).sort((a, b) => b.created.localeCompare(a.created));
  const from = q.get("before") ? all.findIndex((i) => i.id === q.get("before")) + 1 : 0;
  const items = all.slice(from, from + Number(q.get("limit") ?? 50));
  return { items, next: from + items.length < all.length ? items.at(-1)!.id : null };
}
export function counts(more: Item[]) {
  const all: Record<string, number> = {};
  for (const { type = "other" } of [...kept, ...more]) all[type] = (all[type] ?? 0) + 1;
  return all;
}
