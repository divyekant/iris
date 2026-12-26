<!-- A thing that the person keeps or leaves out. The check mark says it, and the words below say what it is. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { change } from "../motion";
  import Icon from "./Icon.svelte";

  let {
    on, title, sub = "", act, children,
  }: {
    on: boolean;
    title: string;
    sub?: string;
    act: (on: boolean) => void;
    /** What stands under it, such as the way to its mail. It is not a part of the button. */
    children?: Snippet;
  } = $props();
</script>

<div class="tick" class:out={!on}>
  <label>
    <input type="checkbox" checked={on} onchange={(e) => { const next = e.currentTarget.checked; change(() => act(next)); }} />
    <i>{#if on}<Icon name="tick" size={16} line={2.6} />{/if}</i>
    <span><strong>{title}</strong>{#if sub}<small class="fine muted">{sub}</small>{/if}</span>
  </label>
  {#if children}<div class="under">{@render children()}</div>{/if}
</div>

<style>
  .tick {
    padding: 8px 0;
    border-bottom: 1px solid var(--tint-line);
  }
  label {
    position: relative;
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr);
    gap: 12px;
    padding: 8px 0;
    cursor: pointer;
  }
  /* The box of the browser lies unseen over the whole line, so each press on the line meets it. */
  input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  i {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border: 2px solid var(--color-text-muted);
    border-radius: var(--radius-sm);
    color: var(--color-on-primary);
  }
  input:checked + i {
    border-color: var(--color-primary);
    background: var(--color-primary);
  }
  input:focus-visible + i {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
  strong {
    display: block;
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .out strong {
    color: var(--color-text-muted);
  }
  small {
    display: block;
    overflow-wrap: anywhere;
  }
  .under {
    margin-left: 36px;
  }
</style>
