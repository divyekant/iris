<!-- A rule that Iris suggests, from what you say yes to and what you hide. It starts only after your yes. -->
<script lang="ts" module>
  // What you decided in this window. The engine does not give the suggestion any more, and the page must still say what happened.
  const decided: Record<string, { proposal: Proposal; rule?: number }> = $state({});
</script>

<script lang="ts">
  import { post, wrote, type Policy, type Proposal } from "../../../api";
  import { held, hold, unhold } from "../../hold.svelte.ts";
  import { live } from "../../load.svelte.ts";
  import { change } from "../../motion";
  import { open } from "../../nav.svelte.ts";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import Way from "../../parts/Way.svelte";
  import type { Bar } from "../../parts/types";
  import { because, kindOf, sentence } from "../../rules";
  import { block } from "../../settings";
  import Lost from "./Lost.svelte";
  import Trouble from "./Trouble.svelte";

  let { id }: { id: string } = $props();
  const policy = live<Policy>("policy", 30_000);
  // svelte-ignore state_referenced_locally
  const number = Number(id.split("/")[1]);
  const key = `suggested/${number}`;
  const step = $derived(held(key));
  const said = $derived(decided[number]);
  const proposal = $derived(policy.data?.proposals?.find((p) => p.id === number) ?? said?.proposal);
  const why = $derived(policy.data ? block(policy.data) : "");
  const no = $derived(!!step && step.state !== "failed");

  let busy = $state(false);
  let problem = $state("");
  async function yes(p: Proposal) {
    if (why) return void (problem = "Your rules come first.");
    [busy, problem] = [true, ""];
    let rule: number | undefined;
    let failed = "";
    try {
      await policy.write(async () => {
        const next = await post<Policy>("policy/accept", { version: policy.data?.version ?? null, id: number });
        // The engine gives the rule the next number, so the new rule has the highest one.
        rule = Math.max(...next.rules.map((r) => r.id));
        return next;
      });
    } catch (e) {
      failed = wrote(e, "added the rule", "Iris could not add the rule. Try again.");
    }
    change(() => {
      [busy, problem] = [false, failed];
      if (!failed) decided[number] = { proposal: p, rule };
    });
  }
  function refuse(p: Proposal) {
    problem = "";
    decided[number] = { proposal: $state.snapshot(p) as Proposal };
    void hold(key, () => policy.write(() => post<Policy>("policy/dismiss", { id: number })), (e) => wrote(e, "forgot the suggestion", "Iris could not do this. Try again."));
  }
  const bar = $derived.by((): Bar | undefined => {
    const p = proposal;
    if (!p || no || said?.rule) return undefined;
    return {
      no: { label: "No", act: () => refuse(p) },
      main: { label: "Add the rule", tone: "go", off: !!why, busy: busy ? "Iris adds it" : undefined, act: () => void yes(p) },
      tell: policy.data?.mode === "observe" && kindOf(p.rule) === "allowed" ? "Iris only looks now. It follows this rule after you let it follow your rules." : "You can remove the rule at any time.",
    };
  });
</script>

{#if proposal}
  <Page title={proposal.rule.name} face={{ icon: "rules", square: true }} line="Iris suggests a rule" {bar}>
    {#if problem || step?.state === "failed"}<div class="box bad" role="alert"><b>{problem || step?.why}</b></div>{/if}
    {#if said?.rule}
      <Result title="You added this rule" text={policy.data?.mode === "observe" && kindOf(proposal.rule) === "allowed" ? "Iris follows it after you let it follow your rules." : "Iris follows it from now on."}>
        <Way label="Look at the rule" act={() => open(`rule/${said.rule}`)} />
      </Result>
    {:else if no}
      <Result title="You said no to this rule" text="Iris does not suggest it again." undo={step?.state === "waits" ? { label: "Undo", act: () => unhold(key) } : undefined} />
    {:else if policy.data}<Trouble policy={policy.data} first="add this rule" />{/if}
    <p class="lead">{because(proposal)}</p>
    <h2 class="voice">The rule</h2>
    <p>{sentence(proposal.rule)}</p>
  </Page>
{:else}
  <Page title={policy.data ? "Iris does not suggest this any more" : "A rule that Iris suggests"} voice line={policy.data ? "You decided it already, or what you do changed." : ""}>
    <Lost of={policy} what="this suggestion" />
    {#if policy.data}<p class="note"><Way label="Look at your rules" act={() => open("rules")} /></p>{/if}
  </Page>
{/if}
