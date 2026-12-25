<!--
  Find: one field that searches and asks. Without words, it shows the lists and what came lately.
  With words, it shows what Iris found and the way to ask.
-->
<script lang="ts">
  import { tick, untrack } from "svelte";
  import { lately, mailRow, newest } from "../find";
  import type { IconName } from "../icons";
  import { BACK, live } from "../load.svelte.ts";
  import { nav, show } from "../nav.svelte.ts";
  import { ticking } from "../now.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Group from "../parts/Group.svelte";
  import Head from "../parts/Head.svelte";
  import Icon from "../parts/Icon.svelte";
  import Row from "../parts/Row.svelte";
  import Rows from "../parts/Rows.svelte";
  import { NAMES } from "../route";
  import { screen } from "../screen.svelte.ts";
  import { askIris, MOST, seek } from "../seek.svelte.ts";
  import { source } from "../sources";
  import { onward, walks } from "../walk.svelte.ts";
  import Seek from "./Seek.svelte";

  const DOORS: [list: string, icon: IconName][] = [["topics", "topic"], ["todo", "tick"], ["conversations", "talk"], ["records", "receipt"], ["reading", "reading"], ["alerts", "bell"]];

  const last = live("lately", BACK, newest);
  const matters = source("matters");
  $effect(() => {
    seek.matters = [...(matters.data?.confirmed ?? []), ...(matters.data?.proposed ?? [])];
  });
  // The mail can be another one since the last visit.
  $effect(() => untrack(() => void seek.read(true)));

  const searches = $derived(!!seek.text.trim());
  // A code goes away at its minute, and "Yesterday" is another day after midnight.
  const time = ticking(() => last.data ?? []);
  const news = $derived(lately(last.data ?? [], time.now));
  const mails = $derived(seek.hits.map((mail) => mailRow(mail, seek.hostile.has(mail.id), time.now)));
  // The newest mail is what Enter opens. The topics come next, so that a long list of mails does not hide them.
  const found = $derived([...mails.slice(0, 1), ...seek.topics, ...mails.slice(1)]);
  const none = $derived(seek.done && !mails.length && !seek.trouble);
  // What comes first is what Enter does.
  const asks = $derived(seek.question || !found.length || nav.page === "ask");
  walks(() => ({ pages: (searches ? found : news).map((t) => t.id) }));

  const fails = $derived([last, matters].filter((l) => l.error && !l.data));
  let box: HTMLElement;
  async function more() {
    const from = document.activeElement;
    const end = mails.at(-1);
    await seek.grow();
    await tick();
    onward(box, mails[mails.findIndex((m) => m.id === end?.id) + 1]?.id, from);
  }
</script>

{#snippet ask()}
  <Group title="Ask Iris"><Row id="ask" title={seek.text.trim()} sub="Iris reads your mail and answers" face={{ icon: "iris", square: true }} on={nav.page === "ask"} act={askIris} /></Group>
{/snippet}

<div bind:this={box}>
  {#if !screen.small || !searches}<Head title="Find anything." />{/if}
  {#if !screen.small}<Seek />{/if}

  {#if searches}
    <div class="found" role="status">
      {#if seek.trouble?.half}
        <p class="fine">These words are not complete. Write for example from:dana, or after:2026-01-31.</p>
      {:else if seek.trouble}
        <p class="fine">Iris could not search. {seek.trouble.why}</p>
        <Btn label="Try again" tiny act={() => void seek.read(true)} />
      {:else if none}
        <p class="fine">No mail has {seek.question ? "the words of this question" : "these words"}. Iris can still try to answer.</p>
      {/if}
    </div>
    {#if asks}{@render ask()}{/if}
    {#if found.length}
      <Group title={mails.length ? "In your mail" : "Topics"}>
        <Rows things={found} />
        {#if seek.more}<p class="next"><Btn label="Show more" tiny act={more} /></p>{/if}
        {#if seek.full}<p class="next fine muted">These are the newest {MOST}. Add a word to find an older mail.</p>{/if}
      </Group>
    {/if}
    {#if matters.error && !matters.data}
      <div class="found" role="status">
        <p class="fine">Iris could not search your topics. {matters.error}</p>
        <Btn label="Try again" tiny act={() => void matters.again()} />
      </div>
    {/if}
    {#if !asks}{@render ask()}{/if}
  {:else}
    <div class="doors" data-k="doors">
      {#each DOORS as [list, icon] (list)}<button type="button" onclick={() => show(list)}><Icon name={icon} line={1.6} /><strong>{NAMES[list]}</strong></button>{/each}
    </div>
    {#if news.length}<Group title="Lately"><Rows things={news} /></Group>{/if}
    {#if fails.length}
      <div class="found" role="status">
        <p class="fine">Iris could not read this list. {fails[0].error}</p>
        <Btn label="Try again" tiny act={() => fails.forEach((l) => void l.again())} />
      </div>
    {/if}
  {/if}
</div>

<style>
  .doors {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    padding: 16px 16px 8px 24px;
  }
  .doors button {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 12px;
    border-radius: var(--radius-lg);
    background: var(--tint-text);
    transition: background var(--time-fast) var(--ease);
  }
  .doors button:hover {
    background: var(--tint-text-strong);
  }
  .doors :global(svg) {
    color: var(--color-primary);
  }
  .doors strong {
    font-weight: 500;
    line-height: 1.25rem;
  }
  .found {
    padding: 16px 16px 0 24px;
  }
  .found:empty {
    display: none;
  }
  .found > :global(.btn) {
    margin-top: 12px;
  }
  .next {
    padding: 8px 16px 8px;
  }

  @media (max-width: 880px) {
    .doors {
      padding: 8px 16px 0 20px;
    }
    .doors button {
      min-height: 48px;
      padding: 4px 8px;
    }
    .doors strong {
      font-size: var(--font-size--1);
    }
    .found {
      padding: 24px 20px 0;
    }
    .next {
      padding-left: 20px;
    }
  }
</style>
