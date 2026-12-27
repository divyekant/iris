// What a view reads from the engine. A page shows at once what it showed the last time, then the
// answer of now. The reads and the writes of one thing run in one queue, so a late answer never
// puts back an older state (docs/specs/2026-12-25-new-look.md, "Side by side until the switch").
import { SvelteSet } from "svelte/reactivity";
import { get, own, silence } from "../api";
import { change } from "./motion";

let moments = 0;
/** A number for now. It is higher than each one before. */
export const moment = (): number => ++moments;

// The things that the person sees now, and whose last read got no answer.
const lost = new SvelteSet<Live<unknown>>();
/** The last read of a thing on this page got no answer. */
export const lacks = (): boolean => lost.size > 0;

export class Live<T> {
  /** The last answer, or undefined before the first one. */
  data = $state.raw<T>();
  /** The last read failed, so `data` can be old. */
  failed = $state(false);
  /** Why the last read failed, in words for the person. The data stays. Empty when the frame shows the reason. */
  error = $state("");
  /** The HTTP status of the last failed read. 404: the engine does not have this thing. */
  status = $state(0);
  /** False until a read ended, in success or not. */
  ready = $state(false);
  /** How many reads ended, in success or not. A list knows from it that it shows an answer of now. */
  reads = $state(0);
  /** The `moment` when the read or the write of `data` started. */
  since = $state(0);
  /** The `moment` when that read or write ended. What came later is not in `data`. */
  came = $state(0);
  /** The count of the components that show it now. */
  users = 0;
  /** How many of them read it now. A component with no time reads nothing. */
  readers = 0;

  #chain: Promise<unknown> = Promise.resolve();
  #waits = 0;

  constructor(readonly path: string, public read: () => Promise<T> = () => get<T>(path)) {}

  /** Run one step after all steps before it. Its answer shows before the next step starts. */
  #step<R>(work: (from: number) => Promise<R>): Promise<R> {
    this.#waits++;
    const step = this.#chain.then(() => work(moment())).finally(() => this.#waits--);
    this.#chain = step.catch(() => {});
    return step;
  }

  /** `next` is the answer of a step that started at `from`. */
  #good(next: T | null, from: number): void {
    // `post` and `get` give null for an answer that nobody can read, such as one that was cut. It says nothing about the
    // thing, so it is a failure and never the state.
    if (next === null) throw new Error("Iris got an answer that it cannot read. Try again.");
    const put = () => ((this.data = next), (this.since = from));
    this.came = moment();
    // The same answer moves nothing and draws nothing.
    if (JSON.stringify(next) === JSON.stringify(this.data)) this.since = from;
    else this.data === undefined ? put() : change(put);
    this.error = "";
    this.failed = false;
    this.status = 0;
    this.ready = true;
  }

  /** Read again. It never throws: `error` says what is wrong. */
  again(): Promise<void> {
    return this.#step((from) => this.#load(from));
  }

  async #load(from: number): Promise<void> {
    let silent = false;
    try {
      this.#good(await this.read(), from);
    } catch (e) {
      silent = silence(e);
      this.status = (e as { status?: number }).status ?? 0;
      this.error = own(e);
      this.failed = true;
      this.ready = true;
    }
    if (silent && this.readers) lost.add(this as Live<unknown>);
    else lost.delete(this as Live<unknown>);
    this.reads++;
  }

  /** The end of each step that waits now. */
  quiet(): Promise<unknown> {
    return this.#chain;
  }

  /** A read by the clock. It does nothing while another step runs or waits. It ends with the last step. */
  tick(): Promise<unknown> {
    return this.#waits ? this.quiet() : this.again();
  }

  /**
   * Change this thing. `work` sends the change, and gives the new state if the engine answers with it.
   * With no new state, a read follows. A failed change, or an answer that nobody can read (null), reads too,
   * because the engine can have it, and then throws: use `wrote` of `api.ts` for the words. `did` looks for
   * the change in that read: when no sure answer came and the change is there, nothing failed. Only a 4xx is a
   * sure "no", because the engine keeps a change before it writes its answer. That read belongs to the step of
   * the change, so the change after it starts from the state that the engine has.
   */
  write(work: () => Promise<T | void | null>, did?: (now: T) => boolean): Promise<void> {
    return this.#step(async (from) => {
      let failed: { why: unknown } | undefined;
      try {
        const next = await work();
        // The new state is an answer of now, so an old failure is over.
        if (next !== undefined) return this.#good(next, from);
      } catch (why) {
        failed = { why };
      }
      const then = moment();
      await this.#load(then);
      const { status = 500 } = (failed?.why ?? {}) as { status?: number };
      if (failed && !((status >= 500 || silence(failed.why)) && this.since >= then && did?.(this.data as T))) throw failed.why;
    });
  }
}

// The last things that the person saw. A small number, because memory comes first.
export const KEEP = 24;
const kept = new Map<string, Live<unknown>>();

/**
 * For `every`: read again only when the person comes back to the window (and one time each day). So a list does not move
 * while the person looks at it.
 */
export const BACK = 86_400_000;

/**
 * Read `path` for a component, now and each `every` ms while the component is there (0: only now).
 * `every` can be a function, for a time that changes. While it gives nothing, the component reads nothing.
 * `read` is for an answer that needs more than one request.
 */
export function live<T>(path: string, every: number | (() => number | undefined) = 0, read?: () => Promise<T>): Live<T> {
  const thing = (kept.get(path) as Live<T> | undefined) ?? new Live<T>(path, read);
  // A page that opens again reads in its own way: what the page of before remembered can be old.
  if (read) thing.read = read;
  // The newest is at the end. What nobody shows goes away first, and what a component shows stays, so
  // that one thing never has two queues.
  kept.delete(path);
  kept.set(path, thing as Live<unknown>);
  for (const [old, { users }] of kept) if (kept.size > KEEP && old !== path && !users) kept.delete(old);
  // The same time again is not a new time, so it reads nothing.
  const ms = $derived(typeof every === "function" ? every() : every);
  $effect(() => {
    thing.users++;
    if (ms === undefined) return () => void thing.users--;
    thing.readers++;
    void thing.again();
    // A page that nobody sees reads nothing. It reads again when the person comes back.
    const seen = () => document.visibilityState === "visible" && void thing.tick();
    const timer = ms ? setInterval(seen, ms) : undefined;
    if (ms) document.addEventListener("visibilitychange", seen);
    // Another window can lie over this one, and then the page stays visible.
    if (ms) window.addEventListener("focus", seen);
    return () => {
      thing.users--;
      thing.readers--;
      if (!thing.readers) lost.delete(thing as Live<unknown>);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("focus", seen);
    };
  });
  return thing;
}

/** Read these things again, if somebody saw them before. */
export const again = (...paths: string[]): Promise<unknown> => Promise.all(paths.map((path) => kept.get(path)?.again()));

/** Read each thing again that the person sees now, for example when the engine is there again. It ends when each one is read. */
export const wake = (): Promise<unknown> => Promise.all([...kept.values()].filter((thing) => thing.readers).map((thing) => thing.tick()));

/** The last answer for `path`, if somebody saw it. With `before`: only when its read started before this `moment`. */
export function last(path: string, before = Infinity): unknown {
  const thing = kept.get(path);
  return thing && thing.since < before ? thing.data : undefined;
}

/** Forget each answer, for example after another sign-in. */
export const forget = (): void => kept.clear();
