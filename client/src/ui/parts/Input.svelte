<!-- One field of a form, with its name above it. What is wrong stands directly below the field. -->
<script lang="ts">
  import type { FullAutoFill } from "svelte/elements";

  let {
    label, value = $bindable(""), kind = "text", choices, hint = "", why = "", note = "", rows = 3, auto = "off", still = false, oninput,
  }: {
    label: string;
    value?: string;
    /** `secret`: a key or a password. `area`: more than one line. */
    kind?: "text" | "secret" | "area" | "number" | "date";
    /** A list to choose from: the value and its words. */
    choices?: [value: string, words: string][];
    /** An example, for an empty field. It never holds what the person must know. */
    hint?: string;
    /** What is missing or wrong. */
    why?: string;
    /** A line below the field that is always there. */
    note?: string;
    rows?: number;
    auto?: FullAutoFill;
    /** What stands here goes out now, so nobody can change it. */
    still?: boolean;
    oninput?: () => void;
  } = $props();

  const id = $props.id();
  const about = $derived([why && `${id}-why`, note && `${id}-note`].filter(Boolean).join(" ") || undefined);
  const same = $derived({ id, readonly: still || undefined, "aria-invalid": why ? ("true" as const) : undefined, "aria-describedby": about, class: why ? "input wrong" : "input", oninput });
</script>

<div class="field">
  <label class="fine muted" for={id}>{label}</label>
  {#if choices}
    <!-- A list has no "readonly". -->
    <select {...same} disabled={still} bind:value>{#each choices as [key, words] (key)}<option value={key}>{words}</option>{/each}</select>
  {:else if kind === "area"}
    <textarea {...same} style:min-height="{rows * 24 + 24}px" placeholder={hint} bind:value></textarea>
  {:else if kind === "secret"}
    <input {...same} type="password" placeholder={hint} autocomplete={auto} spellcheck="false" bind:value />
  {:else if kind === "date"}
    <div class="date">
      <input {...same} class="{same.class} {value ? '' : 'none'}" type="date" bind:value />
      <!-- An empty field shows the pattern of the browser ("mm/dd/yyyy"), or nothing on an iPhone. -->
      {#if !value}<span class="muted" aria-hidden="true">{hint}</span>{/if}
    </div>
  {:else}
    <input {...same} type="text" inputmode={kind === "number" ? "decimal" : undefined} placeholder={hint} autocomplete={auto} bind:value />
  {/if}
  {#if why}<p class="why fine" id="{id}-why" role="alert">{why}</p>{/if}
  {#if note}<p class="note" id="{id}-note">{note}</p>{/if}
</div>

<style>
  .field {
    margin-top: 16px;
  }
  label {
    display: block;
    margin-bottom: 4px;
  }
  .input {
    display: block;
    width: 100%;
    min-height: 44px;
    padding: 8px 16px;
    border-radius: var(--radius-lg);
    background-color: var(--field);
    box-shadow: inset 0 0 0 1px var(--field-edge);
  }
  .input:focus {
    outline: 2px solid var(--color-primary);
    outline-offset: 0;
  }
  .date {
    position: relative;
  }
  .date span {
    position: absolute;
    inset: 0 48px 0 16px;
    display: flex;
    align-items: center;
    pointer-events: none;
  }
  .none:not(:focus) {
    color: transparent;
  }
  .none:focus + span {
    display: none;
  }
  .wrong:not(:focus) {
    box-shadow: inset 0 0 0 2px var(--color-error);
  }
  textarea {
    padding: 12px 16px;
    line-height: 1.5rem;
    /* The field grows with the words. */
    resize: none;
    field-sizing: content;
    max-height: 384px;
  }
  select {
    padding-right: 40px;
    appearance: none;
    background-image: linear-gradient(45deg, transparent 50%, var(--color-text-muted) 50%), linear-gradient(-45deg, transparent 50%, var(--color-text-muted) 50%);
    background-position: right 24px center, right 16px center;
    background-repeat: no-repeat;
    background-size: 8px 8px;
    text-overflow: ellipsis;
  }
  select:disabled {
    color: inherit;
    opacity: 1;
  }
  option {
    background: var(--color-page);
  }
  .why {
    margin-top: 4px;
    color: var(--color-error);
  }
  .note {
    margin-top: 4px;
  }
</style>
