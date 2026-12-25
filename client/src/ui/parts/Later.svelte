<!-- The menu of Later: three days, or any day of the next weeks (card R6-22). -->
<script lang="ts">
  import { tick } from "svelte";
  import { access } from "../../access.svelte.ts";
  import { daysFrom } from "../../format";
  import { change } from "../motion";
  import { month, quickDays, shortDay, weeks, fullDay } from "../say";
  import Icon from "./Icon.svelte";
  import Menu from "./Menu.svelte";

  let { act, due, close }: { act: (day: string) => void; due?: string; close: () => void } = $props();

  let any = $state(false);
  let turn = $state(0);
  const now = new Date();
  const late = $derived(due ? -daysFrom(due, now) : NaN);
  const label = $derived(any ? "Bring it back on" : late > 0 ? `It is ${late} day${late === 1 ? "" : "s"} late. Bring it back` : late === 0 ? "It is due today. Bring it back" : "Bring it back");
  const items = $derived(
    any ? [] : quickDays(now, access.zone).map(([name, day]) => ({
      label: name,
      note: shortDay(day),
      chip: due && late < 0 && day > due ? { text: "After the due date", tone: "soon" as const } : undefined,
      act: () => act(day),
    })),
  );
  const days = $derived(weeks(now, access.zone, turn));
  const months = $derived([...new Set([days.find((d) => d.open)?.day ?? days[0].day, days[days.length - 1].day].map(month))].join(" and "));

  let calendar = $state<HTMLElement>();
  /** The days take the place of the button, so the keyboard goes to the first open day. */
  async function pick() {
    change(() => (any = true));
    await tick();
    calendar?.querySelector<HTMLElement>("[data-day]:not(:disabled)")?.focus({ preventScroll: true });
  }
</script>

<Menu {label} {items} {close} up>
  {#if !any}
    <!-- This line opens the days in the same menu. -->
    <button type="button" class="any" onclick={pick}>Pick a date<Icon name="booking" size={18} line={1.6} /></button>
  {:else}
    <div class="days" bind:this={calendar}>
      <b>{months}</b>
      <button type="button" aria-label="The weeks before" disabled={turn === 0} onclick={() => change(() => turn--)}><Icon name="back" line={2} /></button>
      <button type="button" aria-label="The next weeks" disabled={turn === 9} onclick={() => change(() => turn++)}><Icon name="ahead" line={2} /></button>
      {#each ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as name (name)}<i class="fine">{name}</i>{/each}
      {#each days as { day, open } (day)}
        <button type="button" data-day={day} class:due={day === due} disabled={!open} aria-label={fullDay(day)} onclick={() => (close(), act(day))}>
          {#if day.endsWith("-01")}<small class="fine">{month(day).slice(0, 3)} 1</small>{:else}{Number(day.slice(8))}{/if}
        </button>
      {/each}
    </div>
  {/if}
</Menu>

<style>
  button {
    border-radius: var(--radius-md);
    transition: background var(--time-fast) var(--ease);
  }
  button:hover {
    background: var(--tint-text);
  }
  .any {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    min-height: 44px;
    padding: 0 12px;
    font-weight: 500;
  }
  .any :global(svg) {
    color: var(--color-text-muted);
  }
  .days {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
  b {
    grid-column: 1 / 6;
    padding: 0 12px;
    line-height: 44px;
    text-align: left;
  }
  i {
    color: var(--color-text-muted);
    font-style: normal;
    line-height: 1.5rem;
  }
  .days button {
    display: grid;
    place-items: center;
    min-height: 44px;
  }
  .days button:disabled {
    opacity: 0.4;
    pointer-events: none;
  }
  small {
    font-weight: 600;
  }
  .due {
    background: var(--tint-warning);
  }

  @media (max-width: 880px) {
    .any {
      min-height: 56px;
    }
  }
</style>
