<!-- One topic, or one that Iris suggests. Each has its own page, because the person decides about the second one first. -->
<script lang="ts">
  import type { MatterView } from "../../api";
  import { held } from "../hold.svelte.ts";
  import { live } from "../load.svelte.ts";
  import { change } from "../motion";
  import Lost from "../parts/Lost.svelte";
  import Suggested from "./topic/Suggested.svelte";
  import Topic from "./topic/Topic.svelte";

  let { id }: { id: string } = $props();
  // svelte-ignore state_referenced_locally (each page starts new)
  const thing = live<MatterView>(`matters/${id}`, 60_000);
  // The engine drops a deleted topic at once, and the page still says what the person did.
  const view = $derived(thing.status === 404 && held(`delete/${id}`)?.state !== "done" ? undefined : thing.data);
  // The answer to a suggestion stays in its place, with what it did, until the person goes on.
  let asked = $state(false);
  $effect(() => {
    if (view?.matter.status === "proposed") asked = true;
  });
  const answered = $derived([held(`make/${id}`), held(`no/${id}`)].some((step) => step && step.state !== "failed"));
</script>

{#if view && (view.matter.status === "proposed" || (asked && answered))}
  <Suggested {thing} {view} go={() => change(() => (asked = false))} />
{:else if view}
  <Topic {thing} {view} />
{:else}
  <Lost from={thing} name="topic" />
{/if}
