<!-- One of a few answers, each as a tile. The chosen one has a check mark, so it never looks like the one that has the keyboard. -->
<script lang="ts">
  import { change } from "../motion";
  import Icon from "./Icon.svelte";

  let {
    label, options, value, act, slim = false, bare = false, why = "", still = false,
  }: {
    /** What the person chooses. It stands above the tiles. */
    label: string;
    options: { value: string; title: string; text?: string }[];
    value: string;
    act: (value: string) => void;
    /** Short answers of one or two words. */
    slim?: boolean;
    /** The tiles say the whole question, such as "Write a mail" and "Give Iris a job". Only a screen reader gets the name. */
    bare?: boolean;
    /** What is missing or wrong. */
    why?: string;
    /** The choice goes out now, so nobody can change it. */
    still?: boolean;
  } = $props();
  const id = $props.id();
</script>

<!-- The radio buttons of the browser: the arrow keys and the screen reader work as in each form. -->
<p class="name fine muted" class:unseen={bare} id="{id}-name">{label}</p>
<div class="choice" class:slim class:bare class:three={options.length === 3} role="radiogroup" aria-labelledby="{id}-name" aria-describedby={why ? `${id}-why` : undefined}>
  {#each options as o (o.value)}
    <label class:on={o.value === value}>
      <input class="unseen" type="radio" name={id} value={o.value} checked={o.value === value} disabled={still} onchange={() => change(() => act(o.value))} />
      <strong>{o.title}</strong>
      {#if o.text}<span class="fine muted">{o.text}</span>{/if}
      {#if o.value === value}<i><Icon name="tick" size={16} line={2.4} /></i>{/if}
    </label>
  {/each}
</div>
{#if why}<p class="why fine" id="{id}-why" role="alert">{why}</p>{/if}

<style>
  .choice {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .name {
    margin: 16px 0 4px;
  }
  .bare {
    margin-top: 16px;
  }
  .three {
    grid-template-columns: repeat(3, 1fr);
  }
  label {
    position: relative;
    display: grid;
    align-content: start;
    gap: 4px;
    min-height: 44px;
    padding: 16px;
    border-radius: var(--radius-lg);
    background: var(--tint-text);
    cursor: pointer;
    transition: background var(--time-fast) var(--ease), box-shadow var(--time-fast) var(--ease);
  }
  label:hover {
    background: var(--tint-text-strong);
  }
  .on {
    background: var(--tint-text-strong);
    box-shadow: inset 0 0 0 2px var(--color-primary);
  }
  label:has(:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 3px;
  }
  .on strong {
    padding-right: 16px;
  }
  .slim strong {
    padding: 0;
  }
  i {
    position: absolute;
    top: 8px;
    right: 8px;
    color: var(--color-primary);
  }
  .slim label {
    align-content: center;
    padding: 8px 32px;
    text-align: center;
  }
  .slim i {
    top: calc(50% - 8px);
    right: 12px;
  }
  .why {
    margin-top: 4px;
    color: var(--color-error);
  }

  @media (max-width: 880px) {
    .slim label {
      padding: 8px;
    }
    .slim .on {
      padding-right: 28px;
    }
    .slim i {
      right: 8px;
    }
    .choice:not(.slim) {
      grid-template-columns: 1fr;
    }
  }
</style>
