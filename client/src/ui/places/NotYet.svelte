<!-- A part of the new look that is not built yet. It leads to the same thing in the old look. Card R6-44 removes it. -->
<script lang="ts">
  import { nav } from "../nav.svelte.ts";
  import Head from "../parts/Head.svelte";
  import Page from "../parts/Page.svelte";
  import StopIris from "../parts/StopIris.svelte";
  import { former, NAMES } from "../route";
  import { screen } from "../screen.svelte.ts";

  let { list = false }: { list?: boolean } = $props();
  // The two places that have the Stop for all of Iris. The view takes it along when it is built.
  const STOPS = ["activity", "settings"];
  const title = $derived(NAMES[nav.list || nav.place]);
</script>

{#snippet door()}<p class="door"><a class="btn go" href="?look=old{nav.old || former(nav)}">Open it in the old look</a></p>{/snippet}

{#if list}
  <Head {title}>{#if STOPS.includes(nav.place) && !nav.list}<StopIris />{/if}</Head>
  {#if screen.small}<div class="foot">This part is not ready yet.{@render door()}</div>{/if}
{:else}
  <Page title="This part is not ready yet." voice line="The old look of Iris has it.">{@render door()}</Page>
{/if}

<style>
  .door {
    margin-top: 16px;
  }
  .foot {
    padding: 8px 20px;
  }
</style>
