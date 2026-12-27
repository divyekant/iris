<!-- One row of a list: what waits, from whom, and how soon. A press opens it. On the phone, a push to the right is Done, and to the left Later. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { glide } from "../glide";
  import { hand } from "../hand";
  import { change } from "../motion";
  import { screen } from "../screen.svelte.ts";
  import Chip from "./Chip.svelte";
  import Face from "./Face.svelte";
  import Name from "./Name.svelte";
  import type { ChipLook, FaceLook, Push } from "./types";

  let {
    id, title, sub = "", face, chip, act, on = false, calm = false, said = false, note, quick, push,
  }: {
    id: string;
    title: string;
    sub?: string | Snippet;
    face: FaceLook;
    chip?: ChipLook;
    /** What a press does. Without it, the row opens nothing: its thing has no page. */
    act?: () => void;
    /** The page of this row is open. */
    on?: boolean;
    /** You answered it, or it is done. The row keeps its place until you go on. */
    calm?: boolean;
    /** The second line is a sentence of a mail: it can take two lines. */
    said?: boolean;
    /** What Iris says about the row itself, on a line of its own under the others. In a search: the sentence of the mail, in quotes. It takes the lines that it needs. */
    note?: string;
    /** A button of its own at the end of the row, 120px wide, such as the copy of a code. */
    quick?: Snippet;
    push?: Push;
  } = $props();

  /** px: a push that is shorter does nothing. */
  const FAR = 90;
  let row = $state<HTMLElement>();
  let by = $state(0);
  // The row is out of the list on this side, and its step runs.
  let out = $state(0);
  const side = $derived(out || Math.sign(by));
  const step = $derived(side > 0 ? push?.done : push?.later);
  const lane = $derived(!side ? undefined : side < 0 ? (step ? "later" : undefined) : step ? "done" : "no");
  // A push that can do nothing is heavy. To the right, it goes as far as the words that say why.
  const px = $derived(step ? by : lane ? Math.min(by * 0.8, 152) : by * 0.2);
  const at = $derived(out ? `translateX(${out * 100}%)` : by ? `translateX(${px}px)` : undefined);
  const swipes = $derived(screen.small && !!push);

  let run: Animation | null = null;
  /** The row goes back to its place. What the push does stands under it until it is there. */
  function home(from: Keyframe) {
    const there = () => (by = out = 0);
    run = glide(row, from, { transform: "none" });
    if (run) run.onfinish = there;
    else there();
  }
  /** A new push starts at the place of the row. */
  function can() {
    if (out) return "";
    run?.cancel();
    by = 0;
    return "x";
  }
  async function end(_: string, x: number) {
    const from = { transform: at ?? "none" };
    if (!step || Math.abs(x) < FAR) return home(from);
    const go = async () => step();
    let work: Promise<unknown> | undefined;
    // `go` keeps a fault of the step, so that the row always comes home.
    change(() => ((work = go()), (out = side), (by = 0)), { push: x });
    if (row?.isConnected) glide(row, from, { transform: `translateX(${out * 100}%)` });
    await work?.catch((e) => console.error("The push failed.", e));
    // It is still in the list: the step failed, or it changed nothing.
    if (row?.isConnected) home({ transform: `translateX(${out * 100}%)` });
  }
</script>

{#snippet all()}
  <Face {...face} />
  <span class="words">
    <strong><Name text={title} /></strong>
    {#if sub}<small class="fine" class:said>{#if typeof sub === "string"}{sub}{:else}{@render sub()}{/if}</small>{/if}
    {#if note}<small class="fine note">{note}</small>{/if}
  </span>
  {#if quick}<span class="room"></span>{:else if chip && !calm}<Chip {...chip} />{/if}
{/snippet}

<div class="slide" class:swipes class:far={!!out || (!!step && Math.abs(by) >= FAR)} data-lane={lane} data-k="r:{id}" {@attach swipes && hand({ can, move: (_, x) => (by = x), end })}>
  {#if lane}<span class="lane" aria-hidden="true">{lane === "done" ? "Done" : lane === "later" ? "Later" : "Needs your answer"}</span>{/if}
  <!-- The light behind the open row. It is under the words of all rows, so it can go from one row to the next. -->
  {#if on}<i class="here"></i>{/if}
  {#if act}
    <button type="button" class="row" class:on class:calm style:transform={at} bind:this={row} aria-current={on ? "true" : undefined} onclick={() => change(act)}>{@render all()}</button>
  {:else}
    <div class="row" class:calm tabindex="-1">{@render all()}</div>
  {/if}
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
    /* The open row comes into view with a part of the row beside it. */
    scroll-margin-block: 32px;
    padding: 8px 16px;
    border-radius: var(--radius-lg) 0 0 var(--radius-lg);
    transition: background var(--time-fast) var(--ease);
  }
  button.row:not(.on):hover {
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
    text-wrap: pretty;
  }
  small {
    color: var(--color-text-muted);
    line-height: 1rem;
    white-space: nowrap;
  }
  .said {
    white-space: normal;
  }
  /* All of it shows: the word that the person looks for can be the last one. */
  .note {
    display: block;
    overflow-wrap: anywhere;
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

  /* What the push does stands under the row. The color fills when the push is long enough. */
  .lane {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    padding: 0 24px;
    background: var(--tint-text-strong);
    font-weight: 600;
    transition: background var(--time-fast) var(--ease), color var(--time-fast) var(--ease);
  }
  [data-lane="later"] .lane {
    justify-content: flex-end;
  }
  [data-lane="done"] .lane {
    background: color-mix(in srgb, var(--color-primary) 40%, var(--color-list));
  }
  .far[data-lane="done"] .lane {
    background: var(--color-primary);
    color: var(--color-on-primary);
  }
  .far[data-lane="later"] .lane {
    background: var(--tint-press);
  }
  [data-lane="no"] .lane {
    padding: 0 20px;
    font-size: var(--font-size--1);
    font-weight: 500;
  }

  @media (max-width: 880px) {
    .slide {
      overflow: hidden;
    }
    .swipes {
      touch-action: pan-y pinch-zoom;
    }
    .row {
      min-height: 56px;
      padding-left: 20px;
      border-radius: 0;
      background: var(--color-list);
    }
    .here {
      display: none;
    }
    button.row:not(.on):hover {
      background: var(--color-list);
    }
    button.row:not(.on):active {
      background: color-mix(in srgb, var(--color-list) 88%, var(--color-text));
    }
    small {
      display: -webkit-box;
      white-space: normal;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      line-clamp: 2;
    }
    .note {
      display: block;
    }
  }
</style>
