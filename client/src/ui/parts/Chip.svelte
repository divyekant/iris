<!-- One or two words at the end of a row: when, or how many. -->
<script lang="ts">
  import type { ChipLook } from "./types";
  let { text, tone }: ChipLook = $props();
</script>

<span class="chip {tone ?? ''}">{text}</span>

<style>
  .chip {
    display: inline-block;
    flex: none;
    padding: 0 8px;
    border-radius: var(--radius-full);
    background: var(--tint-text-strong);
    color: var(--color-text);
    font-size: var(--font-size--1);
    font-variant-numeric: tabular-nums;
    line-height: 1.5rem;
    white-space: nowrap;
  }
  .plain {
    padding: 0;
    background: none;
    color: var(--color-text-muted);
  }
  .soon {
    background: var(--tint-warning);
  }
  .late {
    background: var(--color-warning);
    color: var(--color-on-warning);
    font-weight: 600;
  }
  .bad {
    background: var(--tint-error);
    color: var(--color-error);
  }
</style>
