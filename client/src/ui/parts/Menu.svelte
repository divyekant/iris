<!-- A menu over the page. Escape, a press outside and a press on its button close it. -->
<script lang="ts">
  import { tick, type Snippet } from "svelte";
  import { change } from "../motion";
  import Chip from "./Chip.svelte";
  import type { Item } from "./types";

  let {
    items = [], label, close, up = false, children,
  }: {
    items?: Item[];
    /** What the menu asks. It shows above the lines. */
    label: string;
    close: () => void;
    /** The menu grows up from the bar. Else it hangs down from More. */
    up?: boolean;
    /** Other content below the lines, such as the days. */
    children?: Snippet;
  } = $props();

  let menu = $state<HTMLElement>();
  $effect(() => {
    // The button of the menu says that it is open. A press does not always give it the focus (Safari, a touch screen).
    const opener = menu?.parentElement?.querySelector<HTMLElement>("[aria-expanded='true']");
    // The keyboard goes on in the menu. A menu that opened by touch shows no ring, because the browser
    // shows :focus-visible only after a key.
    tick().then(() => menu?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }));
    // The menu took the focus with it. The keyboard goes back to the button, in each way that a menu closes.
    const back = () => document.activeElement === document.body && opener?.focus({ preventScroll: true });
    const out = (e: Event) => {
      // The button of the menu closes it by its own press.
      if (!(e.target instanceof Node) || menu?.contains(e.target) || opener?.contains(e.target)) return;
      close();
      // The rest of a press on an empty part of the page takes the focus away again.
      document.addEventListener("click", back, { once: true });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    };
    document.addEventListener("pointerdown", out);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", out);
      document.removeEventListener("keydown", key, true);
      back();
    };
  });
</script>

<div class="menu" class:up role="group" aria-label={label} data-k="menu" bind:this={menu}>
  {#if up || children}<p class="fine muted">{label}</p>{/if}
  <!-- Two lines can have the same words, such as two topics with one name. -->
  {#each items as item}
    <button type="button" onclick={() => change(() => (close(), item.act?.()))}>{item.label}<span class="fine">{item.note ?? ""}{#if item.chip}<Chip {...item.chip} />{/if}</span></button>
  {/each}
  {@render children?.()}
</div>

<style>
  .menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 5;
    width: 360px;
    max-width: calc(100vw - 48px);
    padding: 8px;
    border-radius: var(--radius-xl);
    background: color-mix(in srgb, var(--color-text) 8%, var(--color-page));
    box-shadow: 0 0 0 1px var(--tint-line), var(--shadow);
    color: var(--color-text);
    font-size: var(--font-size-0);
    transform-origin: calc(100% - 32px) 0;
    /* The keyboard of the phone (`--keys`) takes room too. */
    max-height: calc(100dvh - 120px - var(--keys, 0px));
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .up {
    top: auto;
    right: auto;
    bottom: calc(100% + 8px);
    left: 0;
    /* `--room` ends 32px above the bar of the phone. */
    max-height: calc(100dvh - max(var(--room), 160px) + 16px);
    transform-origin: 32px 100%;
  }
  p {
    padding: 8px 12px 4px;
  }
  button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    width: 100%;
    min-height: 44px;
    padding: 0 12px;
    border-radius: var(--radius-md);
    font-weight: 500;
    line-height: 1.5rem;
    transition: background var(--time-fast) var(--ease);
  }
  button:hover {
    background: var(--tint-text);
  }
  button span {
    color: var(--color-text-muted);
    font-weight: 400;
    text-align: right;
  }
  button :global(.chip) {
    margin-left: 8px;
  }

  @media (max-width: 880px) {
    .menu {
      background: var(--color-dock);
      right: 4px;
      width: min(344px, calc(100vw - 16px));
    }
    .up {
      right: 0;
      width: auto;
      max-width: none;
      transform-origin: 50% 100%;
    }
    button {
      min-height: 56px;
    }
  }
</style>
