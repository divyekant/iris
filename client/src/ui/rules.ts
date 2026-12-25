// The rules in the words of the new look (spec 2 section 6.2): one sentence for each rule, and what
// changes without it. The name of a rule is text of the person or of Iris, so it is not in here.
import type { LedgerEntry, Policy, Proposal, Rule } from "../api";
import { list } from "../rules";
import { step } from "./activity";
import { agoAt } from "./say";
import { some, type Stop } from "./settings";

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
  // "receipts" says the form too. Another form beside it is a condition of its own, and then the rule fits no mail.
  const [noun, ...also] = [
    record_type && (RECORDS[record_type] ?? String(record_type)),
    commitment_kind && (TASKS[commitment_kind] ?? String(commitment_kind)),
    form && form !== (record_type ? "record" : commitment_kind && "commitment") && (FORMS[form] ?? String(form)),
    !record_type && !commitment_kind && !form && "mail",
  ].filter((word) => typeof word === "string" && !!word) as string[];
  const many = noun !== "mail" && noun !== "news";
  const days = Number(older_than_days);
  return [
    noun,
    ...also.map((word) => `that are also ${word}`),
    sender && `from ${sender}`,
    sender_kind && (sender_kind === "hostile" && many ? "that look dangerous" : (SENDERS[sender_kind] ?? sender_kind)),
    label && `with the label “${label}”`,
    older_than_days !== undefined && `that ${many ? "are" : "is"} older than ${some(days, "day")}`,
    recipients && (recipients === "thread" ? "to you or to the people of the conversation" : `to ${recipients}`),
    author && (AUTHORS[author] ?? `by ${author}`),
    // A condition that this client does not know stays in view.
    ...Object.entries(other).map(([key, value]) => `(${key}: ${value})`),
  ].filter(Boolean).join(" ");
}

/** What a rule says: "Archive and mark as read: news from companies and services." A rule of one job says so in each place. */
export const sentence = (rule: Rule): string => says(rule) + (rule.job ? ` Only in the job ${rule.job}.` : "");
function says(rule: Rule): string {
  if (rule.effect === "hide") return `Hide in the brief: ${about(rule)}.`;
  if (rule.effect === "bundle") return `Show ${about(rule)} as one line.`;
  if (rule.effect === "notify") return `Tell you at once about ${about(rule)}.`;
  return `${cap(list(rule.verbs.map((v) => VERBS[v] ?? v)))}: ${about(rule)}.`;
}

/** The limits in the engine are stricter than a rule that allows (spec 2 section 6.5): many changes at one time, a dangerous mail, a draft to a new person. */
const LIMITS = "It still asks about large or risky changes.";

/** The groups of the page, the strict ones first, because they win (spec 2 section 6.4). */
export type Kind = "never" | "ask" | "allowed" | "job" | "brief";
export const KINDS: { kind: Kind; title: string; note: string; line: string }[] = [
  { kind: "never", title: "Never", note: "What Iris must not do.", line: "Iris never does this" },
  { kind: "ask", title: "Ask first", note: "Iris asks you before each of these changes.", line: "Iris asks you first" },
  { kind: "allowed", title: "Allowed", note: `Iris does this by itself. ${LIMITS}`, line: "Iris does this by itself, but not large or risky changes" },
  { kind: "job", title: "In one job", note: `One job may do this by itself. ${LIMITS}`, line: "Only one job may do this by itself, but not large or risky changes" },
  { kind: "brief", title: "Brief", note: "What your brief shows, and when Iris gives you a notice.", line: "It decides what your brief shows" },
];
export function kindOf({ effect, job }: Rule): Kind {
  if (effect === "deny") return "never";
  if (effect === "review") return "ask";
  if (effect !== "allow") return "brief";
  return job ? "job" : "allowed";
}

/** If Iris follows the rules now. "unknown": nobody knows if it is stopped. The brief follows its rules in each case. */
export type Runs = Policy["mode"] | "stopped" | "unknown";
export const runsNow = (mode: Policy["mode"], { stopped, known, seen }: Stop): Runs => (mode === "observe" ? mode : !known || !seen ? "unknown" : stopped ? "stopped" : mode);
// Each table has a word for each state, so a new state cannot go without one.
const IDLE: Record<Runs, string> = { apply: "", observe: "Not now, because Iris only looks.", stopped: "Not now, because Iris is stopped.", unknown: "Iris does not know if it is stopped now." };
/** When a rule that allows, forbids or asks counts. Nothing: now. */
const WHEN: Record<Runs, string> = { apply: "", observe: "after you let Iris follow your rules", stopped: "after you press Resume", unknown: "while Iris is not stopped" };

/** What the group says. While Iris only looks or is stopped, it makes no change and asks about none. */
export const noteOf = ({ kind, note }: { kind: Kind; note: string }, now: Runs): string =>
  (kind !== "never" && kind !== "brief" && IDLE[now]) || note;

/** What it means that you have no rules. */
export const none = (now: Runs): string =>
  `You have no rules yet${now === "observe" ? ", and Iris only looks now, so it changes nothing" : ", so Iris makes no change without your yes"}. A rule lets it make a change by itself${WHEN[now] && ` ${WHEN[now]}`}, or forbids it.`;

/** What one rule does. A rule that forbids or asks can be for one job, and then the other jobs do not follow it. */
export function lineOf(rule: Rule, now: Runs): string {
  if (rule.effect === "notify") return "Iris gives you a notice for each new mail like this, but not for a dangerous one";
  const { kind, line } = KINDS.find((k) => k.kind === kindOf(rule))!;
  return noteOf({ kind, note: rule.job && kind !== "job" ? `${line}, but only in one job` : line }, now);
}

/** What changes when a rule goes. The page says it before you remove the rule. */
export function without(rule: Rule, now: Runs): string {
  const text = goes(rule);
  // While Iris only looks or is stopped, each change waits. Only the rules of the brief count already.
  const why: Record<Runs, string> = { apply: "", observe: "Iris only looks now. ", stopped: "Iris is stopped now. ", unknown: "" };
  const first = WHEN[now] && why[now] + cap(WHEN[now]);
  return first && kindOf(rule) !== "brief" ? `${first}: ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;
}
function goes(rule: Rule): string {
  const kind = kindOf(rule);
  if (kind === "never") return "Without this rule, Iris can do this if you say yes or if another rule allows it. Your other “Never” rules still count.";
  if (kind === "ask") return "Without this rule, another rule can allow this without a question to you.";
  // Two rules can cover the same mail, and then the other one still does it.
  const alone = "Without this rule, and with no other rule that covers this,";
  if (kind === "job") return `${alone} the job asks you before each of these changes.`;
  if (kind === "allowed") return `${alone} Iris asks you first.`;
  return `${alone} ${{ hide: "it comes to your brief", bundle: "it comes one by one", notify: "Iris does not tell you at once" }[rule.effect as "hide" | "bundle" | "notify"]}.`;
}

/** Why Iris suggests a rule. */
export const because = ({ kind, approvals }: Proposal, now: Runs): string =>
  kind === "choices"
    ? `You hid all ${approvals.toLocaleString("en-US")} things like this. With this rule, they do not come to your brief. You still find them in Activity.`
    : `You said yes to all ${approvals.toLocaleString("en-US")} changes like this. With this rule, Iris does it by itself${WHEN[now] && ` ${WHEN[now]}`}. ${LIMITS}`;

/** When a new rule starts to count. */
export function starts(rule: Rule, now: Runs): string {
  return `Iris follows it ${(kindOf(rule) !== "brief" && WHEN[now]) || "from now on"}.`;
}

/** What the rule did, and how it stands now: "Undone. Nov 12". The page of the entry says the rest. */
export function last(e: LedgerEntry): { id: string; title: string; sub: string } {
  const { id, title, chip } = step(e);
  const now = chip?.text ?? (e.state === "writing" ? "Iris does this now" : e.undo_open ? "Iris undoes this now" : e.returned ? `${e.returned.toLocaleString("en-US")} of ${some(e.changed, "mail")} went back` : "");
  return { id, title, sub: `${now && `${now}. `}${agoAt(e.at)}` };
}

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
      !r.job && other.job && "In each job.",
      r.by !== other.by && (r.by === "proposal" ? "Iris suggested it." : "You wrote it."),
      r.added !== other.added && `Added on ${r.added}.`,
    ].filter(Boolean).join(" ");
  // The name of a rule is free text, so it does not say what the rule does.
  const whole = (r: Rule) => `${group(r)}. ${sentence(r)}`;
  return [
    ...(file.mode === mode ? [] : [{ tag: "Setting", title: "What Iris may do", text: `${MODE[file.mode]}.`, was: `${MODE[mode]}.` } as const]),
    ...file.added.map((r) => ({ tag: "New", title: r.name, text: whole(r) }) as const),
    ...file.changed.map(({ before, after }) => {
      const [text, was] = [facts(after, before), `${before.name === after.name ? "" : `“${before.name}”. `}${facts(before, after)}`];
      // The file can write the same rule in another way, such as a receipt with the form "record" beside it.
      return { tag: "Changed", title: after.name, text: text === was ? `${text} It does the same as before.` : text, was } as const;
    }),
    ...file.removed.map((r) => ({ tag: "Removed", title: r.name, text: `${without(r, file.mode)} It said: ${whole(r)}` }) as const),
  ];
}

/** The rule does the same, whatever its number and its name are. The sentence does not say if the rule allows or forbids. */
export const alike = (a: Rule, b: Rule): boolean => a.effect === b.effect && sentence(a) === sentence(b);

/** The same rule. Its line in the file moves when another rule changes. */
export const same = (a: Rule, b: Rule): boolean => JSON.stringify({ ...a, line: 0 }) === JSON.stringify({ ...b, line: 0 });

/**
 * `now` is what a yes to the changed file of `before` gives: the next version, with exactly the rules and the mode of
 * the file. A file that another window dropped gives no version, and another change gives other rules.
 */
export function counts({ rules, version, file }: Policy, now: Policy): boolean {
  if (file.state !== "changed" || now.version !== (version ?? 0) + 1 || now.mode !== file.mode) return false;
  const stay = rules.filter((r) => ![...file.removed, ...file.changed.map((c) => c.before)].some((x) => x.id === r.id));
  const all = [...stay, ...file.changed.map((c) => c.after), ...file.added];
  return all.length === now.rules.length && all.every((r) => now.rules.some((x) => same(x, r)));
}
