<!-- What is near a thing: other pages of Iris, under one title in its voice. -->
<script lang="ts" module>
  export type NearRow = { id: string; title: string; sub?: string; /** The number of its mark in the text of the page. */ n?: number; act?: () => void };
</script>

<script lang="ts">
  import { change } from "../motion";
  import Icon from "./Icon.svelte";
  let {
    title, note = "", rows,
  }: {
    /** Fixed words of Iris. */
    title: string;
    /** A line of Iris below the title. */
    note?: string;
    rows: NearRow[];
  } = $props();
</script>

<section>
  <h2 class="voice">{title}</h2>
  {#if note}<p class="fine muted">{note}</p>{/if}
  {#each rows as { id, title: name, sub, n, act } (id)}
    {#if act}
      <button type="button" class:marked={!!n} onclick={() => change(act)}>
        {#if n}<span class="n" aria-hidden="true">{n}</span>{/if}
        <strong>{name}<Icon name="ahead" size={12} line={2.4} /></strong>
        {#if sub}<small class="fine muted">{sub}</small>{/if}
      </button>
    {:else}
      <!-- Iris does not have it any more, so there is no page to open. -->
      <p><strong>{name}</strong>{#if sub}<small class="fine muted">{sub}</small>{/if}</p>
    {/if}
  {/each}
</section>

<style>
  p {
    padding: 8px 0;
  }
  button {
    display: block;
    width: calc(100% + 24px);
    min-height: 44px;
    margin: 0 -12px;
    padding: 8px 12px;
    border-radius: var(--radius-lg);
    transition: background var(--time-fast) var(--ease);
  }
  .marked {
    position: relative;
    padding-left: 40px;
  }
  .n {
    position: absolute;
    top: 8px;
    left: 12px;
    display: grid;
    place-items: center;
    min-width: 20px;
    height: 20px;
    border-radius: var(--radius-full);
    background: var(--tint-text-strong);
    font-size: var(--font-size--1);
    font-weight: 600;
    line-height: 1;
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
    padding-right: 16px;
    font-weight: 500;
    line-height: 1.25rem;
  }
  /* The arrow stands in the padding, so it never goes to a line of its own. */
  strong :global(svg) {
    display: inline-block;
    margin: 0 -16px 0 4px;
    opacity: 0.7;
    vertical-align: -1px;
  }
  button:hover :global(svg) {
    color: var(--color-primary);
    opacity: 1;
  }
</style>
