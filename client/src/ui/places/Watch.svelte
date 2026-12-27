<!-- What Iris watches for: the words and since when, or the mail that came for them. -->
<script lang="ts">
  import type { Watch } from "../../watches";
  import { dayWord } from "../find";
  import { ticking } from "../now.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Facts from "../parts/Facts.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import type { FaceLook, Step } from "../parts/types";
  import { factDay } from "../say";
  import { source } from "../sources";
  import { again, forgetEnded, keep, mates, starts, stop, stopped, watching } from "../watch.svelte.ts";
  import WatchMail from "./WatchMail.svelte";

  let { id }: { id: string } = $props();
  const watches = source("watches");
  const known = $derived(watches.data?.find((w) => w.id === id));
  const how = $derived(stopped(id, !!known));
  const watch = $derived(how ? undefined : known);
  const ended = $derived(how && (known ?? (watching.ended?.id === id ? watching.ended : null)));
  $effect(() => {
    const page = id;
    return () => forgetEnded(page);
  });

  // "Today" is over at midnight.
  const time = ticking(() => []);
  const bell: FaceLook = { icon: "bell", square: true };
  // "Done" is what the page waits for, as on the page of a notice. A watch that waits needs nothing from the person.
  const done = (w: Watch): Step => ({ label: "Done", tone: "go", act: () => stop(watches, w) });
</script>

{#snippet since(w: Watch)}<Facts facts={[{ name: "Watches since", value: factDay(w.created) }]} />{/snippet}

{#if watch?.message}
  <!-- Another mail can take the place of the first one, such as after a mark of danger. -->
  {#key watch.message.id}<WatchMail {watch} others={mates(watches.data ?? [], watch)} message={watch.message} done={done(watch)} />{/key}
{:else if watch}
  <Page face={bell} line={watch.state === "waits" ? "Iris watches for this" : "You asked Iris to watch for this"} title={watch.text} bar={{ main: watch.state === "waits" ? { label: "Stop watching", act: () => stop(watches, watch) } : done(watch) }}>
    <p class="lead">
      {#if watch.state === "waits"}Iris tells you one time, in your brief, when a new mail matches these words.
      {:else}The mail came {dayWord(watch.arrived, time.now)}. It is not in your mailbox any more.{/if}
    </p>
    {#snippet aside()}{@render since(watch)}{/snippet}
  </Page>
{:else if ended}
  {@const came = ended.state === "arrived"}
  <Page face={bell} line="Iris watched for this" title={ended.text}>
    <Result
      title={came ? "Done" : "You stopped this watch"} text="Iris does not tell you about new mail with these words."
      undo={how === "done"
        ? { label: "Watch again", busy: starts(ended.text) ? "Iris starts to watch" : "", act: () => void again(watches, ended) }
        : { label: "Undo", busy: how === "runs" ? "Iris stops the watch" : "", act: () => keep(id) }}
    />
  </Page>
{:else if watches.data}
  <Page title="This watch is over." voice line="Iris does not watch for these words any more." />
{:else if watches.ready}
  <Page title="Iris could not read this watch." voice line={watches.error}><p class="retry"><Btn label="Try again" act={() => void watches.again()} /></p></Page>
{:else}
  <Page title="What Iris watches for" voice />
{/if}

<style>
  .retry {
    margin-top: 16px;
  }
</style>
