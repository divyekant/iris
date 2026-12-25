// Why Iris keeps a mail out of the brief, in words for the person, and the one step that can let it in
// (docs/spec/01-mirror-store-forms.md, the hostile marks). Pure functions, with fixed words only: a dangerous mail
// writes none of them, except the domain of its address.
import { RELEASABLE, type Message } from "../api";

type Mail = Pick<Message, "from" | "hostile" | "released" | "sender_kind" | "near_copy" | "gone">;
export type Danger = {
  /** Iris keeps the mail out now. */
  held: boolean;
  /** The reasons, each as one sentence. For a mail that the person let in: what to look at. */
  why: string[];
  /** How the address differs from the one that the person knows. */
  near: string;
  /** What the person can do about the first reason, or why there is no step. */
  way: string;
  /** `release`: let this mail in. `trust`: trust its sender. */
  step?: "release" | "trust";
};

// The reasons in the order of what the person can see best. A mark can hold an honest mail, so the words say "can".
const WHY: Record<string, (domain: string) => string> = {
  spoof: () => "Its name can be false: it is the name or the address of somebody else.",
  dmarc: (domain) => `Its address can be false: ${domain || "its domain"} did not confirm this mail.`,
  link: () => "A link in it can lie: it goes to another site than it shows, or Iris could not check it.",
  phishing: () => "Its words look like a trick to get your password, your money or your data.",
  spam: () => "Your mail provider says that it is spam.",
};
const domain = (address: string | null | undefined) => address?.split("@").at(-1) ?? "";
const reasons = (marks: string[], from: string) => [
  ...Object.keys(WHY).filter((mark) => marks.includes(mark)).map((mark) => WHY[mark](from)),
  // A mark of a newer engine.
  ...(marks.some((mark) => !Object.hasOwn(WHY, mark)) ? ["Iris found a sign of danger in it."] : []),
];

/** What is different between two domains that look the same, when a few letters say it: `with “l” in place of “i”`. */
export function differs(domain: string, known: string): string {
  const [a, b] = [[...domain], [...known]];
  let start = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const [mine, theirs] = [a.slice(start, a.length - end).join(""), b.slice(start, b.length - end).join("")];
  // The letters of an "xn--" name are a code, so they say nothing.
  if (mine === theirs || mine.length > 3 || theirs.length > 3 || /(^|\.)xn--/.test(`${domain}.${known}`)) return "";
  if (!theirs) return `with “${mine}” added`;
  return mine ? `with “${mine}” in place of “${theirs}”` : `without “${theirs}”`;
}

export function danger(mail: Mail): Danger {
  const released = mail.released ?? [];
  const marks = mail.hostile.filter((mark) => !released.includes(mark));
  const from = domain(mail.from.address);
  const hostile = mail.sender_kind === "hostile";
  if (!marks.length && !hostile) return { held: false, why: reasons(released, from), near: "", way: "" };

  const copy = hostile ? mail.near_copy : null;
  const why = [...(copy ? ["Its address is almost the same as one that you know."] : hostile ? ["Its sender is marked as dangerous."] : []), ...reasons(marks, from)];
  const how = copy ? differs(from, copy.of) : "";
  const near = copy ? `You know ${copy.of}. This mail comes from ${from}${how && `, ${how}`}.` : "";
  const out = { held: true, why, near };
  // One step at a time: each answer takes one reason away, and the next one shows then.
  // What no answer can take away comes first, so that no step promises too much.
  if (marks.includes("phishing")) return { ...out, way: "You cannot let this mail in, because its words are the reason." };
  if (marks.includes("spam")) return { ...out, way: mail.gone ? "" : "If you know that this mail is honest, move it out of spam in your mailbox." };
  if (copy) return { ...out, way: "If you know this address, you can trust it. Iris then reads each mail from it.", step: "trust" };
  if (hostile || mail.gone || !marks.every((mark) => RELEASABLE.includes(mark))) return { ...out, way: "" };
  return { ...out, way: "If you know that this mail is honest, you can let it in.", step: "release" };
}
