// What Activity reads from the engine, and the list that stays in its place while the person looks at it (card R6-39).
import { untrack } from "svelte";
import { get, type Brief, type HandledAction, type HandledPage, type Item, type Job, type JobPage, type JobSession, type LedgerEntry, type LedgerMessage, type LedgerMessages, type LedgerPage, type Outbox, type OutboxSend, type Page as Items } from "../api";
import { hold, type Group } from "./activity";
import type { Change } from "./brief";
import { live, type Live } from "./load.svelte.ts";
import { change } from "./motion";
import { nav } from "./nav.svelte.ts";
import { shortDay } from "./say";
import { source } from "./sources";
import type { Lane } from "./walk.svelte.ts";

const SECOND = 1000;
/** A list of the engine is long, so it comes in parts. A press on "Show more" asks for one part more. */
const PART = 50;
const want: Record<string, number> = {};

type Part<T> = { things: T[]; next: string | null; sessions?: Record<string, JobSession | null> };
/** The first things of `path`: as many as the person asked for, and more while `all` says so. */
async function first<T>(path: string, all: (last?: T) => boolean, read: (url: string) => Promise<Part<T>>): Promise<Part<T>> {
  let out: Part<T> = { things: [], next: "" };
  const size = () => (all(out.things.at(-1)) ? 200 : want[path] - out.things.length);
  want[path] ??= PART;
  for (let left = size(); out.next !== null && left > 0; left = size()) {
    const part = await read(`${path}limit=${Math.min(200, left)}${out.next && `&after=${encodeURIComponent(out.next)}`}`);
    out = { things: [...out.things, ...part.things], next: part.next, sessions: { ...out.sessions, ...part.sessions } };
  }
  return out;
}

const JOBS = (state: string) => `jobs?state=${state}&`;
/** The jobs, the newest first. Of those that go on, all of them: the most urgent one can be old. */
export const jobsOf = (state: "open" | "done"): Live<JobPage> =>
  live(JOBS(state), 10 * SECOND, async () => {
    const { things, next, sessions } = await first<Job>(JOBS(state), () => state === "open", (url) => get<JobPage>(url).then((p) => ({ things: p.jobs, next: p.next, sessions: p.sessions })));
    return { jobs: things, next, sessions };
  });
const LEDGER = "ledger?";
let steps: Live<LedgerPage> | undefined;
/** What happened, the newest first. */
export const ledger = (): Live<LedgerPage> =>
  (steps = live(LEDGER, 10 * SECOND, async () => {
    const { things, next } = await first<LedgerEntry>(LEDGER, () => false, (url) => get<LedgerPage>(url).then((p) => ({ things: p.entries, next: p.next })));
    return { entries: things, next };
  }));
/** One change, as the list has it: its page shows it at once. */
export const inList = (id: string): LedgerEntry | undefined => steps?.data?.entries.find((e) => e.id === id);
/** The person changed something on a page, so the row in the list reads its words again. */
export const changed = (): void => steps?.tick();

/** The mails of one change. */
export const mailsOf = (id: string): Live<LedgerMessages> =>
  live(`ledger/${id}/messages?`, 10 * SECOND, async () => {
    const { things, next } = await first<LedgerMessage>(`ledger/${id}/messages?`, () => false, (url) => get<LedgerMessages>(url).then((p) => ({ things: p.messages, next: p.next })));
    return { messages: things, next };
  });
/**
 * The place of the last row that a page got: "" is the end of the list. New rows push the old ones down, and older ones move up when
 * a row leaves. Each read gives the rows down to this place and no others, so a row of the page that the answer does not have has
 * left the list, and a row that the page does not have is new. A press on "Show more" and a new page set another place.
 */
const end: Record<string, string | undefined> = {};
/** `place`: a text that is smaller for each row further down. */
async function down<T>(path: string, place: (row: T) => string, read: (url: string) => Promise<Part<T>>): Promise<Part<T>> {
  const to = end[path];
  const out = await first<T>(path, (last) => to !== undefined && (!last || place(last) > to), read);
  const things = to === undefined ? out.things : out.things.filter((row) => place(row) >= to);
  // A page that opened during the read, or a press, set the place again.
  if (end[path] === to) end[path] = to ?? (out.next === null ? "" : place(out.things.at(-1)!));
  want[path] = Math.max(want[path], things.length);
  return { ...out, things, next: things.length < out.things.length ? "more" : out.next };
}
/** A number as a text that sorts in the same way. */
const digits = (id: number | string) => String(id).replace(/\D/g, "").padStart(19, "0");
const HANDLED = "handled?";
/** What a rule decided without the person, the newest first. An action that waits can start while the page is open. */
export function handled(): Live<HandledPage> {
  end[HANDLED] = undefined;
  return live(HANDLED, 10 * SECOND, async () => {
    const { things, next } = await down<HandledAction>(HANDLED, (a) => digits(a.id), (url) => get<HandledPage>(url).then((p) => ({ things: p.actions, next: p.next })));
    return { count: things.length, actions: things, next };
  });
}
const KEPT = "brief/hidden?";
/** The things that the rules keep out of the brief, the newest first. `count` is the count of all of them. */
export function kept(): Live<Items & { count: number }> {
  end[KEPT] = undefined;
  return live(KEPT, 10 * SECOND, async () => {
    const duplicates: Items["duplicates"] = {};
    let count = 0;
    const { things, next } = await down<Item>(KEPT, (last) => `${last.created} ${digits(last.id)}`, (url) => get<Items & { count: number }>(url).then((p) => ((count = p.count), Object.assign(duplicates, p.duplicates), { things: p.items, next: p.next })));
    return { items: things, next, duplicates, count };
  });
}
/** Read one part more of a list that has more. */
export function more(list: Live<unknown>): Promise<void> {
  want[list.path] = (want[list.path] ?? PART) + PART;
  end[list.path] = undefined;
  return list.again();
}
const BOX = "outbox?";
/**
 * The mails that wait to leave. The engine gives the oldest first, and the one that leaves in this minute can be the last. So while
 * sending is on, this reads all of them. While it is off, no mail leaves, and they come in parts.
 */
export const box = (): Live<Outbox> =>
  live(BOX, 5 * SECOND, async () => {
    let page: Outbox | undefined;
    const { things, next } = await first<OutboxSend>(BOX, () => !!page?.sending.on, async (url) => ((page = await get<Outbox>(url)), { things: page.sends, next: page.next }));
    // When sending goes off, the mails that the person saw stay in the answer.
    want[BOX] = Math.max(want[BOX], things.length);
    return { ...page!, sends: things, next };
  });
export const requests = (): Live<Change[]> => source("changes", 10 * SECOND);
/** The brief counts the mails to check. */
export const brief = (): Live<Brief> => source("brief");
export const hidden = (): Live<{ count: number }> => live("brief/hidden?limit=1", 10 * SECOND);

/** The time of now, each `every` ms. */
export function clock(every: () => number): { readonly now: Date } {
  let now = $state.raw(new Date());
  $effect(() => {
    const timer = setInterval(() => (now = new Date()), every());
    return () => clearInterval(timer);
  });
  return { get now() { return now; } };
}

const AWAY = 300 * SECOND;
/** A list that does not answer holds the others back for this time. */
const LATE = 5 * SECOND;
/**
 * The groups that the person sees. They are the newest ones until the first answer of each of `lists` is there, and then each
 * row keeps its place (`hold`). A press on the button, or a person who comes back after 5 minutes, brings the new things in.
 * A new day does it too, because each title of a day has other words then. Both show the list of before until each of
 * `lists` answered again, so the rows move one time.
 */
export class Steady {
  #now: () => Group[];
  #lists: Live<unknown>[];
  #cut: (id: string, group: string) => boolean;
  #from = $state.raw<number[]>([]);
  #shown = $state.raw<Group[] | null>(null);
  /** A new list comes in as soon as each of `lists` answered. */
  #due = $state(true);
  #timer: ReturnType<typeof setTimeout> | undefined;
  #seen = $derived.by(() => {
    if (!this.#shown) return { groups: this.#now(), news: 0, moved: 0 };
    const held = hold(this.#shown, this.#now(), this.#cut);
    return this.#due ? { ...held, news: 0, moved: 0 } : held;
  });

  constructor(lists: Live<unknown>[], time: { readonly now: Date }, now: () => Group[], cut: (id: string, group: string) => boolean = () => false) {
    this.#lists = lists;
    this.#now = now;
    this.#cut = cut;
    untrack(() => this.#wait());
    const today = $derived(shortDay(time.now.toISOString()));
    let was = untrack(() => today);
    $effect(() => {
      if (today !== was) untrack(() => this.#wait());
      was = today;
    });
    $effect(() => {
      if (this.#due && lists.every((list, n) => list.reads > this.#from[n])) untrack(() => this.#take());
    });
    $effect(() => () => clearTimeout(this.#timer));
    $effect(() => {
      let left = 0;
      const look = () => {
        if (document.visibilityState !== "visible") left = Date.now();
        else if (left && Date.now() - left >= AWAY) this.#wait();
      };
      document.addEventListener("visibilitychange", look);
      return () => document.removeEventListener("visibilitychange", look);
    });
  }

  /** Show each thing at its place of now as soon as each list answered again. */
  #wait(): void {
    this.#from = this.#lists.map((list) => list.reads);
    this.#due = true;
    clearTimeout(this.#timer);
    if (this.#shown) this.#timer = setTimeout(() => this.#take(), LATE);
  }
  #take(): void {
    clearTimeout(this.#timer);
    this.#due = false;
    this.#shown = this.#now();
  }

  get groups(): Group[] {
    return this.#seen.groups;
  }
  /** How many new things wait for a press. */
  get news(): number {
    return this.#seen.news;
  }
  /** How many things have another group than the one where they stand. */
  get moved(): number {
    return this.#seen.moved;
  }
  /** Each thing of now stands at its place. Only then can the list say that it has nothing. */
  get current(): boolean {
    return !this.news && !this.moved;
  }
  /** The list has no row, and each of `lists` answered. */
  get empty(): boolean {
    return this.#lists.every((list) => list.data !== undefined) && this.groups.every((g) => !g.things.length);
  }
  /** The rows of the group `name`. */
  of(name: string): Group["things"] {
    return this.groups.find((g) => g.name === name)?.things ?? [];
  }
  /** The way from one thing to the next in the group of the open page (`walks`). `name`: the title that the group has on the screen. */
  lane(name: (group: string) => string = (group) => group): Lane | undefined {
    const group = this.groups.find((g) => g.things.some((t) => t.id === nav.page));
    return group && { pages: group.things.filter((t) => !t.calm || t.id === nav.page).map((t) => t.id), name: name(group.name) };
  }
  /** Bring the new things in. */
  show = (): void => change(() => this.#take());
  /** Read one part more of a list, and show it. The rows that are there stay. */
  more = async (list: Live<unknown>): Promise<void> => {
    await more(list);
    this.show();
  };
}
