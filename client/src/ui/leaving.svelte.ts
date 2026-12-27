// A mail that leaves: Iris holds it for one minute, and you can stop it in that time
// (docs/specs/2026-11-17-held-outbox.md). The clock of the engine decides, not this one.
import { untrack } from "svelte";
import { access, iris } from "../access.svelte.ts";
import { loadOutbox, own, post, type MailAccount, type Outbox } from "../api";
import { PROVIDER } from "../format";
import { stopState } from "../stop.svelte.ts";
import { change } from "./motion";
import { live, moment, type Live } from "./load.svelte.ts";
import { source } from "./sources";

const MINUTE = 60_000;
/** The words for a mail that leaves by itself, where no time shows. */
export const SOON = "Leaves soon";
/**
 * The words of the time that is left, how much of it is left (1 to 0, so the line gets shorter), and the command that lets the mail go.
 * `also`: what this mail waits for too, when Iris is stopped or only looks. It still waits for this when Iris goes on (issue 1464).
 */
export type Left = { note: string; part?: number; command?: string; also?: Left };

/** Why Iris makes no change at all, also no send: you stopped it, or it only looks. */
const why = (): "" | "stopped" | "looks" => (stopState.stopped ? "stopped" : access.looks ? "looks" : "");
/** What each mail waits for then. */
export const HELD: Record<string, string> = { stopped: "Waits until you press Resume", looks: "Waits until you choose “Follow my rules”" };
/** Why a mail shows no time: the same reasons, or `again`. Then Iris goes on and the mail leaves soon, but the page does not have its new time yet. */
export type Halt = "" | "stopped" | "looks" | "again";

// The `moment` when Iris went on. Resume gives each mail a new minute, so an answer from before it has a time that is over.
// This runs without a page, because a page that opens later can start with such an answer.
let on = $state(0);
$effect.root(() => {
  let was = "";
  $effect.pre(() => {
    const now = why();
    if (was && !now) on = moment();
    was = now;
  });
});
const old = (of?: Live<unknown>): boolean => of?.data !== undefined && of.since < on;

/**
 * Why Iris makes no change now (`why`), and why a mail in `of` shows no time (`clock`). Call it while a component starts.
 * `every`: the ms between two reads of the mode, because another window or the command can change it.
 */
export function halted(of: () => Live<unknown> | undefined = () => undefined, every = 5000): { readonly why: "" | "stopped" | "looks"; readonly clock: Halt } {
  source("status", every);
  // A read by the clock comes later, or it can be one that started before. So the page reads until its times are from now.
  $effect(() => {
    if (old(of())) void untrack(() => of()?.again());
  });
  return { get why() { return why(); }, get clock() { return why() || (old(of()) ? "again" : ""); } };
}

/** What a mail of the Outbox does now. `halt`: why it shows no time. */
export function left(box: Outbox, draft: string, now: number, halt = ""): Left | null {
  const send = box.sends.find((s) => s.draft === draft);
  return send ? wait({ ...send, sending: box.sending.on }, now, halt) : null;
}
/** Why no mail leaves from an account in this state. The title of a group has these words, so they name no address. */
const FROM: Record<string, string> = { read_only: "Waits, because Iris can only read its account", needs_sign_in: "Waits until you sign in again to its account" };
/** The same for the page of a mail, with the way out, or "". */
export const noSend = ({ address, state }: { address?: string; state?: string | null }): string =>
  state === "read_only" ? `Iris can read ${address}, but it cannot send from it. To let it send, run ${iris("account add client.json --write")} on the machine that runs Iris, and sign in again.`
  : state === "needs_sign_in" ? `Iris cannot send from ${address} until you sign in again. Settings shows how.` : "";
/** Why each mail waits while sending is off. */
export const OFF = "Waits, because sending is off";
/** The same for one mail. Each page that shows a mail that leaves has these words. */
export function wait(send: { sending: boolean; account?: MailAccount | null; bcc_check?: string | null; leaves: string | null }, now: number, halt = ""): Left {
  if (HELD[halt]) {
    const own = wait(send, now, "again");
    return { note: HELD[halt], ...(own.note !== SOON && { also: own }) };
  }
  // Sending can be off too. To turn it on does not help this mail, so its account comes first.
  if (send.account?.state) return { note: FROM[send.account.state] };
  if (!send.sending) return { note: OFF, command: iris("sending on") };
  if (send.bcc_check) return { note: `Waits, because Iris did not check yet that ${PROVIDER[send.bcc_check] ?? send.bcc_check} hides Bcc`, command: iris("sending bcc-test") };
  if (halt === "again") return { note: SOON };
  const ms = send.leaves ? Date.parse(send.leaves) - now : 0;
  if (!(ms > 0)) return { note: "Leaves now", part: 0 };
  // The clock of this computer can be a little behind the engine.
  const sec = Math.min(Math.ceil(ms / 1000), 60);
  return { note: `Leaves in ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`, part: Math.min(1, ms / MINUTE) };
}

/** "It also waits, because sending is off.", or "". */
export const also = (left?: Left): string => (left?.also ? `It also ${left.also.note.replace("W", "w")}.` : "");

/** The Outbox with all its pages, for each page that shows a mail that leaves. */
export const outbox = () => live<Outbox>("outbox/all", 5000, loadOutbox);

// A stop goes on when its page closes, so its state is here. `taken`: the engine sends the mail now.
// `of`: when you approved this send. A mail that did not leave can get a new approval, and that send can be stopped again.
type Stop = { of?: string; busy?: true; taken?: true; wrong?: string };
const stops: Record<string, Stop> = $state({});

/** The mail `draft` in the Outbox. Call it while a component starts. `ended` runs after the engine answered a stop. */
export function leaving(draft: string, ended: () => unknown = () => {}) {
  const box = outbox();
  const halt = halted(() => box);
  let now = $state(Date.now());
  // An Outbox from before the approval does not have this mail. Only a read from now on says that it is gone.
  let fresh = $state(false);
  $effect(() => {
    void box.again().then(() => (fresh = !box.error));
    const clock = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(clock);
  });
  const it = $derived(box.data ? left(box.data, draft, now, halt.clock) : null);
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
