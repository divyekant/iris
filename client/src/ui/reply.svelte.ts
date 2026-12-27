// A mail of the person, which is a reply to one conversation or a new mail: its words, its people and its files, and the way of
// the mail after Send (docs/specs/2026-11-17-write.md, section 6). A page takes it with `replyTo` or `mailOf` and
// gives `reply.words` to its answers. `Leaves.svelte` shows the mail while it can still be stopped.
//
// The words stay in sessionStorage until the engine takes the mail, at the same place and in the same
// form as the old look. One key belongs to one mail: a press after a lost answer sends the same key,
// so the engine makes the mail only once.
import { untrack } from "svelte";
import { iris } from "../access.svelte.ts";
import { get, own, post, quick, shutBy, silence, UNREACHABLE, upload, writePlace, type Attachment, type DraftContent, type Known, type Outbox, type ReplyStart, type Status, type ThreadDraft, type WriteState } from "../api";
import { chips, named, unique } from "../chips";
import { FLAGS } from "../review";
import { newDays } from "./days";
import { dock } from "./dock.svelte.ts";
import { noSend } from "./leaving.svelte";
import { leftOf, type Mailed } from "./sending.svelte.ts";
import { again, live, Live } from "./load.svelte";
import { change } from "./motion";
import { nav, open, swap } from "./nav.svelte.ts";
import { tell } from "./notice.svelte.ts";
import type { Words } from "./parts/types";

export type Field = "to" | "cc" | "bcc";
export const FIELDS = ["to", "cc", "bcc"] as const;
/** What a mail needs before it can leave. */
type Need = Field | "from" | "subject" | "body";

/** What the reply was before the person changed it: the mail that it answers, and who gets it. The old look does not keep who. */
type From = { parent: string; to?: string[]; cc?: string[] };
/** The words of Iris, and the words of the person that they took the place of. */
type Wrote = { text: string; was: string };
/** A press on Send with no answer yet: the engine can have this mail, with this key. */
type Tried = { parent: string; sig: string; key: string; flags: string[] };
type Form = {
  account: string; to: string[]; cc: string[]; bcc?: string[]; files?: Attachment[]; subject: string; body: string;
  key: string; sig: string; flags: string[]; toText?: string; ccText?: string; bccText?: string;
  /** The draft that Send changes, or whose place the new one takes. `version`: the one that the person saw. Without it, the engine refuses the first try, and `send` compares the words. */
  draft?: { draft: string; account: string; version?: string } | null;
  /** What the person told Iris to say, in the old look. */
  intent?: string;
  // The old look does not know the next ones. `part`: this mail can have had more people and files.
  from?: From; wrote?: Wrote; tried?: Tried; part?: boolean; fresh?: string[]; alike?: Record<string, string>; names?: Record<string, string>; base?: string; note?: string;
  /** A new mail with the words of the draft that the person opened: Send does not change that draft. */
  free?: boolean;
};
/** The mail that the engine took. The old look writes it with no `form` and no `thread`. */
export type Taken = { write: string; to: string[]; subject: string; body: string; thread?: string; form?: Form };

type Failed = { status?: number; body?: { flags?: string[]; new_recipients?: string[]; alike?: { address: string; like: string }[]; stale?: boolean } };

const ADDRESS = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;
/** The largest file that the engine takes. */
const MOST = 4 * 1024 * 1024;
export const valid = (address: string): boolean => ADDRESS.test(address);
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function read<T>(place: string): T | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(place) ?? "null");
    return value && Array.isArray(value.to) ? value : undefined;
  } catch {
    return undefined; // The browser blocks the storage, or the text is not ours.
  }
}
function keep(place: string, value?: Form | Taken): void {
  try {
    if (value) sessionStorage.setItem(place, JSON.stringify(value));
    else sessionStorage.removeItem(place);
  } catch {
    // With no storage, the reply lives in this window (`replies`).
  }
}

/** The mail that a form answers. The old look has it only in the signature of the form (`#changed`). */
function parentOf(sig: string): string {
  try {
    const [to] = JSON.parse(sig);
    // A new mail has the ID of its account here.
    return Array.isArray(to) ? String(to[1]) : "";
  } catch {
    return "";
  }
}

/** The mail of the draft `id` that the engine took, and that did not leave yet as far as this window knows. */
export const takenOf = (id: string): Taken | undefined => read<Taken>(`${writePlace(id)}.taken`);

/** This window has words of the person for the draft `id`. `thread`: the conversation of a reply, which only the signature of the form has. */
export function keptOf(id: string): { thread: string } | undefined {
  const form = read<Form>(writePlace(id));
  try {
    const [of] = form ? JSON.parse(form.sig) : [];
    return form && { thread: Array.isArray(of) ? String(of[0]) : "" };
  } catch {
    return form && { thread: "" };
  }
}

/** The place of the words. A reply has the place of the old look. A reminder is another mail to the same conversation. */
const placeOf = (thread: string, remind: boolean) => writePlace(remind ? `${thread}.remind` : thread || "new");

/** A stopped mail, or a draft that the person opens, in the form of this page. */
const formOf = (d: DraftContent): Form => ({
  account: d.account, to: d.to, cc: d.cc, bcc: d.bcc, files: d.attachments, subject: d.subject, body: d.body, key: "", sig: "", flags: [],
  // The draft that a press changes or deletes.
  draft: d.change || shutBy(d)?.idle ? { draft: d.draft, account: d.account, version: d.version } : null,
});

/** The accounts that Iris has. The engine still names an account while it deletes its mail, but nothing leaves from it any more. */
const having = (status?: Status) => (status?.accounts ?? []).filter((a) => a.state !== "removing");

/** An answer that has no `part` says nothing about the write. It counts as no answer. */
function sure<T>(answer: T, part: keyof T): T {
  if (answer?.[part] === undefined) throw new Error(UNREACHABLE);
  return answer;
}
export class Reply implements Mailed {
  /** The mail that this reply answers, from the engine. */
  start = $state.raw<ReplyStart>();
  people = $state<Record<Field, { list: string[]; text: string }>>({ to: { list: [], text: "" }, cc: { list: [], text: "" }, bcc: { list: [], text: "" } });
  files = $state.raw<Attachment[]>([]);
  /** The count of files on their way to the engine. */
  adding = $state(0);
  /** The lines for people are open. */
  wide = $state(false);
  /** The line that stops Send: it is empty, or an address is not complete. */
  miss = $state<Need | "">("");
  /** A new mail has its own subject. A reply has the subject of its conversation. */
  subject = $state("");
  /** Iris writes the words now. */
  drafting = $state(false);
  /** The mail that the engine took. It stays after it left, so that the page can say so. */
  out = $state.raw<Taken & { live: Live<WriteState> }>();
  /** The draft that has the words now, when the engine made another one than the draft that the person opened. */
  moved = $state("");
  /** The mail did not leave, and its draft could not change when the person opened it: the page shows the end, and no field. */
  over = $state(false);
  /** Why no press can change the draft of this form now (`shutBy`). The words stay, and there is no Send. */
  #shut = $state.raw<ReturnType<typeof shutBy>>();
  /** This form has nothing to do with the draft that the person opened: a new mail of its words, or a mail after it. */
  #free = $state(false);
  /** The engine began to send it: nobody can stop it any more. */
  gone = $state(false);
  stopping = $state(false);
  /** The engine moves the draft to the trash of the mailbox now. */
  deleting = $state(false);
  /** Why the last stop failed. */
  stuck = $state("");
  /** The count of the pages that show it, and the ms between two reads of the way of the mail. */
  users = 0;
  every = 2000;
  at = $state.raw<{ start?: Live<ReplyStart>; outbox: Live<Outbox>; status: Live<Status> }>();

  #account = $state("");
  #body = $state("");
  #wrote = $state.raw<Wrote>();
  #flags = $state.raw<string[]>([]);
  /** The addresses that the person never wrote to: the engine said it. It is a fact about an address, so it stays when the mail changes. */
  #fresh = $state.raw<string[]>([]);
  /** The address that a recipient can stand for by mistake, as the engine says it. */
  #alike = $state.raw<Record<string, string>>({});
  /** The names of the people that the person chose from the list, by address. */
  #names = $state.raw<Record<string, string>>({});
  /** Why the last step failed, and what happened to the words. */
  #wrong = $state("");
  #note = $state("");
  #busy = $state(false);
  #from = $state.raw<From>();
  #key = $state("");
  #sig = "";
  #draft = $state.raw<Form["draft"]>(null);
  /** What the draft of this form said when the form last had its words (a form of the old look does not know it), and what it says now, when the person has other words here. */
  #base = $state.raw<string>();
  #theirs = $state("");
  #intent = "";
  #tried = $state.raw<Tried>();
  #part = $state(false);
  #timer?: ReturnType<typeof setTimeout>;
  readonly #place: string;
  /** What this mail is, in "Your reply to Dana". */
  readonly kind: "mail" | "reply" | "reminder";

  /** `remind`: this is a reminder to a person who is late. */
  /** `thread`: "" for a new mail. `opened`: the draft that the person opens. It has a place of its own, so it never replaces other words. */
  constructor(readonly thread: string, readonly remind = false, readonly opened?: DraftContent) {
    this.kind = remind ? "reminder" : thread ? "reply" : "mail";
    this.#place = opened ? writePlace(opened.draft) : placeOf(thread, remind);
    const taken = read<Taken>(`${this.#place}.taken`);
    const form = taken ? taken.form : (read<Form>(this.#place) ?? (opened && formOf(opened)));
    const fresh = form && opened && !taken && !read(this.#place);
    // What the next press can do with the draft, the engine says each time. Words that this window kept are from an older version.
    if (form) this.#apply(opened && !taken && !form.free ? { ...form, draft: formOf(fresh ? opened : { ...opened, version: undefined }).draft } : form);
    if (fresh) this.#base = this.#says(form);
    if (opened && !taken && !this.#free) this.#shut = shutBy(opened);
    if (taken) this.out = { ...taken, live: this.#way(taken.write) };
  }

  // ---- What the page shows ----

  /** The accounts, and the one that sends this mail. A reply leaves from the account of its conversation. */
  readonly accounts = $derived(having(this.at?.status.data));
  readonly from = $derived.by(() => (!this.thread && this.#account ? this.#account : (this.start?.account ?? "")));
  /** The account of this new mail is not in Iris any more. The person chooses another one: Iris never changes the sender of a mail. */
  readonly orphan = $derived.by(() => !this.thread && !!this.accounts.length && !!this.from && !this.accounts.some((a) => `a-${a.id}` === this.from));
  /** Why Iris cannot send from this account, and where to change it. */
  readonly #blocked = $derived.by(() => {
    const account = this.accounts.find((a) => `a-${a.id}` === this.from);
    if (this.thread && this.from && this.at?.status.data && !account) return "The account of this conversation is not in Iris any more, so Iris cannot send a reply.";
    return noSend(account ?? {});
  });
  /** What the person must know before the first word. `tell` of the answers. */
  readonly tell = $derived.by(() => {
    if (!this.start) return this.at?.start?.error || this.at?.status.error || "";
    // The draft can be in the trash after a delete whose answer is lost. Else, the answer of a delete stands here, because the form is away.
    const erased = this.#unsure && this.shut?.trashed ? ` Iris does not know if this page did it.${this.#blocked ? "" : " To get an Undo, press “Delete draft” again."}` : this.shut?.idle && this.#wrong ? ` ${this.#wrong}` : "";
    if (this.shut) return `${this.shut.why}${erased}${this.#body.trim() ? " Your words here did not leave." : ""}`;
    if (this.#blocked) return `${this.#blocked}${this.#body.trim() ? " Your words stay." : ""}`;
    if (this.going) return "";
    return this.at?.outbox.data?.sending.on === false ? `Sending is off, so your mail waits in the Outbox. To turn it on, run ${iris("sending on")}.` : "";
  });
  readonly live = $derived(this.out?.live);
  readonly state = $derived<WriteState>(this.live?.data ?? { state: "saving" });
  /** The mail left, or nobody knows: the person sent the draft from Gmail, or a send has no answer. It never comes back as words to send. */
  readonly left = $derived(leftOf(this.state));
  /** The mail is on its way, and the field for words is not there. */
  readonly going = $derived(!!this.out && !this.left && !this.over);
  readonly canStop = $derived(this.going && !this.gone);
  /** The draft of this form cannot change now: `why`, and the step that goes on. */
  readonly shut = $derived.by(() => {
    const [shut, id] = [this.#shut, this.opened?.draft ?? this.#draft?.draft];
    if (!shut || !id || this.out) return undefined;
    // The page of the mail in the Outbox says where it is, also while Iris saves it.
    const { next, idle, trashed } = shut;
    if (next) return { why: shut.why, step: { label: "Open the newer mail", tone: "go" as const, act: () => open(next) } };
    return { why: shut.why, idle, trashed, step: shut.see ? { label: "See the mail", tone: "go" as const, act: () => open(id) } : { label: `Make a new ${this.thread ? "reply" : "mail"}`, tone: "go" as const, act: this.#anew } };
  });
  /** The field for the words, for `words` of the answers of a page. Nothing while the mail is on its way, or when Iris cannot send. */
  readonly words = $derived(this.start && !this.going && !this.over && !this.shut && !this.#blocked ? this.#words() : undefined);
  /** The way out when Iris cannot read what the form needs. `tell` says why. */
  readonly retry = $derived(!this.start && this.tell ? { label: "Try again", tone: "go" as const, act: () => void (this.at?.start ?? this.at?.status)?.again() } : undefined);
  /** The words, also when the person cannot change them now. */
  readonly body = $derived.by(() => this.#body);
  /** The names of the people that get it: "Dana Whitfield and 2 others". */
  readonly who = $derived(this.names(this.people.to.list));
  /** The other people of the mail that this one leaves out. */
  readonly others = $derived.by(() => {
    const have = new Set(FIELDS.flatMap((f) => this.people[f].list).map((a) => a.toLowerCase()));
    return (this.start?.all ?? []).filter((a) => !have.has(a.toLowerCase()));
  });
  /** The person wrote to an older mail than the newest one. */
  readonly #newer = $derived(this.touched && !!this.start && !!this.#from?.parent && this.#from.parent !== this.start.parent.id);
  /** What to check before Send: a warning of the engine, a newer mail, or a day that Iris chose. */
  readonly #check = $derived.by(() => {
    if (this.orphan) return "";
    if (this.#flags.length) return this.#warning();
    if (this.#tried && !this.#busy && this.#tried.key !== this.#key) return "The mail before this change can be on its way. Look in the Outbox before you send a second one.";
    if (this.#theirs) return "This draft has other words in another place. If you press Send, your words here take their place.";
    if (this.#newer) return `A new mail came into this conversation. Read it${same(this.people.to.list, this.start?.to ?? []) ? "" : ", and look who gets yours,"} before you send.`;
    if (this.#part) return "Iris has only To and the words of this mail. If it had Cc, Bcc or files, add them again.";
    const { text, was } = this.#wrote ?? { text: "", was: "" };
    if (!text) return "";
    const mails = (this.start?.conversation ?? []).map((m) => m.text ?? "");
    // The person can write such a day in another way. It is still a day of Iris.
    const days = newDays(this.#body, [...mails, was]).filter((day) => !newDays(day, [text]).length);
    if (!days.length) return "";
    return `${days.map((d) => `“${d}”`).join(" and ")} ${days.length === 1 ? "comes" : "come"} from Iris, not from the mail. Check it before you send.`;
  });

  name(address: string): string {
    // The name that the person chose in the list comes first. A mail can give each address another name.
    const same = (other?: string | null) => other?.toLowerCase() === address.toLowerCase();
    return this.#names[address.toLowerCase()] || this.start?.conversation.find((m) => !m.you && !m.hostile && same(m.from.address))?.from.name || address;
  }
  names(list: string[]): string {
    const [first, ...rest] = list.map((a) => this.name(a));
    return !rest.length ? (first ?? "") : rest.length === 1 ? `${first} and ${rest[0]}` : `${first} and ${rest.length} others`;
  }
  /** The engine warns about this address. */
  strange = (address: string): boolean => this.#new(address) || this.#other(address);
  #new = (address: string): boolean => this.#flags.includes("new_recipient") && this.#fresh.some((a) => a.toLowerCase() === address.toLowerCase());
  /** You know this address, but another one is in the conversation. */
  #other = (address: string): boolean => this.#flags.includes("outside_thread") && !!this.#alike[address.toLowerCase()] && !this.#new(address);
  /** The first address of a line that is not complete. */
  bad = (field: Field): string | undefined => this.people[field].list.find((a) => !valid(a));

  /** The field for the words. A page gives it to its answers, and each value is of now. */
  #words(): Words {
    const reply = this;
    return {
      reply,
      get hint() { return !reply.thread ? "Write your mail" : reply.who ? `${reply.remind ? "Remind" : "Reply to"} ${reply.who}` : "Write your reply"; },
      get title() { return `Your ${reply.kind}${reply.who ? ` to ${reply.who}` : ""}`; },
      empty: `Write your ${reply.thread ? "reply" : "mail"} first.`,
      get text() { return reply.#body; },
      set text(value) { reply.#write(value); },
      get open() { return { label: reply.remind ? "Remind" : "Reply", icon: "reply" as const }; },
      get send() { return { label: "Send", act: reply.send, off: !!reply.#blocks(), busy: reply.#busy ? "Sending" : undefined }; },
      get by() { return reply.#note || (reply.byIris ? "Iris wrote this for you" : ""); },
      get undo() { return reply.byIris && !reply.#note ? { label: "Undo", act: reply.#undo } : undefined; },
      get check() { return reply.#check; },
      get wrong() { return reply.#wrong; },
    };
  }
  /** The words are still the words of Iris. */
  readonly byIris = $derived(!!this.#wrote?.text && this.#body === this.#wrote.text);

  #warning(): string {
    const list = unique(FIELDS.flatMap((f) => this.people[f].list));
    // Each address that can stand for another one is here with that one. The person sees all of them before the next press.
    const like = (a: string) => this.#alike[a.toLowerCase()];
    const fresh = list.filter(this.#new).sort((a, b) => Number(!!like(b)) - Number(!!like(a)));
    const [first, ...rest] = fresh;
    const others = list.filter(this.#other).map((a) => `${a} is not in this conversation, but ${like(a)} is.`);
    const say: Record<string, string> = {
      new_recipient: `You never wrote to ${first ?? "one of these addresses"}${rest.length ? ` and ${rest.length === 1 ? rest[0] : `${rest.length} others`}` : ""}.${fresh.filter(like).map((a) => ` ${rest.length ? a : "It"} looks like ${like(a)}.`).join("")}`,
      outside_thread: others.join(" ") || "This mail goes to an address that is not in this conversation.",
      money: "Your mail names an amount of money.",
      date: "Your mail names a date.",
      attachment: "Your mail speaks of a file, but it has none.",
      untrusted_content: "Your mail holds text of another mail.",
    };
    return `${this.#flags.map((f) => say[f] ?? `${FLAGS[f] ?? f}.`).join(" ")} If this is right, press Send again.`;
  }

  // ---- The changes of the person ----

  /** A new mail leaves from this account. */
  leave(account: string): void {
    this.#account = account;
    if (this.miss === "from") this.miss = "";
    this.#changed();
  }
  /** The subject of a new mail. */
  entitle(subject: string): void {
    this.subject = subject;
    if (subject.trim() && this.miss === "subject") this.miss = "";
    this.#changed();
  }

  /** The mail changed. A new mail gets a new key, and the warnings of the old one are over. */
  #changed(): void {
    // From the first word on, the account of a new mail is a choice of the person, also when that account cannot send later.
    if (!this.thread && !this.#account && this.touched) this.#account = this.from;
    const { to, cc, bcc } = this.people;
    // The same text as the old look makes, so that a mail that it kept has its key here too.
    const sig = (parent = "") => JSON.stringify([this.thread ? [this.thread, parent] : this.from, to.list, cc.list, bcc.list, this.files.map((f) => [f.sha256, f.name, f.type]), this.subject, this.#body, this.#target()]);
    const [tried, now] = [this.#tried, sig(this.start?.parent.id)];
    // The mail that the engine can have keeps its key and its parent, also when a newer mail comes: a second key could make a second mail.
    if (tried && sig(tried.parent) === tried.sig) [this.#sig, this.#key, this.#flags] = [tried.sig, tried.key, tried.flags];
    else if (now !== this.#sig) {
      this.#sig = now;
      this.#key = crypto.randomUUID();
      this.#flags = [];
      this.#wrong = "";
    }
    if (!this.going) keep(this.#place, this.touched || this.#wrote || this.#chose ? this.#form() : undefined);
  }
  /** The person chose another account for a new mail than the one that Iris gives it. */
  get #chose(): boolean {
    return !this.thread && !!this.#account && this.#account !== this.start?.account;
  }
  /** The draft that the next press changes, or whose place its new draft takes. It belongs to one account, and another account makes a new draft. */
  #target = (): string | null => (this.#draft?.account === this.from ? this.#draft.draft : null);
  #form(): Form {
    const { to, cc, bcc } = this.people;
    return {
      account: this.from, to: [...to.list], cc: [...cc.list], bcc: [...bcc.list], files: this.files, subject: this.subject, body: this.#body,
      key: this.#key, sig: this.#sig, flags: this.#flags, toText: to.text, ccText: cc.text, bccText: bcc.text, draft: this.#draft, intent: this.#intent, from: this.#from, wrote: this.#wrote, tried: this.#tried, part: this.#part, fresh: this.#fresh, alike: this.#alike, names: this.#names, base: this.#base, free: this.#free || undefined,
    };
  }
  #apply(form: Form): void {
    this.people = { to: { list: unique(form.to), text: form.toText ?? "" }, cc: { list: unique(form.cc ?? []), text: form.ccText ?? "" }, bcc: { list: unique(form.bcc ?? []), text: form.bccText ?? "" } };
    [this.files, this.#body, this.#key, this.#sig, this.#flags] = [form.files ?? [], form.body ?? "", form.key ?? "", form.sig ?? "", form.flags ?? []];
    [this.#draft, this.#from, this.#wrote, this.#intent] = [form.draft ?? null, form.from ?? { parent: parentOf(this.#sig) }, form.wrote, form.intent ?? ""];
    [this.#names, this.#tried, this.#part, this.#fresh, this.#alike, this.#account, this.subject] = [form.names ?? {}, form.tried, !!form.part, form.fresh ?? [], form.alike ?? {}, form.account, this.thread ? "" : (form.subject ?? "")];
    [this.#note, this.#base, this.#theirs, this.#free] = [form.note ?? "", form.base, "", !!form.free];
    // The old look has a field for what Iris must say. Here, Iris writes from the words of the person.
    if (!this.#body.trim()) [this.#body, this.#intent] = [this.#intent, ""];
  }
  #write(value: string): void {
    this.#body = value;
    this.#note = "";
    if (this.miss === "body" && value.trim()) this.miss = "";
    this.#changed();
  }
  /** The words go into a new mail. The draft stays as it is. A new reply answers the newest mail, so the page shows that one first. */
  #anew = async (): Promise<void> => {
    const [{ start: now } = {}, turn, was] = [this.at, this.#turn, this.start];
    await now?.again();
    if (now?.error) return void tell({ text: now.error });
    if (turn !== this.#turn || !this.#shut) return;
    const next = (this.start = now?.data ?? this.start);
    // The people of the mail before get this one only if the person chose them.
    if (this.thread && was && next && same(this.people.to.list, was.to) && same(this.people.cc.list, was.cc)) [this.people.to.list, this.people.cc.list] = [unique(next.to), unique(next.cc)];
    change(() => {
      [this.#draft, this.#shut, this.#free, this.#base, this.#theirs] = [null, undefined, true, undefined, ""];
      this.#changed();
      if (this.start) this.begin(this.start);
    });
  };
  #undo = (): void => {
    const was = this.#wrote?.was ?? "";
    // An empty note stays: Iris does not write the same words again by itself.
    this.#wrote = { text: "", was: "" };
    this.#write(was);
  };

  /** The person typed in a line for people. `end`: the text is a whole address now. */
  typed(field: Field, text: string, end = false): void {
    const line = this.people[field];
    const [list, rest] = named(line.list, text, end);
    this.miss = "";
    if (list.length === line.list.length) line.text = rest;
    else change(() => (this.people[field] = { list, text: rest }));
    this.#changed();
  }
  /** The person chose a known person from the list. It takes the place of what is in the field. */
  add(field: Field, { address, name }: Known): void {
    // Without a name, the address is what the person chose. A name that a mail gives never takes its place.
    this.#names = { ...this.#names, [address.toLowerCase()]: name || address };
    this.typed(field, `${address} `);
  }
  /** Take an address out of its line. `fix`: it goes back into the field, so that the person can correct it. */
  take(field: Field, address: string, fix = false): void {
    this.people[field] = { list: this.people[field].list.filter((a) => a !== address), text: fix ? address : this.people[field].text };
    this.miss = "";
    this.#changed();
  }
  toAll = (): void => {
    this.people.cc.list = unique([...this.people.cc.list, ...this.others]);
    this.wide = true;
    this.#changed();
  };

  /** The count of the mails that this place had. An answer for the mail before is not for this one. */
  #turn = 0;
  async attach(files: File[]): Promise<void> {
    this.#wrong = "";
    const turn = this.#turn;
    for (const file of files) {
      if (turn !== this.#turn) break;
      if (file.size > MOST) {
        this.#wrong = `${file.name} is larger than 4 MB. Iris cannot send it.`;
        continue;
      }
      this.adding++;
      try {
        const next = await upload(file);
        if (turn !== this.#turn) continue;
        // The mail left while the file came: it is not a part of the next one.
        if (!this.going && !this.files.some((f) => f.sha256 === next.sha256 && f.name === next.name)) change(() => (this.files = [...this.files, next]));
        this.#changed();
      } catch (e) {
        if (turn === this.#turn) this.#wrong = `${file.name}: ${own(e)}`;
      } finally {
        if (turn === this.#turn) this.adding--;
      }
    }
    this.#rest();
  }
  detach(file: Attachment): void {
    this.files = this.files.filter((f) => f !== file);
    this.#changed();
  }

  /** Iris writes the reply from the words of the person, in their voice. */
  write = async (): Promise<void> => {
    if (this.drafting || !this.start) return;
    const [body, parent, to] = [this.#body, this.start.parent.id, [...this.people.to.list]];
    const was = this.byIris ? (this.#wrote?.was ?? "") : body;
    const turn = this.#turn;
    this.drafting = true;
    this.#wrong = this.#note = "";
    let next: { body: string; based_on: string } | undefined;
    let wrong = "";
    try {
      next = await post(`threads/${this.thread}/draft`, { intent: was.trim() || (this.remind ? "A short, friendly reminder of what they said they would do." : ""), parent, to });
    } catch (e) {
      wrong = own(e);
    }
    change(() => {
      this.drafting = false;
      if (this.#busy || this.going || turn !== this.#turn) return;
      if (!next) this.#wrong = wrong;
      else if (next.based_on !== this.start?.parent.id) this.#wrong = "A new mail came into this conversation. Read it, then ask again.";
      else if (this.#body !== body || !same(to, this.people.to.list)) this.#note = "You changed the mail while Iris wrote, so Iris kept your words.";
      else {
        this.#wrote = { text: next.body, was };
        this.#write(next.body);
      }
    });
    this.#rest();
  };

  // ---- The engine ----

  /** The start values of now. A newer mail does not change the words of the person, and the page says that it came. */
  begin(start: ReplyStart): void {
    // A new parent makes a new key, and the mail of now can still be on its way with the old one.
    if (this.#busy) return;
    this.start = start;
    if (this.going) return;
    const { id } = start.parent;
    // What the person did stays, and `#from` still names the mail that it answers: `#newer` compares the two.
    if (this.touched && this.#from && !this.#from.parent) this.#from = { ...this.#from, parent: id };
    if (!this.touched && this.#from?.parent !== id) {
      [this.#wrote, this.#body] = [undefined, ""];
      [this.people.to.list, this.people.cc.list] = [unique(start.to), unique(start.cc)];
      this.#from = { parent: id, to: unique(start.to), cc: unique(start.cc) };
    }
    this.#changed();
    if (this.thread && !this.opened && !this.touched && !this.#wrote && !this.out) void this.#prepared(id);
  }
  /** There is something to lose: words, also words of Iris, or a change of the people or the files. */
  get touched(): boolean {
    const { to, cc, bcc } = this.people;
    if (this.#body.trim() || this.subject.trim() || this.files.length || bcc.list.length || to.text || cc.text || bcc.text) return true;
    const [from, start] = [this.#from, this.start];
    return !!from && !(same(to.list, from.to ?? unique(start?.to ?? [])) && same(cc.list, from.cc ?? unique(start?.cc ?? [])));
  }
  /** The words that Iris wrote before for this mail, if the person did not begin. */
  async #prepared(parent: string): Promise<void> {
    // The old look sent a mail of this place, and it can still leave: these words can be its words.
    if (read(`${this.#place}.taken`)) return;
    const draft = await get<ThreadDraft>(`threads/${this.thread}/draft`).catch(() => undefined);
    if (!draft || draft.nudge !== this.remind || draft.based_on !== parent || parent !== this.start?.parent.id || this.touched || this.#wrote || this.drafting || this.#busy || this.going) return;
    change(() => {
      if (draft.nudge && draft.to) {
        this.people.to.list = [draft.to];
        this.people.cc.list = [];
        this.#from = { parent, to: [draft.to], cc: [] };
      }
      this.#wrote = { text: draft.body, was: "" };
      this.#write(draft.body);
    });
  }

  /** The line that stops Send, with the text that is not a whole address yet. */
  #blocks(): Need | "" | "files" {
    if (this.adding) return "files";
    if (this.orphan) return "from";
    const whole = (f: Field) => chips(this.people[f].list, this.people[f].text, true)[0];
    return FIELDS.find((f) => whole(f).some((a) => !valid(a))) ?? (!whole("to").length ? "to" : this.thread || this.subject.trim() ? "" : "subject");
  }
  send = async (): Promise<void> => {
    const { start } = this;
    if (!start || !this.words || this.#busy || this.deleting || (this.thread && !this.#body.trim())) return;
    const stop = this.#blocks() || (this.#body.trim() ? "" : "body");
    if (stop === "files") return void (this.#wrong = "A file is still on its way. Press Send again in a moment.");
    for (const f of FIELDS) this.typed(f, this.people[f].text, true);
    if (stop) return change(() => ([this.wide, this.miss] = [true, stop]));
    this.#busy = true;
    this.#wrong = this.#note = "";
    this.#changed();
    const { parent } = this.#tried?.key === this.#key ? this.#tried : { parent: start.parent.id };
    // The person read the line about a newer mail: the mail answers that one now.
    this.#from = { ...this.#from, parent };
    // This holds also when the page goes away before the answer comes.
    this.#tried = { parent, sig: this.#sig, key: this.#key, flags: this.#flags };
    const form = this.#form();
    keep(this.#place, form);
    const mail = {
      ...(this.thread ? { thread: this.thread, parent } : { account: form.account, subject: form.subject }), to: form.to, cc: form.cc, ...(form.bcc?.length && { bcc: form.bcc }),
      ...(form.files?.length && { attachments: form.files }), body: form.body, key: form.key, flags: form.flags,
    };
    // What the page shows at this press.
    const [turn, words, theirs] = [this.#turn, this.#says(form), this.#theirs];
    let write = "";
    let failed: Failed | undefined;
    // The engine refuses a draft that has another version than the one here. When the person saw these words, for example
    // after a stop, the same press goes on. Else they look first. A draft that cannot change any more ends the press.
    for (let tries = 3; tries; tries--) {
      const draft = this.#target();
      failed = undefined;
      try {
        ({ write } = await post<{ write: string }>("write", { ...mail, ...(draft && { draft, version: this.#draft?.version ?? "" }) }));
      } catch (e) {
        failed = e as Failed;
      }
      const stale = !!failed?.body?.stale;
      // Another refusal can also come from the draft: another window sends it now.
      if (!stale && !(draft && failed?.status === 400)) break;
      let look = "";
      try {
        await this.#renew();
      } catch (e) {
        look = `${own(e)} Your mail did not leave.`.trim();
      }
      if (!stale && !this.#shut) break;
      if (this.#shut || look || turn !== this.#turn || words !== this.#says(this.#form()) || (this.#theirs && theirs !== this.#theirs)) {
        [this.#busy, this.#tried, this.#wrong] = [false, undefined, look];
        this.#changed();
        this.begin(this.start ?? start);
        return this.#show();
      }
    }
    if (failed) return this.#failed(failed);
    const taken: Taken = { write, thread: this.thread, to: form.to, subject: form.subject, body: form.body, form: { ...form, tried: undefined, part: false } };
    keep(`${this.#place}.taken`, taken);
    keep(this.#place);
    change(() => {
      [this.#busy, this.gone, this.stuck, this.wide] = [false, false, "", false];
      this.out = { ...taken, live: this.#way(write) };
      const now = this.at?.start?.data ?? this.start;
      if (now) this.begin(now);
    });
    void this.#look();
  };
  /** The engine did not take the mail, or its answer is lost. The words stay. */
  async #failed(e: Failed): Promise<void> {
    const { status = 0 } = e;
    const flags = status === 409 ? (e.body?.flags ?? []) : [];
    // Each other answer says that the engine did not take it.
    const lost = !status || status >= 500;
    if (!lost) this.#tried = undefined;
    // A 409 with no warning: the conversation has a newer mail. Read it.
    if (status === 409 && !flags.length) await this.at?.start?.again();
    change(() => {
      this.#busy = false;
      const now = this.at?.start?.data ?? this.start;
      if (now) this.begin(now);
      if (!lost) this.#flags = flags;
      // The newest answer decides: an address can be known since the one before.
      if (flags.length) this.#fresh = e.body?.new_recipients ?? [];
      if (flags.length) this.#alike = Object.fromEntries((e.body?.alike ?? []).map((a) => [a.address.toLowerCase(), a.like]));
      // With no answer, the engine can have the mail. The same words have the same key.
      if (lost) this.#wrong = "Iris does not know if it took the mail. Press Send again with the same words: Iris sends it only once.";
      else if (!flags.length && !this.#newer) this.#wrong = own(e);
      this.#show();
    });
    keep(this.#place, this.#form());
    this.#rest();
  }

  /** The field of the phone closed with the press. It opens again and says what is wrong. */
  #show(): void {
    if (dock.bar?.words?.reply === this) dock.write();
  }

  // ---- After Send ----

  #way = (write: string) => new Live<WriteState>(`write/${write}`);
  /** Read the way of the mail, now and again while a page shows it. */
  async #look(): Promise<void> {
    clearTimeout(this.#timer);
    const { out } = this;
    if (!this.going || !out || this.moved) return this.#rest();
    if (document.visibilityState !== "hidden") await out.live.again();
    if (out !== this.out) return;
    await this.#ended();
    clearTimeout(this.#timer);
    if (this.users && this.going) this.#timer = setTimeout(() => void this.#look(), this.every);
    else this.#rest();
  }
  /** The mail left (`left`), or it does not leave: the words of the person come back with a new key. */
  async #ended(): Promise<void> {
    const { out, state } = this;
    if (!out || this.moved || this.over || (state.state !== "sent" && state.state !== "stopped")) return;
    const mine = this.#mine;
    if (state.state === "sent" || state.left) {
      keep(`${this.#place}.taken`);
      return change(() => {
        // The next words are a new mail.
        this.#empty();
        // The words that Iris wrote before are the words that left.
        this.#wrote = { text: "", was: "" };
        void this.at?.start?.again();
      });
    }
    // The engine knows if the draft can change now. Before it made a draft of this mail, the draft that the person opened is as it was.
    if (this.opened && !(state.draft ? state.change : this.#free || this.opened.change)) {
      keep(`${this.#place}.taken`);
      return change(() => (this.over = true));
    }
    const form = await this.#back(out, state);
    // With no answer, the record of the mail stays, and the next look asks again.
    if (!form || out !== this.out) return;
    const note = mine ? "Stopped. It does not leave." : `This mail did not leave. ${state.reason}`;
    // The words belong to the draft that the engine made of them. The page of that draft shows them, and the draft that
    // the person opened is as it was (docs/specs/2026-11-25-draft-change.md, section 5).
    if (this.opened && state.change && state.draft && state.draft !== this.opened.draft) {
      const place = writePlace(state.draft);
      // Another tab can have newer words of the person there.
      if (!read(place)) keep(place, { ...form, key: "", sig: "", flags: [], tried: undefined, free: undefined, base: this.#says(form), note });
      keep(this.#place);
      keep(`${this.#place}.taken`);
      replies.delete(this.#place);
      return void (this.moved = state.draft);
    }
    change(() => {
      this.#apply(form);
      this.#shut = undefined;
      // A mail that stopped before Iris wrote its draft leaves the draft of before as it was, and the next press names that one.
      if (state.draft) this.#draft = state.change ? { draft: state.draft, account: form.account } : null;
      [this.#note, this.#base] = [note, this.#says(form)];
      // The engine knows of a newer mail, and this form does not name the mail that it answers.
      if (state.newer_mail && !this.#from?.parent) this.#from = { ...this.#from, parent: "older" };
      this.#sig = "";
      this.out = undefined;
      this.#changed();
      if (this.start) this.begin(this.start);
    });
    if (state.newer_mail) void this.at?.start?.again();
    keep(`${this.#place}.taken`);
  }
  #empty(): void {
    this.#turn++;
    this.adding = 0;
    this.people = { to: { list: [], text: "" }, cc: { list: [], text: "" }, bcc: { list: [], text: "" } };
    [this.files, this.subject, this.#body, this.#from, this.#wrote, this.#draft, this.#intent, this.#tried, this.#part] = [[], "", "", undefined, undefined, null, "", undefined, false];
    [this.wide, this.miss, this.#wrong, this.#note] = [false, "", "", ""];
    this.#account = "";
    [this.#shut, this.#free, this.#base, this.#theirs] = [undefined, !!this.opened, undefined, ""];
    if (this.start) this.begin(this.start);
  }
  /** The person changed nothing in the draft that this form shows. */
  get #asDraft(): boolean {
    // From another account, it is another mail.
    return !!this.opened && !this.#free && this.#target() === this.opened.draft && this.#says(this.#form()) === this.#base;
  }
  /** The person throws the words away. The notice has the way back. */
  discard(): void {
    const form = this.#form();
    // The next page of this draft begins with the draft.
    if (this.opened) replies.delete(this.#place);
    change(() => {
      this.#empty();
      // Iris does not write its words again by itself after this.
      if (this.thread && !this.opened) this.#wrote = { text: "", was: "" };
    });
    const undo = () => {
      // Another page can have the mail of this place now.
      const now = replies.get(this.#place) ?? this;
      // The person began other words. These come first.
      if ((now.touched && !now.#asDraft) || now.going) return;
      replies.set(this.#place, now);
      change(() => {
        now.#apply(form);
        now.#changed();
      });
      now.renew();
    };
    tell({ text: "Your words are gone", about: this.opened && "The draft stays as it was", undo });
  }
  /** The person sees the draft as it is, and Iris can change its mailbox, so the page can delete it. With words of the person here, "Discard" takes only these away. */
  readonly whole = $derived.by(() => !!(this.words || (this.start && (this.shut?.idle || (this.#unsure && this.shut?.trashed)))) && this.#reach && !this.#busy && this.#bare);
  /**
   * The one small step that takes something away, for each page: the draft, while the form has nothing of the person, or else
   * the words of the person. Nothing while a press works, or while only the account stops the form.
   */
  readonly takes = $derived.by((): "draft" | "words" | undefined => {
    if (this.whole) return "draft";
    return this.start && (this.shut || this.words) && !this.#busy && this.touched && !this.#bare ? "words" : undefined;
  });
  /** Iris said that it can change the mailbox of this mail. Before the first answer about the accounts, nobody knows. */
  readonly #reach = $derived(!this.#blocked && this.accounts.some((a) => `a-${a.id}` === this.from));
  /** The form has nothing of the person: no change, no file on its way, and no address that is not whole. */
  get #bare(): boolean {
    return this.#asDraft && !this.adding && !FIELDS.some((f) => this.people[f].text);
  }
  /** No answer came to a delete. If the draft is in the trash now, the step stays: the same delete again gives the way back. */
  #unsure = $state(false);
  /**
   * Move the draft to the trash of the mailbox (docs/specs/2026-12-27-delete-a-draft.md). `later`: Iris makes no change now.
   * It ends with true when the page has nothing more to show. A new press names the draft that the page shows then.
   */
  async delete(later = false): Promise<boolean> {
    const { opened } = this;
    if (!opened || !this.whole || this.deleting) return false;
    const path = `drafts/${opened.draft}`;
    this.deleting = true;
    this.#wrong = this.#note = "";
    let done: { changeset: string | null } | undefined;
    let wrong = "";
    const [seen, changed] = [this.#base, "This draft changed in another place. Look at it before you delete it."];
    try {
      // A form that this window kept does not know the version of its draft before the first answer.
      if (!this.#draft?.version) await this.#renew();
      if (this.#base !== seen) wrong = changed;
      else if (this.whole) {
        // Each try names the version of the press. A newer draft, also one that came here in the meantime, is not the one to delete.
        const version = this.#draft?.version ?? "";
        const ask = () => quick<{ changeset: string | null }>(`${path}/delete`, { version }).then((a) => sure(a, "changeset"));
        // The engine can have a delete whose answer is lost. The same delete again gives that answer.
        done = await ask().catch((e) => (silence(e) ? ask() : Promise.reject(e)));
      }
      this.#unsure = false;
    } catch (e) {
      this.#unsure = silence(e);
      wrong = (e as Failed).body?.stale ? changed : silence(e) ? "Iris does not know if the draft is in the trash. Press “Delete draft” again." : own(e);
      await this.#renew().catch(() => {});
    }
    // The person can write while the engine works. These words stay, and the page says that the draft is away.
    const mine = !this.#bare;
    change(() => {
      this.deleting = false;
      if (!done) this.#wrong = wrong;
      else if (!mine) this.#empty();
      // The words of the person stay, and nothing sends them as this draft. The next read can only confirm it.
      else this.#shut = shutBy({ change: null, trashed: true });
    });
    if (!done) return false;
    const { changeset } = done;
    boxes();
    if (mine) this.renew();
    else {
      keep(this.#place);
      replies.delete(this.#place);
    }
    const undo = async () => {
      try {
        // Without `back`, the engine must still take it out of the trash of the mailbox.
        const { back } = sure(await quick<{ back: boolean }>(`${path}/restore`, { changeset }), "back");
        tell({ text: back ? "The draft is back" : "The draft comes back", about: opened.subject });
      } catch (e) {
        tell({ text: silence(e) ? "Iris does not know if the draft comes back. Look in Activity." : own(e), about: opened.subject, bad: true });
      }
      boxes();
      replies.get(this.#place)?.renew();
    };
    const text = !changeset ? "The draft is in the trash already" : later ? "The draft goes to the trash when Iris works again" : "The draft is in the trash of your mailbox";
    tell({ text, about: opened.subject, undo: changeset ? () => void undo() : undefined });
    return !mine && !!this.users;
  }
  /** Write one more mail. The one before can still be on its way, and the Outbox has it. */
  next(): void {
    keep(`${this.#place}.taken`);
    change(() => {
      this.out = undefined;
      this.#empty();
    });
  }
  /**
   * What a mail says, to whom, with which files, in the normal form of the engine (`Content::check` of `iris-compose`).
   * Each other difference is a change of the mail, also an empty line at its end.
   */
  #says = (f: Form): string => {
    const seen = new Set<string>();
    const lists = [f.to, f.cc, f.bcc ?? []].map((l) => l.map((a) => a.toLowerCase()).filter((a) => !seen.has(a) && seen.add(a)));
    const files = (f.files ?? []).map((x) => [x.sha256, x.name.trim(), x.type.toLowerCase()]);
    return JSON.stringify([lists, files, this.thread || f.subject.trim().split(/\s+/).join(" "), f.body.replace(/\r\n?/g, "\n")]);
  };
  /**
   * The words of a stopped mail. The draft of the engine has the last word, because the person can change it in the mail
   * program while it waits: older words here must not go over it. Nothing while the engine does not answer.
   */
  async #back(out: Taken, state: WriteState & { state: "stopped" }): Promise<Form | undefined> {
    // The old look keeps only the words and To.
    const form = out.form ?? { account: this.from, to: out.to, cc: [], subject: out.subject, body: out.body, key: "", sig: "", flags: [], part: true };
    if (!state.draft || (out.form && !state.change)) return form;
    try {
      const now = formOf(await get<DraftContent>(`drafts/${state.draft}`));
      return out.form && this.#says(now) === this.#says(form) ? form : now;
    } catch (e) {
      return (e as Failed).status === 404 ? form : undefined;
    }
  }
  /**
   * Read the draft of this form again. Another window, or the mail program, can change it. With no change of the person
   * here, its words come into the form. Else the words here stay, and `check` says it.
   * It throws when the engine does not answer: then nobody knows what the draft says. The reads run one after the other, so
   * a late answer never puts back older words.
   */
  #renew(): Promise<void> {
    const step = this.#reads.then(() => this.#compare());
    this.#reads = step.catch(() => {});
    return step;
  }
  #reads: Promise<unknown> = Promise.resolve();
  /** This end can pass: Iris saves the draft now, or an Undo or the mail program takes it out of the trash. So the page looks again. */
  #watch(): void {
    if (!this.#shut?.soon || this.out || !this.users) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => (document.visibilityState === "visible" ? void this.#renew().catch(() => this.#watch()) : this.#watch()), this.every);
  }
  async #compare(): Promise<void> {
    const id = this.opened?.draft ?? this.#draft?.draft;
    const { out } = this;
    const turn = this.#turn;
    if (!id || out || this.#free) return;
    const draft = await get<DraftContent>(`drafts/${id}`).catch((e: Failed) => {
      if (e.status !== 404) throw e;
      return undefined;
    });
    if (this.out || turn !== this.#turn || this.#free) return;
    // A mail of another account is a new one, so what happens to this draft does not stop it.
    const shut = this.opened || this.#target() === id ? shutBy(draft) : undefined;
    if (shut?.why !== this.#shut?.why) change(() => (this.#shut = shut));
    this.#watch();
    // The form of an opened draft always names that draft, also when it could not change before (it was in the trash). Else, Send makes a second one.
    if (draft && (this.opened || this.#draft?.draft === id)) this.#draft = { draft: id, account: draft.account, version: draft.version };
    // A draft that cannot leave any more takes the newer words too, if the person can delete it and wrote nothing here.
    if (!draft || (!draft.change && !(shut?.idle && this.#bare))) return;
    const next = formOf(draft);
    const [form, now] = [this.#form(), this.#says(next)];
    const mine = this.#says(form);
    if (now === mine) this.#base = now;
    if (now === this.#base) this.#theirs = "";
    if (now === this.#base || now === this.#theirs) return;
    change(() => {
      if (mine !== this.#base || form.toText || form.ccText || form.bccText) return void (this.#theirs = now);
      this.#apply({ ...next, base: now });
      this.#changed();
      if (this.start) this.begin(this.start);
    });
  }
  /** The page has a newer answer about the draft of this form. */
  renew(draft?: DraftContent): void {
    if (!this.#busy && !this.out && !(draft && this.#says(formOf(draft)) === this.#base)) void this.#renew().catch(() => this.#watch());
  }
  /** The person stopped it here. */
  #mine = false;
  stop = async (): Promise<void> => {
    const { out, state } = this;
    if (!out || this.stopping || !this.going || state.state === "stopped") return;
    this.stopping = this.#mine = true;
    this.stuck = "";
    const path = state.state === "waiting" ? `outbox/${state.draft}/cancel` : `changesets/${out.write}/withdraw`;
    try {
      await out.live.write(async () => void (await post(path, {})));
    } catch (e) {
      this.#mine = false;
      // 409: the engine sends the mail now, or it sent it.
      if ((e as { status?: number }).status === 409) this.gone = true;
      else if (this.going) this.stuck = own(e);
    }
    boxes();
    await this.#ended();
    this.stopping = this.#mine = false;
  };

  // ---- The pages ----

  shown(): () => void {
    this.users++;
    // The page before this one could end a moment ago and forget it.
    replies.set(this.#place, this);
    void this.#look();
    this.renew();
    return () => {
      this.users--;
      this.#rest();
    };
  }
  /** Nobody shows it and nothing runs: forget it, if there is nothing to lose. The storage of the browser can be off. */
  #rest(): void {
    if (!this.users && !this.#busy && !this.drafting && !this.adding && !this.going && !this.touched && replies.get(this.#place) === this) replies.delete(this.#place);
  }
}

// The replies that a page shows, that wait for the engine, or that hold words, by their place. sessionStorage has the words too.
const replies = new Map<string, Reply>();

type At = NonNullable<Reply["at"]>;
/** The mail of this place, for the page that starts now. */
function seat(place: string, every: number, at: At, make: () => Reply, start: () => ReplyStart | undefined): Reply {
  let reply = replies.get(place)!;
  // A mail lives longer than the page that made it. In a root of its own, its values do not stop with that page.
  if (!reply) $effect.root(() => void (reply = make()));
  replies.set(place, reply);
  untrack(() => Object.assign(reply, { at, every }));
  $effect(() => {
    const now = start();
    if (now) untrack(() => reply.begin(now));
  });
  $effect(() => untrack(() => reply.shown()));
  $effect(() => {
    const { moved, opened } = reply;
    if (moved && opened) untrack(() => nav.page.endsWith(opened.draft) && swap(nav.page.replace(opened.draft, moved)));
  });
  return reply;
}
/** A stop changed the Outbox. The lists that show it read it now, and not at the next beat of their clock. */
export const boxes = (): void => void again("outbox", "outbox?", "outbox/all", "outbox/ended?state=stopped&");
/** What says if a mail can leave. Another window or the command can change it while the page is open. */
const around = () => ({ outbox: live<Outbox>("outbox", 30_000), status: live<Status>("status", 30_000) });

/**
 * The reply to the conversation `thread`, for a page. Call it while the component starts. `remind`: a reminder to a
 * person who is late. `draft`: a draft of a reply that the person opens.
 */
export function replyTo(thread: string, { remind = false, every = 2000, draft }: { remind?: boolean; every?: number; draft?: DraftContent } = {}): Reply {
  const path = `threads/${thread}/reply`;
  // A mail that came late stays on this page, also after the person answered the conversation here. So each read after the
  // first one asks for the mails since the page opened. A page that opens later starts at that answer.
  let since: string | undefined;
  const start = live<ReplyStart>(path, 0, async () => {
    const got = await get<ReplyStart>(path + (since ? `?since=${since}` : ""));
    since ??= got?.since;
    return got;
  });
  return seat(draft ? writePlace(draft.draft) : placeOf(thread, remind), every, { start, ...around() }, () => new Reply(thread, remind, draft), () => start.data);
}

/** A new mail, or a draft that is not a reply, for a page. Call it while the component starts. */
export function mailOf(draft?: DraftContent, { every = 2000 } = {}): Reply {
  const at = around();
  const accounts = $derived(having(at.status.data));
  // It leaves from the first account that can send.
  const account = $derived((accounts.find((a) => a.state !== "read_only" && a.state !== "needs_sign_in") ?? accounts[0])?.id);
  const start = $derived<ReplyStart | undefined>(account === undefined ? undefined : { account: `a-${account}`, parent: { id: "", from: {}, text: null }, to: [], cc: [], subject: "", topic: "", conversation: [], earlier: 0 });
  return seat(writePlace(draft?.draft ?? "new"), every, at, () => new Reply("", false, draft), () => start);
}
