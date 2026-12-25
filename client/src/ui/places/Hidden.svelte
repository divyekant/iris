<!-- What the rules keep out of the brief now, and which rule does it. -->
<script lang="ts">
  import { things } from "../activity";
  import { clock, kept, Steady } from "../activity.svelte.ts";
  import { hiddenRow, hides, twinRows } from "../did";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Facts from "../parts/Facts.svelte";
  import Hint from "../parts/Hint.svelte";
  import Mails from "../parts/Mails.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";

  /** This many rows stand on the page before a press. */
  const ROWS = 12;
  const list = kept();
  // A row keeps its place when a rule does not hide it any more, and a new one waits for a press.
  const board = new Steady([list], clock(() => 30_000), () => [{ name: "", things: (list.data?.items ?? []).map((item) => ({ id: item.id, title: "", sub: "", face: {}, item })) }]);
  const all = $derived(board.of(""));
  let long = $state(false);
  // What waits for a press is not in the number.
  const n = $derived(Math.max(0, (list.data?.count ?? 0) - board.news));
  const rules = $derived(new Map(all.filter((t) => !t.calm).map(({ item }) => [item!.attention?.rule, hides(item!)])));
  // With one rule for all of them, the rule stands beside the page, and else in each row.
  const one = $derived(rules.size === 1 && !list.data?.next ? [...rules][0] : undefined);
</script>

{#snippet aside()}
  <Facts facts={[one ? { name: "Decided by", value: one[1], act: () => open(one[0] ? `rule/${one[0]}` : "rules") } : { name: "Decided by", value: "Your rules", act: () => open("rules") }]} />
{/snippet}
{#snippet body()}
  {#if board.news}<Hint icon="down" fresh k="news" act={board.show}>{things(board.news, "new thing")} came in. Show {board.news === 1 ? "it" : "them"}</Hint>{/if}
  {#if n}
    <Result title={one ? "Your rule hides these" : "Your rules hide these"} text="The mails stay in your mailbox." />
    <h2 class="voice">{one ? "What it hides" : "What they hide"}</h2>
  {/if}
  {#if all.length}<Mails rows={(long ? all : all.slice(0, ROWS)).flatMap(({ item, calm }) => [hiddenRow(item!, !one, calm), ...twinRows(item!, list.data?.duplicates?.[item!.id])])} act={(id) => open(id)} />{/if}
  {#if all.length > ROWS && !long}<p class="more"><Btn label="Show more" tiny act={() => (long = true)} /></p>
  {:else if list.data?.next}<p class="more"><Btn label="Show more" tiny act={() => void board.more(list)} /></p>{/if}
  {#if list.error}<p class="note" role="alert">Iris could not read the newest things. {list.error}</p>{/if}
{/snippet}

{#if list.data && !n}
  <Page title={board.current ? "Your rules hide nothing now." : "What your rules hide"} voice line={board.current ? "Each thing that waits for you is in your brief." : "Something new came in."}>{@render body()}</Page>
{:else if list.data}
  <Page title="{things(n, 'thing')} hidden from your brief" face={{ icon: "mail", square: true }} line="Iris did this, by your {one ? 'rule' : 'rules'}" {aside}>{@render body()}</Page>
{:else if list.ready}
  <Page title="Iris could not read what your rules hide." voice line={list.error}><p class="more"><Btn label="Try again" act={() => void list.again()} /></p></Page>
{/if}

<style>
  .more {
    margin-top: 12px;
  }
</style>
