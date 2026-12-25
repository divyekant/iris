<!-- A part of the new look that is not built yet. It leads to the same thing in the old look. Card R6-44 removes it. -->
<script lang="ts">
  import { nav } from "../nav.svelte.ts";
  import Command from "../parts/Command.svelte";
  import Head from "../parts/Head.svelte";
  import Page from "../parts/Page.svelte";
  import StopIris from "../parts/StopIris.svelte";
  import { former, NAMES } from "../route";
  import { screen } from "../screen.svelte.ts";

  let { list = false }: { list?: boolean } = $props();
  const title = $derived(NAMES[nav.list || nav.place]);
</script>

{#snippet door()}<p class="door"><a class="btn go" href="?look=old{nav.old || former(nav)}">Open it in the old look</a></p>{/snippet}

{#if list}
  <Head {title}><!-- The Stop for all of Iris stays in Settings. The view takes it along when it is built. -->{#if nav.place === "settings" && !nav.list}<StopIris />{/if}</Head>
  {#if screen.small}<div class="foot">This part is not ready yet.{@render door()}</div>{/if}
{:else if nav.place === "settings" && nav.page === "model"}
  <!-- The old look has no page for the model and its money. -->
  <Page title="This part is not ready yet." voice line="You can do it in Terminal, on the machine that runs Iris.">
    <p class="lead">To choose what reads your mail, run one of these:</p>
    <Command text="iris model set local http://localhost:11434/v1 your-model" />
    <p class="note">For a model on that machine. No mail text leaves it. Put in the address of your server and the name of your model.</p>
    <Command text="iris model set anthropic claude-opus-5-6" />
    <p class="note">Iris then sends the text of your mail to Anthropic.</p>
    <p class="lead">If Anthropic refuses your key, give Iris a new one. Run:</p>
    <Command text="iris model key" />
    <p class="lead">With Anthropic, say how much Iris may spend. Run:</p>
    <Command text="iris understand --estimate" />
    <p class="note">It shows the cost. It also shows the command that sets the amount.</p>
  </Page>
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
