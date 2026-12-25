<!-- More mails or things of one change: 40 at a time, and only when the person asks. -->
<script lang="ts" module>
  /** How many come with one press. */
  export const MORE = 40;
</script>

<script lang="ts">
  import { live } from "../load.svelte.ts";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Line from "../parts/Line.svelte";
  import { lines } from "../change-read";

  // The list of a change never changes: a new version of the request has its own changes.
  let { ids, things, of }: { ids: string[]; things: boolean; of: string } = $props();
  // svelte-ignore state_referenced_locally
  const more = live(`lines:${of}`, 0, () => lines(ids, things));
</script>

{#if more.data}
  {#each more.data as { id, gone, ...line } (id)}<Line {...line} act={gone ? undefined : () => open(id)} />{/each}
{:else if more.ready}
  <p class="note" role="alert">{more.error || "Iris could not load these mails."} <Btn label="Try again" tiny act={() => void more.again()} /></p>
{:else}
  <p class="note">Iris gets the mails.</p>
{/if}
