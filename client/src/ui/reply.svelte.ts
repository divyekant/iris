// The reply of the person to one conversation: its words, its people and its files, and the way of
// the mail after Send (docs/specs/2026-11-17-write.md, section 6). A page takes it with `replyTo` and
// gives `reply.words` to its answers. `Leaves.svelte` shows the mail while it can still be stopped.
//
// The words stay in sessionStorage until the engine takes the mail, at the same place and in the same
// form as the old look. One key belongs to one mail: a press after a lost answer sends the same key,
// so the engine makes the mail only once.
import { untrack } from "svelte";
import { get, own, post, upload, writePlace, type Attachment, type DraftContent, type Outbox, type ReplyStart, type Status, type ThreadDraft, type WriteState } from "../api";
import { chips, unique } from "../chips";
import { FLAGS } from "../review";
import { newDays } from "./days";
import { dock } from "./dock.svelte.ts";
import { live, Live } from "./load.svelte";
import { change } from "./motion";
import type { Words } from "./parts/types";

export type Field = "to" | "cc" | "bcc";
export const FIELDS = ["to", "cc", "bcc"] as const;

/** What the reply was before the person changed it: the mail that it answers, and who gets it. The old look does not keep who. */
type From = { parent: string; to?: string[]; cc?: string[] };
/** The words of Iris, and the words of the person that they took the place of. */
type Wrote = { text: string; was: string };
/** A press on Send with no answer yet: the engine can have this mail, with this key. */
type Tried = { parent: string; sig: string; key: string; flags: string[] };
type Form = {
  account: string; to: string[]; cc: string[]; bcc?: string[]; files?: Attachment[]; subject: string; body: string;
  key: string; sig: string; flags: string[]; toText?: string; ccText?: string; bccText?: string;
  /** The draft that the next press changes, after a stop. */
  draft?: { draft: string; account: string } | null;
  /** What the person told Iris to say, in the old look. */
  intent?: string;
  // The old look does not know the next ones. `part`: this mail can have had more people and files.
  from?: From; wrote?: Wrote; tried?: Tried; part?: boolean;
};
/** The mail that the engine took. The old look writes it with no `form`. */
type Taken = { write: string; to: string[]; subject: string; body: string; form?: Form };

type Failed = { status?: number; body?: { flags?: string[] } };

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
    return String(JSON.parse(sig)[0][1]);
  } catch {
    return "";
  }
}

/** The place of the words. A reply has the place of the old look. A reminder is another mail to the same conversation. */
const placeOf = (thread: string, remind: boolean) => writePlace(remind ? `${thread}.remind` : thread);

export class Reply {
  /** The mail that this reply answers, from the engine. */
  start = $state.raw<ReplyStart>();
  people = $state<Record<Field, { list: string[]; text: string }>>({ to: { list: [], text: "" }, cc: { list: [], text: "" }, bcc: { list: [], text: "" } });
  files = $state.raw<Attachment[]>([]);
  /** The count of files on their way to the engine. */
  adding = $state(0);
  /** The lines for people are open. */
  wide = $state(false);
  /** The line that stops Send: an address is missing or not complete. */
  miss = $state<Field | "">("");
  /** Iris writes the words now. */
  drafting = $state(false);
  /** The mail that the engine took. It stays after it left, so that the page can say so. */
  out = $state.raw<Taken & { live: Live<WriteState> }>();
  /** The engine began to send it: nobody can stop it any more. */
  gone = $state(false);
  stopping = $state(false);
  /** Why the last stop failed. */
  stuck = $state("");
  /** The count of the pages that show it, and the ms between two reads of the way of the mail. */
  users = 0;
  every = 2000;
  at = $state.raw<{ start: Live<ReplyStart>; outbox: Live<Outbox>; status: Live<Status> }>();

  #body = $state("");
  #wrote = $state.raw<Wrote>();
  #flags = $state.raw<string[]>([]);
  /** Why the last step failed, and what happened to the words. */
  #wrong = $state("");
  #note = $state("");
  #busy = $state(false);
  #from = $state.raw<From>();
  #key = $state("");
  #sig = "";
  #draft: Form["draft"] = null;
  #intent = "";
  #tried = $state.raw<Tried>();
  #part = $state(false);
  #timer?: ReturnType<typeof setTimeout>;
  readonly #place: string;

  /** `remind`: this is a reminder to a person who is late. */
  constructor(readonly thread: string, readonly remind = false) {
    this.#place = placeOf(thread, remind);
    const taken = read<Taken>(`${this.#place}.taken`);
    const form = taken ? taken.form : read<Form>(this.#place);
    if (form) this.#apply(form);
    if (taken) this.out = { ...taken, live: this.#way(taken.write) };
  }

  // ---- What the page shows ----

  readonly #account = $derived(this.at?.status.data?.accounts.find((a) => `a-${a.id}` === this.start?.account));
  /** Why Iris cannot send from this account, and where to change it. */
  readonly #blocked = $derived.by(() => {
    const { state, address } = this.#account ?? {};
    if (state === "read_only") return `Iris can read ${address}, but it cannot send from it. To let it send, run iris account add client.json --write on the machine that runs Iris, and sign in again.`;
    return state === "needs_sign_in" ? `Iris cannot send from ${address} until you sign in again. Settings shows how.` : "";
  });
  /** What the person must know before the first word. `tell` of the answers. */
  readonly tell = $derived.by(() => {
    if (!this.start) return this.at?.start.error ?? "";
    if (this.#blocked) return `${this.#blocked}${this.#body.trim() ? " Your words stay." : ""}`;
    if (this.going) return "";
    return this.at?.outbox.data?.sending.on === false ? "Sending is off, so your mail waits in the Outbox. To turn it on, run iris sending on." : "";
  });
  readonly state = $derived<WriteState>(this.out?.live.data ?? { state: "saving" });
  /** The mail left, or nobody knows: the person sent the draft from Gmail, or a send has no answer. It never comes back as words to send. */
  readonly left = $derived(this.state.state === "sent" ? "yes" : this.state.state === "stopped" ? this.state.left : undefined);
  /** The mail is on its way, and the field for words is not there. */
  readonly going = $derived(!!this.out && !this.left);
  /** The field for the words, for `words` of the answers of a page. Nothing while the mail is on its way, or when Iris cannot send. */
  readonly words = $derived(this.start && !this.going && !this.#blocked ? this.#words() : undefined);
  /** The names of the people that get it: "Dana Whitfield and 2 others". */
  readonly who = $derived(this.names(this.people.to.list));
  /** The other people of the mail that this one leaves out. */
  readonly others = $derived.by(() => {
    const have = new Set(FIELDS.flatMap((f) => this.people[f].list).map((a) => a.toLowerCase()));
    return (this.start?.all ?? []).filter((a) => !have.has(a.toLowerCase()));
  });
  /** The person wrote to an older mail than the newest one. */
  readonly #newer = $derived(this.touched && !!this.start && !!this.#from?.parent && this.#from.parent !== this.start.parent.id);
  readonly #known = $derived(new Set([...(this.start?.to ?? []), ...(this.start?.cc ?? []), ...(this.start?.all ?? []), ...(this.start?.conversation ?? []).map((m) => m.from.address ?? "")].map((a) => a.toLowerCase())));
  /** The people that the person wrote to in this conversation. */
  readonly #met = $derived(new Set((this.start?.conversation ?? []).flatMap((m) => (m.you ? (m.to ?? "").toLowerCase().split(/[\s,;<>"]+/) : []))));
  /** What to check before Send: a warning of the engine, a newer mail, or a day that Iris chose. */
  readonly #check = $derived.by(() => {
    if (this.#flags.length) return this.#warning();
    if (this.#tried && !this.#busy && this.#tried.key !== this.#key) return "The mail before this change can be on its way. Look in the Outbox before you send a second one.";
    if (this.#newer) return "A new mail came into this conversation. Read it before you send.";
    if (this.#part) return "Iris has only To and the words of this mail. If it had Cc, Bcc or files, add them again.";
    const mails = (this.start?.conversation ?? []).map((m) => m.text ?? "");
    const { text, was } = this.#wrote ?? { text: "", was: "" };
    // The person can write such a day in another way. It is still a day of Iris.
    const days = newDays(this.#body, [...mails, was]).filter((day) => !newDays(day, [text]).length);
    if (!days.length) return "";
    return `${days.map((d) => `“${d}”`).join(" and ")} ${days.length === 1 ? "comes" : "come"} from Iris, not from the mail. Check it before you send.`;
  });

  name(address: string): string {
    return this.start?.conversation.find((m) => !m.you && !m.hostile && m.from.address?.toLowerCase() === address.toLowerCase())?.from.name || address;
  }
  names(list: string[]): string {
    const [first, ...rest] = list.map((a) => this.name(a));
    return !rest.length ? (first ?? "") : rest.length === 1 ? `${first} and ${rest[0]}` : `${first} and ${rest.length} others`;
  }
  /** The engine warns about people, and this address can be the one. The engine does not say which one it is. */
  strange = (address: string): boolean => {
    const a = address.toLowerCase();
    return (this.#flags.includes("new_recipient") && !this.#met.has(a)) || (this.#flags.includes("outside_thread") && !this.#known.has(a));
  };
  /** The first address of a line that is not complete. */
  bad = (field: Field): string | undefined => this.people[field].list.find((a) => !valid(a));

  /** The field for the words. A page gives it to its answers, and each value is of now. */
  #words(): Words {
    const reply = this;
    return {
      reply,
      get hint() { return reply.who ? `${reply.remind ? "Remind" : "Reply to"} ${reply.who}` : "Write your reply"; },
      get title() { return `Your ${reply.remind ? "reminder" : "reply"}${reply.who ? ` to ${reply.who}` : ""}`; },
      empty: "Write your reply first.",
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
    const one = FIELDS.reduce((n, f) => n + this.people[f].list.length, 0) === 1;
    const say: Record<string, string> = {
      new_recipient: `You never wrote to ${one ? "this address" : "one of these addresses"}.`,
      outside_thread: `${one ? "This address" : "One of these addresses"} is not in the conversation.`,
      money: "Your mail names an amount of money.",
      date: "Your mail names a date.",
      attachment: "Your mail speaks of a file, but it has none.",
      untrusted_content: "Your mail holds text of another mail.",
    };
    return `${this.#flags.map((f) => say[f] ?? `${FLAGS[f] ?? f}.`).join(" ")} If this is right, press Send again.`;
  }

  // ---- The changes of the person ----

  /** The mail changed. A new mail gets a new key, and the warnings of the old one are over. */
  #changed(): void {
    const { to, cc, bcc } = this.people;
    // The same text as the old look makes, so that a mail that it kept has its key here too.
    const sig = (parent = "") => JSON.stringify([[this.thread, parent], to.list, cc.list, bcc.list, this.files.map((f) => [f.sha256, f.name, f.type]), "", this.#body, this.#draft?.draft ?? null]);
    const [tried, now] = [this.#tried, sig(this.start?.parent.id)];
    // The mail that the engine can have keeps its key and its parent, also when a newer mail comes: a second key could make a second mail.
    if (tried && sig(tried.parent) === tried.sig) [this.#sig, this.#key, this.#flags] = [tried.sig, tried.key, tried.flags];
    else if (now !== this.#sig) {
      this.#sig = now;
      this.#key = crypto.randomUUID();
      this.#flags = [];
      this.#wrong = "";
    }
    if (!this.going) keep(this.#place, this.touched || this.#wrote ? this.#form() : undefined);
  }
  #form(): Form {
    const { to, cc, bcc } = this.people;
    return {
      account: this.start?.account ?? "", to: [...to.list], cc: [...cc.list], bcc: [...bcc.list], files: this.files, subject: "", body: this.#body,
      key: this.#key, sig: this.#sig, flags: this.#flags, toText: to.text, ccText: cc.text, bccText: bcc.text, draft: this.#draft, intent: this.#intent, from: this.#from, wrote: this.#wrote, tried: this.#tried, part: this.#part,
    };
  }
  #apply(form: Form): void {
    this.people = { to: { list: unique(form.to), text: form.toText ?? "" }, cc: { list: unique(form.cc ?? []), text: form.ccText ?? "" }, bcc: { list: unique(form.bcc ?? []), text: form.bccText ?? "" } };
    [this.files, this.#body, this.#key, this.#sig, this.#flags] = [form.files ?? [], form.body ?? "", form.key ?? "", form.sig ?? "", form.flags ?? []];
    [this.#draft, this.#from, this.#wrote, this.#intent] = [form.draft ?? null, form.from ?? { parent: parentOf(this.#sig) }, form.wrote, form.intent ?? ""];
    [this.#tried, this.#part] = [form.tried, !!form.part];
    // The old look has a field for what Iris must say. Here, Iris writes from the words of the person.
    if (!this.#body.trim()) [this.#body, this.#intent] = [this.#intent, ""];
  }
  #write(value: string): void {
    this.#body = value;
    this.#note = "";
    this.#changed();
  }
  #undo = (): void => {
    const was = this.#wrote?.was ?? "";
    // An empty note stays: Iris does not write the same words again by itself.
    this.#wrote = { text: "", was: "" };
    this.#write(was);
  };

  /** The person typed in a line for people. `end`: the text is a whole address now. */
  typed(field: Field, text: string, end = false): void {
    const line = this.people[field];
    const [list, rest] = chips(line.list, text, end);
    this.miss = "";
    if (list.length === line.list.length) line.text = rest;
    else change(() => (this.people[field] = { list, text: rest }));
    this.#changed();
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

  async attach(files: File[]): Promise<void> {
    this.#wrong = "";
    for (const file of files) {
      if (file.size > MOST) {
        this.#wrong = `${file.name} is larger than 4 MB. Iris cannot send it.`;
        continue;
      }
      this.adding++;
      try {
        const next = await upload(file);
        // The mail left while the file came: it is not a part of the next one.
        if (!this.going && !this.files.some((f) => f.sha256 === next.sha256 && f.name === next.name)) change(() => (this.files = [...this.files, next]));
        this.#changed();
      } catch (e) {
        this.#wrong = `${file.name}: ${own(e)}`;
      }
      this.adding--;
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
      if (this.#busy || this.going) return;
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
    if (!this.touched && !this.#wrote && !this.out) void this.#prepared(id);
  }
  /** There is something to lose: words, also words of Iris, or a change of the people or the files. */
  get touched(): boolean {
    const { to, cc, bcc } = this.people;
    if (this.#body.trim() || this.files.length || bcc.list.length || to.text || cc.text || bcc.text) return true;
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
  #blocks(): Field | "" | "files" {
    if (this.adding) return "files";
    const whole = (f: Field) => chips(this.people[f].list, this.people[f].text, true)[0];
    return FIELDS.find((f) => whole(f).some((a) => !valid(a))) ?? (whole("to").length ? "" : "to");
  }
  send = async (): Promise<void> => {
    const { start } = this;
    if (!start || !this.words || this.#busy || !this.#body.trim()) return;
    const stop = this.#blocks();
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
    const draft = this.#draft?.account === start.account ? this.#draft.draft : undefined;
    const mail = {
      thread: this.thread, parent, to: form.to, cc: form.cc, ...(form.bcc?.length && { bcc: form.bcc }),
      ...(form.files?.length && { attachments: form.files }), ...(draft && { draft }), body: form.body, key: form.key, flags: form.flags,
    };
    let write = "";
    let failed: Failed | undefined;
    try {
      ({ write } = await post<{ write: string }>("write", mail));
    } catch (e) {
      failed = e as Failed;
    }
    if (failed) return this.#failed(failed);
    const taken: Taken = { write, to: form.to, subject: "", body: form.body, form: { ...form, tried: undefined, part: false } };
    keep(`${this.#place}.taken`, taken);
    keep(this.#place);
    change(() => {
      [this.#busy, this.gone, this.stuck, this.wide] = [false, false, "", false];
      this.out = { ...taken, live: this.#way(write) };
      const now = this.at?.start.data;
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
    if (status === 409 && !flags.length) await this.at?.start.again();
    change(() => {
      this.#busy = false;
      const now = this.at?.start.data;
      if (now) this.begin(now);
      if (!lost) this.#flags = flags;
      // With no answer, the engine can have the mail. The same words have the same key.
      if (lost) this.#wrong = "Iris does not know if it took the mail. Press Send again with the same words: Iris sends it only once.";
      else if (!flags.length && !this.#newer) this.#wrong = own(e);
      // The field of the phone closed with the press. It opens again and says what is wrong.
      if (dock.bar?.words?.reply === this) dock.write();
    });
    keep(this.#place, this.#form());
    this.#rest();
  }

  // ---- After Send ----

  #way = (write: string) => new Live<WriteState>(`write/${write}`);
  /** Read the way of the mail, now and again while a page shows it. */
  async #look(): Promise<void> {
    clearTimeout(this.#timer);
    const { out } = this;
    if (!this.going || !out) return this.#rest();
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
    if (!out || (state.state !== "sent" && state.state !== "stopped")) return;
    const mine = this.#mine;
    if (state.state === "sent" || state.left) {
      keep(`${this.#place}.taken`);
      return change(() => {
        // The next words are a new reply.
        this.people = { to: { list: [], text: "" }, cc: { list: [], text: "" }, bcc: { list: [], text: "" } };
        [this.files, this.#body, this.#from, this.#draft, this.#intent, this.#tried, this.#part] = [[], "", undefined, null, "", undefined, false];
        if (this.start) this.begin(this.start);
        // The words that Iris wrote before are the words that left.
        this.#wrote = { text: "", was: "" };
        void this.at?.start.again();
      });
    }
    const form = out.form ?? (await this.#old(out, state.draft));
    // With no answer, the record of the mail stays, and the next look asks again.
    if (!form || out !== this.out) return;
    change(() => {
      this.#apply(form);
      this.#draft = state.change === "update" && state.draft ? { draft: state.draft, account: form.account } : null;
      this.#note = mine ? "Stopped. It does not leave." : `This mail did not leave. ${state.reason}`;
      // The engine knows of a newer mail, and this form does not name the mail that it answers.
      if (state.newer_mail && !this.#from?.parent) this.#from = { ...this.#from, parent: "older" };
      this.#sig = "";
      this.out = undefined;
      this.#changed();
      if (this.start) this.begin(this.start);
    });
    if (state.newer_mail) void this.at?.start.again();
    keep(`${this.#place}.taken`);
  }
  /** All of a mail that the old look sent. It keeps only the words and To, and the draft of the engine has the rest. */
  async #old(out: Taken, draft: string | null): Promise<Form | undefined> {
    const form = { account: this.start?.account ?? "", to: out.to, cc: [], subject: "", body: out.body, key: "", sig: "", flags: [], part: true };
    if (!draft) return form;
    try {
      const { account, to, cc, bcc, body, attachments } = await get<DraftContent>(`drafts/${draft}`);
      return { ...form, account, to, cc, bcc, body, files: attachments, part: false };
    } catch (e) {
      return (e as Failed).status === 404 ? form : undefined;
    }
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
    await this.#ended();
    this.stopping = this.#mine = false;
  };

  // ---- The pages ----

  shown(): () => void {
    this.users++;
    // The page before this one could end a moment ago and forget it.
    replies.set(this.#place, this);
    void this.#look();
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

/** The reply to the conversation `thread`, for a page. Call it while the component starts. `remind`: a reminder to a person who is late. */
export function replyTo(thread: string, { remind = false, every = 2000 } = {}): Reply {
  const at = { start: live<ReplyStart>(`threads/${thread}/reply`), outbox: live<Outbox>("outbox"), status: live<Status>("status") };
  const place = placeOf(thread, remind);
  let reply = replies.get(place)!;
  // A reply lives longer than the page that made it. In a root of its own, its values do not stop with that page.
  if (!reply) $effect.root(() => void (reply = new Reply(thread, remind)));
  replies.set(place, reply);
  untrack(() => Object.assign(reply, { at, every }));
  $effect(() => {
    const start = at.start.data;
    if (start) untrack(() => reply.begin(start));
  });
  $effect(() => untrack(() => reply.shown()));
  return reply;
}
