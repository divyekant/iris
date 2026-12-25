// The edit of a job: what the person changed, and the calls that make the engine the same. Pure functions.
import type { JobDetail, Policy, Rule } from "../api";
import { dollars, refName } from "./job";
import { sameDue } from "../jobs";
import { conditions, list, verbs } from "../rules";
import { dayOf, GRANTS, grantsOf, grantView, isSwitch, keepDue } from "../start";

/** What the person changed and did not save. What is not here is as the engine has it. */
export type Edit = {
  goal?: string;
  /** A day as `YYYY-MM-DD`, or "" for no date. */
  due?: string;
  /** USD, as the person wrote it. */
  limit?: string;
  /** What it may do without asking: the key of a grant, or the ID of another rule of the job. */
  may: Record<string, boolean>;
  /** The mail that it reads no more, by its ID in the scope. */
  cut: Record<string, boolean>;
};
export const nothing = (): Edit => ({ may: {}, cut: {} });

/** One call. The engine takes each one alone. */
export type Call =
  | { to: "job"; goal: string; due: string | null }
  | { to: "limit"; usd: string }
  | { to: "grant"; verbs: readonly string[] }
  | { to: "revoke"; rule: number }
  | { to: "cut"; ref: string };

/** What the form shows for the job as it is now. */
export const goal = (e: Edit, d: JobDetail): string => e.goal ?? d.job.goal;
export const due = (e: Edit, d: JobDetail): string => e.due ?? (d.job.due ? dayOf(d.job.due) : "");
export const limit = (e: Edit, d: JobDetail): string => e.limit ?? dollars(d.cost?.limit_usd ?? "0");

/** One thing that the job may do without a question. `rules`: the rules that say so now, one or more copies of the same one. */
export type May = { key: string; label: string; note: string; verbs: readonly string[]; rules: Rule[] };
/** The switches of the job. Each one adds the same rule again, so the person can take back a change of a switch. Off takes each copy of the rule away: off means that the job may not do it. */
export function may(policy: Policy | undefined, job: string): May[] {
  if (!policy) return [];
  const mine = grantsOf(policy.rules, job);
  return GRANTS.map((g) => ({ key: g.key, label: g.title, note: g.note, verbs: g.verbs, rules: mine.filter((r) => isSwitch(r, g)) }));
}
/** A rule for another author, such as the person, decides nothing for the agent of a job. */
const forAgent = (r: Rule): boolean => r.when?.author == null || r.when.author === "agent";
/** What the other rules of the person allow this job: rules for each agent, and rules for this job that the person wrote. No switch can write such a rule again, so only the page of the rules changes them. */
export const general = (policy: Policy, job: string): { label: string; note: string }[] =>
  (({ others, general }) => [...others.filter((r) => !GRANTS.some((g) => isSwitch(r, g))), ...general])(grantView(policy.rules, job)).filter(forAgent).map((rule) => ({ label: verbs(rule), note: conditions(rule).filter((c) => c !== "By agent" && c !== `Job ${job}`).join(". ") }));
/** Some other rules of the person ask first, or say never, for a step that a rule lets this job do. The engine reads those first. */
export function stricter(policy: Policy, job: string): boolean {
  const mine = [...grantsOf(policy.rules, job), ...grantView(policy.rules, job).general].filter(forAgent);
  const first = policy.rules.filter((r) => (r.effect === "deny" || r.effect === "review") && (!r.job || r.job === job) && forAgent(r));
  return first.some((r) => r.verbs.some((v) => mine.some((m) => m.verbs.includes(v))));
}
/** What the job may do without a question, for a line of facts. A rule with a condition is not named as if it had none. While Iris only looks (observe mode), no rule lets a step go out. */
export function allowed(policy: Policy, job: string): string {
  const on = may(policy, job).filter((m) => m.rules.length).map((m) => m.label);
  const more = general(policy, job).length ? ["what your own rules allow"] : [];
  const all = list([...on, ...more]);
  if (all && policy.mode === "observe") return "Nothing now, because Iris only looks";
  return all ? `${all[0].toUpperCase()}${all.slice(1)}${stricter(policy, job) ? ". Some of your rules still ask you or say no" : ""}` : "Nothing";
}

/** An amount of the engine: at most 6 decimals, from 0.01 to 100 USD. */
const AMOUNT = /^\d{1,3}(\.\d{1,6})?$/;
export const amount = (text: string): string => text.trim().replace(/\s*usd$/i, "").replace(",", ".");
/** The words that the engine refuses for a goal: a NUL, and half a character, which is no text in JSON. */
const NO_TEXT = /\0|\p{Cs}/u;
/** The last moment of the engine: the end of the year 9999. */
const LAST = 253_402_300_799_999;
/**
 * What is missing or wrong, for each field. It has the rules of the engine (`goal_and_due` in `iris-api`), because a save has
 * more than one call: a refusal in the middle leaves the job partly changed.
 */
export function wrong(e: Edit): { goal?: string; due?: string; limit?: string } {
  const out: ReturnType<typeof wrong> = {};
  if (e.goal !== undefined && !/[^\s\u0085]/.test(e.goal)) out.goal = "Write what should get done.";
  if ([...(e.goal?.trim() ?? "")].length > 2000) out.goal = "This is too long. Write at most 2,000 characters.";
  if (NO_TEXT.test(e.goal ?? "")) out.goal = "Your words have a hidden character that Iris cannot save. Write them again.";
  if (e.due) {
    try {
      const end = Date.parse(keepDue(undefined, e.due)!);
      if (!(end >= 0 && end <= LAST)) out.due = "Pick a day from 1970 to 9999.";
    } catch {
      out.due = "Your time zone has no such day. Pick another one.";
    }
  }
  const usd = amount(e.limit ?? "1");
  if (!AMOUNT.test(usd) || Number(usd) < 0.01 || Number(usd) > 100) out.limit = "Write an amount from 0.01 to 100 USD.";
  return out;
}

/** The calls that are still necessary. Empty: the engine has all of it. A form with a wrong field makes no calls for that field. */
export function calls(e: Edit, d: JobDetail, policy: Policy | undefined): Call[] {
  const bad = wrong(e);
  const out: Call[] = [];
  const words = goal(e, d).trim();
  const day = bad.due || e.due === undefined ? (d.job.due ?? null) : keepDue(d.job.due, e.due);
  if (!bad.goal && (words !== d.job.goal || !sameDue(day, d.job.due))) out.push({ to: "job", goal: words, due: day });
  if (e.limit !== undefined && !bad.limit && Number(amount(e.limit)) !== Number(d.cost?.limit_usd)) out.push({ to: "limit", usd: amount(e.limit) });
  // Less mail and fewer rights go first, so a failure in the middle leaves the job with less, not with more.
  const all = may(policy, d.job.id);
  const less = all.flatMap((m): Call[] => (e.may[m.key] === false ? m.rules.map((r) => ({ to: "revoke", rule: r.id })) : []));
  const more = all.flatMap((m): Call[] => (!m.rules.length && e.may[m.key] ? [{ to: "grant", verbs: m.verbs }] : []));
  const cut = (d.scope ?? []).flatMap((r): Call[] => (r.id && e.cut[r.id] ? [{ to: "cut", ref: r.id }] : []));
  return [...cut, ...less, ...out, ...more];
}

/** What these calls change, in the words of the form: "the goal and “Tidy the mail”". */
export function names(all: Call[], d: JobDetail, policy: Policy | undefined): string {
  const of = (c: Call): string[] => {
    switch (c.to) {
      case "job": return [...(c.goal !== d.job.goal ? ["the goal"] : []), ...(sameDue(c.due, d.job.due) ? [] : ["the due date"])];
      case "limit": return ["the most that the AI costs you"];
      case "cut": return (d.scope ?? []).filter((r) => r.id === c.ref).map((r) => `“${refName(r)}”`);
      default: return may(policy, d.job.id).filter((m) => (c.to === "grant" ? m.verbs === c.verbs : m.rules.some((r) => r.id === c.rule))).map((m) => `“${m.label}”`);
    }
  };
  return list([...new Set(all.flatMap(of))]);
}
