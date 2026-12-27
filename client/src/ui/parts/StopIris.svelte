<!--
  Stop for all of Iris: each job, each change of the mailbox and each mail. It stands at the top of Activity and in
  Settings. One press, with no question, because Resume takes it back. Then the band says how far the stop is.
-->
<script lang="ts">
  import { act, stopState } from "../../stop.svelte.ts";
  import Btn from "./Btn.svelte";

  // A stop that is not confirmed has "Stop again" in the band. A Resume can take long, and a stop must be possible then too.
  const there = $derived(stopState.busyAction !== "stop" && !(stopState.stopped && stopState.known));
</script>

{#if there}
  <span class="stop"><Btn label="Stop Iris" tiny act={() => void act("stop")} /><span>It stops jobs, changes and mail.</span></span>
{/if}

<style>
  .stop {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    margin-top: 8px;
  }
  /* The head of a list is muted, but a button is not. */
  .stop :global(.btn) {
    color: var(--color-text);
  }
</style>
