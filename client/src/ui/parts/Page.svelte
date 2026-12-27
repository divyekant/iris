<!--
  One page: what it is, what it says, and the answers at the bottom. Read above, answer below.
  A thing has a face and a line above its title. A page of Iris itself has only its title in the voice of Iris.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { dock, type Words } from "../dock.svelte.ts";
  import { change, moving } from "../motion";
  import { back, backName, called, nav } from "../nav.svelte.ts";
  import { address } from "../route";
  import { keep } from "../scroll";
  import { screen } from "../screen.svelte.ts";
  import { near, spot, walk } from "../walk.svelte.ts";
  import Answers from "./Answers.svelte";
  import Btn from "./Btn.svelte";
  import Chip from "./Chip.svelte";
  import Face from "./Face.svelte";
  import Icon from "./Icon.svelte";
  import Menu from "./Menu.svelte";
  import Mine from "./Mine.svelte";
  import Name from "./Name.svelte";
  import type { Bar, ChipLook, FaceLook, Item } from "./types";

  let {
    title, face, line = "", chip, voice = false, more = [], bar, before, aside, children,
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
    /** What came before this, above the title, such as older questions. */
    before?: Snippet;
    /** The facts and what is near this thing. */
    aside?: Snippet;
    children?: Snippet;
  } = $props();

  let open = $state(false);
  // A line of More that has its own menu.
  let inner = $state.raw<Item["menu"]>();
  const lines = $derived(more.map((item) => (item.menu ? { ...item, act: () => ((inner = item.menu), (open = true)) } : item)));
  const shut = () => change(() => ((open = false), (inner = undefined)));
  const place = $derived(screen.small ? spot() : null);
  let article = $state<HTMLElement>();
  /** The height of the answers, which stand over the end of the page. What gets the keyboard comes into view above them. */
  let high = $state(0);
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

  // The phone: the answers are in the bar of the frame, and the words of the person are in the page until they open the field.
  const draft = $derived(screen.small && bar?.words?.text.trim() && dock.open !== "words" ? bar.words : undefined);
  // A step says this until the person saw the end of the words that it acts on.
  const say = $derived({ text: bar?.read ?? "", mine: draft ? (draft.by ? "Read the draft" : "Read it") : "" });
  let far = $state({ text: false, mine: false });
  const has = $derived(screen.small && !!bar);
  const box = () => article?.parentElement as HTMLElement;
  /** Where the last of these words stand in the window. A motion does not change it: the words are there when it ends. */
  function last(words: Words): { top: number; bottom: number } | undefined {
    const end = [...(article?.querySelectorAll<HTMLElement>(`[data-read="${words}"]`) ?? [])].at(-1);
    if (!end) return undefined;
    let top = -box().scrollTop;
    for (let e: Element | null = end; e instanceof HTMLElement; e = e.offsetParent) top += e.offsetTop;
    return { top, bottom: top + end.offsetHeight };
  }
  /** How far the end of these words is below the place where the person can read them: 16px above the bar, because words fade out there. */
  const under = (r = { bottom: -Infinity }) => r.bottom - dock.top + 16;
  function now() {
    dock.look();
    return { text: under(last("text")) > 0, mine: under(last("mine")) > 0 };
  }
  function check() {
    const next = has ? now() : far;
    if (next.text !== far.text || next.mine !== far.mine) change(() => (far = next));
  }
  /** Goes on to the end of the words, and at most one screen at a time. `atOnce`: the person wrote them a moment ago. */
  function read(words: Words, atOnce = false) {
    const r = last(words);
    if (!r) return;
    dock.look();
    box().scrollBy({ top: atOnce ? under(r) : Math.min(under(r), Math.max(r.top - 72, innerHeight * 0.6)), behavior: !atOnce && moving() ? "smooth" : "instant" });
    if (atOnce) far = now();
  }
  $effect(() => {
    if (!has) return;
    return dock.take({ get bar() { return bar; }, unread: (words) => (far[words] ? say[words] : ""), read });
  });
  $effect(() => {
    void [draft, dock.top];
    if (has && article) far = now();
  });
  $effect(() => {
    if (!has || !article || typeof ResizeObserver === "undefined") return;
    const size = new ResizeObserver(check);
    size.observe(article);
    return () => size.disconnect();
  });
</script>

{#snippet seldom()}
  <div class="more">
    <Btn label="More" icon="more" tone="word" tiny={!screen.small} {open} act={() => (open ? shut() : change(() => (open = true)))} />
    {#if open && inner}{@render inner(shut)}{:else if open}<Menu label="More" items={lines} close={shut} />{/if}
  </div>
{/snippet}

<!-- What stands around the page comes before the answers when it stands above them, so that the keyboard goes down the page in one way. -->
{#snippet around()}{#if aside}<aside aria-label="Around this" inert={asks}>{@render aside()}</aside>{/if}{/snippet}

{#if screen.small}
  <div class="strip" inert={asks}>
    <button type="button" class="back" onclick={back}><Icon name="back" line={2} /><span>{backName()}</span></button>
    {#if place}
      <div class="spot fine muted">
        <button type="button" disabled={!near(-1)} onclick={() => walk(-1)}><Icon name="back" line={2} /><span class="unseen">The one before</span></button>
        <p>{#if place.done}<Icon name="tick" size={16} line={2.4} />{:else if place.name}<span class="name">{place.name},</span>{/if} {place.text}</p>
        <button type="button" disabled={!near(1)} onclick={() => walk(1)}><Icon name="ahead" line={2} /><span class="unseen">The next one</span></button>
      </div>
    {/if}
    {#if more.length}{@render seldom()}{/if}
  </div>
{/if}
<div class="scroll" style:--high={bar && !screen.small ? `${high}px` : undefined} onscroll={check} {@attach keep(address(nav))}>
  <article class="page" class:wide={!aside} tabindex="-1" bind:this={article}>
    <div class="col">
      <div class="text" inert={asks}>
        {#if !screen.small && nav.trail.length}
          <button type="button" class="back up" onclick={back}><Icon name="back" line={2} /><span>{backName()}</span></button>
        {/if}
        {@render before?.()}
        {#if face || (more.length && !screen.small)}
          <div class="who">
            {#if face}<Face {...face} /><span class="line">{line}</span>{#if chip}<Chip {...chip} />{/if}{/if}
            {#if more.length && !screen.small}{@render seldom()}{/if}
          </div>
        {/if}
        <h1 class={voice ? "voice" : "theirs"}><Name text={title} /></h1>
        {#if !face && line}<p class="about muted">{line}</p>{/if}
        {@render children?.()}
        {#if draft?.check}<div class="box look">{draft.check}</div>{/if}
        {#if draft}<Mine title={draft.title} note={draft.by} text={draft.text.trim()} read step={{ label: "Edit", icon: "pen", act: () => dock.write() }} />{/if}
        <!-- A bar with no answer shows the places, so why there is none stands in the page. -->
        {#if screen.small && bar?.tell && dock.mode === "places"}<p class="box look">{bar.tell}</p>{/if}
      </div>
      {#if !screen.wide}{@render around()}{/if}
      {#if bar && !screen.small}<Answers {...bar} bind:high />{/if}
    </div>
    {#if screen.wide}{@render around()}{/if}
  </article>
</div>

<style>
  .scroll {
    --high: 0px;
    height: 100%;
    overflow: hidden auto;
    scrollbar-width: none;
  }
  /* Each thing of the page, and not the page itself: a page that keeps this room free also moves when the answers get the keyboard. */
  .text :global(*),
  .col aside :global(*) {
    scroll-margin-bottom: var(--high);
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
    text-wrap: pretty;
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
      scroll-padding-bottom: var(--room);
      background: var(--color-page);
      touch-action: pan-y pinch-zoom;
    }
    .page {
      padding: 20px 20px var(--room);
    }
    .strip {
      /* The room of the number. It grows with the text of the browser, as long as the arrow back and the dots of More fit beside it. */
      --number: min(4.5rem, 124px);
      position: relative;
      z-index: 3;
      display: grid;
      flex: none;
      /* The way back keeps its name as long as the number, its two arrows (80px) and More have their room. The place on the way
         stands in the middle of the window, or in the middle of what is left. */
      grid-template-columns: minmax(max-content, 1fr) minmax(0, auto) minmax(0, 1fr);
      align-items: center;
      height: 48px;
      padding: 0 4px 0 8px;
      background: var(--color-list);
    }
    .strip .back {
      flex-wrap: wrap;
      align-content: flex-start;
      justify-self: start;
      max-width: calc(100vw - 92px - var(--number));
      overflow: hidden;
    }
    .strip .back > :global(svg) {
      height: 44px;
    }
    /* A name with no room for its first letters goes under the line, where nobody sees it. The arrow says it alone. */
    .strip .back span {
      flex: 1 0 40px;
      line-height: 44px;
    }
    .strip .more {
      grid-column: 3;
      /* What the arrow back, the place on the way and the sides leave. */
      display: flex;
      max-width: calc(100vw - 136px - var(--number));
      margin: 0;
      justify-self: end;
    }
    /* With a larger text of the browser, the word can have no room. It goes under the line, and the dots say it alone. */
    .strip .more > :global(.btn) {
      flex-wrap: wrap;
      align-content: flex-start;
      justify-content: flex-end;
      max-width: 100%;
      height: 44px;
      overflow: hidden;
    }
    .strip .more > :global(.btn > svg) {
      height: 44px;
    }
    /* No place on a way: the name of the way back has the room. */
    .strip:not(:has(.spot)) {
      grid-template-columns: minmax(0, 1fr) 0 auto;
    }
    .strip:has(.spot):has(.more) {
      /* 44px: the arrow alone keeps its target when the letters of More are wide, as on a computer with no Inter. */
      grid-template-columns: minmax(44px, max-content) minmax(calc(80px + var(--number)), 1fr) max-content;
    }
    .strip:not(:has(.spot)) .back,
    .strip:has(.more) .back {
      max-width: 100%;
    }
    /* The round corners of the sheet. They are a part of the strip, so they stand still while a page moves below them. */
    .strip::before {
      content: "";
      position: absolute;
      z-index: -1;
      top: 100%;
      right: 0;
      left: 0;
      height: 16px;
      pointer-events: none;
      background:
        radial-gradient(circle at 16px 16px, transparent 15.5px, var(--color-list) 16px) 0 0 / 16px 16px no-repeat,
        radial-gradient(circle at 0 16px, transparent 15.5px, var(--color-list) 16px) 100% 0 / 16px 16px no-repeat;
    }
    .spot {
      display: flex;
      align-items: center;
      justify-content: center;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    /* One line. The number is the last part, and a part before it that has no room goes under the line, where nobody sees it. */
    .spot p {
      display: flex;
      flex-wrap: wrap-reverse;
      align-content: flex-end;
      align-items: center;
      justify-content: center;
      column-gap: 4px;
      min-width: var(--number);
      height: 1.25rem;
      margin: 0 -4px;
      overflow: hidden;
      line-height: 1.25rem;
    }
    .spot button {
      display: grid;
      flex: none;
      place-items: center;
      width: 44px;
      height: 44px;
      border-radius: var(--radius-full);
      color: var(--color-text);
    }
    .spot button:disabled {
      opacity: 0.3;
    }
    .strip[inert] > :global(*) {
      opacity: 0.4;
    }
    /* The menu of More is open: the page behind it steps back. */
    .strip::after {
      content: "";
      position: absolute;
      z-index: -1;
      top: 100%;
      right: 0;
      left: 0;
      height: 100vh;
      background: var(--color-page);
      opacity: 0;
      pointer-events: none;
      transition: opacity var(--time-fast) var(--ease);
    }
    .strip:has(:global(.menu))::after {
      opacity: 0.72;
      pointer-events: auto;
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
