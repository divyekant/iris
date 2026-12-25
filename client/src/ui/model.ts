// The words and the amounts of what reads the mail (GET /api/model). No answer of the engine holds a key.
import { dollars, some, type Model, type ModelSetting } from "./settings";

export type { Model, ModelSetting };
export type Provider = Model["provider"];
/** A model of a provider. The prices are null when Iris does not know them. */
export type Listed = { id: string; name: string; price_in: string | null; price_out: string | null };
/** The mail that waits, and what it costs. No `code`: no amount is necessary. */
export type Estimate = { messages: number; recent: number; cost: string | null; code: string | null };

// For each mail, the engine counts 1,500 tokens for its own words, the text of the mail, and 400 tokens that the model
// writes (`PROMPT_TOKENS` and `OUTPUT_TOKENS` of crates/iris-understand). With a usual mail, that is 5 to 1.
const perMail = ({ price_in, price_out }: Listed) => 5 * Number(price_in) + Number(price_out);
/** The hosted model that costs the least to read the mail, of those with a price that Iris knows. */
export const cheapest = (models: Listed[]): Listed | undefined => models.filter((m) => m.price_in !== null && m.price_out !== null).sort((a, b) => perMail(a) - perMail(b))[0];

/**
 * The amount that a person wrote, as the engine takes it: "5", "5.00 USD", "$5" or "5,50". It gives
 * undefined for each other text. "1,000" can be one or one thousand, so it is no amount.
 * No library: currency.js, numeral and @internationalized/number read "5,50" as 550, and "1,000" as 1000. big.js reads no
 * "5 USD".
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
