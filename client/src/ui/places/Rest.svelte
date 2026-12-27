<!-- The desktop with no open page: calm words for the place. It never opens a thing that nobody chose. -->
<script lang="ts">
  import { waits } from "../brief.svelte.ts";
  import { nav } from "../nav.svelte.ts";
  import Iris from "../parts/Iris.svelte";

  const WORDS: Record<string, [title: string, line: string]> = {
    find: ["Ask your mail.", "For example: When does my flight leave?"],
    activity: ["What can Iris do for you?", "Iris can book a dentist, ask for a late reply or tidy your mail. It asks you before each change."],
  };
  const PICK: [title: string, line: string] = ["Pick one on the left.", "It opens here."];
  // When nothing needs the person, the brief says so. Before Iris knows it, there are no words.
  const [title, line] = $derived.by(() => {
    if (nav.place === "brief" && !waits.count) return waits.count === 0 ? ["The rest can wait.", "You can close this page now."] : [];
    return (!nav.list && WORDS[nav.place]) || PICK;
  });
</script>

<div class="rest" data-k="rest">
  <div class:pick={title === PICK[0]}>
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
  /* A list with no row has nothing to pick, so the iris stands alone. */
  :global(.app:not(:has(.list .row))) .pick > :not(:global(.eye)) {
    visibility: hidden;
  }
  h1 {
    margin: 16px 0 8px;
    font-size: var(--font-size-6);
    line-height: 3.5rem;
    text-wrap: balance;
  }
  p {
    max-width: 400px;
    margin: 0 auto;
  }
</style>
