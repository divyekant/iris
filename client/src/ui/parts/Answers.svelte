<!--
  The answers of a page on the desktop: the words of the person, the seldom steps at the left,
  and the next step at the right end. They stay at the bottom while the page scrolls.
-->
<script lang="ts">
  import { change } from "../motion";
  import Btn from "./Btn.svelte";
  import Later from "./Later.svelte";
  import Say from "./Say.svelte";
  import type { Bar } from "./types";

  let { later, small = [], words, no, main, tell = "", ask }: Bar = $props();
  let days = $state(false);
  const steps = $derived(!!later || small.length > 0 || !!no || !!main);
</script>

<footer class="answers">
  {#if ask}
    <div class="verbs asks" role="group" aria-label={ask.title} data-k="asks">
      <p><b>{ask.title}</b>{#if ask.text}<span>{ask.text}</span>{/if}</p>
      <span class="two"><Btn {...ask.no} /><Btn {...ask.yes} /></span>
    </div>
  {:else}
    {#if words}<Say {words} />{/if}
    {#if tell}<p class="tell fine muted">{tell}</p>{/if}
    {#if steps}
      <div class="verbs" class:first={!words && !tell}>
        {#if later}<Btn label="Later" open={days} act={() => change(() => (days = !days))} />{/if}
        {#each small as step (step.label)}<Btn {...step} icon={undefined} />{/each}
        <span class="gap"></span>
        {#if no}<Btn {...no} icon={undefined} />{/if}
        {#if main}<span class="main"><Btn {...main} icon={undefined} /></span>{/if}
        {#if later && days}<Later {...later} close={() => change(() => (days = false))} />{/if}
      </div>
    {/if}
  {/if}
</footer>

<style>
  .answers {
    position: sticky;
    bottom: 0;
    z-index: 2;
    margin-top: auto;
    padding: 24px 0;
    background: linear-gradient(transparent, var(--color-page) 20px);
  }
  .verbs {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 12px;
  }
  .first {
    margin-top: 0;
    padding-top: 16px;
    border-top: 1px solid var(--tint-line);
  }
  .gap {
    flex: 1;
  }
  .main :global(.btn) {
    min-width: 96px;
  }
  .tell {
    margin-top: 12px;
  }
  .asks {
    display: grid;
    justify-content: stretch;
    gap: 12px;
    margin-top: 0;
    padding-top: 16px;
    border-top: 1px solid var(--tint-line);
  }
  .asks b,
  .asks p span {
    display: block;
  }
  .asks p span {
    margin-top: 4px;
    text-wrap: pretty;
  }
  /* The bar of the phone stands at the bottom of the window. The answers stand above it. */
  @media (max-width: 880px) {
    .answers {
      bottom: calc(80px + env(safe-area-inset-bottom));
    }
  }
  /* A wide window that is very low: the answers stand at the end of the page, so they never cover the words. */
  @media (max-height: 520px) and (width > 880px) {
    .answers {
      position: static;
    }
  }
</style>
