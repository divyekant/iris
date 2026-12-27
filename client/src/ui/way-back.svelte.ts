// "Take it back": the way back of a decision, for the list "What you decided" and for the page of the thing (issue 1476).
// The engine says for each decision if there is a way back, and gives the call. So nothing here guesses.
import { untrack } from "svelte";
import { barred, get, own, quick, silence, type Decided, type DecisionPage, type LedgerEntry } from "../api";
import { before, entryOf, nameOf, outcome, pageOf, refusal, wayOf, words, type Press } from "./decided";
import { forgo } from "./hold.svelte.ts";
import { BACK, live, moment, wake } from "./load.svelte.ts";
import { change } from "./motion";
import type { Step } from "./parts/types";
import { unsettle } from "./settled.svelte.ts";
import { patient } from "./sources";

/** The last press on each decision, by its name (`nameOf`). It stays when the list or the page closes. */
export const presses: Record<string, Press> = $state({});

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The decisions that `fits` takes, the newest first. The read stops at those from before `since`. */
async function decisions(fits: (d: Decided) => boolean, since: string): Promise<Decided[]> {
  const out: Decided[] = [];
  for (let next: string | null = ""; next !== null; ) {
    const page: DecisionPage = await get<DecisionPage>(`decisions?limit=200${next && `&after=${encodeURIComponent(next)}`}`);
    out.push(...page.decisions.filter(fits));
    const last = page.decisions.at(-1);
    next = last && !before(last, since) ? page.next : null;
  }
  return out;
}

/** The engine took a change of a thing. It undoes that at its next step, so the thing is back a moment later. */
async function applied(d: Decided): Promise<boolean> {
  for (let i = 0; i < 10; i++) {
    const { state } = await get<LedgerEntry>(`ledger/${entryOf(d)}`).catch(() => ({ state: "" }));
    if (state === "undone") return true;
    await wait(1000);
  }
  return false;
}

/** What the engine has of `d` after a press with no sure answer. For a change of a thing, `runs` says that the engine has the undo. */
async function found(d: Decided): Promise<"runs" | ReturnType<typeof outcome>> {
  if (d.kind === "item") {
    const { state, undo_open } = await get<LedgerEntry>(`ledger/${entryOf(d)}`);
    if (state === "undone" || undo_open) return "runs";
  }
  return outcome(d, await decisions((x) => words(x) === words(d), d.at));
}

/** Send the call, and say how it ended. A failure throws the error of the engine, for the row of the brief. */
async function send(d: Decided, press: Press): Promise<void> {
  const ends = (state: Press["state"], why = "") => change(() => void Object.assign(press, { state, why, since: moment() }));
  try {
    await quick(d.undo!.path.replace(/^\/api\//, ""), d.undo!.body ?? {});
  } catch (e) {
    const { status = 500 } = e as { status?: number };
    if (status < 500 && !barred(e)) {
      ends("no", refusal(own(e)));
      throw e;
    }
    const now = await found(d).catch(() => undefined);
    if (now === "gone" || now === "done") return ends(now);
    if (now !== "runs") {
      if (now === "no") ends("no", "Iris got no answer from its engine, and this has no way back now.");
      // The frame says that Iris does not answer.
      else ends("lost", now ? "Iris got no answer from its engine, and did not take this back. Try again." : silence(e) || status >= 500 ? "Iris does not know if it took this back. Try again." : "");
      throw e;
    }
  }
  if (d.kind === "item") {
    ends("runs");
    if (!(await applied(d))) return;
  }
  ends("done");
}

/**
 * Take back the decision `d`. Gives true when the decision does not stand any more. It never throws: `presses` says why it failed.
 * The thing is at its place in the brief again, and each step of this window that ended with the decision can run again.
 */
export async function takeBack(d: Decided): Promise<boolean> {
  const row = nameOf(d);
  if (!d.undo || presses[row]?.state === "goes") return false;
  change(() => void (presses[row] = { state: "goes", way: wayOf(d), why: "", since: 0 }));
  const page = pageOf(d, true);
  const work = send(d, presses[row]);
  if (page) unsettle(page, work);
  const ok = await work.then(() => true, () => false);
  // The open page has the thing of now first. Only then it forgets the answer, so it never shows a state between the two.
  await patient(wake());
  if (ok && d.kind === "topic") [`make/${d.id}`, `no/${d.id}`].forEach(forgo);
  if (ok && d.kind === "rule") forgo(page);
  return ok;
}

/**
 * The way back on the page of a thing: "Take it back" for its decisions that `fits` takes. `since` is the time of the oldest one, as the
 * page knows it, and "" when the thing has none. One answer to a long request is more than one decision, and one press takes back all.
 * `then` reads the page again. Call it while the page starts.
 */
export function wayBack(id: string, fits: (d: Decided) => boolean, since: () => string, then: () => unknown): { readonly step?: Step; readonly why: string } {
  const list = live<Decided[]>(`decisions/${id}`, () => (since() ? BACK : undefined), () => decisions((d) => d.id === id && fits(d), since()));
  let was = untrack(since);
  $effect(() => {
    const now = since();
    // The first read comes from `live`.
    if (now && was && now !== was) untrack(() => void list.again());
    was = now;
  });
  const all = $derived(since() ? (list.data ?? []).filter((d) => !before(d, since())) : []);
  const can = $derived(all.filter((d) => d.undo && !(["no", "done", "runs", "gone"].includes(presses[nameOf(d)]?.state) && presses[nameOf(d)].way === wayOf(d))));
  const busy = $derived(all.some((d) => presses[nameOf(d)]?.state === "goes"));
  // The last decision that this page took back. The list of now can be without it, or without its way back.
  let last = $state("");
  async function act() {
    // Each decision has its own call. After a refusal, the others stay, and the page says why.
    for (const d of can) {
      last = nameOf(d);
      if (!(await takeBack(d))) break;
    }
    await Promise.all([list.again(), then()]);
  }
  return {
    get step() {
      return can.length ? { label: "Take it back", busy: busy ? "One moment" : "", act: () => void act() } : undefined;
    },
    get why() {
      return presses[last]?.why ?? "";
    },
  };
}
