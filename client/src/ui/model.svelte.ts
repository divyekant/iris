// The form of "What reads your mail": what you typed, the test, and the save. The page of the setting
// and the first start use it. The engine tests a change with the provider before it saves it. No
// answer of the engine holds a key, and the form forgets a key after the save.
import { own, post, wrote } from "../api";
import type { Live } from "./load.svelte.ts";
import { change } from "./motion";
import { cheapest, offer, usd, type Estimate, type Listed, type ModelSetting, type Provider } from "./model";

type Saved = ModelSetting & { unchecked: string | null };
/** The parts of the form. The names are those of the engine, so that a refusal finds its field. */
type Field = "provider" | "key" | "base_url" | "model" | "price_in" | "price_out" | "job" | "limit_usd";
/** What the last test in this window said. `silent`: the provider gave no answer. `untested`: the same, at a save. */
export type Proof = { state: "" | "works" | "refused" | "silent" | "untested"; why: string };

export class Reader {
  typed = $state<Partial<Record<Field, string>>>({});
  busy = $state(false);
  /** What is wrong, and at which field. A refused price has the name `price`. */
  problem = $state<{ field: string; text: string }>({ field: "", text: "" });
  proof = $state<Proof>({ state: "", why: "" });
  #lists = $state.raw<Partial<Record<Provider, Listed[]>>>({});

  constructor(readonly setting: Live<ModelSetting>) {}

  get now() {
    return this.setting.data?.model ?? null;
  }
  get by(): Provider | "" {
    return (this.typed.provider as Provider | undefined) ?? this.now?.provider ?? "";
  }
  /** The setting that counts now, if the form is about the same provider. */
  get same() {
    return this.now?.provider === this.by ? this.now : null;
  }
  get server(): string {
    return this.typed.base_url ?? this.same?.base_url ?? "";
  }
  get models(): Listed[] | undefined {
    return this.by ? this.#lists[this.by] : undefined;
  }
  get model(): string {
    return this.typed.model ?? this.same?.model ?? "";
  }
  get job(): string {
    return this.typed.job ?? this.setting.data?.jobs.model ?? "";
  }
  get limit(): string {
    return this.typed.limit_usd ?? this.setting.data?.jobs.limit_usd ?? "";
  }
  /** Iris knows no price of this hosted model, so you give it. */
  get priceless(): boolean {
    const listed = this.models?.find((m) => m.id === this.model);
    return this.by === "anthropic" && !!listed && listed.price_in === null && this.same?.model !== this.model;
  }

  /** Another provider, server or model: the engine starts a new setting, and the approved money goes. */
  get other(): boolean {
    return !!this.by && (!this.same || (this.by === "local" && this.server.trim() !== this.same.base_url) || this.model.trim() !== this.same.model);
  }
  get jobs(): boolean {
    const { jobs } = this.setting.data ?? {};
    return !!jobs && this.by === "anthropic" && (this.job !== jobs.model || (usd(this.limit) ?? this.limit) !== jobs.limit_usd);
  }
  /** Something that is not saved yet. */
  get dirty(): boolean {
    return (!!this.typed.provider && !this.same) || !!this.typed.key?.trim() || (!!this.now && this.other) || this.jobs;
  }

  put(field: Field, value: string): void {
    this.typed[field] = value;
    if (this.problem.field && (this.problem.field === field || this.problem.field.startsWith("price"))) this.problem = { field: "", text: "" };
    // A model belongs to its server. What the last test said is not about the new words.
    if (field === "provider" || field === "base_url") {
      delete this.typed.model;
      this.#lists = { ...this.#lists, local: undefined };
      this.problem = { field: "", text: "" };
    }
  }
  /** Forget what is not saved. */
  drop(): void {
    this.typed = {};
    this.problem = { field: "", text: "" };
  }

  #wrong(field: string, text: string): false {
    // The words of the engine also say that nothing changed. Beside the field, only the next step helps.
    if (field === "key" && text.includes("refused the API key")) text = "Anthropic refused this key. Check it, or get a new one.";
    this.problem = { field, text };
    return false;
  }

  /** Read the models of the provider. It is the test of a key too. It sends no mail text and costs nothing. */
  async look(): Promise<boolean> {
    const by = this.by;
    if (!by) return false;
    const key = this.typed.key?.trim();
    try {
      const { models } = await post<{ models: Listed[] }>("model/list", by === "local" ? { provider: by, base_url: this.server.trim() } : { provider: by, ...(key ? { key } : {}) });
      this.#lists = { ...this.#lists, [by]: models };
      if (!this.dirty) this.proof = models.some((m) => m.id === this.model) ? { state: "works", why: "" } : { state: "silent", why: "The provider does not list this model." };
      return true;
    } catch (e) {
      const { status, body } = e as { status?: number; body?: { field?: string } };
      const why = own(e);
      if (status === 400) {
        if (body?.field === "key" && !key) this.proof = { state: "refused", why };
        return this.#wrong(body?.field ?? "", why);
      }
      // A setting that Iris saved with no test stays so until a test ends.
      if (!this.dirty) this.proof = { state: this.proof.state === "untested" ? "untested" : "silent", why };
      return this.#wrong("list", why || "Iris could not test it. Try again.");
    }
  }

  /** What the form still needs, before a request can go out. */
  #ready(): boolean {
    if (!this.by) return this.#wrong("provider", "Choose one of the two first.");
    if (this.by === "local" && !this.server.trim()) return this.#wrong("base_url", "Write the address of your server first.");
    if (this.by === "anthropic" && !this.typed.key?.trim() && !this.same?.has_key) return this.#wrong("key", "Paste your key first.");
    if (this.jobs && usd(this.limit) === undefined) return this.#wrong("limit_usd", "Write an amount in USD, such as 0.50.");
    if (this.priceless && [this.typed.price_in, this.typed.price_out].some((p) => usd(p ?? "") === undefined)) return this.#wrong("price", "Write both prices in USD, such as 1.50.");
    return true;
  }

  /** Test, and save what changed. It gives true when all of it is saved. */
  async save(): Promise<boolean> {
    if (this.busy) return false;
    this.problem = { field: "", text: "" };
    if (!this.#ready()) return false;
    this.busy = true;
    try {
      return await this.#send();
    } finally {
      change(() => (this.busy = false));
    }
  }
  async #send(): Promise<boolean> {
    if (!this.dirty) return this.look();
    const by = this.by;
    const key = this.typed.key?.trim();
    if (!this.model.trim()) {
      if (!(await this.look())) return false;
      // The first model costs the least. You see it on the page before you approve any money.
      const first = by === "anthropic" ? cheapest(this.models ?? []) : this.models?.length === 1 ? this.models[0] : undefined;
      if (!first) return this.#wrong("model", this.models?.length ? "Choose one of these models." : "This server has no model. Add one there first.");
      this.typed.model = first.id;
    }
    const model = this.model.trim();
    if (this.other) {
      const prices = this.priceless ? { price_in: usd(this.typed.price_in ?? ""), price_out: usd(this.typed.price_out ?? "") } : {};
      const body = by === "local" ? { provider: by, model, base_url: this.server.trim() } : { provider: by, model, ...(key ? { key } : {}), ...prices };
      if (!(await this.#write("model", body, ["provider", "key", "base_url", "model", "price_in", "price_out"]))) return false;
    } else if (key && !(await this.#write("model/key", { key }, ["key"]))) return false;
    if (this.jobs) {
      const { jobs } = this.setting.data as ModelSetting;
      const limit = usd(this.limit) as string;
      const body = { ...(this.job === jobs.model ? {} : { model: this.job }), ...(limit === jobs.limit_usd ? {} : { limit_usd: limit }) };
      if (!(await this.#write("model/jobs", body, ["job", "limit_usd"]))) return false;
    }
    if (!this.models) void this.look();
    return true;
  }
  /** One change. After it, the form forgets the words of `fields`, so that a second press does not send them again. */
  async #write(path: string, body: object, fields: Field[]): Promise<boolean> {
    let unchecked: string | null = null;
    try {
      await this.setting.write(async () => {
        const { unchecked: why, ...next } = await post<Saved>(path, body);
        unchecked = why;
        return next;
      });
    } catch (e) {
      const field = (e as { body?: { field?: string } }).body?.field ?? "";
      return this.#wrong(path === "model/jobs" && field === "model" ? "job" : field, wrote(e, "saved this", "Iris could not save it. Try again."));
    }
    change(() => {
      for (const field of fields) delete this.typed[field];
      this.proof = unchecked === null ? { state: "works", why: "" } : { state: "untested", why: unchecked };
    });
    return true;
  }
}

let kept = $state.raw<Reader>();
/** The last test said that the provider refuses the saved key. */
export const refused = (): boolean => kept?.proof.state === "refused";
/** The form for a component. What you typed stays while the window is open, but a key goes with its page. */
export function reader(setting: Live<ModelSetting>): Reader {
  const form = kept?.setting === setting ? kept : new Reader(setting);
  kept = form;
  $effect(() => () => void delete form.typed.key);
  return form;
}

/** The money that Iris may spend. The engine gives an estimate first, and its code approves one amount. */
export class Money {
  estimate = $state.raw<Estimate>();
  /** What you wrote, or undefined for the offer of Iris. */
  typed = $state<string>();
  busy = $state(false);
  /** Why there is no estimate, or why the approval failed. */
  lost = $state("");
  problem = $state("");

  constructor(readonly setting: Live<ModelSetting>) {}

  get amount(): string {
    return this.typed ?? (this.estimate ? offer(this.estimate) : "");
  }
  /** The amount does not pay for the mail that waits. */
  get small(): boolean {
    return Number(usd(this.amount) ?? 0) < Number(this.estimate?.cost ?? 0);
  }

  async look(): Promise<void> {
    this.lost = "";
    try {
      const estimate = await post<Estimate>("model/estimate", {});
      change(() => (this.estimate = estimate));
    } catch (e) {
      change(() => (this.lost = own(e) || "Iris could not find out what your mail costs."));
    }
  }

  /** It gives the approved amount, or undefined when the engine did not take it. */
  async approve(): Promise<string | undefined> {
    const budget = usd(this.amount);
    if (this.busy || !this.estimate?.code) return undefined;
    if (budget === undefined || !Number(budget)) return void (this.problem = "Write an amount in USD, such as 5.00.");
    const { code } = this.estimate;
    [this.busy, this.problem] = [true, ""];
    let problem = "";
    try {
      await this.setting.write(() => post<ModelSetting>("model/budget", { code, budget }));
    } catch (e) {
      problem = wrote(e, "approved this amount", "Iris could not approve it. Try again.");
      // The estimate can be too old, or for the model before this one. Your amount stays, and the next press is for the new estimate.
      if ((e as { status?: number }).status === 409) await this.look();
    }
    change(() => ([this.busy, this.problem] = [false, problem]));
    return problem ? undefined : budget;
  }
}
