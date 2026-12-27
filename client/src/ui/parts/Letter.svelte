<!-- A mail before you approve it: who gets it, and each word of it. What to check first stands above it, and is marked in it. -->
<script lang="ts">
  import type { Part, Recipient } from "../../api";
  import { fileLine } from "../../format";
  import type { Letter } from "../letter";
  import { open } from "../nav.svelte.ts";
  import Way from "./Way.svelte";

  let { letter: l, look = [], quiet = false }: {
    letter: Letter;
    /** What to check first. */
    look?: { text: string; source?: string }[];
    /** You decided, or a new version comes: only an outline. */
    quiet?: boolean;
  } = $props();
</script>

{#snippet words(parts: Part[])}{#each parts as p, i (i)}{#if p.flags?.length && !quiet}<mark>{p.text}</mark>{:else}{p.text}{/if}{/each}{/snippet}
{#snippet people(name: string, list: Recipient[])}
  {#if list.length}<div><dt>{name}</dt><dd>{#each list as r, i (i)}{i ? ", " : ""}{@render words([{ text: r.address, flags: r.flags }])}{/each}</dd></div>{/if}
{/snippet}

{#if l.unreadable}
  <div class="box look"><b>Iris cannot show this mail</b><span>So you can only say no to it.</span></div>
{:else}
  {#if look.length && !quiet}
    <div class="box look">
      <b>Check this first</b>
      <ul>{#each look as { text, source }, i (i)}<li>{text}{#if source}{" "}<Way label="Open that mail" act={() => open(source)} />{/if}</li>{/each}</ul>
    </div>
  {/if}
  <div class="letter" class:quiet role="group" aria-label="The mail">
    <dl>
      {@render people("To", l.to)}{@render people("Cc", l.cc)}{@render people("Bcc", l.bcc)}
      <div><dt>Subject</dt><dd>{#if l.subject.length}{@render words(l.subject)}{:else if l.keeps}The subject of the conversation{:else}No subject{/if}</dd></div>
      {#if l.files.length}<div><dt>Files</dt><dd>{fileLine(l.files)}</dd></div>{/if}
    </dl>
    <p data-read={quiet ? undefined : "text"}>{@render words(l.body)}</p>
  </div>
{/if}

<style>
  .letter {
    margin-top: 12px;
    padding: 16px;
    border: 1px solid transparent;
    border-radius: var(--radius-lg);
    background: var(--tint-text);
  }
  .quiet {
    border-color: var(--tint-line);
    background: none;
    color: var(--color-text-muted);
  }
  dl div {
    display: flex;
    gap: 12px;
    font-size: var(--font-size--1);
    line-height: 1.5rem;
  }
  dt {
    flex: none;
    width: 52px;
    color: var(--color-text-muted);
  }
  dd {
    min-width: 0;
    margin: 0;
  }
  dd,
  p,
  li {
    overflow-wrap: anywhere;
  }
  p {
    margin-top: 12px;
    white-space: pre-wrap;
  }
  mark {
    border-radius: var(--radius-sm);
    background: var(--tint-warning);
    color: inherit;
  }
  li + li {
    margin-top: 8px;
  }
</style>
