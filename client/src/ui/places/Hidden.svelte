<!-- What the rules keep out of the brief now, and which rule does it. -->
<script lang="ts">
  import { things } from "../activity";
  import { hidden, kept, more } from "../activity.svelte.ts";
  import { hiddenRow, hides, twinRows } from "../did";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Facts from "../parts/Facts.svelte";
  import Mails from "../parts/Mails.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";

  /** This many rows stand on the page before a press. */
  const ROWS = 12;
  const [count, list] = [hidden(), kept()];
  const all = $derived(list.data?.items ?? []);
  let long = $state(false);
  const n = $derived(Math.max(count.data?.count ?? 0, all.length));
  const rules = $derived(new Map(all.map((item) => [item.attention?.rule, hides(item)])));
  // With one rule for all of them, the rule stands beside the page, and else in each row.
  const one = $derived(rules.size === 1 && !list.data?.next ? [...rules][0] : undefined);
</script>

{#snippet aside()}
  <Facts facts={[one ? { name: "Decided by", value: one[1], act: () => open(one[0] ? `rule/${one[0]}` : "rules") } : { name: "Decided by", value: "Your rules", act: () => open("rules") }]} />
{/snippet}

{#if list.data && !all.length}
  <Page title="Your rules hide nothing now." voice line="Each thing that waits for you is in your brief." />
{:else if list.data}
  {@const title = one ? "What it hides" : "What they hide"}
  <Page title="{things(n, 'thing')} hidden from your brief" face={{ icon: "mail", square: true }} line="Iris did this, by your {one ? 'rule' : 'rules'}" {aside}>
    <Result title={one ? "Your rule hides these" : "Your rules hide these"} text="The mails stay in your mailbox." />
    <h2 class="voice">{title}</h2>
    <Mails rows={(long ? all : all.slice(0, ROWS)).flatMap((item) => [hiddenRow(item, !one), ...twinRows(item, list.data?.duplicates?.[item.id])])} act={(id) => open(id)} />
    {#if all.length > ROWS && !long}<p class="more"><Btn label="Show more" tiny act={() => (long = true)} /></p>
    {:else if list.data.next}<p class="more"><Btn label="Show more" tiny act={() => void more(list)} /></p>{/if}
    {#if list.error}<p class="note" role="alert">Iris could not read the newest things. {list.error}</p>{/if}
  </Page>
{:else if list.ready}
  <Page title="Iris could not read what your rules hide." voice line={list.error}><p class="more"><Btn label="Try again" act={() => void list.again()} /></p></Page>
{/if}

<style>
  .more {
    margin-top: 12px;
  }
</style>
