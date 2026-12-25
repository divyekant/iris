// What Activity reads from the engine, and the list that stays in its place while the person looks at it (card R6-39).
import { untrack } from "svelte";
import { get, loadOutbox, type Job, type JobPage, type JobSession, type LedgerEntry, type LedgerPage, type Outbox } from "../api";
import { hold, type Group } from "./activity";
import type { Change } from "./brief";
import { live, type Live } from "./load.svelte.ts";
import { change } from "./motion";
import { nav } from "./nav.svelte.ts";
import { READ } from "./read";
import { shortDay } from "./say";
import type { Lane } from "./walk.svelte.ts";

const SECOND = 1000;
/** A list of the engine is long, so it comes in parts. A press on "Show more" asks for one part more. */
const PART = 50;
const want: Record<string, number> = {};

type Part<T> = { things: T[]; next: string | null; sessions?: Record<string, JobSession | null> };
/** The first things of `path`: as many as the person asked for. */
async function first<T>(path: string, all: boolean, read: (url: string) => Promise<Part<T>>): Promise<Part<T>> {
  let out: Part<T> = { things: [], next: "" };
  for (let left = all ? 200 : (want[path] ??= PART); out.next !== null && left > 0; left = all ? 200 : want[path] - out.things.length) {
    const part = await read(`${path}limit=${Math.min(200, left)}${out.next && `&after=${encodeURIComponent(out.next)}`}`);
    out = { things: [...out.things, ...part.things], next: part.next, sessions: { ...out.sessions, ...part.sessions } };
  }
  return out;
}

const JOBS = (state: string) => `jobs?state=${state}&`;
/** The jobs, the newest first. Of those that go on, all of them: the most urgent one can be old. */
export const jobsOf = (state: "open" | "done"): Live<JobPage> =>
  live(JOBS(state), 10 * SECOND, async () => {
    const { things, next, sessions } = await first<Job>(JOBS(state), state === "open", (url) => get<JobPage>(url).then((p) => ({ things: p.jobs, next: p.next, sessions: p.sessions })));
    return { jobs: things, next, sessions };
  });
const LEDGER = "ledger?";
/** What happened, the newest first. */
export const ledger = (): Live<LedgerPage> =>
  live(LEDGER, 10 * SECOND, async () => {
    const { things, next } = await first<LedgerEntry>(LEDGER, false, (url) => get<LedgerPage>(url).then((p) => ({ things: p.entries, next: p.next })));
    return { entries: things, next };
  });
/** Read one part more of a list that has more. */
export function more(list: Live<unknown>): Promise<void> {
  want[list.path] = (want[list.path] ?? PART) + PART;
  return list.again();
}
export const box = (): Live<Outbox> => live("outbox", 5 * SECOND, loadOutbox);
export const requests = (): Live<Change[]> => live("changesets", 10 * SECOND, READ.changes);
export const hidden = (): Live<{ count: number }> => live("brief/hidden?limit=1", 60 * SECOND);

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
/**
 * The groups that the person sees. They are the newest ones until the first answer of each of `lists` is there, and then each
 * row keeps its place (`hold`). A press on the button, or a person who comes back after 5 minutes, brings the new things in.
 * A new day does it too, because each title of a day has other words then.
 */
export class Steady {
  #now: () => Group[];
  #lists: Live<unknown>[];
  #cut: (id: string, group: string) => boolean;
  #from = $state.raw<number[]>([]);
  #shown = $state.raw<Group[] | null>(null);
  #seen = $derived.by(() => (this.#shown ? hold(this.#shown, this.#now(), this.#cut) : { groups: this.#now(), news: 0, moved: 0 }));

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
      if (!this.#shown && lists.every((list, n) => list.reads > this.#from[n])) this.#shown = this.#now();
    });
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

  /** Show each thing at its place of now, until the next answer of each list. */
  #wait(): void {
    this.#from = this.#lists.map((list) => list.reads);
    this.#shown = null;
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
  show = (): void => change(() => (this.#shown = this.#now()));
  /** Read one part more of a list, and show it. The rows that are there stay. */
  more = async (list: Live<unknown>): Promise<void> => {
    await more(list);
    this.show();
  };
}
