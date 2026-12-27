<!-- The rows of one group of Activity, 50 before a press, a line when it has none, and a button when there are more. `part`: the rows of a press, if not 50. `one`: draws a row that has more than a title and a page. -->
<script lang="ts" generics="T extends Thing">
  import type { Snippet } from "svelte";
  import type { Thing } from "../brief";
  import { pick, stands } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Row from "../parts/Row.svelte";

  let { rows, none = "", more, label = "Show more", part = 50, one }: { rows: T[]; none?: string; more?: () => unknown; label?: string; part?: number; one?: Snippet<[T]> } = $props();
  // svelte-ignore state_referenced_locally
  let most = $state(part);
  const long = $derived(rows.length > most);
  let busy = $state(false);
  async function go() {
    busy = true;
    if (!long) await more?.();
    most += part;
    busy = false;
  }
</script>

{#each rows.slice(0, most) as row (row.id)}
  {@const { id, title, sub, face, chip, calm } = row}
  {#if one}{@render one(row)}{:else}<Row {id} {title} {sub} {face} {chip} {calm} on={stands(id)} act={() => pick(id)} />{/if}
{:else}
  {#if none}<p class="foot fine muted">{none}</p>{/if}
{/each}
{#if more || long}<p class="foot"><Btn label={long ? "Show more" : label} tiny busy={busy ? "Loading" : ""} act={go} /></p>{/if}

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
