// What you decided, in words (issue 1476): a row for each decision of GET /api/decisions, and what its way back does now.
// Pure functions, so the tests need no page.
import type { Decided } from "../api";
import { day, things, type Row } from "./activity";
import type { FaceLook } from "./parts/types";
import { clockTime, shortDay } from "./say";

/** The number that the engine gives the decision in its way back. A rule that you accepted and a watch have none: each has one entry only, so two of them never have the same words. */
function numberOf(d: Decided): string {
  const { decision, record } = (d.undo?.body ?? {}) as { decision?: number; record?: number };
  return entryOf(d) || /\?decision=(\d+)$/.exec(d.undo?.path ?? "")?.[1] || `${decision ?? record ?? ""}`;
}
/** What the list says of a decision for good. The time has only seconds, so two decisions about one thing can have the same words. */
export const words = (d: Decided): string => [d.kind, d.decision, d.id ?? "", d.at].join(" ");
/** The name of one decision that has a way back. No other decision has it, so a press always takes back the decision that you saw. */
export const nameOf = (d: Decided): string => `${words(d)} ${numberOf(d)}`.trim();
/**
 * The name of each decision in `list`. `known` has the names of the reads before this one. A decision with no way back has no number, so
 * it gets the name that it had when it had one: never the name of another decision that is in the list too.
 */
export function names(list: Decided[], known: Map<string, string[]>): string[] {
  const out = list.map((d) => (numberOf(d) ? nameOf(d) : ""));
  const taken = new Set(out);
  // The oldest first, as the numbers.
  for (let i = list.length - 1; i >= 0; i--) {
    const base = words(list[i]);
    const had = known.get(base) ?? [];
    if (!out[i]) {
      out[i] = had.find((name) => !taken.has(name)) ?? base;
      for (let n = 2; taken.has(out[i]); n++) out[i] = `${base} #${n}`;
      taken.add(out[i]);
    }
    if (!had.includes(out[i])) known.set(base, [...had, out[i]]);
  }
  return out;
}
/**
 * What the engine has of the decision `d` after a press with no sure answer. `list`: the decisions of now with the words of `d`.
 * `can`: it stands, and it can go back. `done`: the engine says that it is undone. `gone`: it is not there, and that can have more than one
 * reason. `no`: one with these words stands, and it cannot go back now.
 */
export function outcome(d: Decided, list: Decided[]): "can" | "done" | "gone" | "no" {
  if (list.some((x) => x.undo && nameOf(x) === nameOf(d))) return "can";
  // One with another number is another decision. One with no way back can be `d`.
  const rest = list.filter((x) => !numberOf(x));
  if (!rest.length) return "gone";
  return rest.every((x) => x.undone) ? "done" : "no";
}
/** The call that takes it back, as one text. Another call is about another state of the thing. */
export const wayOf = (d: Decided): string => (d.undo ? JSON.stringify(d.undo) : "");

/**
 * The last press on "Take it back". `goes`: the engine gets it now. `runs`: the engine has it, and does it at its next step.
 * `no`: the engine refused the call `way`, and `why` says the reason. `lost`: Iris got no answer, so a second press can work.
 * `gone`: Iris got no answer, and the engine does not have the decision any more. Nobody knows if this press did that.
 * `since`: the `moment` when the answer came.
 */
export type Press = { state: "goes" | "runs" | "done" | "no" | "lost" | "gone"; way: string; why: string; since: number };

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
      // With no way back, the engine does not say which rule it is. Your rules has it, and says there what is wrong with the file.
      return back ? "" : rule ? `rule/${rule}` : "rules";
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
export const told = (d: Decided, id: string): Told => ({ id, d, title: about(d), sub: `${said(d)}, ${clockTime(d.at)}`, face: FACES[d.kind] ?? FACES.item, said: true });

/**
 * The decisions day by day, as the engine gives them: the newest first. The answer "ask me again" about a sender has no row:
 * it takes an older answer back, and the row of that one says so, as for each other way back.
 * `known`: see `names`.
 */
export function decided(list: Decided[] = [], now = new Date(), known = new Map<string, string[]>()): { name: string; things: Told[] }[] {
  const out: { name: string; things: Told[] }[] = [];
  const ids = names(list, known);
  for (const [i, d] of list.entries()) {
    if (d.kind === "sender" && d.decision === "reopen") continue;
    const name = day(d.at, now);
    if (out.at(-1)?.name !== name) out.push({ name, things: [] });
    out.at(-1)!.things.push(told(d, ids[i]));
  }
  return out;
}

/** What a row says now, the page that it opens, and its way back: "" when there is none, `busy` while the engine gets it. */
export type Stand = Told & { page: string; back: "" | "can" | "busy"; note?: string };
/** `press`: your last press on this row. `gone`: the engine does not have the decision in its list any more. */
export function stand(row: Told, press?: Press, gone = false): Stand {
  const { d } = row;
  if (d.undone || press?.state === "done") return { ...row, page: pageOf(d, true), back: "", chip: { text: "Taken back", tone: "plain" } };
  const page = pageOf(d);
  if (press?.state === "goes") return { ...row, page, back: "busy" };
  if (press?.state === "runs") return { ...row, page, back: "", sub: "Iris takes this back now" };
  if (gone || press?.state === "gone") return { ...row, page: "", back: "", calm: true, sub: `This changed since then, ${clockTime(d.at)}`, note: press?.state === "no" ? press.why : undefined };
  const refused = press?.state === "no" && (!d.undo || press.way === wayOf(d));
  return { ...row, page, back: d.undo && !refused ? "can" : "", note: refused || press?.state === "lost" ? press?.why : undefined };
}

/** Why the engine did not take it back: its own words, as the end of a sentence. */
export const refusal = (words: string): string => (words ? `Iris could not take this back: ${words.trim().replace(/\.$/, "")}.` : "Iris could not take this back.");
/** The time of a decision, for the search in the list: its time has only seconds. */
export const before = (d: Pick<Decided, "at">, since: string): boolean => Date.parse(d.at) < Date.parse(since) - 1000;
