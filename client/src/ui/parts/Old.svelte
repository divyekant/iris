<!-- An older mail of a thread, as one line. A press opens it. -->
<script lang="ts">
  import { plain, sender, type From } from "../mail";
  import { change } from "../motion";
  import { ago } from "../say";
  import Face from "./Face.svelte";

  let {
    from, you = false, date, text, square = false, bad = false, act,
  }: { from: From; you?: boolean; date?: string | null; text: string; square?: boolean; bad?: boolean; act: () => void } = $props();
  const who = $derived(sender(from, you, bad, square));
</script>

<button type="button" class="old muted" onclick={() => change(act)}>
  <Face text={who.face} {square} />
  <span class="words fine"><b>{who.name}</b>{plain(text)}</span>
  {#if date}<time class="fine" datetime={date}>{ago(date)}</time>{/if}
</button>

<style>
  .old {
    display: grid;
    grid-template-columns: 36px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 52px;
    padding: 8px 0;
    border-bottom: 1px solid var(--tint-line);
  }
  .words {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  b {
    display: block;
    overflow: hidden;
    color: var(--color-text);
    font-size: var(--font-size-0);
    font-weight: 500;
    text-overflow: ellipsis;
    transition: color var(--time-fast) var(--ease);
  }
  .old:hover b {
    color: var(--color-primary);
  }
</style>
