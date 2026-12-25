<!-- The mark in front of a row and of a page. The words beside it say the same. -->
<script lang="ts">
  import Icon from "./Icon.svelte";
  import type { FaceLook } from "./types";
  let { text = "", icon, square = false, tone }: FaceLook = $props();
</script>

<span class="face {tone ?? ''}" class:square aria-hidden="true">{#if icon}<Icon name={icon} line={1.6} />{:else}{text}{/if}</span>

<style>
  .face {
    display: grid;
    flex: none;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: var(--radius-full);
    background: var(--tint-text-strong);
    color: var(--color-text);
    font-size: var(--font-size--1);
    font-weight: 600;
  }
  .square {
    border-radius: var(--radius-md);
  }
  .new {
    background: none;
    box-shadow: inset 0 0 0 1.5px var(--color-text-muted);
  }
  .fix {
    background: var(--color-warning);
    color: var(--color-on-warning);
  }
</style>
