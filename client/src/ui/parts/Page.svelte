<!--
  One page: what it is, what it says, and the answers at the bottom. Read above, answer below.
  A thing has a face and a line above its title. A page of Iris itself has only its title in the voice of Iris.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { change } from "../motion";
  import { back, backName, called, nav } from "../nav.svelte.ts";
  import { address } from "../route";
  import { keep } from "../scroll";
  import { screen } from "../screen.svelte.ts";
  import Answers from "./Answers.svelte";
  import Btn from "./Btn.svelte";
  import Chip from "./Chip.svelte";
  import Face from "./Face.svelte";
  import Icon from "./Icon.svelte";
  import Menu from "./Menu.svelte";
  import type { Bar, ChipLook, FaceLook, Item } from "./types";

  let {
    title, face, line = "", chip, voice = false, more = [], bar, aside, children,
  }: {
    title: string;
    face?: FaceLook;
    /** Who or what this is. On a page of Iris, the sentence below the title. */
    line?: string;
    chip?: ChipLook;
    /** The title is fixed words of Iris. Never set it for words of a mail, a model or a person. */
    voice?: boolean;
    /** What the person does seldom. */
    more?: Item[];
    bar?: Bar;
    /** The facts and what is near this thing. */
    aside?: Snippet;
    children?: Snippet;
  } = $props();

  let open = $state(false);
  let article = $state<HTMLElement>();
  $effect(() => called(title));
  // A question of Iris is the only thing on its page that you can press.
  const asks = $derived(!!bar?.ask);
  // The button that opened this page, or the last answer, is gone. The keyboard and the screen reader
  // go on in the page, and in a question of Iris at the answer that changes nothing.
  $effect(() => {
    void bar;
    const at = document.activeElement;
    if (at === document.body || at?.closest("[inert]")) (article?.querySelector<HTMLElement>(".asks button") ?? article)?.focus({ preventScroll: true });
  });
</script>

{#snippet seldom()}
  <div class="more">
    <Btn label="More" icon="more" tone="word" tiny={!screen.small} {open} act={() => change(() => (open = !open))} />
    {#if open}<Menu label="More" items={more} close={() => change(() => (open = false))} />{/if}
  </div>
{/snippet}

<!-- What stands around the page comes before the answers when it stands above them, so that the keyboard goes down the page in one way. -->
{#snippet around()}{#if aside}<aside aria-label="Around this" inert={asks}>{@render aside()}</aside>{/if}{/snippet}

{#if screen.small}
  <div class="strip" inert={asks}>
    <button type="button" class="back" onclick={back}><Icon name="back" line={2} /><span>{backName()}</span></button>
    {#if more.length}{@render seldom()}{/if}
  </div>
{/if}
<div class="scroll" {@attach keep(address(nav))}>
  <article class="page" class:wide={!aside} tabindex="-1" bind:this={article}>
    <div class="col">
      <div class="text" inert={asks}>
        {#if !screen.small && nav.trail.length}
          <button type="button" class="back up" onclick={back}><Icon name="back" line={2} /><span>{backName()}</span></button>
        {/if}
        {#if face || (more.length && !screen.small)}
          <div class="who">
            {#if face}<Face {...face} /><span class="line">{line}</span>{#if chip}<Chip {...chip} />{/if}{/if}
            {#if more.length && !screen.small}{@render seldom()}{/if}
          </div>
        {/if}
        <h1 class={voice ? "voice" : "theirs"}>{title}</h1>
        {#if !face && line}<p class="about muted">{line}</p>{/if}
        {@render children?.()}
      </div>
      {#if !screen.wide}{@render around()}{/if}
      {#if bar}<Answers {...bar} />{/if}
    </div>
    {#if screen.wide}{@render around()}{/if}
  </article>
</div>

<style>
  .scroll {
    height: 100%;
    overflow: hidden auto;
    scrollbar-width: none;
  }
  .page {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 256px;
    gap: 0 48px;
    max-width: 1080px;
    min-height: 100%;
    padding: 32px 48px 0;
    outline: 0;
  }
  .wide {
    grid-template-columns: minmax(0, 1fr);
  }
  .col {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 680px;
  }
  .text {
    position: relative;
  }
  .text:last-child {
    padding-bottom: 48px;
  }
  .up {
    margin: -4px 0 12px -12px;
  }
  .who {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 36px;
    color: var(--color-text-muted);
  }
  .line {
    overflow-wrap: anywhere;
  }
  .more {
    position: relative;
    flex: none;
    margin-left: auto;
  }
  h1 {
    margin: 8px 0 0;
    overflow-wrap: anywhere;
    text-wrap: balance;
  }
  .theirs {
    font-size: var(--font-size-3);
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 2rem;
  }
  .voice {
    font-size: var(--font-size-4);
    letter-spacing: -0.01em;
    line-height: 2.25rem;
  }
  .about {
    margin-top: 8px;
    text-wrap: pretty;
  }
  aside {
    display: flex;
    flex-direction: column;
    gap: 24px;
    padding: 4px 0 32px;
  }
  /* A question of Iris comes first: the page behind it steps back. */
  .text,
  aside {
    transition: opacity var(--time-fast) var(--ease);
  }
  .page:has(:global(.asks)) :is(.text, aside) {
    opacity: 0.4;
  }
  /* The facts stay in place while a long mail scrolls. */
  @media (width > 1240px) and (min-height: 640px) {
    aside {
      position: sticky;
      top: 32px;
      align-self: start;
    }
  }
  /* With less room, what stands around the page goes between the text and the answers. */
  @media (max-width: 1240px) {
    .page {
      grid-template-columns: minmax(0, 1fr);
      padding: 32px 32px 0;
    }
    aside {
      margin-top: 24px;
      padding-top: 24px;
      border-top: 1px solid var(--tint-line);
    }
  }
  @media (max-width: 880px) {
    .scroll {
      flex: 1;
      height: auto;
      overscroll-behavior: contain;
    }
    .page {
      padding: 20px 20px 112px;
    }
    .strip {
      display: flex;
      flex: none;
      align-items: center;
      gap: 8px;
      height: 48px;
      padding: 0 4px 0 8px;
      background: var(--color-list);
    }
    .strip .back {
      flex: 0 1 auto;
    }
    .strip[inert] > :global(*) {
      opacity: 0.4;
    }
    h1 {
      text-wrap: pretty;
    }
    .col {
      max-width: none;
    }
    aside {
      margin-top: 32px;
      padding: 0;
      border: 0;
    }
  }
</style>
