<!-- One row of a list: what waits, from whom, and how soon. A press opens it. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { change } from "../motion";
  import Chip from "./Chip.svelte";
  import Face from "./Face.svelte";
  import type { ChipLook, FaceLook } from "./types";

  let {
    id, title, sub = "", face, chip, act, on = false, calm = false, said = false, quick,
  }: {
    id: string;
    title: string;
    sub?: string | Snippet;
    face: FaceLook;
    chip?: ChipLook;
    act: () => void;
    /** The page of this row is open. */
    on?: boolean;
    /** You answered it, or it is done. The row keeps its place until you go on. */
    calm?: boolean;
    /** The second line is a sentence of a mail: it can take two lines. */
    said?: boolean;
    /** A button of its own at the end of the row, 120px wide, such as the copy of a code. */
    quick?: Snippet;
  } = $props();
</script>

<div class="slide" data-k="r:{id}">
  <!-- The light behind the open row. It is under the words of all rows, so it can go from one row to the next. -->
  {#if on}<i class="here"></i>{/if}
  <button type="button" class="row" class:on class:calm aria-current={on ? "true" : undefined} onclick={() => change(act)}>
    <Face {...face} />
    <span class="words">
      <strong>{title}</strong>
      {#if sub}<small class="fine" class:said>{#if typeof sub === "string"}{sub}{:else}{@render sub()}{/if}</small>{/if}
    </span>
    {#if quick}<span class="room"></span>{:else if chip && !calm}<Chip {...chip} />{/if}
  </button>
  {#if quick}<span class="quick">{@render quick()}</span>{/if}
</div>

<style>
  .slide {
    position: relative;
  }
  .row {
    position: relative;
    display: grid;
    grid-template-columns: 36px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 52px;
    padding: 8px 16px;
    border-radius: var(--radius-lg) 0 0 var(--radius-lg);
    transition: background var(--time-fast) var(--ease);
  }
  .row:not(.on):hover {
    background: var(--tint-text);
  }
  .row:focus-visible {
    border-radius: var(--radius-lg);
    outline-offset: -2px;
  }
  /* The open row and its page are one surface, with round corners between them. */
  .here {
    position: absolute;
    top: 0;
    right: 0;
    left: 0;
    z-index: -1;
    height: 100%;
    border-radius: var(--radius-lg) 0 0 var(--radius-lg);
    background: var(--color-page);
  }
  .here::before,
  .here::after {
    content: "";
    position: absolute;
    right: 0;
    width: 12px;
    height: 12px;
    pointer-events: none;
  }
  .here::before {
    top: -12px;
    background: radial-gradient(circle at 0 0, transparent 11.5px, var(--color-page) 12px);
  }
  .here::after {
    bottom: -12px;
    background: radial-gradient(circle at 0 100%, transparent 11.5px, var(--color-page) 12px);
  }
  strong,
  small {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  strong,
  .said {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  strong {
    font-weight: 500;
    line-height: 1.25rem;
    overflow-wrap: anywhere;
  }
  small {
    color: var(--color-text-muted);
    line-height: 1rem;
    white-space: nowrap;
  }
  .said {
    white-space: normal;
  }
  .calm strong {
    color: var(--color-text-muted);
  }
  .calm :global(.face) {
    opacity: 0.6;
  }
  .room {
    width: 120px;
  }
  .quick {
    position: absolute;
    top: 50%;
    right: 16px;
    transform: translateY(-50%);
  }

  @media (max-width: 880px) {
    .slide {
      overflow: hidden;
    }
    .row {
      min-height: 56px;
      padding-left: 20px;
      border-radius: 0;
    }
    .here {
      display: none;
    }
    .row:not(.on):hover {
      background: none;
    }
    .row:active {
      background: var(--tint-text);
    }
    small {
      display: -webkit-box;
      white-space: normal;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      line-clamp: 2;
    }
  }
</style>
