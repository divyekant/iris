<!-- What is near a thing: other pages of Iris, under one title in its voice. -->
<script lang="ts" module>
  export type NearRow = { id: string; title: string; sub?: string; act: () => void };
</script>

<script lang="ts">
  import { change } from "../motion";
  import Icon from "./Icon.svelte";
  let {
    title, rows,
  }: {
    /** Fixed words of Iris. */
    title: string;
    rows: NearRow[];
  } = $props();
</script>

<section>
  <h2 class="voice">{title}</h2>
  {#each rows as { id, title: name, sub, act } (id)}
    <button type="button" onclick={() => change(act)}>
      <strong>{name}<Icon name="ahead" size={12} line={2.4} /></strong>
      {#if sub}<small class="fine muted">{sub}</small>{/if}
    </button>
  {/each}
</section>

<style>
  button {
    display: block;
    width: calc(100% + 24px);
    min-height: 44px;
    margin: 0 -12px;
    padding: 8px 12px;
    border-radius: var(--radius-lg);
    transition: background var(--time-fast) var(--ease);
  }
  button:hover {
    background: var(--tint-text);
  }
  strong,
  small {
    display: block;
    overflow-wrap: anywhere;
  }
  strong {
    font-weight: 500;
    line-height: 1.25rem;
  }
  strong :global(svg) {
    display: inline-block;
    margin-left: 4px;
    opacity: 0.7;
    vertical-align: -1px;
  }
  button:hover :global(svg) {
    color: var(--color-primary);
    opacity: 1;
  }
</style>
