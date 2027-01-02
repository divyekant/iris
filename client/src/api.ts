import { access, folder } from "./access.svelte.ts";
import { accountNames, addPage } from "./format";
import { active, localDay } from "./measures";
// The client reads the local API of the engine (crates/iris-api/README.md).
// The form documents follow docs/spec/schema. The client only reads, except
// the policy changes of the policy view (spec 2 section 6.3), the decisions of
// the review, and the state verbs of a commitment (spec 2 section 4).

export type Party = { kind: "self" | "sender"; sender?: string; name?: string; address?: string };
export type Money = { value: string; currency: string };
type Source = { message: string; thread: string; role: "origin" | "update" | "evidence"; quote?: string };

export type Item = {
  id: string;
  form: "commitment" | "conversation" | "record" | "feed" | "signal";
  status: string;
  title: string;
  sources: Source[];
  created: string;
  updated: string;
  derived: { by: string; rule?: string | number; model?: string };
  /** The effect of the policy on the brief (spec 2 section 6.4), with the reason. */
  attention?: { state: "shown" | "hidden" | "bundled"; rule?: number; reason?: string };
  confidence?: number;
  // Fields of each form. They are optional here, so one type holds all forms.
  direction?: "you_owe" | "owed_to_you";
  kind?: string;
  owner?: Party;
  counterparty?: Party;
  due?: { date?: string; at?: string; strict?: boolean };
  /** The day a deferred commitment opens again. */
  deferred_until?: string;
  amount?: Money;
  participants?: Party[];
  /** The mail thread of a conversation (`t-N`). */
  thread?: string;
  latest?: { at: string; from: Party; snippet: string };
  messages?: number;
  new?: number;
  your_turn?: boolean;
  summary?: string;
  /** What Iris prepared for the item (card R3-09): "draft" is a reply draft that is not stale, "summary" a summary of its long thread for an item that needs the person (issue 478). Only in the lists of items: the brief sections and pages, the gate and /api/items. */
  ready?: ("draft" | "summary")[];
  type?: string;
  issuer?: Party;
  fields?: Record<string, unknown>;
  publisher?: Party;
  list?: string;
  published?: string;
  code?: string;
  expires?: string;
  /** The confirmed matter that keeps the item (`g-4`), or null. */
  matter?: string | null;
  /** The account (the mailbox) of the item (`a-2`). Open model 1.1. */
  account?: string;
  /** The other side of a commitment or of a conversation is a company or a service. Open model 1.6. */
  service?: true;
};

// A matter: mail that belongs together, as Iris proposes it and the person decides it
// (docs/spec/schema/matter.schema.json).
type MatterForm = "commitment" | "conversation" | "record" | "signal";
export type Matter = {
  id: string;
  title: string;
  status: "proposed" | "confirmed" | "declined";
  items: string[];
  /** `signal` since open model 1.2: an older engine leaves it out. */
  counts: Record<Exclude<MatterForm, "signal">, number> & { signal?: number };
  created: string;
  updated: string;
  decided?: string;
  /** The items that Iris proposes to add to a confirmed matter (open model 1.2). */
  additions?: string[];
  derived?: { by: "model" | "agent" | "person"; model?: string; prompt?: string };
};
/** `away`: the day of each proposal that you set aside, by ID. An older engine leaves it out. */
export type MatterList = { proposed: Matter[]; confirmed: Matter[]; away?: Record<string, string> };
export type MatterView = {
  matter: Matter;
  items: Record<Exclude<MatterForm, "signal">, Item[]> & { signal?: Item[] };
  /** The documents of the additions of a confirmed matter, newest first. */
  additions?: Item[];
};

// `duplicates` maps an item ID to newer items that can be the same thing (spec 1
// section 7.5). The newer items are not in `items`: the client shows a pair as one line.
// `mailed` maps the ID of a signal to the date of the mail that made it.
export type Section = { count: number; items: Item[]; duplicates?: Record<string, string[]>; mailed?: Record<string, string> };

export type Brief = {
  you_owe: Section;
  owed_to_you: Section;
  conversations: Section;
  records: Record<string, number>;
  feed: Section;
  signals: Section;
  strangers: Section;
  hostile: number;
  not_understood: number;
  /** The changes that Iris could not confirm (spec 2 section 7.3): the count of their messages, and their entries, until you dismiss the line. `older` counts the messages of the `more` entries that `entries` does not name. */
  unconfirmed?: { messages: number; entries: string[]; more?: number; older?: number; waiting?: number };
  /** While the first sync runs: the brief covers the mail from this date (spec 1 section 4.2). */
  oldest_fetched?: string | null;
  /** The stored triage proposal: the messages of the triage actions that wait for your review, for each verb. */
  proposal?: { count: number; verbs: Record<string, number> } | null;
  /** What Iris did without you: `count` is `hidden` and the messages of the actions that a rule decided (`verbs`), also of the ones that wait. `today` is the mails that a rule changed today. */
  handled?: { count: number; verbs: Record<string, number>; today?: number };
  /** One entry for each `bundle` rule that bundles items (spec 2 section 6.4): the newest items, at most 20. */
  bundles?: Bundle[];
  /** The count of items that a `hide` rule leaves out of the brief. */
  hidden?: number;
  /** The open changesets, and their actions that wait for a person (spec 2 section 5.5). */
  review?: { changesets: number; actions: number };
  /** The senders that wait at the stranger gate: the first 200 (spec 1 section 6.7). */
  gate?: GatePage;
  /** The count of senders that you ignored at the gate. */
  declined?: number;
  /** What you set aside until a day (R6-41): the first 20 things, and the day of each change, job, new person, topic proposal, rule proposal and watch that is away, by ID. */
  later?: LaterPage & { away: Record<string, string> };
  /** How many rows `you_owe`, `gate`, `conversations`, the notices of mails and the watches make together. No thing about the thread of another row counts again (issue 1257). An older engine leaves it out. */
  waits?: number;
};

/**
 * One decision of the person (R6-41, GET /api/decisions). `undo` is the POST that takes it back now. `entry`: the ledger entry of an
 * `item`. `rule`: the rule that an accept made, while it is active.
 */
export type Decided = {
  kind: "item" | "sender" | "change" | "topic" | "rule" | "watch" | "later";
  decision: string;
  id: string | null;
  title: string | null;
  entry: string | null;
  rule: number | null;
  at: string;
  count: number;
  until: string | null;
  undone: boolean;
  undo: { path: string; body: unknown } | null;
};
export type DecisionPage = { decisions: Decided[]; next: string | null };

/** One thing that you set aside: a `v-`, `c-`, `p-`, `g-`, `cs-`, `j-`, `rp-` or `w-` ID, and the day it comes back. A `c-` has its `direction`. */
export type LaterThing = { id: string; title: string | null; until: string; since: string | null; direction?: string };
export type LaterPage = { count: number; things: LaterThing[]; next: string | null };

/** `takes`: what Done with the bundle takes. Give this text back as it is. */
export type Bundle = Section & { rule: number; name: string; takes: string };

/** One sender at the stranger gate (spec 1 section 6.7): its count of items, and the newest 3. */
/** A sender at the gate. `known_as`: the address of a person you know with the same name (issue #370). `latest`: the date of its newest mail (R6-41). `newest`: the mail that came last, for `seen` of Later. `decision`: the number of your newest answer. */
export type GateSender = { id: string; address: string; name: string | null; known_as?: string | null; count: number; latest?: string | null; newest?: string | null; decision?: number | null; items: Item[] };
export type GatePage = { count: number; senders: GateSender[]; next: string | null };
/** GET /api/brief/bundle-{rule}: a part of a bundle. `takes`: as in `Bundle`, also for the letters after this part. `undo`: the changeset of its last Done, while the engine can take it back. */
export type BundlePage = Page & { count: number; bundle: { name: string; takes: string; undo: string | null } };
/** The sender row after an answer at the gate. `decision`: the number of the newest answer, for `answerSender`. `changed` is false when the sender had this answer already, for example from another window. */
export type GateAnswer = { id: string; address: string; name: string | null; kind: string; decided_by: string | null; declined: boolean; decision?: number | null; changed?: boolean };

/** GET /api/senders/{id}: one sender for its page (R6-26). `answer` is null when the person has nothing to answer. `away`: it waits until this day. `mails`: the newest 5, oldest first. `newest`: the one that came last. `items`: the newest 3 of all forms. `letters`: the newest 4 things to read, also from a bundle. */
export type OneSender = GateAnswer & { answer: "waiting" | "accepted" | "declined" | "trusted" | null; away?: { until: string | null; record: number } | null; known_as: string | null; count: number; first: string | null; mails: string[]; newest: string | null; items: Item[]; letters: Item[] };

export type Account = {
  id: number;
  address: string;
  provider: string;
  state: string | null;
  mirror_ready_at: string | null;
  sync: { kind: string; step: number | null } | null;
  /** `after_failure`: the sync before this one failed or stopped. An older engine leaves it out. */
  last_sync: { kind: string; started: string; ended: string | null; result: string | null; after_failure?: boolean } | null;
  /** The mails of this account. An older engine leaves it out. */
  messages?: Counts;
};

/** `missing`: the mails that are at the provider and that Iris does not have. In a first copy, the ones to come. */
export type Counts = { total: number; fetched: number; understood: number; gone: number; missing?: number };

export type Status = {
  /** "observe" in release 1: Iris applies nothing. */
  mode?: string;
  accounts: Account[];
  /** The mails of all accounts together. */
  messages: Counts;
  /** False when no model is set: only the fixed rules read the mail. An older engine leaves it out. */
  model?: boolean;
  /** The live messages that wait for a model or a budget. Drafts and gone mail never count. An older engine leaves it out. */
  waits_model?: number;
  /** The time zone of defer dates and due dates (an IANA name, `iris zone`). Null or left out: the zone of the browser. */
  time_zone?: string | null;
  /** True when the owner set the time zone (`iris zone` or the Accounts page), false when it is the zone of the machine that runs Iris. */
  time_zone_set?: boolean;
  /** After model errors: the time of the next model call (RFC 3339), while it is later than now. An older engine leaves it out. */
  model_retry_at?: string;
  /** True from a failed call of the model until a call works, or until a new key or a new model, also after the wait. */
  model_fails?: boolean;
  /** The part of a command that names the data folder of this engine: `--data /srv/iris`. Null for the usual folder. */
  data?: string | null;
};

/** A rule of policy.toml (spec 2 section 6.2). `when` holds only the conditions that the rule sets. */
export type Rule = {
  id: number;
  name: string;
  effect: "allow" | "review" | "deny" | "hide" | "bundle" | "notify";
  verbs: string[];
  when: Record<string, string | number>;
  by: "person" | "proposal";
  added: string;
  job: string | null;
  line: number;
};

export type Mode = "observe" | "apply";

/** A rule that Iris proposes. `rule` is the rule that an accept adds to the file; its `line` is 0. */
/** `kind`: `approvals` (an allow rule, R5-01) or `choices` (a hide rule from skips, mutes and dismisses, R5-02). */
/** `away`: the day until which you set it aside. */
export type Proposal = { id: number; kind?: "approvals" | "choices"; approvals: number; created_at: number; away?: string | null; rule: Rule };

/** GET /api/policy: the active policy and the file on disk, compared to it. */
export type Policy = {
  mode: Mode;
  version: number | null;
  /** The hash of the active text: the `sha256` of the file that the person confirmed. */
  sha256?: string | null;
  /** One more than the highest rule ID that a rule had: the ID of a removed rule is never used again. */
  next_id: number;
  rules: Rule[];
  /** The open rules that Iris proposes from your approvals (spec 2 section 6.6). */
  proposals?: Proposal[];
  error: { line: number; message: string } | null;
  file:
    | { state: "same" | "missing" }
    // `sha256` names the file for a discard. Null: Iris cannot read it, it is too large, or it changed during the read.
    | { state: "invalid"; error: { line: number; message: string }; sha256: string | null }
    | { state: "changed"; sha256: string; text: string; mode: Mode; added: Rule[]; removed: Rule[]; changed: { before: Rule; after: Rule }[] };
};

// `next` goes back unchanged as `before=` (a form list) or `after=` (a brief section, an opaque cursor). Null on the last page.
/** GET /api/lists/{name}: a full list of Find. `shelves`: the first things of each shelf, in their order. `bundles` and `grouped`: only of `reading`, the bundles of the brief, and a text that changes when a letter goes into one or leaves it. */
export type FullList = Omit<Page, "items" | "next" | "mailed"> & { shelves: { name: string; items: Item[] }[]; mailed: Record<string, string>; bundles?: Bundle[]; grouped?: string };
export type Page = { items: Item[]; next: string | null; duplicates?: Record<string, string[]>; mailed?: Record<string, string> };

export type Address = { name?: string | null; address?: string | null };

export type Summary = {
  id: string;
  thread: string;
  /** The date of the mail provider: the day when the mail came. The engine also gives `date`, the date of the header, but the sender chooses that one, so no page shows it. */
  received: string | null;
  from: Address;
  subject: string | null;
  labels: string[];
  /** The kind of the From sender (spec 1 section 6.7). */
  sender_kind?: "person" | "service" | "stranger" | "hostile";
};

/**
 * A mail in the list of a change. `hostile`: its name and its subject can mislead the person. `held`: the same, or Iris did
 * not check its links yet, so no link of it opens.
 */
export type ListedMail = (Summary & { gone: false; hostile?: boolean; held?: boolean }) | { id: string; gone: true };

/** POST /api/ask (card R5-09). `answer` has a mark `[n]` after each fact: the source with that `n`. */
/** `stranger`: the sender is a stranger, so the text can try to mislead the answer (issue 255). */
export type AskSource = { n: number; quote: string | null; message: Summary; stranger: boolean };
export type AskAnswer = { answer: string | null; sources: AskSource[]; read: number; cost_micro_usd: number | null };

export type Message = Summary & {
  /** The account that has the mail (`a-1`). An older engine leaves it out. */
  account?: string;
  /** The To and Cc headers as text, or null. */
  to: string | null;
  cc: string | null;
  /** Clean text. Null when the engine removed the content of a gone mail (spec 1 section 4.5). */
  text: string | null;
  gone: boolean;
  /** Iris reads the mail now, for the first time or again. The engine takes no release until that ends. */
  reading?: boolean;
  hostile: string[];
  /** Why Iris keeps the mail out now: marks that the person did not release, "spam", "sender", "check" (its link check waits) or "other". Empty: Iris does not hold it. */
  holds: string[];
  /** The sender when only its look-alike domain makes it hostile: you can trust it (issue #49). */
  /** The trust offer: a sender that only the near-copy rule makes hostile (issue 49). */
  near_copy?: { sender: string; of: string } | null;
  /** The Undo of a trust: the sender row of this address that the person trusted (issue 1043). */
  trusted_sender?: string | null;
  /** The hostile marks that the person released (issues 369, 373, 374): Undo ends the release. */
  released?: string[];
  items: string[];
};

/** A changeset (spec 2 section 5.1): a request to change the mailbox, which a person reviews. */
export type Decision = {
  state: "proposed" | "in_review" | "approved" | "held" | "applied" | "failed" | "denied" | "expired" | "cancelled" | "replaced" | "undone";
  by?: "rule" | "person" | "policy" | "limit" | "engine" | "author" | "expiry";
  rule?: number;
  policy?: number;
  reason?: string;
  at?: string;
};

export type Action = {
  n: number;
  revision: number;
  verb: string;
  targets: { threads?: string[]; messages?: string[]; items?: string[]; drafts?: string[]; accounts?: string[]; ledger?: string[] };
  resolved: { messages: string[] };
  args: Record<string, unknown>;
  why: string | null;
  flags: string[];
  hash: string | null;
  decision: Decision | null;
  /** The entry of the history that this action made (`l-N`). Absent before Iris starts it. */
  ledger?: string;
};

/** A part of a draft text, with the draft flags that its words gave (card R4-07). `source` is the mail of copied text. */
export type Part = { text: string; flags?: string[]; source?: string };
/**
 * A recipient of a draft, with the flag `new_recipient` if the owner never wrote to the address. `like`: the address that it can stand
 * for by mistake, next to a flag only.
 */
export type Recipient = { address: string; flags?: string[]; like?: string };
/** A file of a draft, as the review and the outbox show it. */
export type FileView = { name: string; type: string; size: number };
/** A file in the attachment folder of the engine (POST /api/attachments), with its name and type for a draft. */
export type Attachment = FileView & { sha256: string };
/**
 * GET /api/changesets/{id}/drafts: the draft of each `draft` and `send`
 * action that waits, as the review shows it. Each part of the text carries
 * the flags of the action that its words gave. An action whose text Iris
 * cannot read has `readable: false` and no text. A readable `send` of a
 * draft has `change`: how the write view changes the draft after the person
 * denies this send only, and `newer_mail` when a newer mail stops that
 * change (issue 1104). Absent from an older engine.
 */
export type DraftView = { revision: number; n: number; draft: string | null; thread: string | null } & (
  | {
      readable: true;
      to: Recipient[];
      cc: Recipient[];
      bcc?: Recipient[];
      attachments?: FileView[];
      subject: Part[];
      body: Part[];
      change?: "update" | "new" | null;
      newer_mail?: boolean;
    }
  | { readable: false }
);

export type Changeset = {
  id: string;
  revision: number;
  author: { kind: "person" | "agent" | "triage" | "local"; name?: string; session?: string; job?: string };
  /** Since open model 1.2: who withdrew the changeset (decision D16). Absent when it is not known. */
  withdrawn_by?: "author" | "person";
  why: string | null;
  created: string;
  submitted: string | null;
  state: "draft" | "open" | "closed" | "withdrawn";
  actions: Action[];
  /** Since open model 1.2: what the person asked the author to change, oldest first. Absent when there is none. */
  comments?: { revision: number; text: string; at: string }[];
};

/**
 * GET /api/changesets/{id}/would: in observe mode, the decision that a rule of the active policy
 * would give to each proposed action in apply mode (decision D10). Empty in apply mode.
 */
export type Would = { revision: number; n: number; outcome: "approved" | "in_review" | "denied"; rule: number; policy: number; reason: string };

/** GET /api/handled: one action that an `allow` rule approved, with the reason. */
export type HandledAction = {
  changeset: string;
  revision: number;
  n: number;
  verb: string;
  args: Record<string, unknown>;
  /** The count of messages of the action. For an action on items: the mails that the items come from. */
  messages: number;
  /** The items of a state verb, and the title of the first one. */
  items?: number;
  title?: string | null;
  /** The state after the rule decision. A failed action can have changed some of its messages. */
  state: "approved" | "held" | "applied" | "failed" | "undone" | "denied";
  rule: number;
  policy: number;
  why: string | null;
  reason: string | null;
  at: string | null;
  /** The entry of the ledger (`l-12`), after the apply started. */
  ledger?: string | null;
};

/** GET /api/ledger: one change that Iris made, with who decided it and if an undo can start (card R2-07). */
export type LedgerEntry = {
  id: string;
  verb: string;
  /** Only `label`, `until`, `date` and `field`. */
  args: Record<string, unknown>;
  state: "writing" | "applied" | "failed" | "undone";
  at: string;
  /** The mailbox that the entry changed (`a-1`). Null for a state verb. An older engine leaves it out. */
  account?: string | null;
  /** The address of that account, if the person removed it from Iris. */
  account_removed?: string | null;
  error: string | null;
  /** The messages of the entry, and the messages that Gmail confirmed. */
  messages: number;
  changed: number;
  /** The messages whose change Iris could not confirm after an unknown answer of the mail provider. */
  unknown?: number;
  /** The mails of `changed` that an undo of this entry brought back (card R6-42). An older engine leaves it out. */
  returned?: number;
  /** The items of a state verb, and the title of the first item. */
  items: number;
  title: string | null;
  changeset: string;
  author: { kind: "person" | "agent" | "triage" | "local"; name: string | null; job: string | null; goal: string | null };
  decided_by: "rule" | "person" | null;
  rule: number | null;
  policy: number | null;
  reason: string | null;
  why: string | null;
  can_undo: boolean;
  undo_open: boolean;
  undone_by: string | null;
  undo_of: string | null;
  /** For an applied undo: the messages or items that it did not change (they changed again, or are gone). */
  skipped: number;
  /** For an undo: the targets that it tries to restore, also a gone message. 0 for each other entry. */
  tried: number;
  /** For an undo: true when the change that it undoes can be undone now. */
  retry: boolean;
  /** A send or a draft: the subject, the first `to` address and the count of all recipients. Null when Iris cannot read it. */
  mail?: { subject: string; to: string | null; recipients: number } | null;
  /** A draft: true when it changed a draft that exists (with `undo_of`: the undo of a change). An older engine leaves it out. */
  change?: boolean;
};

export type LedgerPage = { entries: LedgerEntry[]; next: string | null };

/**
 * GET /api/ledger/{id}/messages: the mails of one entry (card R6-42). `can_undo` is true when
 * `POST /api/ledger/{id}/undo` with `{"messages": [id]}` can take this mail back now.
 */
export type LedgerMessage = ListedMail & {
  state: "changed" | "returning" | "back" | "unchanged" | "unknown";
  can_undo: boolean;
};

/** GET /api/ledger/{id}/unknown: a message that Iris could not confirm. `gmail` is the way to it at Gmail, and `outlook` its address at Outlook, or null for another provider. IMAP has none. */
export type LedgerUnknown = { messages: (ListedMail & { gmail: { account: string; thread: string } | null; outlook?: string | null })[]; next: string | null };

export type LedgerMessages = { messages: LedgerMessage[]; next: string | null };

/** `count` is the count of all such actions, not only of this page. */
export type HandledPage = { count: number; actions: HandledAction[]; next: string | null };

/** The account of a mail that waits. `state`: why no mail leaves from it now, or null. */
export type MailAccount = { address: string; state: "read_only" | "needs_sign_in" | null };
/** One send in the outbox (GET /api/outbox): approved or held, with the words of its draft. */
export type OutboxSend = {
  draft: string;
  state: "approved" | "held";
  approved: string;
  /** The time that the send can leave. Null while sending is off. */
  leaves: string | null;
  flags: string[];
  readable: boolean;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  attachments?: FileView[];
  subject?: string;
  /** The provider ("gmail" or "outlook") whose Bcc check keeps the send held, or null. An older engine leaves it out. */
  bcc_check?: string | null;
  account?: MailAccount | null;
};
/** GET /api/outbox: the send switch and each send that waits. Only `iris sending on|off` changes the switch. */
export type Outbox = { sending: { on: boolean; since: string | null }; count: number; sends: OutboxSend[]; next: string | null };

/** A mail that stopped or left (GET /api/outbox/ended). `at`: when. `reason` and `left` are the ones of a stopped write. */
export type EndedMail = { draft: string; at: string; readable: boolean; to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; attachments?: FileView[]; reason?: string; left?: "yes" | "maybe" };
export type EndedPage = { mails: EndedMail[]; next: string | null };

/** GET /api/people: a person that you know. The name can be missing. */
export type Known = { address: string; name: string | null };

/** The words of a stopped write that can have left (`left: "maybe"`): the send has no definite end. */
export const NO_ANSWER = "Iris began to send it and got no answer. Look for it in your sent mail before you write it again.";

/**
 * Why no press can change this draft now, or undefined while one can. No argument: the engine does not have the draft
 * (404). `see`: its mail is on its way or can have left, so no new mail starts from its words. `next`: the draft that took
 * its place. `soon`: this can end by itself, so a page looks again. `idle`: nothing sends this draft, so the page
 * offers to delete it, and the engine decides. `trashed`: it is in the trash.
 */
export function shutBy(draft?: Pick<DraftContent, "change" | "send" | "newer_mail" | "next" | "trashed">): { why: string; see: "" | WriteState["state"]; next?: string; soon?: boolean; idle?: boolean; trashed?: boolean } | undefined {
  if (!draft) return { why: "Iris does not have this draft any more. It changed in your mail program, or its account is not in Iris any more.", see: "" };
  if (draft.change) return undefined;
  if (draft.trashed) return { why: "This draft is in the trash of your mailbox.", see: "", soon: true, trashed: true };
  if (draft.next) return { why: "A newer mail has the words of this draft, so Iris does not send this one.", see: "", next: draft.next };
  if (draft.newer_mail) return { why: "A new mail came into this conversation, so Iris cannot send this draft.", see: "", idle: true };
  const { send } = draft;
  if (send?.state === "sent") return { why: "This draft left already, from another place.", see: "sent" };
  // The person sent it from Gmail, so Iris has no record of a send.
  if (send?.state === "stopped" && send.left === "yes") return { why: "This draft left already. Look for it in your sent mail.", see: "stopped" };
  if (send?.state === "stopped" && send.left) return { why: "Iris does not know if this draft left. Look for it in your sent mail.", see: "stopped" };
  if (send?.state === "saving") return { why: "Iris saves this draft now, from another place. In a moment it waits in the Outbox.", see: "saving", soon: true };
  if (send?.state === "review") return { why: "This draft waits for your yes.", see: "review" };
  if (send?.state === "waiting") return { why: "This draft is on its way, from another place.", see: "waiting" };
  return { why: "Iris cannot change this draft now.", see: "", idle: true };
}

/** The session storage place of a form of the write view: a draft link (`d-N`), a reply (`t-N`) or `new`. */
export const writePlace = (of: string) => `iris.write.${of}`;

export async function loadOutbox(): Promise<Outbox> {
  const first = await get<Outbox>("outbox");
  const sends = [...first.sends];
  let next = first.next;
  while (next) {
    const page = await get<Outbox>(`outbox?after=${encodeURIComponent(next)}`);
    sends.push(...page.sends);
    next = page.next;
  }
  return { ...first, sends, next: null };
}

/** GET /api/threads/{t}/draft: the ready draft of a thread (R3-09). `nudge` is true for a reminder to a late person (R3-07), with `to` and each late commitment that it names in `items`. */
export type ThreadDraft = { thread: string; based_on: string; nudge: boolean; to: string | null; items: string[]; body: string };

/** GET /api/items/{id}/summary: the summary of the long thread of an item that needs you (issue 478). `created` is the time that Iris wrote it. 404 when there is none, or when it is stale. */
export type ItemSummary = { text: string; based_on: string; created: string; model: string };

/** GET /api/threads/{t}/reply: the start values of a reply (write spec, section 5). */
export type ReplyStart = {
  account: string;
  parent: { id: string; from: Address; text: string | null };
  to: string[];
  cc: string[];
  /** The other people of the parent for reply all (issue #455): not in `to`, never the account. An older engine sends none. */
  all?: string[];
  subject: string;
  /** The subject of the parent as it is. The view shows it with no leading "Re:" as its title. */
  topic: string;
  /** The newest mails of the thread, oldest first; the last one is the parent. */
  conversation: {
    id: string;
    from: Address;
    /** As in a `Summary`. */
    sender_kind?: Summary["sender_kind"];
    /** As in a `Summary`. */
    received: string | null;
    to: string | null;
    you: boolean;
    hostile: boolean;
    /** It came after newer mails, and since the last Done or Later of this conversation (issue 1367). It can be older than the newest 20. */
    late?: true;
    /** Iris does not have its text yet, and gets it later. */
    reading?: true;
    text: string | null;
    cut: boolean;
  }[];
  /** The count of the mails that `conversation` leaves out. */
  earlier: number;
  /** The last mail before the ones that can be `late`. The page gives it back when it reads again. */
  since?: string;
};

/** GET /api/write/{cs}: the state of one press of Send (write spec, section 4). */
export type WriteState =
  | { state: "saving"; /** The changeset to withdraw, in the answer of `drafts/d-N`. */ write?: string }
  | { state: "waiting"; draft: string; sending: boolean; bcc_check?: string | null; account?: MailAccount | null; leaves_at: string | null }
  | { state: "review"; draft: string; reason: string | null }
  | { state: "sent"; draft: string }
  | { state: "stopped"; reason: string; draft: string | null; change?: "update" | "new" | null; newer_mail?: boolean; next?: string; left?: "yes" | "maybe" };

/**
 * GET /api/drafts/{id}: the content of a draft, for the form of "Change and
 * send" (draft change spec, section 5).
 */
export type DraftContent = {
  draft: string;
  account: string;
  thread: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  attachments: Attachment[];
  /** How the next press of Send writes the draft, as `change` of a stopped write (issue 941). */
  change: "update" | "new" | null;
  /** Present (true) only when a newer mail in the thread of a reply stops the change. */
  newer_mail?: boolean;
  /** The newest draft that has these words now. This one does not change any more. */
  next?: string;
  /** Present (true) only while the draft is in the trash of the mailbox, or on its way there. */
  trashed?: boolean;
  /** The state of the newest send of this draft, or null. */
  send?: WriteState | null;
  /** The version of these words. A press on Send names it, and the engine takes the press only while the draft has this version. */
  version?: string;
};

/** A message summary, or only the ID of a message that is not in the mirror any more. */
export type Target = (Summary & { gone?: false }) | { id: string; gone: true };

/** The mail of a wait: the newest one that the agent of the job can read. `subject` is null when it can read none of the conversation: then `id` is the thread, and there is nothing to open. */
type WaitMail = Target | { id: string; gone: false; subject: null };

/** A job of an agent (card R4-01, docs/spec/schema/job.schema.json). */
export type JobState = "working" | "waiting" | "needs_you" | "done";
export type JobWait = { thread?: string; until: string };
export type JobEvent = {
  at: string;
  state: JobState;
  by: "person" | "agent" | "engine";
  wait?: JobWait;
  question?: string;
  /** The short answers that the agent offers with its question. */
  options?: string[];
  answer?: string;
  end?: "complete" | "cancel";
  why?: string;
};
export type Job = {
  id: string;
  goal: string;
  due?: string;
  created: string;
  updated: string;
  state: JobState;
  wait?: JobWait;
  question?: string;
  end?: "complete" | "cancel";
};
/**
 * `sessions`: the newest session of each working job of the page, by job ID, or null for a job with no session
 * (issue 791). An engine from before the field leaves it out: then the list does not know the session.
 */
export type JobPage = { jobs: Job[]; next: string | null; sessions?: Record<string, JobSession | null>; /** The day of each job that you set aside, by ID. */ away?: Record<string, string> };
/** A submitted changeset of a job: `actions` counts the actions of its newest revision in each state. */
export type JobChangeset = { id: string; at: string; /** The agent that submitted its newest version. Null when the engine does not know it. */ agent?: string | null; state: string; why: string | null; actions: Record<string, number> };
/** One job (GET /api/jobs/{id}): the job with its events, its changesets, and the newest mail of each wait thread. */
/** The newest session of a job (issue #742). */
export type JobSession = {
  id: string;
  agent: string;
  state: "starting" | "running" | "ending" | "ended";
  end: "exit" | "stop" | "revoke" | "job_state" | "time_limit" | "engine" | "launch_failed" | "helper_failed" | null;
  exit: number | null;
  ended: string | null;
};
/** One thread or item in the scope of a job (decision D25): the mail that the agent reads. `id` is null for a row that the page cannot name. */
type ScopeRef = {
  id: string | null;
  kind: "thread" | "item";
  label: string | null;
  messages: number;
  /** The newest mail of it that the job can read now. `messages` counts these. */
  newest?: string | null;
};
/** What the sessions of the agent `iris` on a job cost, in USD as text. */
type JobCost = { limit_usd: string; cost_usd: string; unknown_usd: string; left_usd: string; calls: number; sessions: number };
export type JobDetail = {
  job: Job & { events: JobEvent[] };
  changesets: JobChangeset[];
  threads: Record<string, WaitMail>;
  scope?: ScopeRef[];
  session?: JobSession | null;
  /** Which agent took each step of an agent: `at` is the time of the step in `job.events`, and no two of them have one time. */
  agents?: { at: string; agent: string }[];
  cost?: JobCost;
};
/** What reads the mail (GET /api/model), and what the jobs of Iris use. */
export type ModelSetting = { model: { provider: "anthropic" | "local"; has_key: boolean } | null; jobs: { model: string; limit_usd: string } };

// Why Iris cannot answer. The band has the command for each of them (`ui/trouble.ts`). A page can show these words after another
// read worked, so no command is in them: it would not have the folder of this engine.
export const SIGN_IN = "This browser is not signed in to Iris.";
export const SIGN_IN_FAILED = "This sign-in address was used, ended or is not valid.";
export const NOT_COPIED = "Iris has not copied the original of this mail yet. Try again after the copy of the mailbox.";
export const SIGN_IN_RETRY = "The engine of Iris could not sign you in. Load this page again to try again.";
export const UNREACHABLE = "Iris did not answer.";

/**
 * The most time for the sign-in and for a read of JSON. The engine reads it from its store, and no model works for it, so
 * mostly it is there in less than a second. After this time the engine does not answer (issue 1272). A write, a question to
 * a model and a download have no limit here: each of them can take longer. Only a write through `quick` has this limit.
 */
export const LIMIT = 20_000;
/** The most time for a change for which the engine asks a mail provider first. The engine waits 30 to 60 seconds for each answer of it. */
export const FAR = 180_000;
/** `work` with this limit. It ends all requests that have the signal. */
async function within<T>(work: (signal: AbortSignal) => Promise<T>, limit = LIMIT): Promise<T> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), limit);
  try {
    return await work(stop.signal);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The JSON of an answer. The first part of an answer can come, and the rest never: the time is over, the connection
 * breaks, or the text ends too early. That is no answer. An error whose text came, but is no JSON, gives null: its status says enough.
 */
const whole = (response: Response): Promise<any> => response.json().catch((e) => (response.ok || !(e instanceof SyntaxError) ? fail(UNREACHABLE) : null));

/** The text that a view shows for an error: "" when App.svelte shows it already as the access state. */
export function own(error: unknown): string {
  // A fault of the page itself, such as an answer with a part missing. Its words are for a programmer.
  if (error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError || error instanceof ReferenceError) return "Iris got an answer that this page cannot read.";
  const text = error instanceof Error ? error.message : String(error);
  return text === access.problem ? "" : text;
}

/** The engine gave no answer, so it can have done what the request asked for. */
export const silence = (error: unknown): boolean => error instanceof Error && error.message === UNREACHABLE;

/**
 * The text that a view shows for a failed write. When the engine gave no answer,
 * the engine can have stored the write, so the text says that Iris does not know (issue 706).
 * `what` completes "Iris does not know if it ...". `otherwise` is for an error with no words.
 */
export function wrote(error: unknown, what: string, otherwise: string): string {
  if (silence(error)) return `Iris does not know if it ${what}. Reload the page to see.`;
  return own(error) || otherwise;
}

/** Set the access state that App.svelte shows above each view, and throw it. */
// `status`: the HTTP status when the engine answered, so that a caller can tell a refusal from no answer.
function fail(problem: string, status?: number): never {
  access.problem = problem;
  throw Object.assign(new Error(problem), { access: true }, status ? { status } : {});
}
/** Why nobody can read anything now, if this error says it: no engine, or no sign-in. Else "". */
export const barred = (error: unknown): string => ((error as { access?: boolean } | null)?.access ? (error as Error).message : "");

// Spec 2 section 8.6 and crates/iris-api/README.md: the API gives a token one
// time for the code of the sign-in address. The token stays in the storage of
// this origin only, not in a cookie, because a cookie goes to each port of a host.
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const KEY = "iris.token";
const CODE = "iris.code";
function session(): Store | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}
let token: string | null = null;
try {
  token = session()?.getItem(KEY) ?? null;
} catch {
  token = null;
}
let ready: Promise<void> = Promise.resolve();

// Keep `fn` from throwing when the browser blocks the storage.
function quiet<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

/**
 * Trade the code in the address (`#code=...`) for the token. Does nothing with no code.
 * The code stays in the storage of this origin until the engine answers, so a
 * reload tries again after an exchange that did not reach the engine.
 */
export function signIn(
  loc: Pick<Location, "hash" | "pathname" | "search"> | undefined = globalThis.location,
  hist: Pick<History, "replaceState"> | undefined = globalThis.history,
  store: Store | undefined = session(),
): Promise<void> {
  const inAddress = loc?.hash.match(/^#code=([^&]+)/)?.[1];
  // Remove the code from the address bar and the history before the exchange.
  if (loc && inAddress) quiet(() => hist?.replaceState(null, "", `${loc.pathname}${loc.search}#/`));
  // A bad escape (for example `%`) gives undefined. This function must not throw: it runs at import.
  const fromAddress = inAddress ? quiet(() => decodeURIComponent(inAddress)) : undefined;
  if (inAddress && !fromAddress) return (ready = new Promise<void>(() => fail(SIGN_IN_FAILED)));
  const code = fromAddress ?? quiet(() => store?.getItem(CODE));
  if (!loc || !code) return Promise.resolve();
  if (fromAddress) quiet(() => store?.setItem(CODE, fromAddress));
  ready = within(async (signal) => {
    // No answer keeps the code for the next try (a reload).
    const response = await fetch("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
      signal,
    }).catch(() => fail(UNREACHABLE));
    // The engine answered: it used the code or refused it. After a server error, keep it for a reload.
    if (response.status >= 500) fail(SIGN_IN_RETRY);
    // An answer that stops before its end keeps the code too: only the next try can say if the engine used it.
    const body = response.ok ? await whole(response) : null;
    quiet(() => store?.removeItem(CODE));
    if (typeof body?.token !== "string") fail(SIGN_IN_FAILED);
    token = body.token;
    access.problem = "";
    // With no storage, the token works until the page closes.
    quiet(() => store?.setItem(KEY, body.token));
  });
  return ready;
}
/**
 * For a sign-in address that the person opens in a tab that shows Iris already:
 * only the hash changes, so sign in, then load the page again with the token.
 * No reload after a failure, so a stopped engine does not make a reload loop.
 */
export async function followSignIn(
  loc: Pick<Location, "hash" | "pathname" | "search"> = globalThis.location,
  hist: Pick<History, "replaceState"> | undefined = globalThis.history,
  store: Store | undefined = session(),
  reload: () => void = () => globalThis.location.reload(),
): Promise<boolean> {
  if (!/^#code=/.test(loc.hash)) return false;
  const done = await signIn(loc, hist, store).then(() => true, () => false);
  if (done) reload();
  return done;
}

// Read the code before the first view reads the hash.
signIn().catch(() => {});

/** The browser limit of all keepalive bodies in flight is 64 KiB: keep a margin for others. */
const KEEPALIVE_MAX = 60 * 1024;
const keepable = (json: string) => new TextEncoder().encode(json).length <= KEEPALIVE_MAX;

// Each request of each view goes through here, so the access state covers every path.
async function call(path: string, accept: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  // A failed sign-in does not stop a token that this page has from an earlier sign-in.
  const signInError = await ready.then(() => null, (e: Error) => e);
  const headers: Record<string, string> = { accept };
  // While the person is active, the day: the engine counts it as a day of use, and a mail view as an open. The engine
  // takes the day in the zone of the owner, because this page does not know that zone before the first status.
  if (active()) headers["x-iris-day"] = localDay();
  const sent = token;
  if (sent) headers.authorization = `Bearer ${sent}`;
  // A file (a Blob of any window) goes as its own bytes (POST /api/attachments).
  const file = typeof (body as Blob | undefined)?.arrayBuffer === "function" ? (body as Blob) : undefined;
  const json = body === undefined || file ? undefined : JSON.stringify(body);
  const init: RequestInit =
    file
      ? { method: "POST", headers: { ...headers, "content-type": "application/octet-stream" }, body: file }
      : json === undefined
        ? { headers, signal }
        : // keepalive: a POST that starts as the page closes still reaches the engine.
          // A browser refuses a keepalive body over 64 KiB, so a larger body (a long mail) goes without it.
          { method: "POST", signal, keepalive: keepable(json), headers: { ...headers, "content-type": "application/json" }, body: json };
  const response = await fetch(`/api/${path}`, init).catch(() => fail(UNREACHABLE));
  if (response.status === 401) {
    // The engine does not know the token (for example after a restart of iris serve).
    // A sign-in during the request gave a new token: keep that one.
    if (sent === token) {
      token = null;
      quiet(() => session()?.removeItem(KEY));
    }
    if (token) return call(path, accept, body, signal);
    fail(signInError?.message ?? SIGN_IN, 401);
  }
  access.problem = "";
  return response;
}

/** Get one JSON resource from the local API. Throws an Error with the API's error text. */
export async function get<T>(path: string): Promise<T> {
  if (path === "status") return (await statusRead())[0] as T;
  return getJson<T>(path);
}

async function getJson<T>(path: string): Promise<T> {
  const [response, body] = await within(async (signal) => {
    const response = await call(path, "application/json", undefined, signal);
    return [response, await whole(response)];
  });
  // The status goes with the error, so that a caller can tell a 404 from other failures.
  if (!response.ok) throw Object.assign(new Error(body?.error ?? `The engine answered ${response.status}.`), { status: response.status });
  return body as T;
}

// The order of the status answers. Each request that answers with the status (a read, or a change
// such as a removal or a try now) takes a number at its start. An answer is the newest only if no
// answer of a request that started after it came first: requests in flight can answer out of order.
let statusStarted = 0;
let statusTaken = 0;

/** Take `s`, the answer of request `n`, if it is the newest. Gives true if it is. */
function takeStatus(n: number, s: Status): boolean {
  if (n <= statusTaken) return false;
  statusTaken = n;
  // Spec 1 section 4.7: the provider refused the sign-in of these accounts, so their sync stopped.
  const accounts = s.accounts ?? [];
  access.locked = accounts.filter((a) => a.state === "needs_sign_in").map(({ address, provider }) => ({ address, provider }));
  access.none = accounts.length === 0;
  access.accounts = accountNames(accounts);
  access.zone = s.time_zone ?? null;
  access.looks = s.mode === "observe";
  folder(s.data ?? "");
  return true;
}

/** The answer of `POST /api/zone`: the time zone fields of the status. */
type Zone = Pick<Status, "time_zone" | "time_zone_set">;

/**
 * Set the time zone of the owner (issue 891): an IANA name, or null for the zone of the machine that
 * runs Iris. The answer is the newest status of the zone: it takes a status number when it arrives,
 * so a status read that started before it cannot put the old zone back in `access.zone`.
 */
export async function postZone(zone: string | null): Promise<Zone> {
  const z = await post<Zone>("zone", { zone });
  statusTaken = ++statusStarted;
  access.zone = z.time_zone ?? null;
  return z;
}

async function statusRead(): Promise<[Status, boolean]> {
  const n = ++statusStarted;
  const s = await getJson<Status>("status");
  return [s, takeStatus(n, s)];
}

/** Read the status. Gives null if a newer status answered first: a view keeps the newer one. */
export async function readStatus(): Promise<Status | null> {
  const [s, newest] = await statusRead();
  return newest ? s : null;
}

/**
 * Send a change whose answer is the status (POST). Gives the status, or null if a newer status
 * answered first. A read that started during the change can show the state from before its commit,
 * so after a change, a view reads the status again.
 */
export async function postStatus(path: string, body: unknown): Promise<Status | null> {
  const n = ++statusStarted;
  const s = await post<Status>(path, body);
  return takeStatus(n, s) ? s : null;
}

/** Put one file into the attachment folder of the engine. The entry of a draft adds the name and the type. */
export async function upload(file: File): Promise<Attachment> {
  const v = await post<{ sha256: string; size: number }>("attachments", file);
  return { name: file.name, type: file.type.split(";")[0].trim() || "application/octet-stream", size: v.size, sha256: v.sha256 };
}

/** Send a policy change (POST with a JSON body). Throws an Error with the API's error text. */
export async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await call(path, "application/json", body);
  const answer = await response.json().catch(() => null);
  // The body goes with the error too: a 409 of a start names the open job.
  if (!response.ok) throw Object.assign(new Error(answer?.error ?? `The engine answered ${response.status}.`), { status: response.status, body: answer });
  return answer as T;
}

/**
 * A change with a time limit: that of a read, for a change that the engine only writes to its store. After the limit, or with
 * a cut answer, it throws UNREACHABLE (`silence`): the engine can have the change.
 */
export async function quick<T>(path: string, body: unknown, limit = LIMIT): Promise<T> {
  const [response, answer] = await within(async (signal) => {
    const response = await call(path, "application/json", body, signal);
    return [response, await whole(response)];
  }, limit);
  if (!response.ok) throw Object.assign(new Error(answer?.error ?? `The engine answered ${response.status}.`), { status: response.status, body: answer });
  return answer as T;
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * GET /api/messages/{id}/files: the files of a mail (card R6-42). The bytes of one file are at
 * `messages/{id}/files/{index}?version={version}`: fetch them with the token, as `download` does.
 */
export type MailFiles = {
  /** The content that the list comes from. The download needs it, and answers 409 after a change. */
  version: string;
  /** `name` is safe to show and to save. `type` is only what the mail says. `size` is in bytes. */
  files: { index: number; name: string; type: string; size: number }[];
  /** True when a limit stopped the list: the mail can have more files. */
  cut: boolean;
  /** Why Iris does not give the files (hostile mail, or a link check that waits), or null. */
  blocked: string | null;
};

/** Download the original (RFC 5322) of a message. A link cannot send the token, so fetch it and save the blob. */
export async function download(id: string, keep: (blob: Blob, name: string) => void = save): Promise<void> {
  const response = await call(`messages/${encodeURIComponent(id)}/raw`, "message/rfc822");
  // The page hides the download of a removed mail, so a 404 here is a mail that the first copy has not fetched.
  if (response.status === 404) throw new Error(NOT_COPIED);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? `The engine answered ${response.status}.`);
  }
  keep(await response.blob(), `${id}.eml`);
}

/** Download one file of a mail. `version` is that of the list which has it. An error has the status of the engine. */
export async function downloadFile(id: string, version: string, file: { index: number; name: string }): Promise<void> {
  const response = await call(`messages/${encodeURIComponent(id)}/files/${file.index}?version=${encodeURIComponent(version)}`, "application/octet-stream");
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(body?.error ?? `The engine answered ${response.status}.`), { status: response.status });
  }
  save(await response.blob(), file.name);
}

/**
 * The brief, with all of Signals. The API gives at most 200 items of a section and sorts
 * signals by expiry, so a live login code can be after the cut. Signals are few: load the
 * rest of the pages. Other sections show 7 lines and link their full list.
 */
export async function loadBrief(): Promise<Brief> {
  const brief = await get<Brief>("brief");
  if (brief.signals.items.length >= brief.signals.count) return brief;
  let items: Item[] = [];
  let next: string | null = null;
  const mailed = { ...brief.signals.mailed };
  do {
    const page: Page = await get<Page>(`brief/signals?limit=200${next ? `&after=${encodeURIComponent(next)}` : ""}`);
    items = addPage(items, page.items);
    Object.assign(mailed, page.mailed);
    next = page.next;
  } while (next);
  // A signal that came in between the calls makes the pages longer than the first count.
  return { ...brief, signals: { ...brief.signals, count: Math.max(brief.signals.count, items.length), items, mailed } };
}

/**
 * Your answer to a sender: `accept`, `decline` (the screen says "Ignore") or `reopen` (undo) at
 * the stranger gate, or `trust` for a sender that only its look-alike domain makes hostile.
 */
/** The hostile marks that the person can release: the checks of Iris. `spam`, `phishing` and a hostile sender stay. */
export const RELEASABLE = ["dmarc", "spoof", "link"];

/** Release a mail from quarantine, or end the release (`unrelease`). The answer is the mail. */
export function releaseMessage(id: string, verb: "release" | "unrelease"): Promise<Message> {
  return post<Message>(`messages/${encodeURIComponent(id)}/${verb}`, {});
}

/** `was`: the answer that the person saw. The engine refuses this one when the sender has another answer since then, for example from another window. `decision`: the number of the answer that the person takes back, so that Undo never takes back the same answer of another window. */
export function answerSender(id: string, answer: "accept" | "decline" | "reopen" | "trust", was?: "waiting" | "accepted" | "declined" | "trusted", decision?: number | null): Promise<GateAnswer> {
  const saw = [was && `was=${was}`, decision && `decision=${decision}`].filter(Boolean).join("&");
  return post<GateAnswer>(`senders/${encodeURIComponent(id)}/${answer}${saw && `?${saw}`}`, {});
}
