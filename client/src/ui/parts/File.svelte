<!-- One file of a mail that you write, with the button that takes it out. -->
<script lang="ts">
  import { bytes } from "../../format";
  import Icon from "./Icon.svelte";

  let { name, size, drop }: { name: string; size: number; drop: () => void } = $props();
</script>

<span class="file fine" title={name}>
  <span>{name}</span><small class="fine muted">{bytes(size)}</small>
  <button type="button" aria-label="Remove {name}" onclick={drop}><Icon name="close" size={12} line={2.4} /></button>
</span>

<style>
  .file {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    height: 32px;
    padding-left: 12px;
    border-radius: var(--radius-full);
    background: var(--tint-text);
  }
  .file > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small {
    flex: none;
  }
  button {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--radius-full);
    color: var(--color-text-muted);
  }
  button::after {
    content: "";
    position: absolute;
    inset: -6px;
  }
</style>
