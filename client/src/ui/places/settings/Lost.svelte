<!-- A page or a list that has no answer of the engine yet: what is missing, and the way to try again. Nothing shows while the first read runs. -->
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
{/if}
