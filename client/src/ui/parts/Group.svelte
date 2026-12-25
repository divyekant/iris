<!--
  A group of rows under one title. With `way`, the title opens the full list.
  With `fold`, the group is quiet: it is one line until the person opens it.
-->
<script lang="ts">
  import { tick, type Snippet } from "svelte";
  import { change } from "../motion";
  import Icon from "./Icon.svelte";

  let {
    title, children, way, fold, sum = "", end,
  }: {
    /** Fixed words of Iris. */
    title: string;
    children: Snippet;
    way?: () => void;
    fold?: { open: boolean; act: () => void };
    /** What a quiet group holds, in a few words. */
    sum?: string;
    /** A small button at the end of the title. */
    end?: Snippet;
  } = $props();

  let group: HTMLElement;
  /** The button that opens the group and the one that closes it take the place of each other, so the keyboard goes along. */
  async function turn() {
    if (fold) change(fold.act);
    await tick();
    group.querySelector<HTMLElement>("[aria-expanded]")?.focus({ preventScroll: true });
  }
</script>

<section class="group" class:quiet={!!fold} data-k="g:{title}" bind:this={group}>
  {#if fold && !fold.open}
    <button type="button" class="fold" aria-expanded="false" data-k="h:{title}" onclick={turn}>
      <span class="voice">{title}</span><small class="fine">{sum}</small><Icon name="down" size={16} line={2} />
    </button>
  {:else}
    <div class="head" data-k="h:{title}">
      <h2 class="voice">{#if way}<button type="button" class="whole" onclick={() => change(way)}>{title}<Icon name="ahead" size={12} line={2.4} /></button>{:else}{title}{/if}</h2>
      {#if fold}<button type="button" class="shut" aria-expanded="true" onclick={turn}><Icon name="up" size={16} line={2} /><span class="unseen">Close this group</span></button>{/if}
      {#if end}<div class="end">{@render end()}</div>{/if}
    </div>
    {@render children()}
  {/if}
</section>

<style>
  .group {
    padding: 16px 0 0 8px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 24px;
    padding: 0 16px 4px;
    color: var(--color-text-muted);
  }
  h2 {
    font-size: var(--font-size-0);
    line-height: 1.5rem;
  }
  .end {
    margin: -4px 0;
    color: var(--color-text);
  }
  .whole {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    transition: color var(--time-fast) var(--ease);
  }
  .whole:hover {
    color: var(--color-text);
  }
  .whole::after {
    content: "";
    position: absolute;
    inset: -12px -16px;
  }
  .shut {
    position: relative;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    margin-right: -8px;
    border-radius: var(--radius-full);
  }
  .shut::after {
    content: "";
    position: absolute;
    inset: -6px;
  }
  .fold {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 44px;
    padding: 0 16px;
    border-radius: var(--radius-lg) 0 0 var(--radius-lg);
    color: var(--color-text-muted);
    transition: background var(--time-fast) var(--ease);
  }
  .fold:hover {
    background: var(--tint-text);
  }
  .fold:focus-visible {
    border-radius: var(--radius-lg);
    outline-offset: -2px;
  }
  .fold span {
    flex: none;
  }
  .fold small {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* A quiet group keeps its line when it opens. */
  .quiet .head {
    min-height: 44px;
    padding-bottom: 0;
  }
  :global(.quiet) + .quiet {
    padding-top: 0;
  }

  @media (max-width: 880px) {
    .group {
      padding-left: 0;
    }
    .head {
      padding-left: 20px;
    }
    .fold {
      height: 56px;
      padding-left: 20px;
      border-radius: 0;
    }
    .quiet .head {
      min-height: 56px;
    }
  }
</style>
