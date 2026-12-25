<!-- What Iris did without the person, by their rules, and what the rules keep out of the brief. -->
<script lang="ts">
  import { clock, handled, hidden, Steady } from "../activity.svelte.ts";
  import { decided, handledRow, KEPT, oldRow } from "../did";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Hint from "../parts/Hint.svelte";
  import Mails from "../parts/Mails.svelte";
  import Page from "../parts/Page.svelte";
  import Way from "../parts/Way.svelte";

  /** This many rows stand on the page before a press. */
  const ROWS = 12;
  const [list, kept] = [handled(), hidden()];
  const time = clock(() => 30_000);
  // A row keeps its place while its state changes, and a new one waits for a press.
  const board = new Steady([list, kept], time, () => decided(list.data?.actions ?? [], kept.data?.count, time.now));
  let long = $state(false);
  const days = $derived(board.groups.filter((g) => g.name !== KEPT));
  const all = $derived(days.reduce((n, g) => n + g.things.length, 0));
  const shown = $derived.by(() => {
    let left = long ? Infinity : ROWS;
    return days.map(({ name, things }) => {
      const rows = things.slice(0, left);
      left -= rows.length;
      return { name, rows: rows.map((t) => (t.calm ? oldRow(t.id) : handledRow(t.did!))) };
    }).filter((g) => g.rows.length);
  });
  const none = $derived(board.empty && !board.changed);
  const problem = $derived(list.error || kept.error);
  const headline = KEPT;
</script>

<!-- A rule can decide an action that waits or that the person refused later, so the title does not say that each one is done. -->
<Page title={none ? "Iris did nothing without you yet." : "What your rules decided"} voice line={none ? "Your rules say what it can do." : "Iris did not ask you about these."}>
  {#if board.changed}<Hint icon="down" fresh k="news" act={board.show}>The list changed. Show the new one</Hint>{/if}
  {#each shown as { name: title, rows } (title)}
    <h2 class="voice">{title}</h2>
    <Mails {rows} act={(id) => open(id)} />
  {/each}
  {#if all > ROWS && !long}<p class="more"><Btn label="Show more" tiny act={() => (long = true)} /></p>
  {:else if all && list.data?.next}<p class="more"><Btn label="Show more" tiny act={() => void board.more(list)} /></p>{/if}
  {#each board.of(KEPT) as row (row.id)}
    <h2 class="voice">{headline}</h2>
    <p class="fine muted">Iris did not change these mails. You find them in Find.</p>
    <Mails rows={[{ id: row.id, name: row.title, sub: row.sub, face: row.face }]} act={(id) => open(id)} />
  {/each}
  {#if problem}<p class="note" role="alert">Iris could not read what your rules decided. {problem}</p><p class="more"><Btn label="Try again" tiny act={() => (void list.again(), void kept.again())} /></p>{/if}
  <p class="more"><Way label="See your rules" act={() => open("rules")} /></p>
</Page>

<style>
  .more {
    margin-top: 12px;
  }
</style>
