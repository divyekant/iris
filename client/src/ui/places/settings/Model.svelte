<!-- What reads your mail: the AI, its key, its model, and the money that it may use. Only this page names the model. -->
<script lang="ts">
  import { post, wrote, type Status } from "../../../api";
  import { live } from "../../load.svelte.ts";
  import { reader, recheck, spending } from "../../model.svelte.ts";
  import { change } from "../../motion";
  import Btn from "../../parts/Btn.svelte";
  import Facts, { type Fact } from "../../parts/Facts.svelte";
  import Input from "../../parts/Input.svelte";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import type { Bar } from "../../parts/types";
  import { clockTime } from "../../say";
  import { dollars, money as stops, some, type ModelSetting } from "../../settings";
  import Lost from "./Lost.svelte";
  import Reads from "./Reads.svelte";
  import Spend from "./Spend.svelte";

  const setting = live<ModelSetting>("model", 30_000);
  const status = live<Status>("status", 30_000);
  const form = reader(setting);
  recheck(setting);
  const money = spending(setting);

  const now = $derived(setting.data?.model ?? null);
  const stop = $derived(setting.data ? stops(setting.data) : "");
  // "money": how much Iris may spend. It opens by itself while Iris may spend nothing.
  let asked = $state<"form" | "money">();
  const view = $derived(asked ?? (stop && !form.dirty && form.proof.state !== "refused" ? "money" : "form"));
  const left = $derived(now?.price_in != null && !stop ? dollars(now.budget_left ?? "0") : "");

  // The first look: is the saved key good, and which models are there? It costs nothing and sends no mail text.
  let looked = false;
  $effect(() => {
    if (looked || !setting.data) return;
    looked = true;
    if (now && !form.dirty) void form.look();
  });

  const waiting = $derived(status.data?.waits_model ?? 0);
  const facts = $derived<Fact[]>([
    ...(left ? [{ name: "Money left", value: left, act: () => (asked = "money") }] : []),
    // The way back to the money, after a look at the model.
    ...(stop && view === "form" ? [{ name: "Money left", value: "None", act: () => (asked = "money") }] : []),
    ...(now && now.price_in === null ? [{ name: "Cost", value: "None. It runs on your machine" }] : []),
    ...(view === "money" && now ? [{ name: "Model", value: form.models?.find((m) => m.id === now.model)?.name ?? now.model, act: () => (asked = "form") }] : []),
    ...(waiting ? [{ name: "Not read yet", value: some(waiting, "mail") }] : []),
  ]);

  /** The last press: what it did. The first look by itself says nothing. */
  let did = $state<"" | "tested" | "saved" | "jobs" | "part">("");
  async function save() {
    money.forget();
    did = "";
    const [reads, saves] = [form.other, form.dirty || !now];
    // The engine saves a change of the jobs with no test of the AI that reads the mail.
    const jobs = form.jobs && !!now && !reads && !form.typed.key?.trim();
    if (!(await form.save())) {
      // The AI is saved, but the change of the jobs after it is not. A key that is still in the form is not saved for sure.
      if (reads && now && !form.other && !form.typed.key?.trim()) change(() => ([did, asked, money.typed] = ["part", undefined, undefined]));
      return;
    }
    change(() => (did = jobs ? "jobs" : saves ? "saved" : "tested"));
    // Another model has no approved money, so the page goes on to it.
    if (reads) change(() => ((asked = undefined), (money.typed = undefined)));
  }
  async function approve() {
    if (await money.approve()) change(() => (asked = undefined));
  }

  // "Try now": the wait after an error of the provider ends.
  let tries = $state(false);
  let problem = $state("");
  async function again() {
    [tries, problem] = [true, ""];
    try {
      await setting.write(async () => void (await post("model/try", {})));
    } catch (e) {
      problem = wrote(e, "tries again now", "Iris could not do this. Try again.");
    }
    tries = false;
  }

  const bar = $derived.by((): Bar | undefined => {
    if (!setting.data) return undefined;
    if (view === "money")
      return {
        no: stop ? undefined : { label: "Cancel", act: () => ([money.typed, asked] = [undefined, undefined]) },
        main: { label: "Approve", tone: "go", off: !money.estimate?.code, busy: money.busy ? "Iris saves it" : undefined, act: () => void approve() },
      };
    const label = form.dirty || !now ? "Test and save" : open ? "Test again" : "Test it";
    const loses = form.dirty && form.other && now?.price_in != null && form.by === "anthropic";
    return {
      no: form.dirty && now ? { label: "Cancel", act: () => form.drop() } : undefined,
      main: { label, tone: form.dirty || open ? "go" : undefined, busy: form.busy ? "Iris tests it" : undefined, act: () => void save() },
      tell: form.dirty ? `Not saved yet. Iris tests your change first, then saves it.${loses ? " After that, you approve the money again." : ""}` : undefined,
    };
  });
  /** The last test had no answer. */
  const open = $derived(["silent", "untested"].includes(form.proof.state));
  // A refusal that belongs to no field of the form.
  const other = $derived(["", "list"].includes(form.problem.field) ? form.problem.text : "");
</script>

{#snippet untested()}
  {#if open}<div class="box" role="status"><b>{form.proof.state === "untested" ? "Saved, but not tested" : "Iris could not test it now"}</b><span class="theirs">{form.proof.why}</span></div>{/if}
{/snippet}
{#snippet aside()}<Facts {facts} />{/snippet}

<Page title="What reads your mail" voice line="It reads each new mail one time, writes drafts and answers you." {bar} aside={facts.length ? aside : undefined}>
  <Lost of={setting} what="this setting" />
  {#if setting.data}
    {#if view === "money"}
      {#if stop === "none"}<div class="box look"><b>Iris may not spend anything yet</b><span>Until you approve an amount, this AI reads no mail.</span></div>
      {:else if stop === "spent" && !money.zero}<div class="box look"><b>The money that you approved is used up</b><span>Iris reads no new mail with this AI until you approve more.</span></div>{/if}
      {@render untested()}
      <Spend {money} {left} />
    {:else}
      {#if did === "part"}
        <div class="box look" role="status">
          <b>Only a part is saved</b><span>The AI that reads your mail is saved. The change for the jobs is not.{#if stop}{" "}Iris reads no new mail until you approve an amount.{/if}</span>
          {#if stop}<span class="two"><Btn label="Say how much Iris may spend" tiny act={() => (asked = "money")} /></span>{/if}
        </div>
      {:else if did === "jobs" && !form.dirty}<Result title="Saved" text="It counts for each new job of Iris." />
      {:else if did && form.proof.state === "works" && !form.dirty}<!-- A save asks the provider for an answer of the model. A test with no change reads only the list of models. -->
        <Result title={did === "saved" ? "Saved. It works" : form.by === "local" ? "It works" : "The key works"} text={form.by === "local" ? "Your server has this model." : did === "saved" ? "Anthropic took the key and the model." : "Anthropic took the key, and this model is on its list."} />{/if}
      {#if money.approved !== undefined && !form.dirty && !stop}<Result title="You approved {dollars(money.approved)}" text="Iris reads the mail that waits now." />{/if}
      {#if !now}
        <div class="box look"><b>Choose what reads your mail</b><span>An AI reads your mail for you. Until you choose one, Iris uses only simple rules.</span></div>
      {:else if form.proof.state === "refused"}
        <div class="box look"><b>The API key does not work</b><span>Iris cannot read new mail until the key works.</span></div>
      {:else}
        {#if open && !form.dirty}{@render untested()}{/if}
        {#if now.retry_at}
        <div class="box look">
          <b>The AI does not answer</b>
          <span>Iris tries again by itself at {clockTime(now.retry_at)}.</span>
          {#if problem}<span role="alert">{problem}</span>{/if}
          <span class="two"><Btn label="Try now" tiny busy={tries ? "Tries now" : ""} act={() => void again()} /></span>
        </div>
        {/if}
      {/if}
      {#if other && form.dirty}<div class="box bad" role="alert"><b>{other}</b></div>{/if}
      <Reads {form} />
      {#if form.by === "anthropic" && form.same?.has_key && form.proof.state !== "refused"}
        <h2 class="voice">Jobs that Iris does</h2>
        <div class="pair">
          <Input
            label="Model"
            choices={form.mute ? undefined : [...(form.models?.some((m) => m.id === form.job) ? [] : [[form.job, form.job] as [string, string]]), ...(form.models ?? []).filter((m) => m.price_in !== null).map((m): [string, string] => [m.id, m.name])]}
            why={form.problem.field === "job" ? form.problem.text : ""}
            bind:value={() => form.job, (v) => form.put("job", v)}
          />
          <Input label="Iris may spend on one job" kind="number" why={form.problem.field === "limit_usd" ? form.problem.text : ""} bind:value={() => form.typed.limit_usd ?? dollars(form.limit), (v) => form.put("limit_usd", v)} />
        </div>
        {#if form.untried && !form.jobs}<div class="box" role="status"><b>Saved, but Iris could not test this model for the jobs</b><span class="theirs">{form.untried}</span></div>{/if}
      {:else if form.by === "local"}
        <p class="note">Iris does jobs by itself only with Anthropic. With your own server, you can give a job to Claude Code or Codex.</p>
      {/if}
    {/if}
  {/if}
</Page>
