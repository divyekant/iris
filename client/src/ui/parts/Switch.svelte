<!-- Something that is on or off. The words say what happens when it is on. With `tick`, it is one part of a list that you take or leave. -->
<script lang="ts">
  import { change } from "../motion";
  import type { ChipLook } from "./types";
  import Chip from "./Chip.svelte";
  import Icon from "./Icon.svelte";

  let {
    label, note = "", on, act, tick = false, chip, still = false,
  }: { label: string; note?: string; on: boolean; act: () => void; tick?: boolean; chip?: ChipLook; /** What it says goes out now, so nobody can change it. */ still?: boolean } = $props();
</script>

<button type="button" class="switch" class:tick class:on role={tick ? "checkbox" : "switch"} aria-checked={on} aria-disabled={still || undefined} onclick={() => still || change(act)}>
  {#if tick}<i class="box1"><Icon name="tick" size={16} line={2.6} /></i>{/if}
  <span><strong>{label}</strong>{#if note}<small class="fine muted">{note}</small>{/if}</span>
  {#if chip}<Chip {...chip} />{/if}
  {#if !tick}<i class="knob"></i>{/if}
</button>

<style>
  .switch {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 44px;
    padding: 8px 0;
  }
  .tick {
    align-items: flex-start;
  }
  span {
    flex: 1;
    overflow-wrap: anywhere;
  }
  strong,
  small {
    display: block;
  }
  strong {
    font-weight: 500;
    line-height: 1.5rem;
  }
  .tick:not(.on) strong {
    color: var(--color-text-muted);
  }
  .knob {
    position: relative;
    flex: none;
    width: 44px;
    height: 24px;
    border-radius: var(--radius-full);
    background: var(--tint-press);
    transition: background var(--time-fast) var(--ease);
  }
  .knob::after {
    content: "";
    position: absolute;
    top: 4px;
    left: 4px;
    width: 16px;
    height: 16px;
    border-radius: var(--radius-full);
    background: var(--color-text);
    transition: transform var(--time-fast) var(--ease);
  }
  .on .knob {
    background: var(--color-primary);
  }
  .on .knob::after {
    background: var(--color-on-primary);
    transform: translateX(20px);
  }
  .box1 {
    display: grid;
    flex: none;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: var(--radius-md);
    box-shadow: inset 0 0 0 1.5px var(--color-text-muted);
    color: transparent;
    transition: background var(--time-fast) var(--ease);
  }
  .on .box1 {
    background: var(--color-primary);
    box-shadow: none;
    color: var(--color-on-primary);
  }
</style>
