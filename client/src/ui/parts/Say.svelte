<!-- The field for the words of the person. It is one line until the person writes. -->
<script lang="ts">
  import { change } from "../motion";
  import { screen } from "../screen.svelte.ts";
  import Btn from "./Btn.svelte";
  import Files from "./Files.svelte";
  import Icon from "./Icon.svelte";
  import People from "./People.svelte";
  import type { Words } from "./types";

  let { words, close }: {
    words: Words;
    /** The bar of the phone holds the field. It is always open, and this closes it. */
    close?: (sent?: boolean) => void;
  } = $props();

  let field = $state<HTMLTextAreaElement>();
  let missing = $state(false);
  let inside = $state(false);
  const full = $derived(!!close || !!words.text.trim() || inside);
  // Send waits for the words, and for all that the view asks for, such as a person.
  const ready = $derived(!!words.text.trim() && !words.send.off);
  // The field is as high as its words, up to a third of what the person sees.
  $effect(() => {
    void words.text;
    const most = screen.high / 3;
    if (!field) return;
    field.style.height = "";
    if (full) field.style.height = `${Math.min(field.scrollHeight, most)}px`;
  });
  function send() {
    // The step before still runs, so these words wait here.
    if (words.send.busy) return;
    if (ready) close?.(true);
    if (words.text.trim()) return words.send.act();
    missing = true;
    field?.focus();
  }
  function key(e: KeyboardEvent) {
    // Enter can also end a word that the keyboard is still writing, such as a Japanese one.
    if (!words.enter || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    send();
  }
</script>

<!-- A press on a button of the field must not close the field before the press ends. -->
<div
  class="say" class:full class:missing class:sheet={!!close} role="group" aria-label={words.hint} data-k="say"
  style:max-height={close && `${screen.high - 24}px`}
  onfocusin={() => inside || change(() => (inside = true))}
  onfocusout={(e) => (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) || change(() => (inside = false))}
  onpointerdown={(e) => {
    // A field that takes words, such as one for people, keeps its own press.
    if (e.target instanceof Element && e.target.closest("textarea, input, select")) return;
    e.preventDefault();
    if (e.target === e.currentTarget) field?.focus();
  }}
>
  {#if full && (words.top || words.reply || words.by || close)}
    <div class="cap fine muted">
      <div>{#if typeof words.top === "string"}{words.top}{:else if words.top}{@render words.top()}{:else if words.reply}<People reply={words.reply} />{:else}{words.title}{/if}{#if words.by}<p class="by" role="status">{words.by}{#if words.undo}<Btn {...words.undo} tiny />{/if}</p>{/if}</div>
      {#if close}<button type="button" class="shut" aria-label="Close" onclick={() => close()}><Icon name="close" line={2} /></button>{/if}
    </div>
  {/if}
  {#if words.check && words.text.trim()}<p class="check fine" role="status">{words.check}</p>{/if}
  <!-- While the words leave, they do not change: what the engine takes is what you see. In a talk, the field is for the next words by then. -->
  <textarea bind:this={field} bind:value={words.text} readonly={!!words.send.busy && !words.enter} rows="1" aria-label={words.hint} placeholder={words.hint} aria-invalid={missing || undefined} enterkeyhint={words.enter ? "send" : undefined} oninput={() => (missing = false)} onkeydown={key}></textarea>
  {#if missing || words.wrong}<p class="why fine" role="alert">{missing ? words.empty : words.wrong}</p>{/if}
  {#if full}
    <div class="tools" inert={!!words.send.busy}>{#if words.reply}<Files reply={words.reply} />{:else}{@render words.tools?.()}{/if}</div>
    <Btn {...words.send} act={send} tone={ready ? "go" : ""} off={!ready} />
  {/if}
</div>

<style>
  .say {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    min-height: 56px;
    padding: 0 16px;
    border-radius: var(--radius-xl);
    background: var(--field);
    box-shadow: inset 0 0 0 1px var(--field-edge);
    cursor: text;
    transition: background var(--time-fast) var(--ease);
  }
  .say:focus-within {
    outline: 2px solid var(--color-primary);
  }
  .full {
    padding: 12px 8px 8px 16px;
    background: var(--field-open);
  }
  /* In the bar of the phone, the bar is the field. */
  .sheet,
  .sheet:focus-within {
    padding: 4px;
    outline: 0;
    background: none;
    box-shadow: none;
    /* On a small phone with its keyboard, the field scrolls. */
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .sheet > :is(.cap, .check, .why, textarea) {
    margin-left: 12px;
  }
  .sheet textarea {
    width: calc(100% - 24px);
    min-height: 72px;
  }
  .missing:not(.sheet),
  .missing:not(.sheet):focus-within {
    outline: 2px solid var(--color-error);
  }
  .cap,
  .check,
  .why,
  textarea {
    grid-column: 1 / -1;
  }
  .cap {
    display: flex;
    justify-content: space-between;
    padding-bottom: 4px;
  }
  .cap > div {
    flex: 1;
    min-width: 0;
  }
  .by {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 8px;
    min-height: 32px;
    margin-top: 4px;
  }
  .sheet .cap {
    min-height: 44px;
  }
  .shut {
    display: grid;
    flex: none;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-full);
    color: var(--color-text);
  }
  .check {
    margin: 4px 8px 8px 0;
    padding: 8px 12px;
    border-radius: var(--radius-lg);
    background: var(--tint-warning);
  }
  .why {
    color: var(--color-error);
  }
  textarea {
    display: block;
    width: 100%;
    height: 24px;
    overflow: hidden;
    outline: 0;
    resize: none;
    scrollbar-width: none;
    white-space: nowrap;
  }
  .full textarea {
    min-height: 48px;
    overflow-y: auto;
    white-space: pre-wrap;
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }
</style>
