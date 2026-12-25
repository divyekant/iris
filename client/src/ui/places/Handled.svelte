<!-- What Iris did without the person, by their rules, and what the rules keep out of the brief. -->
<script lang="ts">
  import { brief, handled, hidden, more } from "../activity.svelte.ts";
  import { day, things } from "../activity";
  import { handledRow } from "../did";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Mails from "../parts/Mails.svelte";
  import Page from "../parts/Page.svelte";
  import Way from "../parts/Way.svelte";

  /** This many rows stand on the page before a press. */
  const ROWS = 12;
  const [list, kept, now] = [handled(), hidden(), brief()];
  const all = $derived(list.data?.actions ?? []);
  let long = $state(false);
  // Each day has its title, as in the list of what happened.
  const days = $derived.by(() => {
    const out = new Map<string, typeof all>();
    for (const a of long ? all : all.slice(0, ROWS)) {
      const name = a.at ? day(a.at) : "Earlier";
      out.set(name, [...(out.get(name) ?? []), a]);
    }
    return [...out];
  });
  // The brief counts the mails, and this list has the changes.
  const n = $derived(Object.values(now.data?.handled?.verbs ?? {}).reduce((a, b) => a + b, 0));
  const out = $derived(kept.data?.count ?? 0);
  const none = $derived(list.data && kept.data && !all.length && !out);
  const problem = $derived(list.error || kept.error);
</script>

<Page title={none ? "Iris did nothing without you yet." : n ? `Iris handled ${things(n, "mail")} for you.` : "What Iris did for you"} voice line={none ? "Your rules say what it can do." : "By your rules, so it did not ask you."}>
  {#if all.length}
    {#each days as [title, rows] (title)}
      <h2 class="voice">{title}</h2>
      <Mails rows={rows.map(handledRow)} act={(id) => open(id)} />
    {/each}
    {#if all.length > ROWS && !long}<p class="more"><Btn label="Show more" tiny act={() => (long = true)} /></p>
    {:else if list.data?.next}<p class="more"><Btn label="Show more" tiny act={() => void more(list)} /></p>{/if}
  {/if}
  {#if out}
    <h2 class="voice">Kept out of your brief</h2>
    <p class="fine muted">Iris did not change these mails. You find them in Find.</p>
    <Mails rows={[{ id: "hidden", name: `${things(out, "thing")} hidden from your brief`, sub: "By your rules", face: { icon: "mail", square: true } }]} act={(id) => open(id)} />
  {/if}
  {#if problem}<p class="note" role="alert">Iris could not read what it did. {problem}</p><p class="more"><Btn label="Try again" tiny act={() => (void list.again(), void kept.again())} /></p>{/if}
  <p class="more"><Way label="See your rules" act={() => open("rules")} /></p>
</Page>

<style>
  .more {
    margin-top: 12px;
  }
</style>
