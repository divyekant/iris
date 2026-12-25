<!-- The desktop with no open page. When nothing needs the person, it says so. Before Iris knows it, there are no words. -->
<script lang="ts">
  import { waits } from "../brief.svelte.ts";
  import { nav } from "../nav.svelte.ts";
  import Iris from "../parts/Iris.svelte";

  const [title, line] = $derived.by(() => {
    if (nav.place !== "brief" || waits.count) return ["Pick one on the left.", "It opens here."];
    return waits.count === 0 ? ["The rest can wait.", "You can close this page now."] : [];
  });
</script>

<div class="rest" data-k="rest">
  <div>
    <Iris />
    {#if title}
      <h1 class="voice">{title}</h1>
      <p class="muted">{line}</p>
    {/if}
  </div>
</div>

<style>
  .rest {
    display: grid;
    place-items: center;
    height: 100%;
    padding: 24px;
    text-align: center;
    container-type: size;
  }
  .rest :global(.eye) {
    display: block;
    width: min(400px, 64cqw, 48cqh);
    margin: 0 auto;
  }
  h1 {
    margin: 16px 0 8px;
    font-size: var(--font-size-6);
    line-height: 3.5rem;
    text-wrap: balance;
  }
</style>
