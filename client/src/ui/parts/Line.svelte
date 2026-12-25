<!-- A line in a page that opens another page: a mail, a thing, or a step that Iris did. With no `act`, it only says something. -->
<script lang="ts">
  import { change } from "../motion";
  import { ago } from "../say";
  import Face from "./Face.svelte";
  import Icon from "./Icon.svelte";
  import type { FaceLook } from "./types";

  let { face, title, sub = "", all = [], date, act }: { face: FaceLook; title: string; sub?: string; /** Lines that show in full, such as what a change did. */ all?: string[]; date?: string | null; act?: () => void } = $props();
  // The arrow stays on the line of the last word.
  const cut = $derived(title.lastIndexOf(" ") + 1);
  const short = $derived(title.length - cut <= 24);
</script>

{#snippet inside()}
  <Face {...face} />
  <span class="words">
    <strong>{title.slice(0, cut)}<span class:short>{title.slice(cut)}{#if act}<Icon name="ahead" size={12} line={2.4} />{/if}</span></strong>
    {#if sub}<small class="fine muted">{sub}</small>{/if}
    {#each all as text, i (i)}<small class="full fine muted">{text}</small>{/each}
  </span>
  {#if date}<time class="fine muted" datetime={date}>{ago(date)}</time>{/if}
{/snippet}

{#if act}<button type="button" class="line" onclick={() => change(act)}>{@render inside()}</button>{:else}<div class="line">{@render inside()}</div>{/if}

<style>
  .line {
    display: grid;
    grid-template-columns: 36px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 56px;
    padding: 8px 0;
    border-bottom: 1px solid var(--tint-line);
  }
  strong,
  small {
    display: block;
    overflow-wrap: anywhere;
  }
  strong {
    font-weight: 500;
    line-height: 1.25rem;
    transition: color var(--time-fast) var(--ease);
  }
  .short {
    white-space: nowrap;
  }
  small {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .full {
    display: block;
  }
  strong :global(svg) {
    display: inline-block;
    margin-left: 4px;
    vertical-align: -1px;
    opacity: 0.7;
  }
  button.line:hover strong {
    color: var(--color-primary);
  }
  /* The phone: the date is beside the title, so the second line has the full width. */
  @media (max-width: 880px) {
    .line {
      gap: 0 12px;
    }
    .words {
      display: contents;
    }
    .line > :global(.face) {
      grid-row: 1 / 3;
    }
    time {
      grid-area: 1 / 3;
    }
    small {
      grid-area: 2 / 2 / 3 / 4;
    }
  }
</style>
