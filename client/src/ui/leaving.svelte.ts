// A mail that leaves: Iris holds it for one minute, and you can stop it in that time
// (docs/specs/2026-11-17-held-outbox.md). The clock of the engine decides, not this one.
import { loadOutbox, own, post, type Outbox, type Status } from "../api";
import { PROVIDER } from "../format";
import { stopState } from "../stop.svelte.ts";
import { change } from "./motion";
import { live } from "./load.svelte.ts";

const MINUTE = 60_000;
/** The words of the time that is left, how much of it is left (1 to 0, so the line gets shorter), and the command that lets the mail go. */
export type Left = { note: string; part?: number; command?: string };

/** Why Iris makes no change at all, also no send: you stopped it, or it only looks. Call it while a component starts. `every`: the ms between two reads, because another window or the command can change it. */
export function halted(every = 5000): { readonly why: "" | "stopped" | "looks" } {
  const status = live<Status>("status", every);
  return { get why() { return stopState.stopped ? "stopped" : status.data?.mode === "observe" ? "looks" : ""; } };
}

/** What a mail of the Outbox does now. `halt`: why Iris makes no change at all. */
export function left(box: Outbox, draft: string, now: number, halt = ""): Left | null {
  const send = box.sends.find((s) => s.draft === draft);
  return send ? wait({ sending: box.sending.on, bcc_check: send.bcc_check, leaves: send.leaves }, now, halt) : null;
}
/** The same for one mail. Each page that shows a mail that leaves has these words. */
export function wait(send: { sending: boolean; bcc_check?: string | null; leaves: string | null }, now: number, halt = ""): Left {
  if (halt === "stopped") return { note: "Waits until you press Resume" };
  if (halt === "looks") return { note: "Waits until you choose “Follow my rules”" };
  if (!send.sending) return { note: "Waits, because sending is off", command: "iris sending on" };
  if (send.bcc_check) return { note: `Waits, because Iris did not check yet that ${PROVIDER[send.bcc_check] ?? send.bcc_check} hides Bcc`, command: "iris sending bcc-test" };
  const ms = send.leaves ? Date.parse(send.leaves) - now : 0;
  if (!(ms > 0)) return { note: "Leaves now", part: 0 };
  // The clock of this computer can be a little behind the engine.
  const sec = Math.min(Math.ceil(ms / 1000), 60);
  return { note: `Leaves in ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`, part: Math.min(1, ms / MINUTE) };
}

/** The Outbox with all its pages, for each page that shows a mail that leaves. */
export const outbox = () => live<Outbox>("outbox/all", 5000, loadOutbox);

// A stop goes on when its page closes, so its state is here. `taken`: the engine sends the mail now.
// `of`: when you approved this send. A mail that did not leave can get a new approval, and that send can be stopped again.
type Stop = { of?: string; busy?: true; taken?: true; wrong?: string };
const stops: Record<string, Stop> = $state({});

/** The mail `draft` in the Outbox. Call it while a component starts. `ended` runs after the engine answered a stop. */
export function leaving(draft: string, halt: () => string, ended: () => unknown = () => {}) {
  const box = outbox();
  let now = $state(Date.now());
  // An Outbox from before the approval does not have this mail. Only a read from now on says that it is gone.
  let fresh = $state(false);
  $effect(() => {
    void box.again().then(() => (fresh = !box.error));
    const clock = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(clock);
  });
  const it = $derived(box.data ? left(box.data, draft, now, halt()) : null);
  const send = $derived(box.data?.sends.find((s) => s.draft === draft));
  const mine = $derived.by((): Stop => {
    const last = stops[draft];
    return last && (!send || send.approved === last.of) ? last : {};
  });
  return {
    get left(): Left { return mine.taken ? { note: "Leaves now" } : (it ?? { note: fresh ? "Leaves now" : "" }); },
    /** False when the engine took the mail. */
    get can(): boolean { return !!it && !mine.taken; },
    get busy(): boolean { return !!mine.busy; },
    get wrong(): string { return mine.wrong ?? ""; },
    async stop(): Promise<void> {
      if (mine.busy) return;
      const of = send?.approved;
      const set = (next: Stop) => change(() => void (stops[draft] = { ...next, of }));
      set({ busy: true });
      let next: Stop = {};
      try {
        await post(`outbox/${encodeURIComponent(draft)}/cancel`, {});
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 409) next = { taken: true, wrong: "The mail leaves now. Nobody can stop it any more." };
        // A 404: another window stopped it, or it left. The page reads which one.
        else if (status !== 404) next = { wrong: own(e) || "Iris got no answer, so the mail can still leave. Press “Stop it” again." };
      }
      await Promise.all([box.again(), ended()]);
      set(next);
    },
  };
}
