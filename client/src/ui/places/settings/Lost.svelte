<!-- The last read failed: what is missing, or that the page can be old, and the way to try again. Nothing shows while the first read runs. -->
<script lang="ts">
  import type { Live } from "../../load.svelte.ts";
  import Btn from "../../parts/Btn.svelte";

  let { of, what }: { of: Live<unknown>; /** It ends "Iris could not read …". */ what: string } = $props();
  let busy = $state(false);
  async function again() {
    busy = true;
    await of.again();
    busy = false;
  }
</script>

{#if of.ready && of.data === undefined}
  <div class="box" role="alert">
    <b>Iris could not read {what}</b>
    {#if of.error}<span>{of.error}</span>{/if}
    <span class="two"><Btn label="Try again" tiny busy={busy ? "Tries again" : ""} act={again} /></span>
  </div>
{:else if of.error}
  <!-- The frame says when Iris does not answer at all. Then there is no error here. -->
  <div class="box" role="status">
    <b>This page can be old</b>
    <span>Iris could not read {what} again. {of.error}</span>
    <span class="two"><Btn label="Try again" tiny busy={busy ? "Tries again" : ""} act={again} /></span>
  </div>
{/if}
