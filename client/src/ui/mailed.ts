// The date of the mail that a thing comes from. A list by date uses it: the time when Iris made the thing is
// not the date of its mail, because Iris does not read the mails in their order.
import type { Item } from "../api";

/** The day when the mail of each thing arrived (`mailed` of `GET /api/items`). The other dates of a thing, such as
 * `published`, come from the header, and the sender writes that. */
export type Mailed = Record<string, string>;

export const mailDate = (item: Item, mailed: Mailed): string => item.latest?.at ?? mailed[item.id] ?? item.created;

/** The newest mail first. Two mails of one moment keep their order. */
export function byMail(items: Item[], mailed: Mailed): Item[] {
  const at = new Map(items.map((i) => [i, Date.parse(mailDate(i, mailed))]));
  return [...items].sort((a, b) => at.get(b)! - at.get(a)!);
}

/** The thing with the day when its mail arrived, for a row that shows the day of a letter. */
export const dated = (item: Item, mailed: Mailed): Item => (item.form === "feed" ? { ...item, published: mailDate(item, mailed) } : item);
