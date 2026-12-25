<!--
  The page of a thing that is not here: it opens, Iris does not have it, or the engine gave no answer.
  A page shows it as long as its `live` has no data.
-->
<script lang="ts">
  import type { Live } from "../load.svelte.ts";
  import { next } from "../walk.svelte.ts";
  import Btn from "./Btn.svelte";
  import Page from "./Page.svelte";

  let {
    from, name,
  }: {
    from: Pick<Live<unknown>, "ready" | "status" | "error" | "again">;
    /** The kind of the thing, in a fixed word of Iris: "mail". */
    name: string;
  } = $props();

  // The engine answers in a moment. Words that show only for that moment would be a flash.
  let slow = $state(false);
  $effect(() => {
    const timer = setTimeout(() => (slow = true), 400);
    return () => clearTimeout(timer);
  });
  let reads = $state(false);
  async function again() {
    reads = true;
    await from.again();
    reads = false;
  }
</script>

{#if from.status === 404}
  <Page title="Iris does not have this {name}." voice line="It is not here any more, or its address is wrong." bar={next()} />
{:else if from.ready}
  <Page title="Iris cannot show this {name} now." voice line={from.error || "The line at the top says why."}>
    <p class="note"><Btn label="Try again" busy={reads ? "Trying again" : ""} act={again} /></p>
  </Page>
{:else if slow}
  <Page title="Iris opens this {name}." voice />
{/if}
