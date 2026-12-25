// The date of the mail that a thing comes from. A list by date uses it: the time when Iris made the thing is
// not the date of its mail, because Iris does not read the mails in their order.
import { get, type Item, type Summary } from "../api";
import { origin } from "../format";

/** The date of the mail of a thing that does not say it, for each ID of a thing. */
export type Mailed = Record<string, string>;

const own = (item: Item) => item.latest?.at ?? item.published;
export const mailDate = (item: Item, mailed: Mailed): string => own(item) ?? mailed[item.id] ?? item.created;

/** Add the dates of the mails of these things to `mailed`, for those that do not say it. */
export async function dates(items: Item[], mailed: Mailed): Promise<void> {
  const need = items.filter((i) => !own(i) && !mailed[i.id] && i.sources.length);
  const ids = [...new Set(need.map(origin))];
  const parts = Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, (i + 1) * 200));
  const answers = await Promise.all(parts.map((part) => get<{ messages: Partial<Summary>[] }>(`messages?ids=${part.join(",")}`)));
  const of = new Map(answers.flatMap((a) => a.messages).map((m) => [m.id, m.date]));
  for (const item of need) mailed[item.id] = of.get(origin(item)) ?? item.created;
}

/** The newest mail first. Two mails of one moment keep their order. */
export function byMail(items: Item[], mailed: Mailed): Item[] {
  const at = new Map(items.map((i) => [i, Date.parse(mailDate(i, mailed))]));
  return [...items].sort((a, b) => at.get(b)! - at.get(a)!);
}
