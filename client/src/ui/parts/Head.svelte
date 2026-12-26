<!-- The head of a list: its title, a line above and below it, and the way up. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { nav, up, upName } from "../nav.svelte.ts";
  import Icon from "./Icon.svelte";

  let {
    title, over = "", children, side,
  }: {
    /** Fixed words of Iris. */
    title: string;
    over?: string;
    /** The line below the title. */
    children?: Snippet;
    /** A picture at the right. */
    side?: Snippet;
  } = $props();
</script>

<header class="top" class:side={!!side} data-k="top" data-tauri-drag-region>
  <div data-tauri-drag-region>
    {#if nav.list}<button type="button" class="back" onclick={up}><Icon name="back" line={2} /><span>{upName()}</span></button>{/if}
    {#if over}<p class="fine muted">{over}</p>{/if}
    <h1 class="voice">{title}</h1>
    {#if children}<div class="fine muted">{@render children()}</div>{/if}
  </div>
  {@render side?.()}
</header>

<style>
  .top {
    display: flex;
    align-items: flex-start;
    gap: 16px;
    min-height: 96px;
    padding: 24px 16px 8px 24px;
  }
  .side {
    align-items: center;
  }
  .top > div {
    flex: 1;
  }
  h1 {
    font-size: var(--font-size-4);
    line-height: 2.25rem;
    letter-spacing: -0.01em;
    text-wrap: balance;
  }
  p + h1 {
    margin: 4px 0;
  }
  .back {
    margin: -8px 0 4px -12px;
    font-size: var(--font-size--1);
  }

  @media (max-width: 880px) {
    .top {
      min-height: 0;
      padding-left: 20px;
    }
    .back {
      font-size: var(--font-size-0);
    }
  }
</style>
