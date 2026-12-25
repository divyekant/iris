<!--
  The frame of the new look (docs/specs/2026-12-25-new-look.md, "The frame").
  Desktop: the places, the list and the page side by side. Phone: the list or the open
  page as a sheet, and one bar at the bottom.
-->
<script lang="ts">
  import { tick, type Component } from "svelte";
  import type { Status } from "../api";
  import { dock } from "./dock.svelte.ts";
  import { due } from "./first";
  import { first, keep as kept } from "./first.svelte.ts";
  import { glide } from "./glide";
  import { hand, type Way } from "./hand";
  import type { IconName } from "./icons";
  import type { Live } from "./load.svelte.ts";
  import { go, nav, open, shut } from "./nav.svelte.ts";
  import Band from "./parts/Band.svelte";
  import Dock from "./parts/Dock.svelte";
  import Icon from "./parts/Icon.svelte";
  import Notice from "./parts/Notice.svelte";
  import { FEET, LISTS, PAGES } from "./places";
  import NotYet from "./places/NotYet.svelte";
  import Rest from "./places/Rest.svelte";
  import Start from "./places/Start.svelte";
  import { address, NAMES, PLACES, type Place } from "./route";
  import { screen } from "./screen.svelte.ts";
  import { keep } from "./scroll";
  import { source } from "./sources";
  import { near, walk } from "./walk.svelte.ts";
  import { waited, waitForZone, zoned } from "./zoned.svelte.ts";

  const top = PLACES.filter((name) => name !== "settings");
  const list = $derived([nav.place, nav.list].filter(Boolean).join("/"));
  const List = $derived(LISTS[list]);
  const Foot = $derived(screen.small ? FEET[list] : undefined);
  const View = $derived(PAGES.find(([pattern]) => pattern.test(nav.page))?.[1] as Component<{ id: string }> | undefined);
  // Write is a page over the place, not a place. A reply and a draft have their own addresses.
  const writing = $derived(/^write(\/|$)/.test(nav.page));
  const write = () => writing || open("write");

  // The first start takes the place of the brief, and the frame around it. Undefined: Iris does not know yet if it is due, so nothing
  // shows for a moment. A read that failed or that takes long shows the frame, because the band and the brief say what is wrong.
  // Each page also needs the zone and the accounts of the owner (`access`), which come with the status. After the first
  // answer, the brief reads it itself.
  const status: Live<Status> = source("status", () => (starts ? 2_000 : list === "brief" && zoned() ? undefined : 60_000));
  waitForZone(status);
  const needed: boolean | undefined = $derived(!status.data && waited() ? false : due(status.data, first.kept));
  const starts = $derived(nav.place === "brief" && ["", "setup"].includes(nav.page) ? needed : false);
  $effect(() => {
    if (status.data && needed === false) kept("done");
    if (needed === false && nav.page === "setup") void tick().then(shut);
  });

  // The phone: a push to the side brings the next thing or the one before, and a pull down at the top of the page closes the sheet.
  let pane = $state<HTMLElement>();
  const moved = (way: Way) => (way === "y" ? pane : pane?.querySelector<HTMLElement>(".scroll")) as HTMLElement;
  const next = (by: number) => (by < 0 ? 1 : -1);
  const swipe = hand({
    can: (at) => (at.closest(".menu, pre, input, textarea, select") ? "" : at.closest(".strip") || !zoned() ? "y" : at.closest(".scroll")?.scrollTop ? "x" : "xy"),
    move: (way, by) => void (moved(way).style.transform = way === "y" ? `translateY(${by}px)` : `translateX(${near(next(by)) ? by : by * 0.2}px)`),
    end(way, by) {
      if (way === "y" && by > 110) return shut();
      if (way === "x" && Math.abs(by) > 80 && near(next(by))) return walk(next(by));
      const part = moved(way);
      glide(part, { transform: part.style.transform }, { transform: "none" });
      part.style.transform = "";
    },
  });
</script>

{#snippet place(name: Place, look: string)}
  <button type="button" class={look} data-k="t:{name}" class:on={nav.place === name} aria-current={nav.place === name ? (writing ? "true" : "page") : undefined} onclick={() => go(name)}>
    <Icon name={name as IconName} size={screen.small ? 22 : 20} />
    <span>{NAMES[name]}</span>
  </button>
{/snippet}
{#snippet pen(look: string)}
  <button type="button" class="{look} pen" data-k="t:write" aria-current={writing ? "page" : undefined} onclick={write}>
    <Icon name="pen" size={screen.small ? 22 : 20} />
    <span>Write</span>
  </button>
{/snippet}

<!-- The Mac app drags its window by the empty parts that have data-tauri-drag-region. -->
<div class="app" class:sheet={screen.small && !!nav.page} role={screen.small && !nav.page && starts === false ? "main" : undefined}>
  <Band />
  {#if starts}
    <Start {status} />
  {:else if starts === false}
    {#if !screen.small}
      <nav class="rail" aria-label="Places" data-tauri-drag-region>
        <p class="mark voice" data-tauri-drag-region>
          <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2" />
            <circle cx="12" cy="12" r="4" fill="currentColor" />
          </svg>
          Iris
        </p>
        {#each top as name (name)}{@render place(name, "place")}{/each}
        {@render pen("place")}
        <span class="gap" data-tauri-drag-region></span>
        {@render place("settings", "place")}
      </nav>
    {/if}
    <!-- The brief waits for the zone by itself: it reads all of its sources at the start, and says "Your brief comes now." -->
    <!-- On the phone, a page is a sheet over the list. The list stays under it, so the way back is there at once. -->
    <section class="list" class:low={!!Foot} aria-label={NAMES[nav.list || nav.place]} inert={screen.small && !!nav.page}>
      {#key list}<div class="roll" {@attach keep(address({ ...nav, page: "" }), !screen.small && nav.page)}><div>{#if !zoned() && list !== "brief"}<!-- The zone comes. -->{:else if List}<List />{:else}<NotYet list />{/if}</div></div>{/key}
      {#if Foot}<Foot />{/if}
    </section>
    {#if nav.page || !screen.small}
      <!-- Each page starts new. What must stay, such as the words of the person, is not in the component. -->
      <main class="pane" bind:this={pane} {@attach screen.small && swipe}>{#key address(nav)}{#if !zoned()}<!-- The zone comes. -->{:else if View}<View id={nav.page} />{:else if List && !nav.page}<Rest />{:else}<NotYet />{/if}{/key}</main>
    {/if}
  {/if}
  <Notice />
</div>
{#snippet places()}
  {#each top as name (name)}{@render place(name, "tab")}{/each}
  {@render place("settings", "tab")}
  {@render pen("tab")}
{/snippet}
{#if screen.small}<Dock places={starts === false ? places : undefined} />{/if}

<style>
  .app {
    position: relative;
    display: grid;
    grid-template: auto minmax(0, 1fr) / 88px clamp(376px, 31vw, 480px) minmax(0, 1fr);
    height: 100%;
    background: var(--color-page);
  }

  .rail {
    grid-row: 2;
    grid-column: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 24px 0 16px 8px;
    overflow: hidden;
    background: var(--color-rail);
    color: color-mix(in srgb, var(--color-rail-text) 72%, var(--color-rail));
  }
  /* The window buttons of the Mac app stand at the top of the rail. */
  :global(:root[data-shell="mac"]) .rail {
    padding-top: 48px;
  }
  .mark {
    display: grid;
    justify-items: center;
    gap: 4px;
    margin: 0 8px 12px 0;
    color: var(--color-rail-text);
    line-height: 1.25rem;
  }
  .gap {
    flex: 1;
  }
  .place {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 56px;
    padding-right: 8px;
    border-radius: var(--radius-lg) 0 0 var(--radius-lg);
    font-size: var(--font-size--1);
    font-weight: 500;
    line-height: 1rem;
    transition: color var(--time-fast) var(--ease);
  }
  .place:hover {
    color: var(--color-rail-text);
  }
  .place:focus-visible {
    border-radius: var(--radius-lg);
    outline-offset: -4px;
  }
  .place.pen {
    margin-top: 16px;
  }
  /* The open place and its list are one surface, with round corners between them. */
  .place.on {
    background: var(--color-list);
    color: var(--color-text);
  }
  .place.on::before,
  .place.on::after {
    content: "";
    position: absolute;
    right: 0;
    width: 12px;
    height: 12px;
    pointer-events: none;
  }
  .place.on::before {
    top: -12px;
    background: radial-gradient(circle at 0 0, transparent 11.5px, var(--color-list) 12px);
  }
  .place.on::after {
    bottom: -12px;
    background: radial-gradient(circle at 0 100%, transparent 11.5px, var(--color-list) 12px);
  }

  .list {
    position: relative;
    /* What stands over the rows, such as a field, stays under an open page. */
    isolation: isolate;
    grid-row: 2;
    grid-column: 2;
    overflow: hidden;
    background: var(--color-list);
  }
  .roll {
    /* The light behind the open row stands under the words of all rows. */
    isolation: isolate;
    height: 100%;
    padding-bottom: 32px;
    overflow: hidden auto;
    scrollbar-width: none;
  }
  /* A line of Iris in a list has the edge of the title. */
  .roll > div > :global(.note) {
    margin: 16px 16px 0 24px;
  }
  .pane {
    position: relative;
    grid-row: 2;
    grid-column: 3;
    overflow: hidden;
    background: var(--color-page);
  }

  @media (max-width: 880px) {
    .app {
      grid-template: auto minmax(0, 1fr) / minmax(0, 1fr);
      overflow: hidden;
      padding-top: env(safe-area-inset-top);
      background: var(--color-list);
    }
    .list,
    .pane {
      grid-column: 1;
    }
    .roll {
      padding-bottom: calc(112px + env(safe-area-inset-bottom));
    }
    .roll > div > :global(.note) {
      margin-left: 20px;
    }
    /* The words fade out before they reach the bar. */
    .list::after,
    .pane::after {
      content: "";
      position: absolute;
      z-index: 2;
      right: 0;
      bottom: 0;
      left: 0;
      height: calc(112px + env(safe-area-inset-bottom));
      background: linear-gradient(transparent, color-mix(in srgb, var(--color-list) 56%, transparent) 36px, var(--color-list) 72px);
      pointer-events: none;
    }
    /* The room of a field on the bar (FEET). */
    .low .roll {
      padding-bottom: calc(var(--low) + 96px);
    }
    .low::after {
      height: calc(var(--low) + 96px);
    }
    .pane::after {
      height: var(--room);
      background: linear-gradient(transparent, color-mix(in srgb, var(--color-page) 56%, transparent) 36px, var(--color-page) 72px);
    }
    .pane {
      display: flex;
      flex-direction: column;
      box-shadow: var(--shadow);
    }
    .tab {
      position: relative;
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
      height: 56px;
      border-radius: var(--radius-full);
      color: var(--color-text-muted);
      font-size: var(--font-size--1);
      font-weight: 500;
      line-height: 1rem;
      white-space: nowrap;
    }
    .tab:active {
      background: var(--tint-text-strong);
    }
    .tab.on {
      color: var(--color-text);
    }
    .tab.on :global(svg) {
      color: var(--color-primary);
    }
    /* Write is not a place. A thin line stands before it. */
    .tab.pen {
      margin-left: 4px;
    }
    .tab.pen::before {
      content: "";
      position: absolute;
      top: 16px;
      bottom: 16px;
      left: -4px;
      width: 1px;
      background: var(--tint-line);
    }
  }
</style>
