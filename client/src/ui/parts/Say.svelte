<!-- The field for the words of the person. It is one line until the person writes. -->
<script lang="ts">
  import { change } from "../motion";
  import Btn from "./Btn.svelte";
  import type { Words } from "./types";

  let { words }: { words: Words } = $props();

  let field = $state<HTMLTextAreaElement>();
  let missing = $state(false);
  let inside = $state(false);
  const full = $derived(!!words.text.trim() || inside);
  // Send waits for the words, and for all that the view asks for, such as a person.
  const ready = $derived(!!words.text.trim() && !words.send.off);
  // The field is as high as its words, up to a third of the window.
  $effect(() => {
    void words.text;
    if (!field) return;
    field.style.height = "";
    if (full) field.style.height = `${Math.min(field.scrollHeight, innerHeight / 3)}px`;
  });
  function send() {
    if (words.text.trim()) return words.send.act();
    missing = true;
    field?.focus();
  }
</script>

<!-- A press on a button of the field must not close the field before the press ends. -->
<div
  class="say" class:full class:missing role="group" aria-label={words.hint} data-k="say"
  onfocusin={() => inside || change(() => (inside = true))}
  onfocusout={(e) => (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) || change(() => (inside = false))}
  onpointerdown={(e) => {
    // A field that takes words, such as one for people, keeps its own press.
    if (e.target instanceof Element && e.target.closest("textarea, input, select")) return;
    e.preventDefault();
    if (e.target === e.currentTarget) field?.focus();
  }}
>
  {#if words.top && full}<div class="cap fine muted">{#if typeof words.top === "string"}{words.top}{:else}{@render words.top()}{/if}</div>{/if}
  {#if words.check && words.text.trim()}<p class="check fine">{words.check}</p>{/if}
  <textarea bind:this={field} bind:value={words.text} rows="1" aria-label={words.hint} placeholder={words.hint} aria-invalid={missing || undefined} oninput={() => (missing = false)}></textarea>
  {#if missing}<p class="why fine" role="alert">{words.empty}</p>{/if}
  {#if full}
    <div class="tools">{@render words.tools?.()}</div>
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
  .missing,
  .missing:focus-within {
    outline: 2px solid var(--color-error);
  }
  .cap,
  .check,
  .why,
  textarea {
    grid-column: 1 / -1;
  }
  .cap {
    padding-bottom: 4px;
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
