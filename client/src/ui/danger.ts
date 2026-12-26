// Why Iris keeps a mail out of the brief, in words for the person, and the steps that can let it in
// (docs/spec/01-mirror-store-forms.md, the hostile marks). Pure functions, with fixed words only: a dangerous mail
// writes none of them, except the domain of its address. The engine says if it holds the mail (`holds`), not this file.
import { RELEASABLE, type Message } from "../api";

type Mail = Pick<Message, "from" | "holds" | "reading" | "released" | "near_copy" | "gone">;
/**
 * What the person can do, in words. `label`: the button. `release`: say that the checks are wrong. `trust`: trust the
 * sender. `look`: read the mail again, when Iris works on it now.
 */
export type Way = { text: string; step?: "release" | "trust" | "look"; label?: string };
export type Danger = {
  /** Iris keeps the mail out now. */
  held: boolean;
  /** Iris found nothing bad in it, and only did not check its links yet. */
  waits: boolean;
  /** The reasons, each as one sentence. For a mail that the person let in: what to look at. */
  why: string[];
  /** How the address differs from the one that the person knows. */
  near: string;
  ways: Way[];
};

// The reasons in the order of what the person can see best. A mark can hold an honest mail, so the words say "can".
const WHY: Record<string, (domain: string) => string> = {
  sender: () => "Its sender is marked as dangerous.",
  spoof: () => "Its name can be false: it is the name or the address of somebody else.",
  dmarc: (domain) => `Its address can be false: ${domain || "its domain"} did not confirm this mail.`,
  link: () => "A link in it can lie: it goes to another site than it shows, or Iris could not check it.",
  phishing: () => "Its words look like a trick to get your password, your money or your data.",
  spam: () => "Your mail provider says that it is spam.",
  check: () => "Iris did not check its links yet.",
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
  const { holds } = mail;
  const from = domain(mail.from.address);
  if (!holds.length) return { held: false, waits: false, why: reasons(mail.released ?? [], from), near: "", ways: [] };
  if (holds.every((reason) => reason === "check")) return { held: true, waits: true, why: reasons(holds, from), near: "", ways: [{ text: "This takes a few minutes.", step: "look", label: "Look again" }] };

  const copy = holds.includes("sender") ? mail.near_copy : null;
  const why = copy ? ["Its address is almost the same as one that you know.", ...reasons(holds.filter((r) => r !== "sender"), from)] : reasons(holds, from);
  const how = copy ? differs(from, copy.of) : "";
  const near = copy ? `You know ${copy.of}. This mail comes from ${from}${how && `, ${how}`}.` : "";

  // Each step takes only its own reasons away, so its words say when the mail stays out.
  const ways: Way[] = [];
  const stays = (mine: string[]) => (holds.some((reason) => !mine.includes(reason)) ? " This mail stays out for its other reasons." : "");
  if (copy) ways.push({ text: `If you know this address, you can trust it. Iris then reads each mail from it.${stays(["sender"])}`, step: "trust", label: "Trust this sender" });
  const checks = holds.filter((reason) => RELEASABLE.includes(reason));
  // The checks can be of an older content of the mail, so the engine takes no release now.
  if (checks.length && !mail.gone && mail.reading) ways.push({ text: "Iris reads this mail again now. After that, you can say that it is honest.", step: "look", label: "Look again" });
  else if (checks.length && !mail.gone) {
    const rest = stays(RELEASABLE);
    const what = [...(checks.some((r) => r !== "link") ? ["its sender"] : []), ...(checks.includes("link") ? ["its links"] : [])].join(" and ");
    ways.push({ text: rest ? `If you know that ${what} ${what === "its sender" ? "is" : "are"} honest, you can say so.${rest}` : "If you know that this mail is honest, you can let it in.", step: "release", label: !rest ? "Let it in" : what === "its sender" ? "It is honest" : "They are honest" });
  }
  // What the person cannot take away here.
  if (holds.includes("phishing")) ways.push({ text: "You cannot let this mail in, because its words are a reason." });
  else if (holds.includes("spam") && !mail.gone) ways.push({ text: "Iris follows your mail provider for spam. If this mail is honest, move it out of spam in your mailbox." });
  return { held: true, waits: false, why, near, ways };
}
