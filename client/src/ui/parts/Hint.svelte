<!-- One line above a list: what goes on now, or something new. A press opens it. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { IconName } from "../icons";
  import { change } from "../motion";
  import Icon from "./Icon.svelte";

  let {
    icon, children, act, fresh = false, on = false, k = "hint",
  }: {
    icon: IconName;
    children: Snippet;
    act: () => void;
    /** Something new came in. A press shows it here, and it opens no page. */
    fresh?: boolean;
    /** Its page is open. */
    on?: boolean;
    k?: string;
  } = $props();
</script>

<button type="button" class="hint" class:fresh class:on data-k="b:{k}" aria-current={on ? "true" : undefined} onclick={() => change(act)}>
  <Icon name={icon} size={16} line={1.9} /><span>{@render children()}</span>{#if !fresh}<Icon name="ahead" size={12} line={2.4} />{/if}
</button>

<style>
  .hint {
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: calc(100% - 40px);
    height: 36px;
    margin: 4px 16px 0 24px;
    padding: 0 12px;
    border-radius: var(--radius-full);
    background: var(--tint-text);
    font-size: var(--font-size--1);
    font-weight: 500;
    line-height: 1.25rem;
    transition: background var(--time-fast) var(--ease);
  }
  .hint::after {
    content: "";
    position: absolute;
    inset: -4px 0;
  }
  .hint:hover,
  .on {
    background: var(--tint-text-strong);
  }
  .hint + :global(.hint) {
    margin-top: 12px;
  }
  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hint :global(svg) {
    flex: none;
    color: var(--color-text-muted);
  }
  .fresh {
    background: var(--tint-warning);
    font-weight: 600;
  }
  .fresh:hover {
    background: color-mix(in srgb, var(--color-warning) 36%, transparent);
  }
  .fresh :global(svg) {
    color: inherit;
  }

  @media (max-width: 880px) {
    .hint {
      margin-left: 20px;
    }
  }
</style>
