<!-- What the rules keep out of the brief now, and which rule does it. -->
<script lang="ts">
  import { things } from "../activity";
  import { clock, kept, Steady } from "../activity.svelte.ts";
  import { hiddenRow, hides, oldRow, twinRows } from "../did";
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
  // The rows keep their places while the person looks. A change waits for a press, and then the page says no number.
  const board = new Steady([list], clock(() => 30_000), () => [{ name: "", things: (list.data?.items ?? []).map((item) => ({ id: item.id, title: "", sub: "", face: {}, item })) }]);
  const all = $derived(board.of(""));
  let long = $state(false);
  const n = $derived(list.data?.count ?? 0);
  const title = $derived(board.changed ? "What your rules hide" : n ? `${things(n, "thing")} hidden from your brief` : "Your rules hide nothing now.");
  const rules = $derived(new Map(all.filter((t) => !t.calm).map(({ item }) => [item!.attention?.rule, hides(item!)])));
  // With one rule for all of them, the rule stands beside the page, and else in each row.
  const one = $derived(rules.size === 1 && !list.data?.next ? [...rules][0] : undefined);
  const headline = $derived(one ? "What it hides" : "What they hide");
</script>

{#snippet aside()}
  <Facts facts={[one ? { name: "Decided by", value: one[1], act: () => open(one[0] ? `rule/${one[0]}` : "rules") } : { name: "Decided by", value: "Your rules", act: () => open("rules") }]} />
{/snippet}
{#if list.data}
  <Page {title} voice={!all.length} face={all.length ? { icon: "mail", square: true } : undefined} line={all.length || board.changed ? `Iris did this, by your ${one ? "rule" : "rules"}` : "Each thing that waits for you is in your brief."} aside={all.length ? aside : undefined}>
    {#if board.changed}<Hint icon="down" fresh k="news" act={board.show}>The list changed. Show the new one</Hint>{/if}
    {#if all.length}
      <Result title={one ? "Your rule hides these" : "Your rules hide these"} text="The mails stay in your mailbox." />
      <h2 class="voice">{headline}</h2>
      <Mails rows={(long ? all : all.slice(0, ROWS)).flatMap(({ id, item, calm }) => (calm ? [oldRow(id)] : [hiddenRow(item!, !one), ...twinRows(item!, list.data?.duplicates?.[item!.id])]))} act={(id) => open(id)} />
      {#if all.length > ROWS && !long}<p class="more"><Btn label="Show more" tiny act={() => (long = true)} /></p>
      {:else if list.data.next}<p class="more"><Btn label="Show more" tiny act={() => void board.more(list)} /></p>{/if}
    {/if}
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
