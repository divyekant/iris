// What a view reads from the engine. A page shows at once what it showed the last time, then the
// answer of now. The reads and the writes of one thing run in one queue, so a late answer never
// puts back an older state (docs/specs/2026-12-25-new-look.md, "Side by side until the switch").
import { get, own } from "../api";
import { change } from "./motion";

export class Live<T> {
  /** The last answer, or undefined before the first one. */
  data = $state.raw<T>();
  /** Why the last read failed, in words for the person. The data stays. Empty when the frame shows the reason. */
  error = $state("");
  /** The HTTP status of the last failed read. 404: the engine does not have this thing. */
  status = $state(0);
  /** False until a read ended, in success or not. */
  ready = $state(false);
  /** How many reads ended, in success or not. A list knows from it that it shows an answer of now. */
  reads = $state(0);
  /** The count of the components that show it now. */
  users = 0;

  #chain: Promise<unknown> = Promise.resolve();
  #waits = 0;

  constructor(readonly path: string, readonly read: () => Promise<T> = () => get<T>(path)) {}

  /** Run one step after all steps before it. Its answer shows before the next step starts. */
  #step<R>(work: () => Promise<R>): Promise<R> {
    this.#waits++;
    const step = this.#chain.then(work).finally(() => this.#waits--);
    this.#chain = step.catch(() => {});
    return step;
  }

  #good(): void {
    this.error = "";
    this.status = 0;
    this.ready = true;
  }

  /** Read again. It never throws: `error` says what is wrong. */
  again(): Promise<void> {
    return this.#step(async () => {
      try {
        const next = await this.read();
        // The same answer moves nothing and draws nothing.
        if (JSON.stringify(next) !== JSON.stringify(this.data)) this.data === undefined ? (this.data = next) : change(() => (this.data = next));
        this.#good();
      } catch (e) {
        this.status = (e as { status?: number }).status ?? 0;
        this.error = own(e);
      }
      this.ready = true;
      this.reads++;
    });
  }

  /** A read by the clock. It does nothing while another step runs or waits. */
  tick(): void {
    if (!this.#waits) void this.again();
  }

  /**
   * Change this thing. `work` sends the change, and gives the new state if the engine answers with it.
   * With no new state, a read follows. A failed change reads too, because the engine can have it, and
   * then throws: use `wrote` of `api.ts` for the words.
   */
  async write(work: () => Promise<T | void>): Promise<void> {
    const sent = this.#step(async () => {
      const next = await work();
      // The new state is an answer of now, so an old failure is over.
      if (next !== undefined) (change(() => (this.data = next)), this.#good());
      return next;
    });
    await sent.then((next) => (next === undefined ? this.again() : undefined), () => this.again());
    await sent;
  }
}

// The last things that the person saw. A small number, because memory comes first.
const KEEP = 24;
const kept = new Map<string, Live<unknown>>();

/**
 * Read `path` for a component, now and each `every` ms while the component is there (0: only now).
 * `read` is for an answer that needs more than one request.
 */
export function live<T>(path: string, every = 0, read?: () => Promise<T>): Live<T> {
  const thing = (kept.get(path) as Live<T> | undefined) ?? new Live<T>(path, read);
  // The newest is at the end. What nobody shows goes away first, and what a component shows stays, so
  // that one thing never has two queues.
  kept.delete(path);
  kept.set(path, thing as Live<unknown>);
  for (const [old, { users }] of kept) if (kept.size > KEEP && old !== path && !users) kept.delete(old);
  $effect(() => {
    thing.users++;
    void thing.again();
    // A page that nobody sees reads nothing. It reads again when the person comes back.
    const seen = () => document.visibilityState === "visible" && thing.tick();
    const timer = every ? setInterval(seen, every) : undefined;
    if (every) document.addEventListener("visibilitychange", seen);
    return () => {
      thing.users--;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  });
  return thing;
}

/** Forget each answer, for example after another sign-in. */
export const forget = (): void => kept.clear();
