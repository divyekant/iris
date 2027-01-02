<!--
  One mail: who, when, and its words. The violet mark shows the sentence that matters.
  Mail text is data: `mail.ts` gives blocks of text, and this part never renders HTML of a mail.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { blocks, door, sender, site, type From, type Part } from "../mail";
  import { agoAt } from "../say";
  import Btn from "./Btn.svelte";
  import Face from "./Face.svelte";
  import Icon from "./Icon.svelte";
  import Name from "./Name.svelte";

  let {
    from, you = false, date, text, quotes = [], square = false, address = false, to = "", bad = false, plain = false, shut = false, still = false, end,
  }: {
    from: From;
    /** You wrote it. */
    you?: boolean;
    date?: string | null;
    text: string;
    /** The sentences that matter, as the mail has them. */
    quotes?: string[];
    /** The sender is a company or a service. */
    square?: boolean;
    /** Show the address below the name. */
    address?: boolean;
    /** Who else has this mail, as one line. */
    to?: string;
    /** Iris does not trust this mail: its links do not open, and the address says more than the name. */
    bad?: boolean;
    /** No link is a big button: the mail is an alert. */
    plain?: boolean;
    /** No link opens, and each one shows its site: no model read the mail. */
    shut?: boolean;
    /** The mail can be old, so no link of it opens. It looks the same. */
    still?: boolean;
    /** The files. */
    end?: Snippet;
  } = $props();

  const list = $derived(blocks(text, quotes, bad || shut));
  // One or two links alone on a line are the next step of the mail. More of them are a menu.
  const doors = $derived(list.map(door).filter((d) => d !== null));
  const big = (part: Part | null) => !!part && !plain && doors.length <= 2;
  const who = $derived(sender(from, you, bad, square));
</script>

<!-- The real site of a link stands beside its words, also on a phone. -->
{#snippet words(parts: Part[])}{#each parts as p, i (i)}{@const real = site(p)}{#if p.href}<a class:said={p.said} href={still ? undefined : p.href} target="_blank" rel="noreferrer">{p.text}<Icon name="outside" size={12} line={2.2} /></a>{#if real}{" "}<small class="fine muted">{real}</small>{/if}{:else if p.said}<mark>{p.text}</mark>{:else}{p.text}{#if real}{" "}<small class="fine muted">(this link goes to {real})</small>{/if}{/if}{/each}{/snippet}

<article class="mail">
  <Face {...who.face} />
  <header class="muted">
    <b><Name text={who.name} /></b>
    {#if date}<time class="fine" datetime={date}>{agoAt(date)}</time>{/if}
    {#if who.note && (address || bad)}<span class="fine">{who.note}</span>{/if}
    {#if to}<span class="fine">{to}</span>{/if}
  </header>
  <div class="body">
    {#each list as block, i (i)}
      {@const way = big(door(block)) ? door(block) : null}
      {#if way?.href}
        <p class="door"><Btn label={way.text} href={way.href} off={still} /><small class="muted">{way.host}</small></p>
      {:else if block.kind === "item"}
        <p class="item">{@render words(block.parts)}</p>
      {:else if block.kind === "quote"}
        <blockquote class="muted">{@render words(block.parts)}</blockquote>
      {:else}
        <p class:head={block.kind === "head"}>{@render words(block.parts)}</p>
      {/if}
    {/each}
    {@render end?.()}
  </div>
</article>

<style>
  .mail {
    display: grid;
    grid-template-columns: 36px minmax(0, 1fr);
    gap: 8px 12px;
    padding: 16px 0 0;
  }
  header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0 12px;
    align-content: center;
    min-height: 36px;
  }
  b {
    color: var(--color-text);
    overflow-wrap: anywhere;
  }
  time {
    align-self: center;
    font-variant-numeric: tabular-nums;
  }
  header span {
    grid-column: 1 / -1;
    line-height: 1.25rem;
    overflow-wrap: anywhere;
  }
  .body {
    display: grid;
    grid-column: 2;
    gap: 12px;
    justify-items: start;
    min-width: 0;
  }
  .body > * {
    max-width: 100%;
    overflow-wrap: anywhere;
    text-wrap: pretty;
    white-space: pre-line;
  }
  .head {
    font-weight: 600;
  }
  .item {
    position: relative;
    padding-left: 20px;
  }
  .item::before {
    content: "";
    position: absolute;
    top: calc(0.75rem - 2px);
    left: 4px;
    width: 4px;
    height: 4px;
    border-radius: var(--radius-full);
    background: var(--color-text-muted);
  }
  .item + .item {
    margin-top: -8px;
  }
  blockquote {
    padding-left: 12px;
    border-left: 2px solid var(--tint-line);
  }
  a {
    font-weight: 500;
    transition: color var(--time-fast) var(--ease);
  }
  a:hover {
    color: var(--color-primary);
  }
  a :global(svg) {
    display: inline-block;
    margin-left: 2px;
    color: var(--color-primary);
    vertical-align: baseline;
  }
  mark,
  .said {
    margin: 0 -2px;
    padding: 2px;
    border-radius: var(--radius-sm);
    background: var(--tint-mark);
    color: inherit;
    font-weight: 500;
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
  }
  /* A finger needs 44px. The space around the words is a part of the link, and it moves no line. The letters of a Mac are
     only 1.13em high. */
  @media (any-pointer: coarse) {
    a {
      margin-inline: -8px;
      padding: calc((var(--size-touch) - 1.1em) / 2) 8px;
      background-clip: content-box;
    }
  }
  .door {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    margin-top: 4px;
  }

  @media (max-width: 880px) {
    /* The words use the full width of the phone. */
    .body {
      grid-column: 1 / -1;
    }
  }
</style>
