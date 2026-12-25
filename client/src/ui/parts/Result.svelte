<!-- What the person decided, and what it does. The way back stands in the corner only while the engine can go back. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Btn from "./Btn.svelte";
  import type { Step } from "./types";
  let { title, text = "", undo, children }: { title: string; text?: string; undo?: Step; children?: Snippet } = $props();
</script>

<div class="result" role="status" data-k="res">
  <b>{title}</b>
  {#if undo}<Btn {...undo} tiny />{/if}
  {#if text}<span>{text}</span>{/if}
  {#if children}<div>{@render children()}</div>{/if}
</div>

<style>
  .result {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 12px;
    margin: 16px 0 0;
    padding: 16px;
    border-radius: var(--radius-lg);
    background: var(--tint-mine);
  }
  .result > span,
  .result > div {
    grid-column: 1 / -1;
  }
  b {
    padding: 4px 0;
  }
  .result > :global(.btn) {
    margin: -4px -4px 0 0;
  }
</style>
