<!--
  The one bar of the phone. It keeps its place, and only what is in it changes: the places, then the
  steps of the open page, then the field for your words. The next step is always at the right end.
-->
<script lang="ts">
  import { tick, untrack, type Snippet } from "svelte";
  import { dock, type Words } from "../dock.svelte.ts";
  import { change } from "../motion";
  import { screen } from "../screen.svelte.ts";
  import Btn from "./Btn.svelte";
  import Later from "./Later.svelte";
  import Say from "./Say.svelte";
  import type { Step } from "./types";

  /** The space around the rows of the bar. */
  const PAD = 4;
  /** Above the bar, the words of a page fade out. */
  const FADE = 32;
  let { places }: { /** Without them, the bar is there only for the steps of a page. */ places?: Snippet } = $props();
  let box = $state<HTMLElement>();
  const bar = $derived(dock.bar);
  const words = $derived(bar?.words);
  const days = $derived(dock.open === "days");
  $effect(() => {
    if (days && (!bar?.later || dock.mode !== "steps")) dock.open = "";
  });
  // Where the bar begins, and the room that it takes from the end of a page (`--room`).
  dock.look = () => {
    const rows = [...(box?.children ?? [])].filter((e): e is HTMLElement => e instanceof HTMLElement && !e.matches(".ghost, .menu"));
    const [first, last] = [rows[0], rows.at(-1)];
    if (!box?.parentElement || !first || !last) return;
    // The motion changes the height of the bar, but its rows have their height of now at once.
    const high = last.offsetTop + last.offsetHeight - first.offsetTop + 2 * PAD;
    dock.top = Math.floor(box.parentElement.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(box).bottom) - high);
    document.documentElement.style.setProperty("--room", `${innerHeight - dock.top + FADE}px`);
  };
  $effect(() => {
    // The observer below comes one frame later. A step of now needs the measure of now.
    void [screen.high, dock.mode, dock.line, bar?.tell];
    untrack(dock.look);
  });
  $effect(() => {
    if (!box || typeof ResizeObserver === "undefined") return;
    const size = new ResizeObserver(() => dock.look());
    size.observe(box);
    return () => {
      size.disconnect();
      document.documentElement.style.removeProperty("--room");
    };
  });
  // A question takes the place of the button that asked it. The keyboard goes on at the answer that changes nothing.
  $effect(() => {
    if (dock.mode === "ask") tick().then(() => box?.querySelector("button")?.focus({ preventScroll: true }));
  });
  /** While the person did not see the end of the words that a step acts on, its button brings them there first. */
  function first(step: Step, on: Words): Step {
    const say = !step.busy && dock.seat?.unread(on);
    return say ? { ...step, label: say, icon: "down", local: true, act: () => dock.seat?.read(on) } : { ...step, icon: undefined };
  }
  const write = (dock.write = () =>
    change(() => (dock.open = "words"), {
      then() {
        const field = box?.querySelector("textarea");
        field?.focus({ preventScroll: true });
        field?.setSelectionRange(field.value.length, field.value.length);
      },
    }));
  function shut(sent = false) {
    change(() => (dock.open = ""), {
      then() {
        if (sent) return;
        box?.querySelector<HTMLElement>("[data-k='main']")?.focus({ preventScroll: true });
        if (dock.typed) dock.seat?.read("mine", true);
      },
    });
  }
</script>

{#snippet send()}{#if words}<Btn {...first(words.send, "mine")} tone="go" k="main" />{/if}{/snippet}
{#snippet into(k: string)}<button type="button" class="into" data-k={k} onclick={() => write()}>{words?.hint}</button>{/snippet}
{#snippet tell()}{#if bar?.tell}<p class="tell fine muted" data-k="tell">{bar.tell}</p>{/if}{/snippet}

{#if places || dock.mode !== "places"}
  <div class="foot" class:veil={days || dock.mode === "ask"}>
    <div class="dock" role={dock.mode === "places" ? undefined : "region"} aria-label={dock.mode === "places" ? undefined : "What you can do"} data-mode={dock.mode} class:days class:line={dock.line} bind:this={box}>
      {#if dock.mode === "places"}
        <nav aria-label="Places">{@render places?.()}</nav>
      {:else if dock.mode === "field" && words}
        <Say {words} close={shut} />
      {:else if bar?.ask}
        <div class="asks" role="group" aria-label={bar.ask.title} data-k="asks" style:max-height="{screen.high - 24}px">
          <p><b>{bar.ask.title}</b>{#if bar.ask.text}<span>{bar.ask.text}</span>{/if}</p>
          <span class="two"><Btn {...bar.ask.no} /><Btn {...bar.ask.yes} /></span>
        </div>
      {:else if bar}
        {#if dock.line}
          {#if dock.typed}{@render send()}{:else}{@render tell()}{@render into("into")}{/if}
        {/if}
        {#if !dock.line || dock.typed}{@render tell()}{/if}
        <div class="steps">
          {#if bar.later}<Btn label="Later" icon="clock" tone="slot" open={days} act={() => change(() => (dock.open = days ? "" : "days"))} />{/if}
          {#if bar.main && words?.open && !dock.typed}<Btn {...words.open} tone="slot" act={write} />{/if}
          {#each bar.small ?? [] as step (step.label)}<Btn {...step} tone="slot" />{/each}
          {#if bar.no}<Btn {...bar.no} icon={undefined} k="no" />{/if}
          {#if bar.main}
            {#if dock.typed}<Btn {...first(bar.main, "text")} tone="" k="yes" />{:else}<Btn {...first(bar.main, "text")} k="main" />{/if}
          {:else if words && dock.typed}
            {@render send()}
          {:else if words?.open}
            <Btn {...words.open} k="main" act={write} />
          {:else if words}
            {@render into("main")}
          {/if}
        </div>
        {#if bar.later && days}<Later {...bar.later} close={() => change(() => (dock.open = ""))} />{/if}
      {/if}
    </div>
  </div>
{/if}

<style>
  .foot {
    position: fixed;
    z-index: 7;
    right: 0;
    /* The keyboard of the phone (`--keys`) pushes the bar up. */
    bottom: var(--keys, 0px);
    left: 0;
  }
  /* The places have no field. The keyboard belongs to a field of the page, and that needs the room. */
  .foot:has([data-mode="places"]) {
    bottom: 0;
  }
  /* A question or an open menu: the page behind it steps back. A press there closes the menu. */
  .foot::before {
    content: "";
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    height: 100vh;
    background: var(--color-page);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--time-fast) var(--ease);
  }
  .veil::before {
    opacity: 0.72;
    pointer-events: auto;
  }
  .dock {
    position: absolute;
    right: 8px;
    bottom: max(8px, env(safe-area-inset-bottom));
    left: 8px;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    padding: 4px;
    border-radius: 32px;
    background: var(--color-dock);
    box-shadow: 0 0 0 1px var(--tint-line), var(--shadow);
  }
  .dock > :global(*) {
    flex: none;
  }
  nav,
  .steps,
  .two {
    display: flex;
    gap: 4px;
  }
  .tell {
    padding: 8px 16px 4px;
    text-align: center;
    text-wrap: balance;
  }
  /* The large steps: no and yes, and the words that you wrote. */
  .dock :global(.btn:not(.tiny, .word, .slot)) {
    flex: 0 1 auto;
    min-width: 88px;
    height: 56px;
    padding: 0 16px;
    line-height: 1.25rem;
    text-align: center;
    white-space: normal;
  }
  .dock :global([data-k="main"]),
  .line .steps :global(.btn:not(.slot)),
  .two :global(.btn) {
    flex: 1 1 auto !important;
  }
  .steps > :global(.btn:not(.slot)) {
    margin-left: auto;
  }
  .steps > :global(.btn:not(.slot) ~ .btn) {
    margin-left: 0;
  }
  .dock :global(.btn.slot) {
    flex: none;
    flex-direction: column;
    gap: 4px;
    min-width: 56px;
    height: 56px;
    padding: 0 8px;
    background: none;
    font-size: var(--font-size--1);
    font-weight: 500;
    line-height: 1rem;
  }
  .dock :global(.btn.slot:active) {
    background: var(--tint-text-strong);
  }
  /* A line that looks like the field, and opens it. */
  .into {
    height: 56px;
    padding: 0 16px;
    overflow: hidden;
    border-radius: var(--radius-full);
    background: var(--field);
    box-shadow: inset 0 0 0 1px var(--field-edge);
    color: var(--color-text-muted);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .steps .into {
    flex: 1;
  }
  .line > .into,
  .line > :global(.btn) {
    margin-bottom: 4px;
  }
  /* While its menu is open, only the button of the menu stays bright. */
  .dock :global(.btn),
  .into,
  .tell {
    transition: opacity var(--time-fast) var(--ease), background var(--time-fast) var(--ease), color var(--time-fast) var(--ease);
  }
  .days :global(.steps > .btn:not([aria-expanded="true"])),
  .days :global(.steps ~ .btn),
  .days .into,
  .days .tell {
    opacity: 0.4;
  }
  .asks {
    display: flex;
    flex-direction: column;
    padding: 8px;
  }
  .asks b,
  .asks p span {
    display: block;
  }
  /* A long question scrolls, and its answers stay. */
  .asks p {
    min-height: 0;
    margin-bottom: 8px;
    padding: 8px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .asks p span {
    margin-top: 4px;
    text-wrap: pretty;
  }
  @media (max-width: 376px) {
    .dock :global(.btn.slot) {
      min-width: 48px;
      padding: 0 4px;
    }
    .dock :global(.btn:not(.tiny, .word, .slot)) {
      min-width: 64px;
      padding: 0 12px;
    }
  }
</style>
