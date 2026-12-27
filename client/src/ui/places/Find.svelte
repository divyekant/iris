<!--
  Find: one field that searches and asks. Without words, it shows the lists, what came lately and
  what Iris watches for. With words, it shows what Iris found, the way to ask, and a watch for new mail.
-->
<script lang="ts">
  import { tick, untrack } from "svelte";
  import { hit, laid, lately, MOST, newest, steady, watchHint, watchRow } from "../find";
  import type { IconName } from "../icons";
  import { BACK, live, type Live } from "../load.svelte.ts";
  import { nav, pick, show } from "../nav.svelte.ts";
  import { ticking } from "../now.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Group from "../parts/Group.svelte";
  import Head from "../parts/Head.svelte";
  import Icon from "../parts/Icon.svelte";
  import Row from "../parts/Row.svelte";
  import Rows from "../parts/Rows.svelte";
  import { NAMES } from "../route";
  import { screen } from "../screen.svelte.ts";
  import { askIris, seek } from "../seek.svelte.ts";
  import { source } from "../sources";
  import { suspects } from "../suspect.svelte.ts";
  import type { Watch } from "../../watches";
  import type { Thing } from "../brief";
  import { onward, walks } from "../walk.svelte.ts";
  import { ending, placed, start, starts, stopped, stopping, watchFor } from "../watch.svelte.ts";
  import Seek from "./Seek.svelte";

  const DOORS: [list: string, icon: IconName][] = [["topics", "topic"], ["todo", "tick"], ["conversations", "talk"], ["records", "receipt"], ["reading", "reading"], ["alerts", "bell"]];

  const last = live("lately", BACK, newest);
  const watches = source("watches");
  const matters = source("matters");
  $effect(() => {
    seek.matters = [...(matters.data?.confirmed ?? []), ...(matters.data?.proposed ?? [])];
  });
  // The mail can be another one since the last visit.
  $effect(() => untrack(() => void seek.open()));

  const searches = $derived(!!seek.text.trim());
  // A code goes away at its minute, and "Yesterday" is another day after midnight.
  const time = ticking(() => [...(last.data ?? []), ...(seek.shown.things?.items ?? [])]);
  const news = $derived(lately(last.data ?? [], time.now));
  const waiting = $derived((watches.data ?? []).filter((w) => !stopped(w.id, true)));
  // Each row keeps its place until the lists of Find open again. A new watch of another window comes at the end.
  let kept: Watch[] = [];
  let visit = $state(0);
  $effect(() => {
    if (searches) [kept, visit] = [[], untrack(() => visit) + 1];
  });
  const watched = $derived.by(() => {
    void visit;
    kept = placed(kept, watches.data ?? []);
    return kept.map((w): Thing => {
      const row = watchRow(w, time.now, suspects(watches));
      return waiting.includes(w) ? row : { ...row, sub: ending(w.id), calm: true };
    });
  });
  const mails = $derived(seek.hits.map((mail) => hit(mail, seek.shown, time.now)));
  const found = $derived(steady(laid(mails, seek.others(seek.shown, time.now), seek.rows), seek.stood));
  const none = $derived(seek.done && !mails.length && !seek.trouble);
  // What comes first is what Enter does.
  const asks = $derived(seek.question || !found.length || nav.page === "ask");
  const same = $derived(watchFor(waiting, seek.text));
  /** The person stopped the watch for these words, and the engine still has it. */
  const undoes = $derived(stopping(watches.data ?? [], seek.text));
  walks(() => ({ pages: (searches ? found : [...news, ...watched.filter((t) => !t.calm || t.id === nav.page)]).map((t) => t.id) }));

  // The one with no answer comes first. The others show their last answer, which can be old.
  const fails = $derived([last, watches, matters].filter((l) => l.error).sort((a, b) => Number(!!a.data) - Number(!!b.data)));
  let box: HTMLElement;
  async function more() {
    const from = document.activeElement;
    const old = found.map((t) => t.id);
    await seek.grow(old);
    await tick();
    onward(box, found.find((t) => !old.includes(t.id))?.id, from);
  }
</script>

<!-- A list that Iris could not read, or an older answer of it: what it says, and the way to read it again. -->
{#snippet failed(words: string, lists: Live<unknown>[])}
  <div class="found" role="status">
    <p class="fine">{words} {lists[0].error}</p>
    <Btn label="Try again" tiny act={() => lists.forEach((l) => void l.again())} />
  </div>
{/snippet}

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
      <Group title="Found">
        <Rows things={found} />
        {#if seek.more && !seek.trouble}<p class="next"><Btn label="Show more" tiny act={more} /></p>{/if}
        {#if seek.full && !seek.trouble}<p class="next fine muted">{seek.full === "mails" ? `These are the newest ${MOST}. Add a word to find an older mail.` : "There are more. Add a word to find them."}</p>{/if}
      </Group>
    {/if}
    {#if matters.error}{@render failed(matters.data ? "Iris could not read your topics again, so they can be old." : "Iris could not search your topics.", [matters])}{/if}
    {#if !asks}{@render ask()}{/if}
    <!-- A question is not in a mail word for word, so a watch for it finds nothing. -->
    {#if !seek.question && !seek.trouble}
      <Group title="From now on">
        {#if same}
          <Row id="watch" title="Iris watches for these words" sub={watchRow(same, time.now, suspects(watches)).sub} face={{ icon: "bell", square: true }} on={nav.page === same.id} act={() => pick(same.id)} />
        {:else if undoes}
          <Row id="watch" title="Undo: watch for these words" sub="You stopped this watch" face={{ icon: "bell", square: true }} act={() => void start(watches, seek.text)} />
        {:else}
          <Row id="watch" title="Tell me when a new mail matches" sub={starts(seek.text) ? "Iris starts to watch" : watchHint(seek.text)} face={{ icon: "bell", square: true }} act={() => void start(watches, seek.text)} />
        {/if}
      </Group>
      {#if watches.error}{@render failed(watches.data ? "Iris could not read again what it watches for, so this can be old." : "Iris could not read what it watches for.", [watches])}{/if}
    {/if}
  {:else}
    <div class="doors" data-k="doors">
      {#each DOORS as [list, icon] (list)}<button type="button" onclick={() => show(list)}><Icon name={icon} line={1.6} /><strong>{NAMES[list]}</strong></button>{/each}
    </div>
    {#if news.length}<Group title="Lately"><Rows things={news} /></Group>{/if}
    {#if watched.length}<Group title="Iris watches for"><Rows things={watched} /></Group>{/if}
    {#if fails.length}{@render failed(fails[0].data ? "Iris could not read this list again, so it can be old." : "Iris could not read this list.", fails)}{/if}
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
