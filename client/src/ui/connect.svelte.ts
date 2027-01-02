// A sign-in at Google or Microsoft that started in this window (docs/specs/2026-12-27-sign-in-from-the-page.md).
// The provider comes back to the engine, and this page asks the engine how it went. The page never has a token, and it
// forgets the client file after the engine took it.
import { FAR, get, own, post, quick, type Status } from "../api";
import { last, moment, type Live } from "./load.svelte.ts";
import { change } from "./motion";

/** How a sign-in goes (GET /api/sign-ins/{id}). `testing`: Google ends it after 7 days. `account`: also the one that has the address already. */
export type SignIn = {
  state: "waits" | "checks" | "done" | "failed";
  provider: "gmail" | "outlook";
  account: number | null;
  address: string | null;
  testing: boolean;
  why: string | null;
};
/** What a new sign-in is about. An account that is there needs no client: the engine has it. */
export type Ask = { provider: "gmail"; client: string } | { provider: "outlook"; client_id: string; tenant?: string } | { account: number; write?: true };

/** One way in: a new Gmail account, a new Outlook account, or an account that is there. */
export class Door {
  /** The sign-in of now. `url` is the page of the provider. */
  at = $state.raw<{ id: string; url: string }>();
  view = $state.raw<SignIn>();
  /** The start is on its way. */
  busy = $state(false);
  /** The address of the browser is on its way. */
  checks = $state(false);
  /** Why there is no sign-in to open. */
  problem = $state("");
  /** What is wrong with the address of the browser. */
  wrong = $state("");
  /** The `moment` when it ended well. A status that is older does not know it. */
  ended = $state(0);
  #turn = 0;
  /** What it is for: an account that is there, or a new one next to the accounts of before. Never the client: it has a secret. */
  #about: { account?: number; write?: boolean; provider?: string; had?: number[] } = {};

  /**
   * Start a sign-in. The one before it ends, because nobody can open it any more. `ask` can come later (a file that the
   * browser reads): the last start counts, and not the last file.
   */
  async start(ask: Ask | { again: string } | Promise<Ask>): Promise<void> {
    this.drop();
    const turn = this.#turn;
    this.busy = true;
    let again = false;
    try {
      const body = await ask;
      if (turn !== this.#turn) return;
      again = "again" in body;
      if ("account" in body) this.#about = { account: body.account, write: body.write };
      else if ("provider" in body) this.#about = { provider: body.provider, had: (last("status") as Status | undefined)?.accounts.map((a) => a.id) };
      const at = await quick<{ id: string; url: string } | null>("sign-ins", body, FAR);
      // The engine can start it, and its answer comes with a part missing. Without the address nobody can open it.
      if (!at?.id || !at.url) throw new TypeError();
      if (turn === this.#turn) change(() => (this.at = at));
      else end(at.id);
    } catch (e) {
      if (turn !== this.#turn) return;
      // A second try needs the one before it, and the engine forgets that after an hour or a restart.
      const gone = again && (e as { status?: number }).status === 404;
      this.problem = gone ? ENDED : own(e) || "Iris could not start the sign-in.";
    } finally {
      if (turn === this.#turn) this.busy = false;
    }
  }

  /** Try again with the same client. */
  again(): Promise<void> {
    return this.at ? this.start({ again: this.at.id }) : Promise.resolve();
  }

  /** Forget the sign-in of now, and one whose start is on its way. */
  drop(): void {
    this.#turn++;
    this.busy = this.checks = false;
    const { at, view } = this;
    if (at && (!view || view.state === "waits")) end(at.id);
    [this.at, this.view, this.problem, this.wrong] = [undefined, undefined, "", ""];
  }

  /** Ask how it goes. A failed read says nothing: the frame shows that Iris does not answer. */
  async look(status: Live<Status>): Promise<void> {
    const { at } = this;
    if (!at) return;
    try {
      this.#took(at.id, await get<SignIn>(`sign-ins/${at.id}`));
    } catch (e) {
      if ((e as { status?: number }).status !== 404) return;
      // The engine forgets a sign-in after its end, and when it starts again. What it saved is in the status.
      await status.again();
      if (this.at?.id !== at.id || over(this.view) || status.failed) return;
      const { account, write, provider, had } = this.#about;
      const accounts = status.data?.accounts ?? [];
      const fine = accounts.find((a) => a.id === account && a.state !== "needs_sign_in" && !(write && a.state === "read_only"));
      if (fine) return this.#took(at.id, { state: "done", provider: fine.provider as SignIn["provider"], account: fine.id, address: fine.address, testing: false, why: null });
      this.at = undefined;
      // A new account can be from this sign-in, or from a command. Nothing says which.
      this.problem = had && accounts.some((a) => a.provider === provider && !had.includes(a.id)) ? UNSURE : ENDED;
    }
  }

  /** The address of a browser that cannot reach Iris. Its answer is in it. */
  async answer(address: string): Promise<void> {
    const { at } = this;
    if (!at || this.checks) return;
    const turn = this.#turn;
    this.wrong = "";
    this.checks = true;
    try {
      this.#took(at.id, await quick<SignIn>(`sign-ins/${at.id}/answer`, { address }, FAR));
    } catch (e) {
      if (this.at?.id === at.id) this.wrong = own(e) || "Iris did not answer. Try again.";
    } finally {
      // Another sign-in has its own check.
      if (turn === this.#turn) this.checks = false;
    }
  }

  #took(id: string, view: SignIn): void {
    // An answer that nobody can read is null. The next look can read it.
    if (!view || this.at?.id !== id) return;
    // The engine only goes forward, so an answer with an older state came late.
    if (STEPS[view.state] <= (this.view ? STEPS[this.view.state] : -1)) return;
    if (view.state === "done") this.ended = moment();
    change(() => (this.view = view));
  }
}

const STEPS = { waits: 0, checks: 1, done: 2, failed: 2 };
const over = (view?: SignIn): boolean => !!view && STEPS[view.state] === 2;
const ENDED = "This sign-in ended. Start it again.";
const UNSURE = "Iris has a new account now, and does not know if it is from this sign-in. Start again only for another account.";
/** Nobody waits for this answer: a sign-in that nobody opens ends by itself after an hour. */
const end = (id: string): void => void post(`sign-ins/${id}/cancel`, {}).catch(() => {});

const doors: Record<string, Door> = {};
/** The way in with this name. It stays while the window is open, so a look at another page loses nothing. */
export const door = (name: string): Door => (doors[name] ??= new Door());

let brief = $state.raw<number[]>([]);
/** Google ends the sign-in of this account after 7 days, because the app of the person is not published. */
export const short = (account: number): boolean => brief.includes(account);
/** A sign-in of this account ended well. */
export function signed({ account, testing }: SignIn): void {
  if (account !== null) brief = [...brief.filter((id) => id !== account), ...(testing ? [account] : [])];
}
