// The form of a rule (docs/specs/2026-12-27-write-a-rule-in-the-page.md): from the rule to the fields, and back to what the
// engine reads. No component and no request, so a test reads each case.
import type { Rule } from "../api";
import { FORMS, nameFor, RECORDS, TASKS } from "./rules";

/** The fields. Empty: the person did not say it. */
export type Form = {
  /** "" for each sender, "one" for `sender`, or a kind of senders. */
  who: string;
  sender: string;
  /** What the mail is, and the type of the to-dos or of the receipts. "as": the rule names it in a way that the form cannot. */
  what: string;
  type: string;
  days: string;
  does: Rule["effect"] | "";
  verbs: string[];
  label: string;
  author: string;
  /** Empty: the name comes from the sentence. */
  name: string;
};
/** What the engine reads. It sets the number, the date and the job itself. */
export type Body = Pick<Rule, "name" | "effect" | "when"> & { verbs?: string[] };

export const NEW: Form = { who: "", sender: "", what: "", type: "", days: "", does: "", verbs: [], label: "", author: "", name: "" };
/** These effects are about a change, and the others are about the brief. */
export const acts = (does: Form["does"]): boolean => does === "allow" || does === "review" || does === "deny";
/** The types of a form that has types. */
export const typesOf = (what: string): Record<string, string> | undefined => (what === "record" ? RECORDS : what === "commitment" ? TASKS : undefined);

/** The fields of a rule that is there. */
export function fill(rule: Rule): Form {
  const { sender, sender_kind, form, record_type, commitment_kind, older_than_days, label, author } = rule.when as Record<string, string | undefined>;
  const type = record_type ?? commitment_kind ?? "";
  const what = record_type ? "record" : commitment_kind ? "commitment" : (form ?? "");
  const known = !(record_type && commitment_kind) && (!form || form === what) && (!what || Object.hasOwn(FORMS, what)) && (!type || Object.hasOwn(typesOf(what) ?? {}, type));
  return {
    who: sender ? "one" : (sender_kind ?? ""),
    sender: sender ?? "",
    ...(known ? { what, type } : { what: "as", type: "" }),
    days: older_than_days === undefined ? "" : String(older_than_days),
    does: rule.effect,
    verbs: [...rule.verbs],
    label: label ?? "",
    author: author ?? "",
    name: rule.name === nameFor(rule) ? "" : rule.name,
  };
}

/** The person typed nothing: each field is as the rule filled it. Another text can mean the same rule, so this looks at the text. */
export function asFilled(form: Form, base: Rule): boolean {
  const was = fill(base);
  return (Object.keys(was) as (keyof Form)[]).every((key) => String(form[key]) === String(was[key]));
}

/** The sender as the file has it: "acme.example" is the domain "@acme.example". */
export function senderOf(text: string): string {
  const low = text.trim().toLowerCase();
  return low && !low.includes("@") ? `@${low}` : low;
}

/** The conditions of the form. `base`: the rule that the person edits. What the form has no field for stays, and so does the way that the rule names a thing. */
function when(form: Form, base?: Rule): Rule["when"] {
  const was = base && fill(base);
  const { sender, sender_kind, form: kind, record_type, commitment_kind, older_than_days: _days, label: _label, author: _author, ...rest } = base?.when ?? {};
  const stays = was?.what === form.what && was.type === form.type;
  const all = {
    sender: form.who === "one" ? (form.sender === was?.sender ? sender : senderOf(form.sender)) : undefined,
    // A rule of the file can name one sender and a kind too.
    sender_kind: form.who === "one" ? (was?.who === "one" ? sender_kind : undefined) : form.who,
    ...(stays ? { form: kind, record_type, commitment_kind } : form.type ? { form: kind === form.what ? kind : undefined, [form.what === "record" ? "record_type" : "commitment_kind"]: form.type } : { form: form.what }),
    older_than_days: form.days.trim() ? Number(form.days) : undefined,
    label: form.label.trim() ? form.label : undefined,
    author: acts(form.does) ? form.author : undefined,
    ...rest,
  };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined && value !== "")) as Rule["when"];
}

/** The rule as the person wrote it, for the sentence. */
export function shown(form: Form, base?: Rule): Rule {
  const rule: Rule = {
    id: 0, by: "person", added: "", line: 0, job: base?.job ?? null,
    name: form.name.trim(), effect: form.does || "review", verbs: acts(form.does) ? form.verbs : [], when: when(form, base),
  };
  return { ...rule, name: rule.name || nameFor(rule) };
}

export function body(form: Form, base?: Rule): Body {
  const { name, effect, verbs, when } = shown(form, base);
  return { name, effect, when, ...(acts(effect) && { verbs }) };
}

/** The rule has this name and does this. The order of the verbs and of the conditions says nothing. */
export function has(rule: Rule, { name, effect, verbs = [], when }: Body): boolean {
  const sorted = (r: Pick<Rule, "verbs" | "when">) => JSON.stringify([[...r.verbs].sort(), Object.entries(r.when).sort(([a], [b]) => (a < b ? -1 : 1))]);
  return rule.name === name && rule.effect === effect && sorted(rule) === sorted({ verbs, when });
}

/** The rule is about each mail of the person. */
export const wide = ({ when }: Rule): boolean => !["sender", "sender_kind", "form", "record_type", "commitment_kind", "label"].some((key) => key in when);

/** The first thing that is missing or wrong, and its words. */
export function lacks(form: Form, base?: Rule): [keyof Form, string] | undefined {
  const was = base && fill(base);
  if (form.who === "one" && form.sender !== was?.sender && !/^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(senderOf(form.sender))) return ["sender", "Write a mail address, or a domain such as acme.example."];
  if (form.days.trim() && form.days !== was?.days && !(/^\s*\d{1,5}\s*$/.test(form.days) && Number(form.days) > 0)) return ["days", "Write a number of days, such as 7."];
  // The permission of a job names only who asks. A new rule must say which mail it is about.
  const mail = (all: Rule["when"]) => Object.keys(all).some((key) => key !== "author");
  if (!mail(when(form, base)) && !(base && !mail(base.when) && form.author)) return ["who", "Say which mail the rule is about."];
  if (!form.does) return ["does", "Choose what Iris does with this mail."];
  if (acts(form.does) && !form.verbs.length) return ["verbs", "Choose one change or more."];
}
