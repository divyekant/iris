<!-- How much Iris helps: the mails that you still opened on each of the last 14 days, and the other measures. The engine counts on this machine. -->
<script lang="ts">
  import { bars, type Measures, type Row } from "../../../measures";
  import { live } from "../../load.svelte.ts";
  import { away, opening, split } from "../../measures";
  import { change } from "../../motion";
  import Btn from "../../parts/Btn.svelte";
  import Page from "../../parts/Page.svelte";
  import { monthDay } from "../../say";
  import Lost from "./Lost.svelte";

  const measures = live<Measures>("measures", 60_000);
  const data = $derived(measures.data);
  // The page is open now, so today counts as a day of use.
  const shown = $derived(data ? bars(data).map((b, i, all) => (i === all.length - 1 ? { ...b, opens: b.opens ?? 0 } : b)) : []);
  const most = $derived(Math.max(1, ...shown.map((b) => b.opens ?? 0)));
  /** The bars that have a number: the first day of use and today. The others show it below the pointer, and all of them for the keyboard. */
  const first = $derived(shown.findIndex((b) => b.opens !== null));
  const label = $derived(`Mails that you opened on each day. ${shown.map((b) => `${monthDay(b.day)}: ${b.opens ?? "no use"}`).join(", ")}.`);
  const missed = $derived(data ? split(data).technical.filter((r) => r.tone === "missed").length : 0);
  let technical = $state(false);
</script>

{#snippet list(rows: Row[])}
  <dl>
    {#each rows as { name, value, detail } (name)}
      <div><dt>{name}</dt><dd><b>{value}</b></dd><dd class="fine muted">{detail}</dd></div>
    {/each}
  </dl>
{/snippet}

<Page title="How much Iris helps" voice line="Counted on your machine. Nothing leaves it.">
  <Lost of={measures} what="its measures" />
  {#if data}
    <p class="lead">{opening(data)}</p>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="bars" role="img" aria-label={label} tabindex="0">
      {#each shown as { day, opens }, i (day)}
        <span class:end={i === first || i === shown.length - 1}>
          {#if opens === null}<i class="none"></i>{:else}<i style:height="{(opens / most) * 100}%"><b class="fine">{opens.toLocaleString("en-US")}</b></i>{/if}
        </span>
      {/each}
    </div>
    <p class="ends fine muted" aria-hidden="true"><span>{monthDay(shown[0].day, "short")}</span><span>Today</span></p>
    {#if away(data)}<p class="note">{away(data)}</p>{/if}
    {@render list(split(data).you)}
    <div class="more"><Btn label={technical ? "Hide the technical ones" : "Show the technical ones"} icon={technical ? "up" : "down"} tone="word" tiny open={technical} act={() => change(() => (technical = !technical))} /></div>
    {#if missed && !technical}<p class="note">{missed === 1 ? "One of them misses its target." : `${missed} of them miss their target.`}</p>{/if}
    {#if technical}{@render list(split(data).technical)}{/if}
  {/if}
</Page>

<style>
  .bars {
    display: flex;
    gap: 4px;
    height: 168px;
    margin: 44px 0 4px;
  }
  /* The whole height of a day answers the pointer. */
  .bars span {
    display: flex;
    flex: 1;
    align-items: flex-end;
  }
  i {
    position: relative;
    flex: 1;
    min-height: 4px;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    background: color-mix(in srgb, var(--color-primary) 60%, var(--color-page));
  }
  .bars span:last-child i {
    background: var(--color-primary);
  }
  .none {
    height: 4px;
    border-radius: 0;
    background: var(--tint-text-strong);
  }
  .bars b {
    position: absolute;
    top: -24px;
    left: 50%;
    font-style: normal;
    line-height: 1.25rem;
    transform: translateX(-50%);
    opacity: 0;
    transition: opacity var(--time-fast) var(--ease);
  }
  .bars .end b,
  .bars span:hover b,
  .bars:focus-visible b {
    opacity: 1;
  }
  .ends {
    display: flex;
    justify-content: space-between;
  }
  .more {
    margin-left: -12px;
  }
  dl {
    margin: 24px 0 16px;
  }
  dl div {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0 12px;
    padding: 12px 0;
    border-top: 1px solid var(--tint-line);
  }
  dd {
    margin: 0;
  }
  dd b {
    font-variant-numeric: tabular-nums;
  }
  dd.fine {
    grid-column: 1 / -1;
  }
</style>
