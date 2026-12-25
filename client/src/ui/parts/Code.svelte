<!-- The code of a row, to copy with one press. It says at the place of the press that it worked. -->
<script lang="ts">
  import { copied, copy, digits } from "../copied.svelte.ts";
  import Btn from "./Btn.svelte";

  let { id, code }: { id: string; code: string } = $props();
  const now = $derived(copied(code) === "now");
</script>

<span><Btn label={now ? "Copied" : digits(code)} icon={now ? "tick" : "copy"} more={now ? "" : "Copy the code"} tiny k="b:code {id}" act={() => void copy(code)} /></span>

<style>
  span :global(.btn) {
    font-family: var(--font-family-mono);
    font-size: var(--font-size-0);
  }
</style>
