// What you decided, in words (issue 1476): a row for each decision of GET /api/decisions, and what its way back does now.
// Pure functions, so the tests need no page.
import type { Decided } from "../api";
import { day, things, type Row } from "./activity";
import type { FaceLook } from "./parts/types";
import { clockTime, shortDay } from "./say";

/** Names one decision. The engine gives a decision no number, and its time has only seconds. */
export const nameOf = (d: Decided): string => [d.kind, d.decision, d.id ?? "", d.at].join(" ");
/** The call that takes it back, as one text. Another call is about another state of the thing. */
export const wayOf = (d: Decided): string => (d.undo ? JSON.stringify(d.undo) : "");

/**
 * The last press on "Take it back". `goes`: the engine gets it now. `runs`: the engine has it, and does it at its next step.
 * `no`: the engine refused the call `way`, and `why` says the reason. `lost`: Iris got no answer, so a second press can work.
 * `since`: the `moment` when the answer came.
 */
export type Press = { state: "goes" | "runs" | "done" | "no" | "lost"; way: string; why: string; since: number };

/** The step of Iris that made the change of a thing, such as `l-12`, while you can take it back. */
export const entryOf = (d: Decided): string => /^\/api\/ledger\/(l-\d+)\/undo$/.exec(d.undo?.path ?? "")?.[1] ?? "";
/** The page of the thing, or "" when it has none. `back`: the decision is taken back, so a suggestion and a watch are there again. */
export function pageOf(d: Decided, back = d.undone): string {
  const id = d.id ?? "";
  const number = id.slice(id.indexOf("-") + 1);
  switch (d.kind) {
    // More things have no page of their own. The change that you can take back has one.
    case "item": return d.count === 1 ? id : entryOf(d);
    case "rule": {
      if (d.decision === "dismiss") return back ? `suggested/${number}` : "";
      const rule = (d.undo?.body as { id?: number } | null | undefined)?.id;
      return rule && !back ? `rule/${rule}` : "";
    }
    // A watch that you stopped has no page.
    case "watch": return back ? id : "";
    case "later": return id.startsWith("rp-") ? `suggested/${number}` : id;
    default: return id;
  }
}

const NONE: Record<Decided["kind"], string> = { item: "A thing", sender: "A sender", change: "A request", topic: "A topic", rule: "A rule", watch: "A watch", later: "A thing" };
/** What the decision is about. The engine gives no name for a thing that is gone, and for one from a dangerous mail. */
export const about = (d: Decided): string => (d.kind === "item" && d.count !== 1 ? things(d.count, "thing") : d.title?.trim() || NONE[d.kind] || NONE.item);

/** What you decided: "You said no to this topic". */
export function said(d: Decided): string {
  const until = d.until ? `, until ${shortDay(d.until)}` : "";
  switch (`${d.kind} ${d.decision}`) {
    case "item close": case "later done": return "Marked as done";
    case "item decline": return "You said no";
    case "item defer": case "later later": return `Moved to Later${until}`;
    case "item correct": return "You corrected it";
    case "item skip": return "Skipped";
    case "item mute": return "Muted";
    case "item dismiss": return "Removed from your brief";
    case "sender accept": return "Accepted";
    case "sender decline": return "Ignored";
    case "sender trust": return "You said that this sender is safe";
    case "change deny": return d.count > 1 ? `You said no to ${things(d.count, "change")}` : "You said no";
    case "change withdraw": return "You ended the request";
    case "topic accept": return "You made this topic";
    case "rule accept": return "You made this rule";
    case "topic decline": return "You said no to this topic";
    case "rule dismiss": return "You said no to this rule";
    case "watch close": return "You stopped this watch";
    // An engine that is newer than this page.
    default: return `You decided “${d.decision}”`;
  }
}

const FACES: Record<Decided["kind"], FaceLook> = {
  item: { icon: "tick", square: true }, sender: { icon: "mail" }, change: { icon: "iris", square: true }, topic: { icon: "topic", square: true },
  rule: { icon: "rules", square: true }, watch: { icon: "bell", square: true }, later: { icon: "clock", square: true },
};
/** A row of the list. `d`: its decision. */
export type Told = Row & { d: Decided };
/** One decision. It has only the time of day, because the day stands above it. */
export const told = (d: Decided, id = nameOf(d)): Told => ({ id, d, title: about(d), sub: `${said(d)}, ${clockTime(d.at)}`, face: FACES[d.kind] ?? FACES.item, said: true });

/**
 * The decisions day by day, as the engine gives them: the newest first. The answer "ask me again" about a sender has no row:
 * it takes an older answer back, and the row of that one says so, as for each other way back.
 */
export function decided(list: Decided[] = [], now = new Date()): { name: string; things: Told[] }[] {
  const out: { name: string; things: Told[] }[] = [];
  const seen = new Map<string, number>();
  for (const d of list) {
    if (d.kind === "sender" && d.decision === "reopen") continue;
    const n = (seen.get(nameOf(d)) ?? 0) + 1;
    seen.set(nameOf(d), n);
    const name = day(d.at, now);
    if (out.at(-1)?.name !== name) out.push({ name, things: [] });
    out.at(-1)!.things.push(told(d, n > 1 ? `${nameOf(d)} ${n}` : nameOf(d)));
  }
  return out;
}

/** What a row says now, the page that it opens, and its way back: "" when there is none, `busy` while the engine gets it. */
export type Stand = Told & { page: string; back: "" | "can" | "busy"; note?: string };
/** `press`: your last press on this row. `gone`: the engine does not have the decision in its list any more. */
export function stand(row: Told, press?: Press, gone = false): Stand {
  const { d } = row;
  // With another call, it is another decision of the same second.
  if (d.undone || (press?.state === "done" && (gone || !d.undo || press.way === wayOf(d)))) return { ...row, page: pageOf(d, true), back: "", chip: { text: "Taken back", tone: "plain" } };
  const page = pageOf(d);
  if (press?.state === "goes") return { ...row, page, back: "busy" };
  if (press?.state === "runs") return { ...row, page, back: "", sub: "Iris takes this back now" };
  if (gone) return { ...row, page: "", back: "", calm: true, sub: `This changed since then, ${clockTime(d.at)}`, note: press?.state === "no" ? press.why : undefined };
  const refused = press?.state === "no" && press.way === wayOf(d);
  return { ...row, page, back: d.undo && !refused ? "can" : "", note: refused || press?.state === "lost" ? press?.why : undefined };
}

/** Why the engine did not take it back: its own words, as the end of a sentence. */
export const refusal = (words: string): string => (words ? `Iris could not take this back: ${words.trim().replace(/\.$/, "")}.` : "Iris could not take this back.");
/** The time of a decision, for the search in the list: its time has only seconds. */
export const before = (d: Pick<Decided, "at">, since: string): boolean => Date.parse(d.at) < Date.parse(since) - 1000;
