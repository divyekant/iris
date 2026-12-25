<!-- A part of the new look that is not built yet. It leads to the same thing in the old look. Card R6-44 removes it. -->
<script lang="ts">
  import { nav } from "../nav.svelte.ts";
  import Head from "../parts/Head.svelte";
  import { former, NAMES } from "../route";
  import { screen } from "../screen.svelte.ts";

  let { list = false }: { list?: boolean } = $props();
  const title = $derived(NAMES[nav.list || nav.place]);
</script>

{#if list}<Head {title} />{/if}
{#if !list || screen.small}
  <div class="rest">
    <h2 class="voice">This part is not ready yet.</h2>
    <p>The old look of Iris has it.</p>
    <a class="btn go" href="?look=old{nav.old || former(nav)}">Open it in the old look</a>
  </div>
{/if}

<style>
  .rest {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: 60vh;
    padding: 24px;
    text-align: center;
  }
  h2 {
    font-size: var(--font-size-4);
    line-height: 2.25rem;
    text-wrap: balance;
  }
  p {
    margin: 8px 0 24px;
    color: var(--color-text-muted);
  }
</style>
