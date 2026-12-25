<!-- The desktop with no open page: calm words for the place. It never opens a thing that nobody chose. -->
<script lang="ts">
  import { waits } from "../brief.svelte.ts";
  import { nav } from "../nav.svelte.ts";
  import Iris from "../parts/Iris.svelte";

  type Words = { title: string; line: string };
  const WORDS: Record<string, Words> = {
    find: { title: "Ask your mail.", line: "For example: When does my flight leave?" },
    activity: {
      title: "What can Iris do for you?",
      line: "Iris can book a dentist, ask for a late reply or tidy your mail. It asks you before each change.",
    },
  };
  // When nothing needs the person, the brief says so. Before Iris knows it, there are no words.
  const words = $derived.by((): Words | undefined => {
    if (nav.place === "brief" && !waits.count) return waits.count === 0 ? { title: "The rest can wait.", line: "You can close this page now." } : undefined;
    return (!nav.list && WORDS[nav.place]) || { title: "Pick one on the left.", line: "It opens here." };
  });
</script>

<div class="rest" data-k="rest">
  <div>
    <Iris />
    {#if words}
      <h1 class="voice">{words.title}</h1>
      <p class="muted">{words.line}</p>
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
    width: min(400px, 64cqw, 48cqh);
  }
  h1 {
    margin: 16px 0 8px;
    font-size: var(--font-size-6);
    line-height: 3.5rem;
  }
  p {
    max-width: 400px;
    margin: 0 auto;
  }
</style>
