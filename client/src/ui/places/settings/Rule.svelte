<!-- One rule: what it says, what it did last, and the way to remove it. -->
<script lang="ts" module>
  import type { Rule } from "../../../api";

  // The rules that you removed in this window. The engine does not give them any more, and the page must still say what happened.
  // `key` names one removal: the file can bring a rule with this number back, and you can remove that one too.
  const removed: Record<string, { rule: Rule; key: string }> = $state({});
  let count = 0;
</script>

<script lang="ts">
  import { post, wrote, type LedgerPage, type Policy } from "../../../api";
  import { held, hold, unhold } from "../../hold.svelte.ts";
  import { live, moment } from "../../load.svelte.ts";
  import { open } from "../../nav.svelte.ts";
  import Facts, { type Fact } from "../../parts/Facts.svelte";
  import Near from "../../parts/Near.svelte";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import Way from "../../parts/Way.svelte";
  import { last, lineOf, runsNow, same, sentence, without } from "../../rules";
  import { ago } from "../../say";
  import { stopState } from "../../../stop.svelte.ts";
  import { block } from "../../settings";
  import Lost from "./Lost.svelte";
  import Trouble from "./Trouble.svelte";

  let { id }: { id: string } = $props();
  const policy = live<Policy>("policy", 30_000);
  // svelte-ignore state_referenced_locally
  const number = Number(id.split("/")[1]);
  // What the rule did last. The engine looks for it, because it can be far back in the history.
  const ledger = live<LedgerPage>(`ledger?rule=${number}&limit=3`, 30_000);

  // The engine gives the changes of the text that the rule has now. So an answer from before this moment can be of another text.
  let from = $state(moment());

  const step = $derived(removed[number] && held(removed[number].key));
  const there = $derived(policy.data?.rules.find((r) => r.id === number));
  // The file can bring a rule with this number back: then it is a rule again, and not the removed one.
  const gone = $derived(step && step.state !== "failed" && !(step.state === "done" && there));
  // After a removal that failed, a rule that is not there was removed by somebody else, such as the end of its job.
  const rule = $derived(there ?? (gone ? removed[number]?.rule : undefined));
  const runs = $derived(runsNow(policy.data?.mode ?? "observe", stopState));
  const why = $derived(policy.data ? block(policy.data) : "");
  const facts = $derived<Fact[]>(
    rule
      ? [
          ...(rule.job ? [{ name: "Job", value: "The job of this rule", act: () => open(rule.job as string) }] : [{ name: "Where", value: "In all your accounts" }]),
          { name: "Since", value: ago(rule.added) },
          { name: "From", value: rule.by === "proposal" ? "Iris suggested it, and you said yes" : "You wrote it" },
        ]
      : [],
  );
  const did = $derived(rule?.effect === "allow" && ledger.since > from ? (ledger.data?.entries ?? []) : []);
  let text = "";
  $effect(() => {
    const now = there ? JSON.stringify([there.effect, there.verbs, there.when, there.job]) : text;
    if (now === text) return;
    if (text) {
      from = moment();
      void ledger.again();
    }
    text = now;
  });

  let asks = $state(false);
  function remove(rule: Rule) {
    asks = false;
    const key = `rule/${number}/${++count}`;
    removed[number] = { rule: $state.snapshot(rule) as Rule, key };
    let version = 0;
    void hold(
      key,
      () =>
        policy.write(async () => {
          // The person said yes to the rule on this page. The file can have another one with this number now.
          const now = await policy.read();
          const mine = now.rules.find((r) => r.id === number);
          if (!mine) throw new Error("The rule was not there any more.");
          if (!same(mine, rule)) throw new Error("This rule changed a moment ago, so Iris did not remove it. Look at it again.");
          version = now.version ?? 0;
          return post<Policy>("policy/remove", { version, id: number });
          // With no answer, the next version without the rule is this removal: the engine takes one change for each version.
        }, (now) => now.version === version + 1 && !now.rules.some((r) => r.id === number)),
      (e) => wrote(e, "removed the rule", "Iris could not remove the rule. Try again."),
    );
  }
</script>

{#snippet aside()}<Facts {facts} />{/snippet}

{#if rule}
  <Page
    title={rule.name}
    face={{ icon: "rules", square: true }}
    line={gone ? (step?.state === "done" ? "A rule that you removed" : "Iris removes this rule") : lineOf(rule, runs).replace(/\.$/, "")}
    more={gone || why || asks ? [] : [{ label: "Remove this rule", act: () => (asks = true) }]}
    bar={asks ? { ask: { title: "Remove this rule?", text: `${without(rule, runs)} To have it back, you write it again.`, no: { label: "Keep it", act: () => (asks = false) }, yes: { label: "Remove it", tone: "danger", act: () => remove(rule) } } } : undefined}
    {aside}
  >
    <Lost of={policy} what="this rule" />
    {#if step?.state === "failed"}<div class="box bad" role="alert"><b>{step.why}</b></div>{/if}
    {#if gone}
      <!-- The rule still counts until the engine removed it. -->
      <Result title={step?.state === "done" ? "You removed this rule" : "Iris removes this rule"} text={step?.state === "done" ? without(rule, runs).replace(/(without) this rule/i, "$1 it") : "Until then, the rule still counts."} undo={step?.state === "waits" ? { label: "Undo", act: () => unhold(removed[number].key) } : undefined} />
    {:else if policy.data}<Trouble policy={policy.data} first="remove this rule" />{/if}
    <p class="lead">{sentence(rule)}</p>
    {#if !gone}<p class="note">{without(rule, runs)}</p>{/if}
    {#if rule.effect === "allow"}<Lost of={ledger} what="what it did last" />{/if}
    {#if did.length}
      <div class="did"><Near title="What it did last" rows={did.map((e) => ({ ...last(e), act: () => open(e.id) }))} /></div>
    {/if}
  </Page>
{:else}
  <Page title={policy.data ? "This rule is not there any more" : "Your rules"} voice line={policy.data ? "Somebody removed it, or the file with your rules changed." : ""}>
    <Lost of={policy} what="this rule" />
    {#if policy.data}<p class="note"><Way label="Look at your rules" act={() => open("rules")} /></p>{/if}
  </Page>
{/if}

<style>
  .did {
    margin-top: 32px;
  }
</style>
