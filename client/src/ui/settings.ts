// The words of the settings: what each row of the list says, and what stands in the way of a change
// of the rules. No component and no request, so a test reads each case.
import type { Account, Policy } from "../api";
import { lead, type Measures } from "../measures";
import { runs } from "./trouble";

/** GET /api/model. An amount is text in USD. The answer never holds the key. */
export type Model = {
  provider: "anthropic" | "local";
  base_url: string | null;
  model: string;
  version: number;
  has_key: boolean;
  price_in: string | null;
  price_out: string | null;
  /** Null: you approved no amount yet. It can be below zero. */
  budget_left: string | null;
  /** The end of the wait after a model error. */
  retry_at: string | null;
};
export type ModelSetting = { model: Model | null; jobs: { model: string; limit_usd: string } };

/** "1 rule", "9 rules". */
export const some = (n: number, one: string): string => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** What a row says below its title. `needs`: trouble that only you can end. */
export type Said = { sub: string; needs?: true };

/**
 * Why nobody can change the rules or the mode here now, or "" (spec 2 section 6.3).
 * `broken`: Iris cannot use its own rules, so it changes nothing. `missing`: a file that you confirmed is gone.
 */
export type Block = "" | "broken" | "invalid" | "changed" | "missing";
export function block({ error, file, version }: Policy): Block {
  if (error) return "broken";
  if (file.state === "same") return "";
  // At the first start there is no file, and a change from here writes it.
  return file.state === "missing" && version === null ? "" : file.state;
}

const BLOCKED: Record<Exclude<Block, "">, string> = {
  broken: "Iris cannot use them",
  invalid: "The file has an error",
  changed: "Changed outside Iris",
  missing: "The file is missing",
};
export function rulesRow(policy: Policy): Said {
  const why = block(policy);
  if (why) return { sub: BLOCKED[why], needs: true };
  return { sub: policy.rules.length ? some(policy.rules.length, "rule") : "None yet" };
}

/** What Iris does by itself. `asks`: no rule allows a change. A "Never" rule can be there: then Iris does not even ask. */
type Does = "nothing" | "asks" | "follows";
function does(policy: Policy): Does {
  if (policy.mode === "observe" || policy.error) return "nothing";
  return policy.rules.some((r) => r.effect === "allow") ? "follows" : "asks";
}

/** `known` is false while Iris does not know if a Stop or a Resume worked. `seen` is false before the first answer. `busyAction`: the one that waits for its answer. */
export type Stop = { stopped: boolean; known: boolean; seen: boolean; live: number; busy: boolean; busyAction?: "" | "stop" | "resume" };

export function modeRow(policy: Policy, stop: Stop): Said {
  const { stopped, known, seen, busyAction } = stop;
  // The engine can have done it already, so no word of before is sure now.
  if (busyAction) return { sub: busyAction === "stop" ? "Iris stops now" : "Iris goes on now" };
  if (!known) return { sub: "Iris does not know if it is stopped" };
  // The first answer is on its way. The line keeps its place.
  if (!seen) return { sub: "\u00a0" };
  // Not "Needs you": what still runs can end by itself.
  if (stopped && runs(stop)) return { sub: "The stop is not complete" };
  if (stopped) return { sub: "Nothing, until you press Resume" };
  if (policy.error) return { sub: "Nothing, until you correct your rules" };
  return { sub: { nothing: "It only looks", asks: "Only what you say yes to", follows: "It follows your rules" }[does(policy)] };
}

/** The title of the list: how Iris works now. */
export function headline(policy: Policy | undefined, { stopped, known, seen }: Stop): string {
  if (!policy || policy.error || stopped || !known || !seen) return "Settings";
  return {
    nothing: "Iris only looks. It\u00a0changes\u00a0nothing.",
    asks: "Iris changes nothing without your yes.",
    follows: "Iris follows your rules, and asks where they do not decide.",
  }[does(policy)];
}

/** Why Iris may not spend now, or "". Only a model with a price needs an amount that you approve. */
export function money({ model }: ModelSetting): "" | "none" | "spent" {
  if (!model || model.price_in === null) return "";
  if (model.budget_left === null) return "none";
  return Number(model.budget_left) > 0 ? "" : "spent";
}

/** `refused`: a test in this window said that the provider refuses the saved key. */
export function modelRow(setting: ModelSetting, refused = false): Said {
  const { model } = setting;
  if (!model) return { sub: "Not set yet", needs: true };
  if (refused) return { sub: "The key does not work", needs: true };
  const stops = { none: "Approve how much Iris may spend", spent: "The money is used up", "": "" }[money(setting)];
  if (stops) return { sub: stops, needs: true };
  if (model.retry_at) return { sub: "It does not answer now" };
  return { sub: model.price_in === null ? "Your own server" : `${dollars(model.budget_left ?? "0")} left` };
}

/** "2.86 USD". What is less than a cent is not nothing. */
export function dollars(usd: string): string {
  const n = Number(usd);
  if (n > 0 && n < 0.01) return "Less than 0.01 USD";
  // Never more than there is: 2.999 is 2.99.
  return `${(Math.floor(n * 100 + 1e-6) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`;
}

export function measuresRow(measures: Measures): Said {
  const { opens } = lead(measures);
  return { sub: opens ? `You opened ${some(opens, "mail")} today` : "You opened no mail today" };
}

/** How the copy of a mailbox goes. `unchecked`: the copy is here, but its check failed. `part`: a mail is missing, whatever the last run says. `first`: Iris does not have all of it yet. `again`: a full copy of a mailbox that is here already (`iris mirror resync`). */
export function copies({ last_sync: last, mirror_ready_at, sync, messages }: Account): "failed" | "unchecked" | "first" | "again" | "part" | "good" {
  // "error: …" of a sync, "3 differences, then error: …" of a check, "stopped: …" of a run that did not end.
  if (last?.result?.includes("error:") || last?.result?.startsWith("stopped:") || (last && !last.ended && !last.result && last.after_failure)) return last.kind === "verify" ? "unchecked" : "failed";
  if (!mirror_ready_at) return "first";
  if (sync) return "again";
  // An older engine gives no count. Then the result of the last run says it: "ok: …, failed 2" of a sync, and
  // "message …: bad content file, the new fetch failed" of a check.
  const missing = messages ? messages.missing : /^ok:.*\bfailed [1-9]|the new fetch failed$/m.test(last?.result ?? "");
  return missing ? "part" : "good";
}

export function accountRow(a: Account): Said {
  if (a.state === "removing") return { sub: "Iris removes it now" };
  if (a.state === "needs_sign_in") return { sub: "No new mail until you sign in", needs: true };
  // Not yellow: an account that Iris can only read can be your choice.
  return { sub: { failed: "The last copy failed. Iris tries again", unchecked: "The last check of the copy failed", first: "Iris copies it now", again: "Iris copies it again now", part: "Some mail is missing", good: a.state === "read_only" ? "Iris can only read it" : "Up to date" }[copies(a)] };
}
