<!-- A rule that Iris suggests, from what you say yes to and what you hide. It starts only after your yes. -->
<script lang="ts" module>
  import type { Proposal } from "../../../api";

  // What you decided in this window. The engine does not give the suggestion any more, and the page must still say what happened.
  // `lost`: the answer did not come. The rule is there, but nobody knows if your press did it.
  const decided: Record<string, { proposal: Proposal; rule?: number; lost?: boolean }> = $state({});
</script>

<script lang="ts">
  import { post, wrote, type Policy } from "../../../api";
  import { held, hold, sure, unhold } from "../../hold.svelte.ts";
  import { live } from "../../load.svelte.ts";
  import { change } from "../../motion";
  import { open } from "../../nav.svelte.ts";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import Way from "../../parts/Way.svelte";
  import type { Bar } from "../../parts/types";
  import { alike, because, kindOf, runsNow, sentence, starts } from "../../rules";
  import { stopState } from "../../../stop.svelte.ts";
  import { block } from "../../settings";
  import { settle } from "../../settled.svelte.ts";
  import Lost from "./Lost.svelte";
  import Trouble from "./Trouble.svelte";

  let { id }: { id: string } = $props();
  const policy = live<Policy>("policy", 30_000);
  // svelte-ignore state_referenced_locally
  const number = Number(id.split("/")[1]);
  const key = `suggested/${number}`;
  const step = $derived(held(key));
  const said = $derived(decided[number]);
  // With no answer to your no, Iris can have another reason to give the suggestion no more. So the page does not say that you decided it.
  const lost = $derived(step?.state === "failed" && !said?.rule);
  // The rule that your yes made, while it is there and says the same. You can remove it, and the file can change it.
  const mine = $derived(said?.rule && policy.data?.rules.some((r) => r.id === said.rule && r.name === said.proposal.rule.name && alike(r, said.proposal.rule)) ? said.rule : undefined);
  const proposal = $derived(policy.data?.proposals?.find((p) => p.id === number) ?? (lost || (said?.rule && !mine) ? undefined : said?.proposal));
  const runs = $derived(runsNow(policy.data?.mode ?? "observe", stopState));
  const why = $derived(policy.data ? block(policy.data) : "");
  const no = $derived(!!step && step.state !== "failed");

  const gone = (now: Policy) => !now.proposals?.some((q) => q.id === number);
  let busy = $state(false);
  let problem = $state("");
  async function yes(p: Proposal) {
    if (why) return void (problem = "Your rules come first.");
    [busy, problem] = [true, ""];
    let rule: number | undefined;
    const had = policy.data?.rules.map((r) => r.id) ?? [];
    // Another window can add a rule too, so the new rule must be the one that you saw.
    const added = (now: Policy) => {
      rule = now.rules.find((r) => !had.includes(r.id) && r.name === p.rule.name && alike(r, p.rule))?.id;
      return !!rule && gone(now);
    };
    let failed = "";
    let lost = false;
    try {
      const work = policy.write(async () => {
        const next = await post<Policy>("policy/accept", { version: policy.data?.version ?? null, id: number });
        added(next);
        return next;
      }, (now) => (lost = added(now)));
      settle(key, "You added it", "done", work);
      await work;
    } catch (e) {
      failed = wrote(e, "added the rule", "Iris could not add the rule. Try again.");
    }
    change(() => {
      [busy, problem] = [false, failed];
      // With no such rule, another window removed it again. Then the page says that the suggestion is gone.
      if (!failed && rule) decided[number] = { proposal: p, rule, lost };
    });
  }
  function refuse(p: Proposal) {
    if (busy) return;
    problem = "";
    decided[number] = { proposal: $state.snapshot(p) as Proposal };
    const end = hold(key, () => policy.write(() => post<Policy>("policy/dismiss", { id: number })), (e) => wrote(e, "forgot the suggestion", "Iris could not do this. Try again."));
    settle(key, "You said no", "done", sure(end));
  }
  const bar = $derived.by((): Bar | undefined => {
    const p = proposal;
    if (!p || no || mine) return undefined;
    return {
      no: { label: "No", off: busy, act: () => refuse(p) },
      main: { label: "Add the rule", tone: "go", off: !!why, busy: busy ? "Iris adds it" : undefined, act: () => void yes(p) },
      tell: runs !== "apply" && kindOf(p.rule) !== "brief" ? starts(p.rule, runs) : "You can remove the rule at any time.",
    };
  });
</script>

{#if proposal}
  <Page title={proposal.rule.name} face={{ icon: "rules", square: true }} line="Iris suggests a rule" {bar}>
    <Lost of={policy} what="this suggestion" />
    {#if problem || step?.state === "failed"}<div class="box bad" role="alert"><b>{problem || step?.why}</b></div>{/if}
    {#if mine}
      <Result title={said?.lost ? "Iris has this rule now" : "You added this rule"} text={starts(proposal.rule, runs)}>
        <Way label="Look at the rule" act={() => open(`rule/${mine}`)} />
      </Result>
    {:else if no}
      <Result title="You said no to this rule" text="Iris does not suggest it again." undo={step?.state === "waits" ? { label: "Undo", act: () => unhold(key) } : undefined} />
    {:else if policy.data}<Trouble policy={policy.data} first="add this rule" />{/if}
    <p class="lead">{because(proposal, runs)}</p>
    <h2 class="voice">The rule</h2>
    <p>{sentence(proposal.rule)}</p>
  </Page>
{:else}
  <Page title={policy.data ? "Iris does not suggest this any more" : "A rule that Iris suggests"} voice line={policy.data ? "You decided it already, or what you do changed." : ""}>
    <Lost of={policy} what="this suggestion" />
    {#if problem}<div class="box bad" role="alert"><b>{problem}</b></div>{/if}
    {#if policy.data}<p class="note"><Way label="Look at your rules" act={() => open("rules")} /></p>{/if}
  </Page>
{/if}
