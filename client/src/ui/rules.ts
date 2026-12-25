// The rules in the words of the new look (spec 2 section 6.2): one sentence for each rule, and what
// changes without it. The name of a rule is text of the person or of Iris, so it is not in here.
import type { LedgerEntry, Policy, Proposal, Rule } from "../api";
import { did, what } from "../ledger";
import { list } from "../rules";
import { some } from "./settings";

/** Each verb of the engine that a rule can have (crates/iris-policy). */
export const VERBS: Record<string, string> = {
  archive: "archive",
  inbox: "move to the inbox",
  label: "add a label",
  unlabel: "take off a label",
  read: "mark as read",
  unread: "mark as unread",
  trash: "move to the trash",
  close: "mark as done",
  defer: "put off",
  decline: "say no",
  correct: "correct",
  skip: "skip",
  mute: "mute",
  dismiss: "take out of the brief",
  draft: "write a draft",
};
// What a rule is about: the kinds of the brief and of Find.
const FORMS: Record<string, string> = { commitment: "to-dos", conversation: "conversations", record: "receipts and files", feed: "news", signal: "alerts" };
const RECORDS: Record<string, string> = { receipt: "receipts", booking: "bookings", statement: "statements", ticket: "tickets", contract: "contracts", event: "events", other: "other files" };
const TASKS: Record<string, string> = { task: "tasks", reply: "replies that somebody waits for", payment: "payments", invitation: "invitations", decision: "decisions" };
const SENDERS: Record<string, string> = {
  self: "from you",
  person: "from people that you know",
  service: "from companies and services",
  stranger: "from people that you do not know",
  hostile: "that looks dangerous",
};
const AUTHORS: Record<string, string> = { person: "when you ask for it", agent: "when a job asks for it", triage: "when Iris sorts your mail", local: "when a program on your machine asks for it" };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The mail that a rule is about: "news from companies and services that is older than 3 days". */
function about(rule: Rule): string {
  const { form, record_type, commitment_kind, sender, sender_kind, label, older_than_days, author, recipients, ...other } = rule.when;
  const noun = record_type ? (RECORDS[record_type] ?? String(record_type)) : commitment_kind ? (TASKS[commitment_kind] ?? String(commitment_kind)) : form ? (FORMS[form] ?? String(form)) : "mail";
  const many = noun !== "mail" && noun !== "news";
  const days = Number(older_than_days);
  return [
    noun,
    sender && `from ${sender}`,
    sender_kind && (sender_kind === "hostile" && many ? "that look dangerous" : (SENDERS[sender_kind] ?? sender_kind)),
    label && `with the label “${label}”`,
    older_than_days !== undefined && `that ${many ? "are" : "is"} older than ${some(days, "day")}`,
    recipients && (recipients === "thread" ? "to the people of the conversation" : `to ${recipients}`),
    author && (AUTHORS[author] ?? `by ${author}`),
    // A condition that this client does not know stays in view.
    ...Object.entries(other).map(([key, value]) => `(${key}: ${value})`),
  ].filter(Boolean).join(" ");
}

/** What a rule says, as one sentence: "Archive and mark as read: news from companies and services." */
export function sentence(rule: Rule): string {
  if (rule.effect === "hide") return `Hide ${about(rule)}.`;
  if (rule.effect === "bundle") return `Show ${about(rule)} as one line.`;
  if (rule.effect === "notify") return `Tell you at once about ${about(rule)}.`;
  return `${cap(list(rule.verbs.map((v) => VERBS[v] ?? v)))}: ${about(rule)}.`;
}

/** The groups of the page, the strict ones first, because they win (spec 2 section 6.4). */
export type Kind = "never" | "ask" | "allowed" | "job" | "brief";
export const KINDS: { kind: Kind; title: string; note: string; line: string }[] = [
  { kind: "never", title: "Never", note: "What Iris must not do.", line: "Iris never does this" },
  { kind: "ask", title: "Ask first", note: "These changes always wait for you.", line: "Iris always asks you first" },
  { kind: "allowed", title: "Allowed", note: "Iris does this by itself.", line: "Iris does this by itself" },
  { kind: "job", title: "In one job", note: "What a job may do without asking you.", line: "Only one job may do this by itself" },
  { kind: "brief", title: "Brief", note: "What your brief shows.", line: "It decides what your brief shows" },
];
export function kindOf({ effect, job }: Rule): Kind {
  if (effect === "deny") return "never";
  if (effect === "review") return "ask";
  if (effect !== "allow") return "brief";
  return job ? "job" : "allowed";
}

/** What changes when a rule goes. The page says it before you remove the rule. */
export function without(rule: Rule): string {
  const kind = kindOf(rule);
  if (kind === "never") return "Without this rule, Iris can do this if you say yes or if another rule allows it.";
  if (kind === "ask") return "Without this rule, another rule can allow this without a question to you.";
  if (kind === "job") return "Without this rule, the job asks you before each of these changes.";
  if (kind === "allowed") return "Without this rule, Iris asks you first.";
  return { hide: "Without this rule, this comes to your brief.", bundle: "Without this rule, this comes one by one.", notify: "Without this rule, Iris does not tell you at once." }[rule.effect as "hide" | "bundle" | "notify"];
}

/** Why Iris suggests a rule. */
export const because = ({ kind, approvals }: Proposal): string =>
  kind === "choices"
    ? `You hid all ${approvals.toLocaleString("en-US")} things like this. With this rule, you do not see them again.`
    : `You said yes to all ${approvals.toLocaleString("en-US")} changes like this. With this rule, Iris does not ask you again.`;

/** What a rule did last, the newest first. An undone change does not count. */
export const last = (entries: LedgerEntry[], id: number): LedgerEntry[] =>
  entries.filter((e) => e.decided_by === "rule" && e.rule === id && e.state === "applied" && !e.undone_by).slice(0, 3);
/** "Archived 18 mails". */
export const done = (e: LedgerEntry): string => `${did(e)} ${e.items || e.verb === "draft" ? what(e) : some(e.messages, "mail")}`;

/** One line of what a changed file does: the rule as it will be, and as it was. */
export type Change = { tag: "New" | "Changed" | "Removed" | "Setting"; title: string; text: string; was?: string };
const MODE = { observe: "Iris only looks", apply: "Iris follows your rules" };
export function changes({ mode, file }: Policy): Change[] {
  if (file.state !== "changed") return [];
  const group = (r: Rule) => KINDS.find((k) => k.kind === kindOf(r))?.title ?? r.effect;
  // Each fact of a rule that a file can change, and that the sentence does not have.
  const facts = (r: Rule, other: Rule) =>
    [
      kindOf(r) !== kindOf(other) && `${group(r)}.`,
      sentence(r),
      r.job !== other.job && (r.job ? `Only in the job ${r.job}.` : "In each job."),
      r.by !== other.by && (r.by === "proposal" ? "Iris suggested it." : "You wrote it."),
      r.added !== other.added && `Added on ${r.added}.`,
    ].filter(Boolean).join(" ");
  return [
    ...(file.mode === mode ? [] : [{ tag: "Setting", title: "What Iris may do", text: `${MODE[file.mode]}.`, was: `${MODE[mode]}.` } as const]),
    ...file.added.map((r) => ({ tag: "New", title: r.name, text: `${group(r)}. ${sentence(r)}${r.job ? ` Only in the job ${r.job}.` : ""}` }) as const),
    ...file.changed.map(({ before, after }) => ({ tag: "Changed", title: after.name, text: facts(after, before), was: `${before.name === after.name ? "" : `“${before.name}”. `}${facts(before, after)}` }) as const),
    ...file.removed.map((r) => ({ tag: "Removed", title: r.name, text: without(r) }) as const),
  ];
}
