<!-- The rows of one group of Activity, a line when it has none, and a button when there are more. -->
<script lang="ts">
  import type { Thing } from "../brief";
  import { nav, pick } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Row from "../parts/Row.svelte";

  let { rows, none = "", more, label = "Show more" }: { rows: Thing[]; none?: string; more?: () => unknown; label?: string } = $props();
  let busy = $state(false);
  async function go() {
    busy = true;
    await more?.();
    busy = false;
  }
</script>

{#each rows as { id, title, sub, face, chip, calm } (id)}
  <Row {id} {title} {sub} {face} {chip} {calm} on={nav.page === id} act={() => pick(id)} />
{:else}
  {#if none}<p class="foot fine muted">{none}</p>{/if}
{/each}
{#if more}<p class="foot"><Btn {label} tiny busy={busy ? "Loading" : ""} act={go} /></p>{/if}

<style>
  .foot {
    padding: 8px 16px;
  }
  @media (max-width: 880px) {
    .foot {
      padding-left: 20px;
    }
  }
</style>
