<!-- How much is done, or how much time is left: a line that fills with the work, or gets shorter with the time. The view writes the words beside it, and `label` is for a screen reader. -->
<script lang="ts">
  let { part, label }: { /** From 0 to 1. */ part: number; label: string } = $props();
  const full = $derived(Math.min(1, Math.max(0, Number.isFinite(part) ? part : 0)));
</script>

<div role="progressbar" aria-label={label} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(full * 100)}><i style="transform: scaleX({full})"></i></div>

<style>
  div {
    height: 4px;
    margin: 8px 0;
    overflow: hidden;
    border-radius: var(--radius-full);
    background: var(--tint-text-strong);
  }
  i {
    display: block;
    height: 100%;
    background: var(--color-primary);
    transform-origin: 0 0;
    transition: transform 1s linear;
  }
</style>
