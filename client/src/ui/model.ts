// The words and the amounts of what reads the mail (GET /api/model). No answer of the engine holds a key.
import { dollars, some, type Model, type ModelSetting } from "./settings";

export type { Model, ModelSetting };
export type Provider = Model["provider"];
/** A model of a provider. The prices are null when Iris does not know them. */
export type Listed = { id: string; name: string; price_in: string | null; price_out: string | null };
/** The mail that waits, and what it costs. No `code`: no amount is necessary. */
export type Estimate = { messages: number; recent: number; cost: string | null; code: string | null };

/** The hosted model with the lowest price that Iris knows. */
export const cheapest = (models: Listed[]): Listed | undefined =>
  models.filter((m) => m.price_in !== null).sort((a, b) => Number(a.price_in) - Number(b.price_in) || Number(a.price_out) - Number(b.price_out))[0];

/**
 * The amount that a person wrote, as the engine takes it: "5", "5.00 USD", "$5" or "5,50". It gives
 * undefined for each other text. "1,000" can be one or one thousand, so it is no amount.
 */
export function usd(text: string): string | undefined {
  const found = /^\s*\$?\s*(\d{1,9})(?:\.(\d{1,6})|,(\d{1,2}))?\s*(?:usd|dollars?|\$)?\s*$/i.exec(text);
  if (!found) return undefined;
  const [, whole, point, comma] = found;
  const part = (point ?? comma ?? "").replace(/0+$/, "");
  return `${Number(whole)}${part && `.${part}`}`;
}

/** What the page of the money says first: what waits, and what it costs. */
export function costs({ messages, cost }: Estimate): string {
  if (!messages) return "No mail waits now. Each new mail costs a little.";
  return `Iris must read about ${some(messages, "mail")}. That costs ${`about ${dollars(cost ?? "0")}`.replace("about Less", "less")}. Each new mail costs a little more.`;
}
/** The amount that the field has first: enough for the mail that waits, and for some weeks after it. */
export const offer = ({ cost }: Estimate): string => `${Math.max(5, Math.ceil(Number(cost ?? 0) * 1.25))}.00`;

/** What a model costs, in one line. */
export function rate({ price_in, price_out }: Pick<Listed, "price_in" | "price_out">): string {
  return price_in === null || price_out === null ? "" : `${dollars(price_in)} for 1 million tokens that it reads, and ${dollars(price_out)} for 1 million that it writes. A token is a part of a word.`;
}
