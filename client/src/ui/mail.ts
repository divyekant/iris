// The clean text of a mail (docs/specs/2026-11-16-clean-text.md) as blocks for the page. The text is
// data from outside: this file reads it with fixed rules, loses no word, and never gives HTML.

import { initials } from "../format";

/** Some words of a mail. `said`: the sentence that matters. `href`: a page outside Iris, and `host` is its site. A dangerous mail has the site only. */
export type Part = { text: string; said?: true; href?: string; host?: string };
export type Block = { kind: "text" | "item" | "head" | "quote"; parts: Part[] };

type Range = [from: number, to: number];

/** Where each quote stands in the text. The engine takes a quote from the text, but the spaces can differ. */
function find(text: string, quotes: readonly string[]): Range[] {
  const out: Range[] = [];
  for (const quote of quotes) {
    const words = quote.trim().split(/\s+/).filter(Boolean).slice(0, 200);
    if (!words.length) continue;
    const hit = new RegExp(words.map((w) => w.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")).join("\\s+")).exec(text);
    if (hit) out.push([hit.index, hit.index + hit[0].length]);
  }
  return out;
}

/** The site of a web address, or null when Iris does not open the address. */
export function site(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === "https:" || url.protocol === "http:" ? url.host.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

// `[words](address)` or an address alone. An address can have pairs of round brackets. Each part has a limit, so a hostile text takes no long time.
const LINK = /\[([^[\]\n]{1,300})\]\(([^()\s<>]{1,2000}(?:\([^()\s<>]{0,300}\)[^()\s<>]{0,300}){0,3})\)|https?:\/\/[^\s<>()[\]"'`]{1,2000}(?:\([^()\s<>]{0,300}\)[^\s<>()[\]"'`]{0,300}){0,3}/g;

function link(words: string, href: string): Part {
  const host = site(href);
  if (host) return { text: words, href, host };
  // An address of a person: the words, and the address if the words do not say it.
  const to = href.replace(/^mailto:/i, "");
  return { text: words.includes(to) ? words : `${words} (${to})` };
}

/** A long address shows its site and the start of its path. */
function short(href: string): string {
  const rest = href.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  return rest.length > 48 ? `${rest.slice(0, 47)}…` : rest;
}

/** The parts of one line, which starts at `at` in the full text. */
function parts(line: string, at: number, said: readonly Range[]): Part[] {
  const out: Part[] = [];
  const mark = (from: number, to: number) => said.some(([a, b]) => a < to && b > from);
  const words = (from: number, to: number) => {
    // Cut the words where a quote starts or ends.
    const cuts = [from, ...said.flat().filter((n) => n > from && n < to).sort((a, b) => a - b), to];
    for (let i = 1; i < cuts.length; i++) {
      const text = line.slice(cuts[i - 1] - at, cuts[i] - at);
      if (text) out.push(mark(cuts[i - 1], cuts[i]) ? { text, said: true } : { text });
    }
  };
  let done = 0;
  for (const hit of line.matchAll(LINK)) {
    // The end of a sentence is not a part of an address.
    const raw = hit[1] === undefined ? hit[0].replace(/[.,;:!?]+$/, "") : hit[0];
    words(at + done, at + hit.index);
    const part = hit[1] === undefined ? { text: short(raw), href: raw, host: site(raw) ?? "" } : link(hit[1], hit[2]);
    if (part.host === "") words(at + hit.index, at + hit.index + raw.length);
    else out.push(mark(at + hit.index, at + hit.index + raw.length) ? { ...part, said: true } : part);
    done = hit.index + raw.length;
  }
  words(at + done, at + line.length);
  return out;
}

/**
 * The mail as blocks. A line that only draws a rule goes away, and each other word stays. A `bad` mail
 * gets no address to open and no mark, so no part of Iris can make a link of it.
 */
export function blocks(text: string, quotes: readonly string[] = [], bad = false): Block[] {
  const said = bad ? [] : find(text, quotes);
  const out: Block[] = [];
  let open: Block | null = null;
  let at = 0;
  for (const line of text.split("\n")) {
    const mark = /^[ \t]*(?:(#{1,6}[ \t]+)|((?:[-*+•]|\d{1,3}[.)])[ \t]+)|((?:>[ \t]?)+))?/.exec(line) as RegExpExecArray;
    const kind = mark[1] ? "head" : mark[2] ? "item" : mark[3] ? "quote" : "text";
    const rest = line.slice(mark[0].length).trimEnd();
    // A number is a word of the mail, so it stays. A dot takes the place of a dash.
    const lead = mark[2] && /\d/.test(mark[2]) ? `${mark[2].trim()} ` : "";
    if (!rest && !lead) open = kind === "quote" ? open : null;
    else if (/^[-*_=~][-*_=~ \t]+$/.test(line.trim())) open = null;
    else {
      const more = parts(rest, at + mark[0].length, said);
      if (lead) more.unshift({ text: lead });
      // A line goes on with the block above it. A title is one line, and each item starts a new block.
      if (open && open.kind !== "head" && (kind === "text" || (kind === "quote" && open.kind === "quote"))) open.parts.push({ text: "\n" }, ...more);
      else out.push((open = { kind, parts: more }));
    }
    at += line.length + 1;
  }
  if (bad) for (const block of out) for (const part of block.parts) delete part.href;
  return out;
}

/** The words of a mail in one line, for a mail that is closed. */
export const plain = (text: string): string => blocks(text.slice(0, 1000)).map((b) => b.parts.map((p) => p.text).join("")).join(" ").replace(/\s+/g, " ").slice(0, 200);

/** The link of a block that is only a link: it shows as a button. */
export function door(block: Block): Part | null {
  const full = block.parts.filter((p) => p.text.trim());
  return block.kind === "text" && full.length === 1 && full[0].href && full[0].text.length <= 60 ? full[0] : null;
}

export type From = { name?: string | null; address?: string | null };

/** How a mail shows its sender. A name proves nothing in a dangerous mail, so there the address is the name. */
export function sender(from: From, you = false, bad = false): { name: string; note: string; face: string } {
  const { name, address } = from;
  if (you) return { name: "You", note: "", face: initials({ kind: "self" }) };
  if (bad) return { name: address || "Unknown sender", note: name && name !== address ? `Calls itself “${name}”` : "", face: initials({ kind: "sender", address: address ?? undefined }) };
  return { name: name || address || "Unknown sender", note: name && address ? address : "", face: initials({ kind: "sender", name: name ?? undefined, address: address ?? undefined }) };
}
