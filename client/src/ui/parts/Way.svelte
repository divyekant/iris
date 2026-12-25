<!-- A way to another page of Iris: words with a small arrow. An action is a button (Btn). -->
<script lang="ts">
  import { change } from "../motion";
  import Icon from "./Icon.svelte";
  let { label, act }: { label: string; act: () => void } = $props();
  // The arrow stays on the line of the last word.
  const cut = $derived(label.lastIndexOf(" ") + 1);
</script>

<button type="button" class="way" onclick={() => change(act)}>{label.slice(0, cut)}<span>{label.slice(cut)}<Icon name="ahead" size={12} line={2.4} /></span></button>

<style>
  .way {
    position: relative;
    font-weight: 500;
    transition: color var(--time-fast) var(--ease);
  }
  .way:hover {
    color: var(--color-primary);
  }
  .way::after {
    content: "";
    position: absolute;
    inset: -12px -4px;
  }
  span {
    white-space: nowrap;
  }
  .way :global(svg) {
    display: inline-block;
    margin-left: 4px;
    vertical-align: -1px;
    opacity: 0.7;
  }
</style>
