// The clean text of a mail (docs/specs/2026-11-16-clean-text.md) as blocks for the page. The text is
// data from outside: this file reads it with fixed rules, loses no word, and never gives HTML.

import type { Party, Summary } from "../api";
import { initials } from "../format";
import type { FaceLook } from "./parts/types";

/** Some words of a mail. `said`: the sentence that matters. `href`: a page outside Iris, and `host` is its site. A dangerous mail has the site only. */
export type Part = { text: string; said?: true; href?: string; host?: string };
export type Block = { kind: "text" | "item" | "head" | "quote"; parts: Part[] };

type Range = [from: number, to: number];

// The engine compares a quote with the mail in one plain form, so a model can write other quote marks, dashes, spaces or
// capitals than the mail has. This is the same form (`fold` in crates/iris-understand/src/prompt.rs).
const PLAIN: [RegExp, string][] = [[/[\u2018-\u201b\u2032]/g, "'"], [/[\u201c-\u201f\u2033\u00ab\u00bb]/g, '"'], [/[\u2010-\u2015\u2212]/g, "-"], [/\u2026/g, "..."], [/ς/g, "σ"], [/\u0085/g, " "], [/[\u00ad\u200b-\u200d\u2060\ufeff]/g, ""]];

/** The plain form of a text, and for each of its letters the place of that letter in the text. */
function fold(text: string): { plain: string; at: Range[] } {
  let plain = "";
  const at: Range[] = [];
  let space = false;
  // A letter goes together with the marks on it, because "é" can be one sign or two.
  for (const { 0: piece, index } of text.matchAll(/[\u1100-\u11ff]+|\P{M}\p{M}*|\p{M}+/gu)) {
    const small = piece.toLowerCase();
    const letter = piece.length === 1 && piece < "\x7f" ? small : PLAIN.reduce((s, [from, to]) => s.replace(from, to), small.normalize("NFC"));
    if (/^\s/.test(letter)) space = true;
    if (!letter.trim()) continue;
    const place: Range = [index, index + piece.length];
    if (space && plain) (plain += " "), at.push(place);
    space = false;
    plain += letter.trim();
    while (at.length < plain.length) at.push(place);
  }
  return { plain, at };
}

/** Where each quote stands in the text. The address behind the words of a link is not a place for it, because nobody sees it. */
function find(text: string, quotes: readonly string[], links: readonly Link[]): Range[] {
  const wanted = quotes.map((quote) => fold(quote).plain).filter(Boolean);
  if (!wanted.length) return [];
  const { plain, at } = fold(text);
  return wanted.flatMap((quote): Range[] => {
    let next = 0;
    for (let from = plain.indexOf(quote); from >= 0; from = plain.indexOf(quote, from + 1)) {
      const range: Range = [at[from][0], at[from + quote.length - 1][1]];
      while (links[next]?.to <= range[0]) next++;
      const link = links[next];
      if (!link?.words || range[0] < link.from + link.words.length || range[1] > link.to) return [range];
    }
    return [];
  });
}

/** The web page of an address, or null when Iris does not open the address. `href` is the full address that Iris read, so the browser opens the site that Iris shows. */
export function page(address: string): { href: string; host: string } | null {
  try {
    const { protocol, href, host } = new URL(address);
    return protocol === "https:" || protocol === "http:" ? { href, host: host.replace(/^www\./, "") } : null;
  } catch {
    return null;
  }
}

/** The real site of a link, when its words do not say it: words can name another site than the link opens. */
export function site({ text, host }: Part): string {
  return !host || text === host || text.startsWith(`${host}/`) ? "" : host;
}

/** An address in the text: alone, or behind words as `[words](address)`. */
type Link = { from: number; to: number; words?: string; address: string };
const START = /\[([^[\]\n]{1,300})\]\(|https?:\/\//gi;

/**
 * Each address of the text, by the rules of the engine (`clean_urls` in crates/iris-clean/src/url.rs). The address is always
 * the complete one of the mail, so a link never opens another page. Each sign is read a fixed number of times, so a hostile
 * text takes no long time.
 */
function linksOf(text: string): Link[] {
  // The ")" of each "(". White space ends an address, so a pair cannot go over it.
  const pair = new Map<number, number>();
  let open: number[] = [];
  for (const { 0: sign, index } of text.matchAll(/[()<>\s]/g)) {
    if (sign === "(") open.push(index);
    else if (sign !== ")") open = [];
    else if (open.length) pair.set(open.pop() as number, index);
  }
  const out: Link[] = [];
  START.lastIndex = 0;
  for (let hit = START.exec(text); hit; hit = START.exec(text)) {
    const from = hit.index;
    let to = START.lastIndex;
    if (hit[1] !== undefined) {
      const end = pair.get(to - 1) ?? to;
      if (end === to) START.lastIndex = from + 1;
      else out.push({ from, to: (START.lastIndex = end + 1), words: hit[1], address: text.slice(to, end) });
      continue;
    }
    for (let depth = 0; to < text.length && !/[\s<>"'[\]{}|\\^`]/.test(text[to]); to++) {
      if (text[to] === "(") depth++;
      else if (text[to] === ")" && !depth--) break;
    }
    // The end of a sentence is not a part of an address.
    const address = text.slice(from, to).replace(/[.,;:!?]+$/, "");
    out.push({ from, to: from + address.length, address });
    START.lastIndex = to;
  }
  return out;
}

function link(words: string, address: string): Part {
  const goes = page(address);
  if (goes) return { text: words, ...goes };
  // An address of a person: the words, and the address if the words do not say it.
  const to = address.replace(/^mailto:/i, "");
  return { text: words.includes(to) ? words : `${words} (${to})` };
}

/** A long address shows its site and the start of its path. */
function short(href: string): string {
  const rest = href.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  return rest.length > 48 ? `${rest.slice(0, 47)}…` : rest;
}

/** The parts of the text between two places of one line. */
function parts(text: string, start: number, end: number, said: readonly Range[], links: readonly Link[]): Part[] {
  const out: Part[] = [];
  const mark = (from: number, to: number) => said.some(([a, b]) => a < to && b > from);
  const words = (from: number, to: number) => {
    // Cut the words where a quote starts or ends.
    const cuts = [from, ...said.flat().filter((n) => n > from && n < to).sort((a, b) => a - b), to];
    for (let i = 1; i < cuts.length; i++) {
      const piece = text.slice(cuts[i - 1], cuts[i]);
      if (piece) out.push(mark(cuts[i - 1], cuts[i]) ? { text: piece, said: true } : { text: piece });
    }
  };
  let done = start;
  for (const { from, to, words: shown, address } of links) {
    const goes = shown === undefined ? page(address) : null;
    const part = shown === undefined ? goes && { text: short(address), ...goes } : link(shown, address);
    // An address that opens nothing is words.
    if (!part) continue;
    words(done, from);
    out.push(mark(from, to) ? { ...part, said: true } : part);
    done = to;
  }
  words(done, end);
  return out;
}

/**
 * The mail as blocks. A line that only draws a rule goes away, and each other word stays. A `bad` mail
 * gets no address to open and no mark, so no part of Iris can make a link of it.
 */
export function blocks(text: string, quotes: readonly string[] = [], bad = false): Block[] {
  const links = linksOf(text);
  const said = bad ? [] : find(text, quotes, links);
  const out: Block[] = [];
  let open: Block | null = null;
  let at = 0;
  let next = 0;
  for (const line of text.split("\n")) {
    const first = next;
    while (links[next]?.from < at + line.length) next++;
    const mark = /^[ \t]*(?:(#{1,6}[ \t]+)|((?:[-*+•]|\d{1,3}[.)])[ \t]+)|((?:>[ \t]?)+))?/.exec(line) as RegExpExecArray;
    const kind = mark[1] ? "head" : mark[2] ? "item" : mark[3] ? "quote" : "text";
    const rest = line.slice(mark[0].length).trimEnd();
    // A number is a word of the mail, so it stays. A dot takes the place of a dash.
    const lead = mark[2] && /\d/.test(mark[2]) ? `${mark[2].trim()} ` : "";
    if (!rest && !lead) open = kind === "quote" ? open : null;
    else if (/^[-*_=~][-*_=~ \t]+$/.test(line.trim())) open = null;
    else {
      const more = parts(text, at + mark[0].length, at + mark[0].length + rest.length, said, links.slice(first, next));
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
export function sender(from: From, you = false, bad = false, square = false): { name: string; note: string; face: FaceLook } {
  const { name, address } = from;
  if (you && !bad) return { name: "You", note: "", face: face({ kind: "self" }) };
  if (bad) return { name: address || "Unknown sender", note: name && name !== address ? `Calls itself “${name}”` : "", face: face({ kind: "sender", address: address ?? undefined }, square) };
  return { name: name || address || "Unknown sender", note: name && address ? address : "", face: face({ kind: "sender", name: name ?? undefined, address: address ?? undefined }, square) };
}
/** A company or a service sent the mail, so its face is a square. A circle is a person, or somebody that Iris does not know. */
export const firm = (mail: Pick<Summary, "sender_kind"> | null | undefined): boolean => mail?.sender_kind === "service";
/** The letters of a face. With no name, the face of a thing (a square) has the letter of its site, because each "no-reply" looks the same. */
const letters = (p: Party | undefined, square: boolean): string => (square && !p?.name && p?.address?.split("@")[1]?.[0]?.toUpperCase()) || initials(p);
/** The face of who sent a thing, the same in each list, on the page and at the mail. A square is a company or a service, a circle is a person. */
export const face = (p: Party | undefined, square = false): FaceLook => ({ text: letters(p, square), ...(square && { square }) });
