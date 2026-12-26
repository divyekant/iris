<!-- One line of a mail: its name, what is in it, and the small buttons at its end. What is wrong stands below. -->
<script lang="ts">
  import type { Snippet } from "svelte";

  let { label, why = "", room = false, end, children }: {
    label: string;
    why?: string;
    /** The buttons at the end need a row of their own on a phone. */
    room?: boolean;
    end?: Snippet;
    children: Snippet;
  } = $props();
</script>

<div class="entry" class:wrong={why} role="group" aria-label={label}>
  <span class="muted" aria-hidden="true">{label}</span>
  <div class="in">{@render children()}</div>
  {#if end}<span class="do" class:row={room}>{@render end()}</span>{/if}
  {#if why}<p class="fine" role="alert">{why}</p>{/if}
</div>

<style>
  .entry {
    position: relative;
    display: grid;
    grid-template-columns: var(--label) minmax(0, 1fr) auto;
    align-items: start;
    border-bottom: 1px solid var(--tint-line);
    line-height: 2.75rem;
  }
  .entry:focus-within {
    border-color: var(--color-primary);
  }
  .wrong,
  .wrong:focus-within {
    border-color: var(--color-error);
  }
  .in,
  .do {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 8px;
    min-height: 44px;
  }
  .do {
    position: relative;
    z-index: 1;
    gap: 4px 8px;
    padding: 0 8px;
  }
  /* Two buttons beside the names leave them no room on a phone. */
  @media (max-width: 480px) {
    .row {
      grid-column: 2 / -1;
      margin-top: -4px;
    }
  }
  p {
    grid-column: 2 / -1;
    padding-bottom: 8px;
    color: var(--color-error);
    line-height: 1.25rem;
    overflow-wrap: anywhere;
  }
  .in > :global(:is(input, select)) {
    flex: 1;
    /* An empty field after a name stays on its line. It takes more room with the first letter. */
    field-sizing: content;
    min-width: 44px;
    max-width: 100%;
    height: 44px;
    outline: 0;
    background: none;
    color: var(--color-text);
    /* A phone makes the page larger for a field with smaller words. */
    font-size: var(--font-size-0);
  }
</style>
