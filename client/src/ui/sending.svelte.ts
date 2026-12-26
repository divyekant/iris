// One mail that left the hands of the person: what `Leaves.svelte` and the head of a page show of it. `Reply` is one
// from the press on Send on. `Sending` is one that the Outbox has, whoever made it.
import { own, post, type Attachment, type DraftContent, type WriteState } from "../api";
import type { Live } from "./load.svelte.ts";
import { boxes } from "./reply.svelte.ts";

export interface Mailed {
  /** What this mail is, in "Your reply to Dana". */
  readonly kind: string;
  /** The mail, or undefined while there is none. `write` changes with each send. */
  readonly out?: { write: string; to: string[]; body: string; form?: { cc: string[]; bcc?: string[]; files?: Attachment[] } };
  readonly state: WriteState;
  /** The answer of the engine that `state` comes from. */
  readonly live?: Live<unknown>;
  /** The mail left ("yes"), or nobody knows ("maybe"). */
  readonly left?: "yes" | "maybe";
  /** The mail is on its way. */
  readonly going: boolean;
  /** The engine took the mail: nobody can stop it. */
  readonly gone: boolean;
  /** "Stop it" stops this mail now. A mail that Iris still makes, and one that an agent asks for, have another way. */
  readonly canStop: boolean;
  readonly stopping: boolean;
  /** Why the last stop failed. */
  readonly stuck: string;
  stop(): Promise<void>;
  names(list: string[]): string;
}

/** The mail left, or nobody knows. */
export const leftOf = (state: WriteState): "yes" | "maybe" | undefined => (state.state === "sent" ? "yes" : state.state === "stopped" ? state.left : undefined);

/** The person stopped it. The engine says so only in the words of its reason. */
export const byYou = (state: WriteState): boolean => state.state === "stopped" && /^(You stopped|Cancelled in the outbox)/.test(state.reason);

/** One line of words above the title: where the mail is now. */
export function whereabouts({ state, left }: Mailed, halt = ""): string {
  if (left) return left === "yes" ? "You sent this mail" : "Iris does not know if this mail left";
  if (state.state === "stopped") return byYou(state) ? "You stopped this mail" : "This mail did not leave";
  if (state.state === "review") return "This mail waits for your yes";
  return halt || (state.state === "waiting" && (!state.sending || state.bcc_check)) ? "This mail waits" : "This mail leaves soon";
}

export class Sending implements Mailed {
  /** The end of the minute of the send that the engine took. The next send of this draft is another one. */
  #took = $state<string | null>();
  stopping = $state(false);
  stuck = $state("");
  constructor(readonly live: Live<DraftContent>) {}

  readonly #mail = $derived.by(() => this.live.data);
  readonly kind = $derived(this.#mail?.thread ? "reply" : "mail");
  readonly state = $derived<WriteState>(this.#mail?.send ?? { state: "saving" });
  readonly out = $derived(this.#mail?.send ? { write: this.#mail.draft, to: this.#mail.to, body: this.#mail.body, form: { cc: this.#mail.cc, bcc: this.#mail.bcc, files: this.#mail.attachments } } : undefined);
  readonly left = $derived(leftOf(this.state));
  readonly gone = $derived(this.state.state === "waiting" && this.state.leaves_at === this.#took);
  readonly going = $derived(!!this.out && this.state.state !== "stopped" && !this.left);
  // Before the Outbox has the mail, a stop takes back the press on Send. In the review, the answer is "No" there: the
  // change of an agent can hold more than this mail.
  readonly #halt = $derived.by(() => {
    const { state } = this;
    if (state.state === "waiting") return `outbox/${state.draft}/cancel`;
    return state.state === "saving" && state.write ? `changesets/${state.write}/withdraw` : "";
  });
  readonly canStop = $derived(this.going && !this.gone && !!this.#halt);

  names = ([first = "", ...rest]: string[]): string => (!rest.length ? first : `${first} and ${rest.length === 1 ? rest[0] : `${rest.length} others`}`);

  stop = async (): Promise<void> => {
    const { state } = this;
    const path = this.#halt;
    if (this.stopping || !path) return;
    this.stopping = true;
    this.stuck = "";
    try {
      await this.live.write(async () => void (await post(path, {})));
    } catch (e) {
      // 409: the engine sends the mail now, or it sent it. A press that Iris still saved can be in the Outbox by now.
      const now = state.state === "waiting" ? state : this.state;
      if ((e as { status?: number }).status === 409) {
        if (now.state === "waiting") this.#took = now.leaves_at;
      }
      else if (this.going) this.stuck = own(e);
    }
    boxes();
    this.stopping = false;
  };
}
