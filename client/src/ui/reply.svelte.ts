// The reply of the person to one conversation: its words, its people and its files
// (docs/specs/2026-11-17-write.md, section 6). A page takes it with `replyTo` and gives `reply.words`
// to its answers.
//
// The words stay in sessionStorage until the engine takes the mail, at the same place and in the same
// form as the old look. One key belongs to one mail: a press after a lost answer sends the same key,
// so the engine makes the mail only once.
import { untrack } from "svelte";
import { get, own, post, upload, writePlace, type Attachment, type Outbox, type ReplyStart, type Status, type ThreadDraft } from "../api";
import { chips, unique } from "../chips";
import { newDays } from "./days";
import { live, type Live } from "./load.svelte";
import { change } from "./motion";
import type { Words } from "./parts/types";

export type Field = "to" | "cc" | "bcc";
export const FIELDS = ["to", "cc", "bcc"] as const;

/** What the reply was before the person changed it: the mail that it answers, and who gets it. The old look does not keep who. */
type From = { parent: string; to?: string[]; cc?: string[] };
/** The words of Iris, and the words of the person that they took the place of. */
type Wrote = { text: string; was: string };
type Form = {
  account: string; to: string[]; cc: string[]; bcc?: string[]; files?: Attachment[]; subject: string; body: string;
  key: string; sig: string; flags: string[]; toText?: string; ccText?: string; bccText?: string;
  /** The draft that the next press changes, after a stop. */
  draft?: { draft: string; account: string } | null;
  /** What the person told Iris to say, in the old look. */
  intent?: string;
  // The old look does not know the next two.
  from?: From; wrote?: Wrote;
};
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
function keep(place: string, value?: Form): void {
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
  /** The count of the pages that show it. */
  users = 0;
  at = $state.raw<{ start: Live<ReplyStart>; outbox: Live<Outbox>; status: Live<Status> }>();

  #body = $state("");
  #wrote = $state.raw<Wrote>();
  #flags = $state.raw<string[]>([]);
  /** Why the last step failed, and what happened to the words. */
  #wrong = $state("");
  #note = $state("");
  #from = $state.raw<From>();
  #key = "";
  #sig = "";
  #draft: Form["draft"] = null;
  #intent = "";
  readonly #place: string;

  /** `remind`: this is a reminder to a person who is late. */
  constructor(readonly thread: string, readonly remind = false) {
    this.#place = placeOf(thread, remind);
    const form = read<Form>(this.#place);
    if (form) this.#apply(form);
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
    return this.at?.outbox.data?.sending.on === false ? "Sending is off, so your mail waits in the Outbox. To turn it on, run iris sending on." : "";
  });
  /** The field for the words, for `words` of the answers of a page. Nothing when Iris cannot send. */
  readonly words = $derived(this.start && !this.#blocked ? this.#words() : undefined);
  /** The names of the people that get it: "Dana Whitfield and 2 others". */
  readonly who = $derived(this.names(this.people.to.list));
  /** The other people of the mail that this one leaves out. */
  readonly others = $derived.by(() => {
    const have = new Set(FIELDS.flatMap((f) => this.people[f].list).map((a) => a.toLowerCase()));
    return (this.start?.all ?? []).filter((a) => !have.has(a.toLowerCase()));
  });
  /** The person wrote to an older mail than the newest one. */
  readonly #newer = $derived(this.touched && !!this.start && this.#from?.parent !== this.start.parent.id);
  /** What to check before Send: a newer mail, or a day that Iris chose. */
  readonly #check = $derived.by(() => {
    if (this.#newer) return "A new mail came into this conversation. Read it before you send.";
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
      get send() { return { label: "Send", act: reply.send, off: !!reply.#blocks() }; },
      get by() { return reply.#note || (reply.byIris ? "Iris wrote this for you" : ""); },
      get undo() { return reply.byIris && !reply.#note ? { label: "Undo", act: reply.#undo } : undefined; },
      get check() { return reply.#check; },
      get wrong() { return reply.#wrong; },
    };
  }
  /** The words are still the words of Iris. */
  readonly byIris = $derived(!!this.#wrote?.text && this.#body === this.#wrote.text);

  // ---- The changes of the person ----

  /** The mail changed. A new mail gets a new key, and the warnings of the old one are over. */
  #changed(): void {
    const { to, cc, bcc } = this.people;
    // The same text as the old look makes, so that a mail that it kept has its key here too.
    const sig = JSON.stringify([[this.thread, this.start?.parent.id], to.list, cc.list, bcc.list, this.files.map((f) => [f.sha256, f.name, f.type]), "", this.#body, this.#draft?.draft ?? null]);
    if (sig !== this.#sig) {
      this.#sig = sig;
      this.#key = crypto.randomUUID();
      this.#flags = [];
      this.#wrong = "";
    }
    keep(this.#place, this.touched || this.#wrote ? this.#form() : undefined);
  }
  #form(): Form {
    const { to, cc, bcc } = this.people;
    return {
      account: this.start?.account ?? "", to: [...to.list], cc: [...cc.list], bcc: [...bcc.list], files: this.files, subject: "", body: this.#body,
      key: this.#key, sig: this.#sig, flags: this.#flags, toText: to.text, ccText: cc.text, bccText: bcc.text, draft: this.#draft, intent: this.#intent, from: this.#from, wrote: this.#wrote,
    };
  }
  #apply(form: Form): void {
    this.people = { to: { list: unique(form.to), text: form.toText ?? "" }, cc: { list: unique(form.cc ?? []), text: form.ccText ?? "" }, bcc: { list: unique(form.bcc ?? []), text: form.bccText ?? "" } };
    [this.files, this.#body, this.#key, this.#sig, this.#flags] = [form.files ?? [], form.body ?? "", form.key ?? "", form.sig ?? "", form.flags ?? []];
    [this.#draft, this.#from, this.#wrote, this.#intent] = [form.draft ?? null, form.from ?? { parent: parentOf(this.#sig) }, form.wrote, form.intent ?? ""];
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
        if (!this.files.some((f) => f.sha256 === next.sha256 && f.name === next.name)) change(() => (this.files = [...this.files, next]));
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
    this.start = start;
    const { id } = start.parent;
    // What the person did stays, and `#from` still names the mail that it answers: `#newer` compares the two.
    if (!this.touched && this.#from?.parent !== id) {
      [this.#wrote, this.#body] = [undefined, ""];
      [this.people.to.list, this.people.cc.list] = [unique(start.to), unique(start.cc)];
      this.#from = { parent: id, to: unique(start.to), cc: unique(start.cc) };
    }
    this.#changed();
    if (!this.touched && !this.#wrote) void this.#prepared(id);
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
    if (!draft || draft.nudge !== this.remind || draft.based_on !== parent || parent !== this.start?.parent.id || this.touched || this.#wrote || this.drafting) return;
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
  send = (): void => {
    if (!this.words || !this.#body.trim()) return;
    const stop = this.#blocks();
    if (stop === "files") return void (this.#wrong = "A file is still on its way. Press Send again in a moment.");
    for (const f of FIELDS) this.typed(f, this.people[f].text, true);
    if (stop) return change(() => ([this.wide, this.miss] = [true, stop]));
    // Send, the hold and the stop come with the next part of card R6-28.
    this.#wrong = "The new look cannot send yet. Your words stay here, and the old look sends them.";
  };

  // ---- The pages ----

  shown(): () => void {
    this.users++;
    // The page before this one could end a moment ago and forget it.
    replies.set(this.#place, this);
    return () => {
      this.users--;
      this.#rest();
    };
  }
  /** Nobody shows it and nothing runs: forget it, if there is nothing to lose. The storage of the browser can be off. */
  #rest(): void {
    if (!this.users && !this.drafting && !this.adding && !this.touched && replies.get(this.#place) === this) replies.delete(this.#place);
  }
}

// The replies that a page shows, or that hold words, by their place. sessionStorage has the words too.
const replies = new Map<string, Reply>();

/** The reply to the conversation `thread`, for a page. Call it while the component starts. `remind`: a reminder to a person who is late. */
export function replyTo(thread: string, { remind = false } = {}): Reply {
  const at = { start: live<ReplyStart>(`threads/${thread}/reply`), outbox: live<Outbox>("outbox"), status: live<Status>("status") };
  const place = placeOf(thread, remind);
  let reply = replies.get(place)!;
  // A reply lives longer than the page that made it. In a root of its own, its values do not stop with that page.
  if (!reply) $effect.root(() => void (reply = new Reply(thread, remind)));
  replies.set(place, reply);
  untrack(() => (reply.at = at));
  $effect(() => {
    const start = at.start.data;
    if (start) untrack(() => reply.begin(start));
  });
  $effect(() => untrack(() => reply.shown()));
  return reply;
}
