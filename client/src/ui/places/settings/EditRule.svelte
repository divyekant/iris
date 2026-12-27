<!-- Write a rule: which mail, and what Iris does with it. The sentence at the end is the one that each page of the rules shows. -->
<script lang="ts">
  import { post, wrote, type Policy, type Rule } from "../../../api";
  import { stopState } from "../../../stop.svelte.ts";
  import { live } from "../../load.svelte.ts";
  import { change } from "../../motion";
  import { back, nav, open, swap } from "../../nav.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Choice from "../../parts/Choice.svelte";
  import Input from "../../parts/Input.svelte";
  import Page from "../../parts/Page.svelte";
  import type { Bar } from "../../parts/types";
  import Way from "../../parts/Way.svelte";
  import { acts, asFilled, body, fill, has, lacks, NEW, shown, typesOf, wide, type Form } from "../../rule-form";
  import { drafts, written } from "../../rule.svelte.ts";
  import { FORMS, runsNow, same, sentence, starts, VERBS } from "../../rules";
  import { block } from "../../settings";
  import Lost from "./Lost.svelte";
  import Trouble from "./Trouble.svelte";

  let { id }: { id: string } = $props();
  const policy = live<Policy>("policy", 10_000);
  // svelte-ignore state_referenced_locally
  const key = id;
  // svelte-ignore state_referenced_locally
  const number = Number(id.split("/")[1]) || 0;
  const there = $derived(number ? policy.data?.rules.find((r) => r.id === number) : undefined);
  const plain = (rule: Rule) => $state.snapshot(rule) as Rule;

  $effect.pre(() => {
    const d = drafts[key];
    if (!number) return void (drafts[key] ??= { form: { ...NEW, verbs: [] }, busy: false });
    // With nothing typed, the form follows the rule.
    if (there && (!d || (!d.busy && d.base && !same(d.base, there) && asFilled(d.form, d.base)))) drafts[key] = { form: fill(there), base: plain(there), busy: false };
  });
  const draft = $derived(drafts[key]);
  const form = $derived(draft?.form as Form);
  const base = $derived(draft?.base);
  const rule = $derived(form && shown(form, base));
  const lack = $derived(form && lacks(form, base));
  const busy = $derived(!!draft?.busy);
  const runs = $derived(runsNow(policy.data?.mode ?? "observe", stopState));
  const why = $derived(policy.data ? block(policy.data) : "");
  // The rule of the form went away, or somebody changed it.
  const gone = $derived(!!base && !!policy.data && !there);
  const moved = $derived(!busy && !!base && !!there && !same(base, there));

  let tried = $state(false);
  let problem = $state("");
  /** The rule that does the same already. */
  let twin = $state(0);
  const wrong = (field: keyof Form) => (tried && lack?.[0] === field ? lack[1] : "");
  const typed = () => ([problem, twin] = ["", 0]);

  const WHO: [string, string][] = [["", "Everybody"], ["one", "One sender"], ["person", "People that you know"], ["service", "Companies and services"], ["stranger", "Senders that you do not know"]];
  const SELDOM: Record<string, string> = { self: "You", hostile: "Anybody, if the mail looks dangerous" };
  const ASKS: [string, string][] = [["", "Anybody"], ["triage", "Iris, when it sorts your mail"], ["agent", "A job"], ["person", "You"], ["local", "A program on your machine"]];
  const DOES: { value: Form["does"] & string; title: string; text: string }[] = [
    { value: "bundle", title: "Show it as one line", text: "Your brief puts it together." },
    { value: "hide", title: "Hide it in the brief", text: "You still find it in Activity." },
    { value: "notify", title: "Tell you at once", text: "You get a notice for each new one." },
    { value: "allow", title: "Do it by itself", text: "Iris asks only about large or risky changes." },
    { value: "review", title: "Ask first", text: "Iris asks before each change." },
    { value: "deny", title: "Never do it", text: "This wins over your other rules." },
  ];
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const kinds = $derived<[string, string][]>([["", "Any mail"], ...Object.entries(FORMS).map(([k, words]): [string, string] => [k, cap(words)]), ...(base && fill(base).what === "as" ? [["as", "As it is now"] as [string, string]] : [])]);
  const types = $derived(form && typesOf(form.what));
  // Only a draft has recipients, and only a change belongs to a job. Such a rule keeps that, so it cannot be about the brief.
  const only = $derived(base?.when.recipients !== undefined);
  const does = $derived(only || base?.job ? DOES.filter((d) => acts(d.value)) : DOES);
  const FIRST = ["archive", "read", "trash", "label", "draft"];
  let all = $state(false);
  // A job writes drafts only to the people of its conversation, and its own page allows that.
  const offers = $derived([...FIRST, ...(all ? Object.keys(VERBS) : [])].filter((v) => v !== "draft" || !base?.job));
  // A change that the rule has stays in view, also one that this page does not know.
  const verbs = $derived(only ? ["draft"] : [...new Set([...offers, ...(base?.verbs ?? []), ...(form?.verbs ?? [])])]);
  let more = $state(false);
  const opened = $derived(more || !!(base && (base.when.label || base.when.author)));

  function flip(verb: string) {
    typed();
    form.verbs = form.verbs.includes(verb) ? form.verbs.filter((v) => v !== verb) : [...form.verbs, verb];
  }
  const leave = () => (delete drafts[key], back());

  async function save() {
    if (busy || why || moved || !policy.data) return;
    tried = true;
    typed();
    if (lack) return;
    const want = body(form, base);
    const old = gone ? undefined : base;
    if (old && has(old, want)) return leave();
    const { version, rules } = policy.data;
    const had = rules.map((r) => r.id);
    const mine = (now: Policy) => now.rules.find((r) => (old ? r.id === old.id : !had.includes(r.id)) && has(r, want));
    let saved: Rule | undefined;
    let lost = false;
    draft.busy = true;
    try {
      await policy.write(async () => {
        const next = await post<Policy>(`policy/${old ? "edit" : "add"}`, { version, ...(old && { id: old.id }), rule: want });
        saved = next && mine(next);
        return next;
      }, (now) => (lost = !!(saved = mine(now))));
    } catch (e) {
      const at = Number((e as { body?: { rule?: number } }).body?.rule ?? 0);
      change(() => {
        draft.busy = false;
        [problem, twin] = [at ? "You have this rule already." : wrote(e, "saved the rule", "Iris could not save the rule. Try again."), at];
      });
      return;
    }
    const to = saved?.id ?? old?.id;
    if (saved) written[saved.id] = { rule: plain(saved), added: !old, lost };
    delete drafts[key];
    // The person can be on another page now.
    if (nav.page !== key) return;
    if (old && nav.trail.at(-1)?.endsWith(`/rule/${old.id}`)) back();
    else swap(to ? `rule/${to}` : "rules");
  }

  const bar = $derived.by((): Bar | undefined => {
    if (!form || !policy.data) return undefined;
    const no = { label: "Cancel", local: true, off: busy, act: () => busy || leave() };
    // The permission of a job ends with the job. Without its job, the rule would count for each job.
    if (moved || (gone && base?.job)) return { no };
    return {
      no,
      main: { label: gone ? "Add it as a new rule" : base ? "Save the rule" : "Add the rule", tone: "go", off: !!why || !!lack, busy: busy ? "Iris saves it" : undefined, act: () => void save() },
      tell: lack || runs === "apply" ? undefined : starts(rule, runs),
    };
  });
</script>

{#if form}
  <Page title={number ? "Edit this rule" : "Add a rule"} voice line={number ? "" : "Say which mail it is about, and what Iris does with it."} {bar}>
    <Lost of={policy} what="your rules" />
    {#if policy.data}<Trouble policy={policy.data} first="save this rule" />{/if}
    {#if gone && !busy}
      <div class="box look" role="status">
        {#if base?.job}<b>This rule ended with its job</b><span>It was a permission for that job only.</span>
        {:else}<b>This rule is not there any more</b><span>Somebody removed it. What you wrote is still here.</span>{/if}
      </div>
    {:else if moved && there}
      <div class="box look" role="status">
        <b>Somebody changed this rule a moment ago</b>
        <span>Now it has the name “{there.name}”, and it says: {sentence(there)}</span>
        <span class="two">
          <Btn label="Take that one" tiny act={() => ((drafts[key] = { form: fill(there), base: plain(there), busy: false }), typed())} />
          <Btn label="Keep what I wrote" tiny act={() => ((draft.base = plain(there)), typed())} />
        </span>
      </div>
    {/if}
    {#if problem}
      <div class="box bad" role="alert">
        <b>{problem}</b>
        {#if twin}<span><Way label="Look at it" act={() => open(`rule/${twin}`)} /></span>{/if}
      </div>
    {/if}

    <h2 class="voice">Which mail</h2>
    <div class="pair">
      <Input label="Mail from" choices={form.who in SELDOM ? [...WHO, [form.who, SELDOM[form.who]]] : WHO} bind:value={form.who} why={wrong("who")} still={busy} oninput={typed} />
      {#if form.who === "one"}
        <Input label="The sender" hint="acme.example" bind:value={form.sender} why={wrong("sender")} still={busy} oninput={typed} note="An address, or a domain for each address there. A domain does not fit the ones below it, such as news.acme.example." />
      {/if}
    </div>
    <div class="pair">
      <Input label="What it is" choices={kinds} bind:value={form.what} still={busy} oninput={() => (typed(), (form.type = ""))} />
      {#if types}<Input label="Which ones" choices={[["", "All of them"], ...Object.entries(types).map(([k, words]): [string, string] => [k, cap(words)])]} bind:value={form.type} still={busy} oninput={typed} />{/if}
    </div>
    <div class="pair"><Input label="Older than (days)" kind="number" hint="Any age" bind:value={form.days} why={wrong("days")} still={busy} oninput={typed} /></div>

    <h2 class="voice">What Iris does</h2>
    <Choice label="What Iris does" bare options={does} value={form.does} act={(v) => (typed(), (form.does = v as Form["does"]))} why={wrong("does")} still={busy} />
    {#if acts(form.does)}
      <p class="name fine muted" id="{key}-verbs">Which changes</p>
      <div class="verbs" role="group" aria-labelledby="{key}-verbs">
        {#each verbs as verb (verb)}
          {@const on = form.verbs.includes(verb)}
          <button type="button" class="btn tiny" class:on role="checkbox" aria-checked={on} aria-disabled={busy || undefined} onclick={() => busy || flip(verb)}>{cap(VERBS[verb] ?? verb)}</button>
        {/each}
        {#if !all && !only}<Btn label="More changes" tone="word" tiny local act={() => (all = true)} />{/if}
      </div>
      {#if wrong("verbs")}<p class="why fine" role="alert">{wrong("verbs")}</p>{/if}
      {#if form.does === "allow"}<p class="note">The rule starts no change. It lets a change go through that Iris or a job proposes. By itself, Iris proposes only to archive.</p>{/if}
    {/if}

    <div class="seldom">
      {#if !opened}<Btn label="More" icon="down" tone="word" tiny local act={() => (more = true)} />
      {:else}
        <h2 class="voice">More</h2>
        <div class="pair">
          <Input label="Only with the label" hint="Any label, or none" bind:value={form.label} still={busy} oninput={typed} />
          {#if acts(form.does)}<Input label="Who asks for the change" choices={form.author && !ASKS.some(([k]) => k === form.author) ? [...ASKS, [form.author, form.author]] : ASKS} bind:value={form.author} still={busy} oninput={typed} />{/if}
        </div>
        <Input label="Name" hint={form.does ? shown({ ...form, name: "" }, base).name : ""} bind:value={form.name} still={busy} oninput={typed} />
      {/if}
    </div>

    <h2 class="voice">The rule</h2>
    <div aria-live="polite">
      {#if lack}<p class="muted">{lack[1]}</p>
      {:else}
        <p class="lead">{sentence(rule)}</p>
        {#if rule.effect === "allow" && wide(rule)}<p class="box"><b>This rule is about all your mail</b></p>{/if}
      {/if}
    </div>
  </Page>
{:else}
  <Page title={policy.data ? "This rule is not there any more" : "Edit this rule"} voice line={policy.data ? "Somebody removed it, or the file with your rules changed." : ""}>
    <Lost of={policy} what="this rule" />
    {#if policy.data}<p class="note"><Way label="Look at your rules" act={() => open("rules")} /></p>{/if}
  </Page>
{/if}

<style>
  h2 {
    margin-top: 32px;
  }
  .pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0 16px;
  }
  .name {
    margin: 16px 0 8px;
  }
  .verbs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .on {
    box-shadow: inset 0 0 0 2px var(--color-primary);
  }
  .why {
    margin-top: 4px;
    color: var(--color-error);
  }
  .seldom {
    margin-top: 24px;
  }
  .seldom > :global(.btn) {
    margin-left: -12px;
  }

  @media (max-width: 880px) {
    .pair {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
