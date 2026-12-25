<!-- What you wrote: at the right side of the page, in the color of what is yours. A draft, or a mail that leaves soon. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Btn from "./Btn.svelte";
  import type { Step } from "./types";

  let {
    title, note = "", text, step, read = false, children,
  }: {
    /** "Your reply to Dana". */
    title: string;
    /** When it leaves, or who else gets it. */
    note?: string;
    text: string;
    /** What you can still do, such as "Stop it". */
    step?: Step;
    /** Send acts on these words, so the phone brings the person to them first. */
    read?: boolean;
    /** The files, and the line of the time that is left. */
    children?: Snippet;
  } = $props();
</script>

<div class="mine" role="group" aria-label={title} data-k="mine" data-read={read ? "mine" : undefined}>
  <b class="fine">{title}</b>
  {#if note}<small class="fine muted">{note}</small>{/if}
  <p>{text}</p>
  {@render children?.()}
  {#if step}<span class="step"><Btn {...step} tiny /></span>{/if}
</div>

<style>
  .mine {
    position: relative;
    display: grid;
    margin: 16px 0 0 48px;
    padding: 12px 16px 20px;
    border-radius: var(--radius-xl) var(--radius-xl) var(--radius-sm) var(--radius-xl);
    background: var(--tint-mine);
  }
  b {
    overflow: hidden;
    padding-right: 88px;
    line-height: 2rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small {
    font-variant-numeric: tabular-nums;
  }
  p {
    margin-top: 4px;
    overflow-wrap: anywhere;
    text-wrap: pretty;
    white-space: pre-wrap;
  }
  .step {
    position: absolute;
    top: 12px;
    right: 12px;
  }
  @media (max-width: 880px) {
    .mine {
      margin-left: 32px;
    }
  }
</style>
