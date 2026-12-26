<!-- The rows of these things. A press opens the page of a thing, and a code has its copy button. -->
<script lang="ts">
  import type { Thing } from "../brief";
  import { nav, pick } from "../nav.svelte.ts";
  import Code from "./Code.svelte";
  import Row from "./Row.svelte";

  let { things }: { things: Thing[] } = $props();
</script>

{#each things as { id, code, ...thing } (id)}
  <Row {id} {...thing} on={nav.page === id} act={() => pick(id)} quick={code ? copy : undefined} />
  {#snippet copy()}<Code {id} code={code ?? ""} />{/snippet}
{/each}
