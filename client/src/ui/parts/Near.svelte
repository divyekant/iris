<!-- What is near a thing: other pages of Iris, under one title in its voice. -->
<script lang="ts" module>
  export type NearRow = { id: string; title: string; sub?: string; act: () => void };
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
  // The arrow stays on the line of the last letter. A letter can be more than one character.
  const letters = new Intl.Segmenter();
  const cut = (name: string) => [...letters.segment(name)].at(-1)?.index ?? 0;
</script>

<section>
  <h2 class="voice">{title}</h2>
  {#if note}<p class="fine muted">{note}</p>{/if}
  {#each rows as { id, title: name, sub, act } (id)}
    <button type="button" onclick={() => change(act)}>
      <strong>{name.slice(0, cut(name))}<span>{name.slice(cut(name))}<Icon name="ahead" size={12} line={2.4} /></span></strong>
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
  span {
    white-space: nowrap;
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
