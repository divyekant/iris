// If all agent work is stopped, and the two steps Stop and Resume (card R4-11). Both looks use it.
import { barred, get as read, post, own } from "./api";

type Answer = { stopped: boolean; since: string | null; live?: number; busy?: boolean; resumed?: boolean };
type Shared = { stopped: boolean; since: string | null; live: number; busy: boolean; known: boolean; problem: string; seen: boolean; busyAction: "" | "stop" | "resume"; note: string; error: string };
/**
 * One state for the button and the band. Only a read of GET /api/stop sets
 * it. `known` is true only when no Stop or Resume is open and the newest
 * read agrees with the last action that the person asked for. `problem`:
 * why the newest read got no answer from the engine. `seen` is false until
 * the first good read: before it, `stopped` says nothing.
 */
export const stopState: Shared = $state({ stopped: false, since: null, live: 0, busy: false, known: true, problem: "", seen: false, busyAction: "", note: "", error: "" });

// The number of the newest read. Only the newest read changes the state.
let newest = 0;
let last: Promise<void> | undefined;
// The count of Stop and Resume requests with no answer yet. A write can
// commit before its answer comes, so while one is open nothing is known.
let open = 0;
// The last action that the person asked for, until a read shows it. A
// failed action can still commit after a read, so it stays until then.
let wanted: "" | "stop" | "resume" = "";

function show(n: number, a: Answer) {
  if (n !== newest) return;
  const known = open === 0 && (!wanted || a.stopped === (wanted === "stop"));
  if (known) wanted = "";
  Object.assign(stopState, { stopped: a.stopped, since: a.since, live: a.stopped ? (a.live ?? 0) : 0, busy: a.stopped && !!a.busy, known, problem: "", seen: true });
  if (known) stopState.error = "";
}

/** Read the state from the engine. With no answer, the state is not known. It ends when no newer read is open. */
export async function reread() {
  const n = ++newest;
  last = read<Answer>("stop").then(
    (a) => show(n, a),
    (e) => {
      // The access state shows the failure of the engine above each view.
      if (n === newest) Object.assign(stopState, { known: false, problem: barred(e) });
    },
  );
  // Another part of the page can read it at the same time. Only the newest read says the state.
  for (let end; end !== last; ) await (end = last);
}

/** The action to try again while the state is not known. */
export function pending(): "" | "stop" | "resume" {
  return wanted;
}

/**
 * Read the state again every `every` ms while the tab shows, so a stop or a resume at the
 * terminal shows in an open tab (issue 589). One small read for each interval. Gives the
 * function that ends it.
 */
export function watch(every = 30_000): () => void {
  const timer = setInterval(() => {
    if (globalThis.document?.visibilityState !== "hidden") void refresh();
  }, every);
  return () => clearInterval(timer);
}

/** Read the state again: at start, at each new view and when the tab comes back. */
export async function refresh() {
  // An open Stop or Resume reads the state when it ends.
  if (open > 0) return;
  await reread();
}

/**
 * Stop all agent work, or resume it. A Stop can start while a Resume is
 * open, because a stop must always be possible. A Resume starts only when
 * nothing is open.
 */
export async function act(kind: "stop" | "resume") {
  if (open > 0 && (kind === "resume" || wanted === "stop")) return;
  wanted = kind;
  open++;
  newest++; // A read that is open now is older than this action.
  Object.assign(stopState, { known: false, busyAction: kind, error: "", note: "" });
  let resumed = false;
  try {
    const a = await post<Answer>(kind, {});
    resumed = kind === "resume" && !!a.resumed;
  } catch (e) {
    if (wanted === kind) {
      stopState.error = own(e) || (kind === "stop" ? "Iris did not answer the Stop. Try again, or run iris stop at the terminal." : "Iris did not answer the Resume. Try again.");
    }
  }
  open--;
  if (open > 0) return;
  stopState.busyAction = "";
  await reread();
  // Only a real resume starts a new hold of each held send.
  if (resumed && stopState.known && !stopState.stopped) stopState.note = "Iris runs again. Each held send waits a full minute before it leaves.";
}
