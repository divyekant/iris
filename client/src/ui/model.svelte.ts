// The form of "What reads your mail": what you typed, the test, and the save. The page of the setting
// and the first start use it. The engine tests a change with the provider before it saves it. No
// answer of the engine holds a key, and the form forgets a key after the save.
import { untrack } from "svelte";
import { own, post, wrote } from "../api";
import { moment, type Live } from "./load.svelte.ts";
import { change } from "./motion";
import { cheapest, offer, usd, type Estimate, type Listed, type ModelSetting, type Provider } from "./model";

type Saved = ModelSetting & { unchecked: string | null };
/** The parts of the form. The names are those of the engine, so that a refusal finds its field. */
type Field = "provider" | "key" | "base_url" | "model" | "job" | "limit_usd";
const PRICES = ["price_in", "price_out"] as const;
type Prices = { price_in?: string; price_out?: string };
/** What the last test in this window said. `silent`: the provider gave no answer. `untested`: the same, at a save. */
export type Proof = { state: "" | "works" | "refused" | "silent" | "untested"; why: string };

export class Reader {
  typed = $state<Partial<Record<Field, string>>>({});
  busy = $state(false);
  /** What is wrong, and at which field. A refused price has the name `price`. */
  problem = $state<{ field: string; text: string }>({ field: "", text: "" });
  /** It counts only for the setting that it tested: a command in Terminal can change the setting too. */
  #proof = $state.raw<{ of?: number; is: Proof }>({ is: { state: "", why: "" } });
  get proof(): Proof {
    return this.#proof.of === this.now?.version ? this.#proof.is : { state: "", why: "" };
  }
  set proof(is: Proof) {
    this.#proof = { of: this.now?.version, is };
  }
  /** Why nobody knows if the model of the jobs works, or "". It is not the AI that reads the mail. */
  untried = $state("");
  /** The model that you typed for each server, so that it is there again when you come back to the server. */
  #typed: Record<string, string | undefined> = {};
  /** The models of each source: a server, the saved key, or a key that you typed. */
  #lists = $state.raw<Record<string, Listed[] | undefined>>({});
  /** The number of the key that you typed, so that no list has the key itself. */
  #turn = $state(0);
  /** How many keys Iris saved from here. An answer for the key before is not about the key of now. */
  #saves = $state(0);
  /** The prices that you typed for each model, so that a price never goes to another model. */
  #prices = $state<Record<string, Prices>>({});

  /** This source gave no list of its models, so you write the ID of one. */
  #mute = $state.raw<string>();
  /** The engine asked for the price of this model. */
  #unpriced = $state("");
  /** You correct the list price of this model. */
  #corrects = $state("");

  constructor(readonly setting: Live<ModelSetting>) {
    // The form lives as long as the window. So does the answer that it reads: with a second one for the same setting, the
    // form and the last test would be about the old one.
    setting.users++;
  }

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
  /** Where a list of models comes from now. A list counts only for its source. */
  get #source(): string {
    if (this.by === "local") return `local ${this.server.trim()}`;
    return this.typed.key?.trim() ? `typed ${this.#turn}` : `saved ${this.#saves}`;
  }
  get models(): Listed[] | undefined {
    if (!this.by) return undefined;
    // Until the test of a new key, you see the models of the saved one. A new key with no list can have other models.
    return this.#lists[this.#source] ?? (this.by === "anthropic" && this.#mute !== this.#source ? this.#lists[`saved ${this.#saves}`] : undefined);
  }
  get mute(): boolean {
    // While you correct the key, the field for the ID stays.
    return !this.models && (this.#mute === this.#source || (this.by === "anthropic" && !!this.#mute && !this.#mute.startsWith("local")));
  }
  get model(): string {
    // A model belongs to its server: another address does not have the model of the old one.
    return this.typed.model ?? (this.by === "local" && this.server.trim() !== this.same?.base_url ? "" : this.same?.model) ?? "";
  }
  get job(): string {
    return this.typed.job ?? this.setting.data?.jobs.model ?? "";
  }
  get limit(): string {
    return this.typed.limit_usd ?? this.setting.data?.jobs.limit_usd ?? "";
  }
  get #listed(): Listed | undefined {
    return this.models?.find((m) => m.id === this.model.trim());
  }
  /** The price of this hosted model comes from you: Iris knows none, it counts with one that you gave, or you correct the one of the list. */
  get priceless(): boolean {
    return this.by === "anthropic" && (this.kept || (!!this.model && this.#corrects === this.model.trim()) || (this.#listed ? this.#listed.price_in === null : !!this.model && this.#unpriced === this.model.trim()));
  }
  /** Iris counts with the price of the saved setting, and no list has the same one. So you see it here, and you can correct it. */
  get kept(): boolean {
    const [now, listed] = [this.same, this.#listed];
    if (now?.model !== this.model.trim() || now.price_in === null) return false;
    if (!listed) return this.mute || !!this.models;
    return listed.price_in !== null && PRICES.some((f) => Number(listed[f]) !== Number(now[f]));
  }
  /** The price that you typed, the one that Iris counts with, or the one of the list. */
  price(field: keyof Prices): string {
    return this.#prices[this.model.trim()]?.[field] ?? (this.same?.model === this.model.trim() ? this.same[field] : null) ?? this.#listed?.[field] ?? "";
  }
  /** A saved setting counts with the list price of this model, and that price can be old (issue 1386). */
  get correctable(): boolean {
    return !!this.same && this.by === "anthropic" && !this.priceless && !!this.#listed?.price_in;
  }
  /** Iris has a price for this model: from you, or from the list. */
  get known(): boolean {
    return this.kept || !!this.#listed?.price_in;
  }
  /** Show the two prices, so that you can correct them. */
  correct(): void {
    this.#corrects = this.model.trim();
  }

  /** Another provider, server, model or price: the engine starts a new setting, and the approved money goes. */
  get other(): boolean {
    return !!this.by && (!this.same || (this.by === "local" && this.server.trim() !== this.same.base_url) || this.model.trim() !== this.same.model || (this.priceless && PRICES.some((f) => (usd(this.price(f)) ?? this.price(f)) !== this.same?.[f])));
  }
  get jobs(): boolean {
    const { jobs } = this.setting.data ?? {};
    return !!jobs && this.by === "anthropic" && (this.job.trim() !== jobs.model || (usd(this.limit) ?? this.limit) !== jobs.limit_usd);
  }
  /** Something that is not saved yet. */
  get dirty(): boolean {
    return (!!this.typed.provider && !this.same) || !!this.typed.key?.trim() || (!!this.now && this.other) || this.jobs;
  }

  get #where(): string {
    return this.by === "local" ? this.server.trim() : this.by;
  }
  put(field: Field | keyof Prices, value: string): void {
    const before = this.#where;
    if (field === "key") this.#turn++;
    if (field === "price_in" || field === "price_out") this.#prices[this.model.trim()] = { ...this.#prices[this.model.trim()], [field]: value };
    else this.typed[field] = value;
    if (this.problem.field && (this.problem.field === field || this.problem.field.startsWith("price"))) this.problem = { field: "", text: "" };
    // A model belongs to its server. What the last test said is not about the new words.
    if (field === "provider" || field === "base_url") {
      if (before !== this.#where) {
        this.#typed[before] = this.typed.model;
        const back = this.#typed[this.#where];
        if (back === undefined) delete this.typed.model;
        else this.typed.model = back;
      }
      this.#mute = undefined;
      this.problem = { field: "", text: "" };
    }
  }
  /** Forget what is not saved. While a save is on its way, it does nothing: the engine can have the change already. */
  drop(): void {
    if (this.busy) return;
    const before = this.#where;
    this.typed = {};
    this.#typed = {};
    this.#prices = {};
    this.#corrects = "";
    if (before !== this.#where) this.#mute = undefined;
    this.problem = { field: "", text: "" };
  }

  #wrong(field: string, text: string): false {
    // The words of the engine also say that nothing changed. Beside the field, only the next step helps.
    if (field === "key" && text.includes("refused the API key")) text = "Anthropic refused this key. Check it, or get a new one.";
    if (field === "price" && text.includes("does not know the price")) {
      this.#unpriced = this.model.trim();
      text = "Write both prices in USD, such as 1.50.";
    }
    this.problem = { field, text };
    return false;
  }

  /** When the last look started. */
  looked = 0;
  /**
   * Read the models of the provider. It is the test of a key too. It sends no mail text and costs nothing.
   * With `quiet`, nobody pressed: a provider that does not answer says nothing about the key, so nothing changes.
   */
  async look(quiet = false): Promise<boolean> {
    this.looked = Date.now();
    const by = this.by;
    if (!by) return false;
    const key = this.typed.key?.trim();
    const server = this.server.trim();
    // An answer that comes after you changed the words is not about them, so it changes nothing.
    const source = this.#source;
    const late = () => by !== this.by || source !== this.#source;
    try {
      const { models } = await post<{ models: Listed[] }>("model/list", by === "local" ? { provider: by, base_url: server } : { provider: by, ...(key ? { key } : {}) });
      if (late()) return false;
      this.#lists = { ...this.#lists, [source]: models };
      this.#mute = undefined;
      if (!this.dirty) this.proof = models.some((m) => m.id === this.model) ? { state: "works", why: "" } : { state: "silent", why: "The provider does not list this model." };
      return true;
    } catch (e) {
      if (late()) return false;
      const { status, body } = e as { status?: number; body?: { field?: string } };
      if (quiet && !(status && status < 500)) return false;
      const why = own(e);
      // With HTTP 403 the engine names the key too, but the key can be good: only the list is not there.
      const list = body?.field === "key" && !why.includes("refused the API key");
      if (status === 400 && !list) {
        if (body?.field === "key" && !key) this.proof = { state: "refused", why };
        return this.#wrong(body?.field ?? "", why);
      }
      // A setting that Iris saved with no test stays so until a test ends.
      if (!this.dirty) this.proof = { state: this.proof.state === "untested" ? "untested" : "silent", why };
      this.#mute = source;
      return this.#wrong("list", why || "Iris could not test it. Try again.");
    }
  }

  /** What the form still needs, before a request can go out. */
  #ready(): boolean {
    if (!this.by) return this.#wrong("provider", "Choose one of the two first.");
    if (this.by === "local" && !this.server.trim()) return this.#wrong("base_url", "Write the address of your server first.");
    if (this.by === "anthropic" && !this.typed.key?.trim() && !this.same?.has_key) return this.#wrong("key", "Paste your key first.");
    if (this.jobs) {
      if (!this.job.trim()) return this.#wrong("job", "Write the ID of a model first.");
      const limit = usd(this.limit);
      if (limit === undefined) return this.#wrong("limit_usd", "Write an amount in USD, such as 0.50.");
      // The limits of the engine. The first of two changes must not go out when the second one cannot.
      if (Number(limit) < 0.01 || Number(limit) > 100) return this.#wrong("limit_usd", "Write an amount from 0.01 to 100 USD.");
    }
    if (this.priceless && PRICES.some((f) => usd(this.price(f)) === undefined)) return this.#wrong("price", "Write both prices in USD, such as 1.50.");
    return true;
  }

  /** What the last press saved before a later change of it failed. */
  part = $state<"" | "model" | "key">("");
  /** Test, and save what changed. It gives true when all of it is saved. */
  async save(): Promise<boolean> {
    if (this.busy) return false;
    this.part = "";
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
    // One press sends the words of that moment. What you change while the engine works waits for the next press.
    const sent = { ...this.typed };
    const jobs = this.jobs ? { model: this.job.trim(), limit_usd: usd(this.limit) as string } : undefined;
    const by = this.by;
    const key = this.typed.key?.trim();
    if (!this.model.trim()) {
      if (!(await this.look())) return false;
      // You typed one while the list was on its way. The press was not for it, so you press again.
      if (this.model.trim()) return false;
      // You see the model on the page before you approve any money.
      const first = by === "anthropic" ? cheapest(this.models ?? []) : this.models?.length === 1 ? this.models[0] : undefined;
      if (!first) return this.#wrong("model", this.models?.length ? "Choose one of these models." : "This server has no model. Add one there first.");
      this.typed.model = sent.model = first.id;
    }
    const [model, server] = [this.model.trim(), this.server.trim()];
    const old = this.now?.version;
    if (this.other) {
      // No answer of Iris says which key it has. So after a lost answer, nobody knows if it saved a new one.
      const prices: Prices = this.priceless ? { price_in: usd(this.price("price_in")), price_out: usd(this.price("price_out")) } : {};
      const body = by === "local" ? { provider: by, model, base_url: server } : { provider: by, model, ...(key ? { key } : {}), ...prices };
      if (!(await this.#write("model", body, sent, ["provider", "key", "base_url", "model"], ({ model: now }) => !key && now?.version !== old && now?.provider === by && now.model === model && (!prices.price_in || (now.price_in === prices.price_in && now.price_out === prices.price_out)) && (by !== "local" || now.base_url === server)))) return false;
      // A price that you changed while the engine worked is not saved, so it stays.
      for (const f of PRICES) if (usd(this.#prices[model]?.[f] ?? "") === prices[f]) delete this.#prices[model]?.[f];
      this.part = "model";
    } else if (key) {
      if (!(await this.#write("model/key", { key }, sent, ["key"]))) return false;
      this.part = "key";
    }
    if (jobs) {
      const old = (this.setting.data as ModelSetting).jobs;
      const body = { ...(jobs.model === old.model ? {} : { model: jobs.model }), ...(jobs.limit_usd === old.limit_usd ? {} : { limit_usd: jobs.limit_usd }) };
      if (Object.keys(body).length && !(await this.#write("model/jobs", body, sent, ["job", "limit_usd"], (now) => now.jobs.model === jobs.model && now.jobs.limit_usd === jobs.limit_usd))) return false;
    }
    this.part = "";
    if (!this.models && !this.mute) void this.look();
    return true;
  }
  /** One change. After it, the form forgets the words of `fields`, so that a second press does not send them again. */
  async #write(path: string, body: object, sent: Reader["typed"], fields: Field[], did?: (now: ModelSetting) => boolean): Promise<boolean> {
    let unchecked: string | null = null;
    const source = this.#source;
    try {
      await this.setting.write(async () => {
        const { unchecked: why, ...next } = await post<Saved>(path, body);
        unchecked = why;
        return next;
      }, (now) => {
        if (!did?.(now)) return false;
        unchecked = "The answer of Iris did not come, so nobody knows if the test worked.";
        return true;
      });
    } catch (e) {
      const field = (e as { body?: { field?: string } }).body?.field ?? "";
      return this.#wrong(path === "model/jobs" && field === "model" ? "job" : field, wrote(e, "saved this", "Iris could not save it. Try again."));
    }
    change(() => {
      // What you typed while the engine worked is not saved, so it stays.
      for (const field of fields) if (this.typed[field] === sent[field]) delete this.typed[field];
      // The key that you typed is the saved one now, and so is its list.
      if ("key" in body) {
        const now = `saved ${++this.#saves}`;
        this.#lists = { ...this.#lists, [now]: this.#lists[source] };
        if (this.#mute === source) this.#mute = now;
      }
      // The setting of the jobs says nothing about the AI that reads the mail.
      if (path === "model/jobs") this.untried = "model" in body ? (unchecked ?? "") : this.untried;
      else if (unchecked !== null) this.proof = { state: "untested", why: unchecked };
      else this.proof = { state: "works", why: "" };
    });
    return true;
  }
}

let kept = $state.raw<Reader>();
let asks = false;
/** Ask the provider about the saved key one time in this window, so that the list knows it before the page of the model opens. It sends no mail text and costs nothing. */
export function check(setting: Live<ModelSetting>): void {
  $effect(() => {
    if (kept || !setting.data?.model?.has_key) return;
    kept = new Reader(setting);
    untrack(() => void kept!.look());
  });
}
/**
 * Test the saved key again while Settings is open: `iris model key` can change it, the provider can end it, and the setting
 * shows neither. A key that does not work gets a test with each read of the setting, and each other one every 5 minutes.
 */
export function recheck(setting: Live<ModelSetting>): void {
  $effect(() => {
    void setting.since;
    untrack(() => {
      if (asks || !kept?.now?.has_key || kept.busy || kept.dirty) return;
      if (kept.proof.state !== "refused" && Date.now() - kept.looked < 300_000) return;
      asks = true;
      void kept.look(true).finally(() => (asks = false));
    });
  });
}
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
  /** The estimate, and the version of the setting that it is for. */
  #found = $state.raw<{ of?: number; is: Estimate }>();
  /** What you wrote, and the version of the setting that you wrote it for. */
  #typed = $state.raw<{ of?: number; text: string }>();
  busy = $state(false);
  /** Why there is no estimate, or why the approval failed. */
  lost = $state("");
  problem = $state("");
  /** What you approved here, and the setting right after it. */
  #approved = $state.raw<{ usd: string; version?: number; left?: string | null }>();

  constructor(readonly setting: Live<ModelSetting>) {}

  /** The version of the setting that the page shows. */
  get #version() {
    return this.setting.data?.model?.version;
  }
  /** What you wrote, or undefined for the offer of Iris. An amount for one model says nothing about the next one. */
  get typed(): string | undefined {
    return this.#typed?.of === this.#version ? this.#typed?.text : undefined;
  }
  set typed(text: string | undefined) {
    this.#typed = text === undefined ? undefined : { of: this.#version, text };
  }
  /** What the mail costs with the model that the page shows. */
  get estimate(): Estimate | undefined {
    return this.#found?.of === this.#version ? this.#found?.is : undefined;
  }
  get amount(): string {
    return this.typed ?? (this.estimate ? offer(this.estimate) : "");
  }
  /** The amount does not pay for the mail that waits. */
  get small(): boolean {
    return Number(usd(this.amount) ?? 0) < Number(this.estimate?.cost ?? 0);
  }

  /**
   * The amount that you approved here, or undefined. It ends when the model or the money changes: Iris used some of it,
   * or another window approved another amount.
   */
  get approved(): string | undefined {
    const { usd: amount, version, left } = this.#approved ?? {};
    return version === this.#version && left === this.setting.data?.model?.budget_left ? amount : undefined;
  }
  /** You approved 0 USD here. */
  get zero(): boolean {
    return this.approved !== undefined && !Number(this.approved);
  }
  /** What the page said about the last approval is over. */
  forget(): void {
    this.#approved = undefined;
  }

  /** You wrote 0 USD. */
  get none(): boolean {
    return Number(usd(this.amount) ?? NaN) === 0;
  }

  #newest = 0;
  /** Ask from the start: the last estimate can be old. */
  open(): void {
    this.#found = undefined;
    void this.look();
  }
  async look(): Promise<void> {
    const mine = ++this.#newest;
    const of = this.#version;
    this.lost = "";
    try {
      const is = await post<Estimate>("model/estimate", {});
      // The estimate does not name its model. It is for the one on the page only if a read after it still has the same version.
      const asked = moment();
      await this.setting.again();
      if (mine !== this.#newest) return;
      if (this.setting.since <= asked) throw new Error("Iris could not find out what your mail costs.");
      // After another version, the page asks again by itself.
      change(() => (this.#found = { of, is }));
    } catch (e) {
      if (mine !== this.#newest) return;
      // You approve an amount only for a cost that is right now.
      change(() => ([this.#found, this.lost] = [undefined, own(e) || "Iris could not find out what your mail costs."]));
    }
  }

  /** It gives true when the engine took the amount. */
  async approve(): Promise<boolean> {
    const budget = usd(this.amount);
    if (this.busy || !this.estimate?.code) return false;
    // 0 USD is an amount too: with it, Iris makes no paid call.
    if (budget === undefined) {
      this.problem = "Write an amount in USD, such as 5.00.";
      return false;
    }
    const { code } = this.estimate;
    // The person approves the amount for this model. With another one after a lost answer, nobody knows if the engine took it.
    const version = this.#version;
    const { typed } = this;
    const before = this.setting.data?.model?.budget_left;
    [this.busy, this.problem] = [true, ""];
    let problem = "";
    try {
      await this.setting.write(() => post<ModelSetting>("model/budget", { code, budget }), ({ model }) => model?.version === version && model?.budget_left !== before && usd(model?.budget_left ?? "") === budget);
    } catch (e) {
      problem = wrote(e, "approved this amount", "Iris could not approve it. Try again.");
      // The estimate can be too old, or for the model before this one. The next press is for the new estimate.
      if ((e as { status?: number }).status === 409) await this.look();
    }
    change(() => ([this.busy, this.problem, this.#approved] = [false, problem, problem ? undefined : { usd: budget, version, left: this.setting.data?.model?.budget_left }]));
    // What you typed while the engine worked is not approved, so it stays.
    if (!problem && this.typed === typed) this.typed = undefined;
    if (!problem) {
      // The engine takes the code of an estimate one time.
      this.#found = undefined;
      if (this.zero) void this.look();
    }
    return !problem;
  }
}

let spends = $state.raw<Money>();
/** The money for a component. The amount that you typed stays while the window is open, until you approve or cancel. */
export function spending(setting: Live<ModelSetting>): Money {
  const money = spends?.setting === setting ? spends : new Money(setting);
  spends = money;
  $effect(() => () => {
    money.problem = "";
    // "You approved 0 USD" stands on the page of the money only as long as it is open.
    if (money.zero) money.forget();
  });
  return money;
}
