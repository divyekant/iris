<!-- The top of each list of Activity: its title, what Iris could not read, and the button for what is new. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { list } from "../../rules";
  import type { Steady } from "../activity.svelte.ts";
  import type { Live } from "../load.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Head from "../parts/Head.svelte";

  let { title, reads, board, children }: { title: string; reads: [name: string, from: Live<unknown>][]; board: Steady; children?: Snippet } = $props();
  // The frame says when Iris does not answer at all: then `error` is empty.
  const bad = $derived(reads.filter(([, from]) => from.error));
  const news = $derived.by(() => {
    const n = board.news + board.moved;
    const what = `${n.toLocaleString("en-US")} ${board.moved ? "" : "new "}${n === 1 ? "thing" : "things"}`;
    const why = !board.moved ? "came in" : board.news ? "are new or have a new place" : n === 1 ? "has a new place" : "have a new place";
    return n && `${what} ${why}. Show ${n === 1 ? "it" : "them"}`;
  });
</script>

<Head {title} {children} />
{#if bad.length}
  <div class="foot">
    <p class="fine" role="alert">Iris could not read {list([...new Set(bad.map(([name]) => name))])}. {bad[0][1].error}</p>
    <Btn label="Try again" tiny act={() => bad.forEach(([, from]) => void from.again())} />
  </div>
{/if}
{#if news}<div class="foot" role="status"><Btn label={news} icon="down" tiny k="news" act={board.show} /></div>{/if}

<style>
  .foot {
    display: grid;
    justify-items: start;
    gap: 8px;
    padding: 8px 16px 0 24px;
  }
  p {
    overflow-wrap: anywhere;
  }
  @media (max-width: 880px) {
    .foot {
      padding-left: 20px;
    }
  }
</style>
