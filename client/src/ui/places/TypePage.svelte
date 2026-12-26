<!-- All things of one type, newest first: a table on the desktop, and two short lines for each thing on the phone. -->
<script lang="ts">
  import { tick } from "svelte";
  import { get, own, type Page as Answer } from "../../api";
  import { addPage, capital, count } from "../../format";
  import { live, type Live } from "../load.svelte.ts";
  import { AGAIN, listed, type Listed } from "../mailed";
  import { reach, STEP } from "../more";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Icon from "../parts/Icon.svelte";
  import Lost from "../parts/Lost.svelte";
  import Page from "../parts/Page.svelte";
  import { cell, kindOf, label, main, short } from "../records";
  import { screen } from "../screen.svelte.ts";

  let { id }: { id: string } = $props();
  // svelte-ignore state_referenced_locally (each page starts new)
  const type = id.slice("type/".length);
  const kind = kindOf(type);
  const FIRST = 12;
  /** `whole`: one answer of the engine has all of them. Parts from two moments can miss a thing, or have one that left. */
  type Items = { items: Listed[]; next: string | null; whole?: boolean };
  async function page(limit: number, before: string | null): Promise<Items> {
    const answer = await get<Answer>(`items?form=record&type=${type}&limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ""}`);
    return { items: listed(answer), next: answer.next };
  }
  /** The first `want` things of now. The person comes back to as many as this page had. */
  async function read(want = Math.max(FIRST, thing.data?.items.length ?? 0)): Promise<Items> {
    let list: Items = { items: [], next: null };
    do {
      const { items, next } = await page(Math.min(200, want - list.items.length), list.next);
      list = { items: addPage(list.items, items), next, whole: !next && !list.items.length };
    } while (list.next && list.items.length < want);
    return list;
  }
  /** The things below the last one that the page has. What came in the meantime stands above, and the next read shows it. */
  async function older(): Promise<Items> {
    const now = thing.data;
    if (!now?.next) return read();
    const { items, next } = await page(STEP, now.next);
    // Nothing, but there was more: the last one is not there any more, so nobody knows its place.
    return items.length ? { items: addPage(now.items, items), next } : read(now.items.length + STEP);
  }
  // svelte-ignore state_referenced_locally
  const thing: Live<Items> = live(`items/${id}`, 60_000, () => read());
  const items = $derived(thing.data?.items ?? []);
  /** How many there are. Only one answer with all of them knows it, so a page with more than 200 gives no total. */
  const total = $derived(thing.data?.whole ? items.length : undefined);
  let body = $state<HTMLElement>();
  let busy = $state(false);
  let problem = $state("");
  async function more() {
    if (busy) return;
    const from = document.activeElement;
    let old = new Set<string>();
    busy = true;
    problem = "";
    try {
      await thing.write(() => ((old = new Set(items.map((item) => item.id))), older()));
    } catch (e) {
      problem = own(e) || "Iris could not read more. Try again.";
    }
    busy = false;
    await tick();
    reach(body, items.map((item) => old.has(item.id)).lastIndexOf(true) + 1, from);
  }
</script>

{#if thing.data}
  <Page title={kind.name} voice line={items.length ? total ? capital(count(total, "from your mail", "from your mail, newest first")) : "From your mail, newest first" : "Iris has none now"}>
    {#if thing.error}
      <div class="box look"><span>Iris could not read this list again, so it can be old. {thing.error}</span><div class="two"><Btn label="Try again" tiny act={() => void thing.again()} /></div></div>
    {/if}
    {#if items.length}
      <table class="c{kind.table.length}">
        <thead class:unseen={screen.small}>
          <tr><th scope="col">{kind.main ? label(kind.main) : "Name"}</th>{#each kind.table as key (key)}<th scope="col" class:n={key === "amount" || key === "balance"}>{label(key)}</th>{/each}</tr>
        </thead>
        <tbody bind:this={body}>
          {#each items as item (item.id)}
            <tr data-k="r:{item.id}">
              <!-- The button covers the line. -->
              <th scope="row"><button type="button" onclick={() => change(() => open(item.id))}>{main(item)}<Icon name="ahead" size={12} line={2.4} /></button>{#if item.again}<small class="fine muted">{AGAIN}</small>{/if}</th>
              {#each kind.table as key (key)}<td class:n={key === "amount" || key === "balance"}>{screen.small ? short(item, key) : cell(item, key)}</td>{/each}
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
    {#if thing.data.next}<p class="note"><Btn label="Show more" busy={busy ? "One moment" : ""} act={more} /></p>{/if}
    {#if problem}<p class="box look" role="alert">{problem}</p>{/if}
  </Page>
{:else}
  <Lost from={thing} name="list" />
{/if}

<style>
  table {
    width: 100%;
    margin-top: 16px;
    border-collapse: collapse;
  }
  th,
  td {
    padding: 12px 16px 12px 0;
    border-bottom: 1px solid var(--tint-line);
    font-weight: 400;
    line-height: 1.25rem;
    text-align: left;
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  thead th {
    padding-block: 8px;
    color: var(--color-text-muted);
    font-size: var(--font-size--1);
  }
  .n {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  tbody tr {
    position: relative;
  }
  tbody tr:last-child > * {
    border-bottom: 0;
  }
  tbody tr:hover button {
    color: var(--color-primary);
  }
  button {
    font-weight: 500;
    text-align: left;
    transition: color var(--time-fast) var(--ease);
  }
  small {
    display: block;
  }
  button::after {
    content: "";
    position: absolute;
    inset: 0;
  }
  button :global(svg) {
    display: inline-block;
    margin-left: 4px;
    vertical-align: -1px;
    opacity: 0.7;
  }

  @media (max-width: 880px) {
    table,
    tbody {
      display: block;
    }
    tbody tr {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 4px 16px;
      min-height: 44px;
      padding: 12px 0;
      border-bottom: 1px solid var(--tint-line);
    }
    tbody tr:last-child {
      border-bottom: 0;
    }
    tbody th,
    td {
      padding: 0;
      border: 0;
      text-align: left;
    }
    td {
      font-size: var(--font-size--1);
    }
    tbody .n {
      text-align: left;
    }
    td:nth-child(even) {
      max-width: 45vw;
      color: var(--color-text-muted);
      text-align: right;
    }
    /* One field alone is a text, so it has the full line. */
    .c1 td {
      grid-column: 1 / -1;
      max-width: none;
      text-align: left;
    }
  }
</style>
