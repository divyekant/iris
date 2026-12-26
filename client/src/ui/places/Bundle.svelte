<!-- The things that one of your rules keeps together (`bundle/N`). Done takes all of them that ask nothing from you. -->
<script lang="ts" module>
  import { SvelteMap } from "svelte/reactivity";
  import { get, post, type BundlePage } from "../../api";

  const FEW = 6;
  const MORE = 50;
  /** The most things that one request can ask for. */
  const PART = 200;
  /** The most letters that one Done takes (`BUNDLE_DONE` of the engine). */
  const MOST = 1000;
  /** How many things of a bundle the person asked for. A kept `live` reads it, so it is here and not in the page. */
  const wanted = new SvelteMap<string, number>();

  /**
   * Done for the letters `takes` of the bundle, as the engine gave them with it. What came into the bundle since then
   * stays. Gives the changeset, for the way back.
   */
  export async function skip(rule: number | string, takes: string): Promise<string> {
    const { changeset } = await post<{ changeset: string | null }>(`brief/bundle-${rule}/skip`, { takes });
    if (changeset) return changeset;
    throw new Error("This bundle changed since you saw it, so Iris marked nothing as done. Look at it again.");
  }
  export const unskip = (changeset: string): Promise<unknown> => post(`changesets/${changeset}/unskip`, {});
</script>

<script lang="ts">
  import { tick } from "svelte";
  import { addPage, other, party } from "../../format";
  import { answer, step, takeBack } from "../answer.svelte.ts";
  import { faceOf } from "../brief";
  import { live } from "../load.svelte.ts";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Line from "../parts/Line.svelte";
  import Lost from "../parts/Lost.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import type { Bar } from "../parts/types";
  import Way from "../parts/Way.svelte";
  import { near, walk } from "../walk.svelte.ts";

  let { id }: { id: string } = $props();
  // svelte-ignore state_referenced_locally (each page starts new)
  const rule = id.split("/")[1];
  const path = `brief/bundle-${rule}`;
  const want = () => wanted.get(rule) ?? FEW;
  const doc = live<BundlePage>(path, 60_000, async () => {
    const part = (after?: string) => get<BundlePage>(`${path}?limit=${PART}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    let all = await part();
    while (all.next && all.items.length < want()) {
      const next = await part(all.next);
      // What Done takes is that of the first part: a letter can come between two parts.
      all = { ...next, items: addPage(all.items, next.items), bundle: { ...next.bundle, takes: all.bundle.takes } };
    }
    return all;
  });
  const it = $derived(doc.status === 404 ? undefined : doc.data);
  const items = $derived(it?.items.slice(0, want()) ?? []);
  /** Done can take something of the bundle, also of the things that the page does not show yet. */
  const takes = $derived(!!it?.bundle.takes);
  /** What Done takes. The engine names no more than `MOST` letters, so there can be older ones that stay. */
  const label = $derived(it?.count === 1 ? "Done" : (it?.bundle.takes.split(",").length ?? 0) < MOST ? "Done with all" : "Done with the newest");

  // svelte-ignore state_referenced_locally
  const did = step(id, doc);
  /** The changeset of Done on this visit. What came since then stands under its way back. On the next visit, it comes first. */
  let mine = $state("");
  const done = $derived(did.shows === "goes" || (did.shows !== "back" && !!it?.bundle.undo && (it.bundle.undo === mine || !takes)));

  function finish() {
    // A read can end before the engine gets this. The answer is about the bundle of now, at the press.
    const { takes } = it!.bundle;
    answer(id, "Done", doc, async () => ({ changeset: (mine = await skip(rule, takes)) }));
  }
  /** The way back of the last Done of this bundle. */
  const changeset = $derived(did.made ? did.made.changeset : it?.bundle.undo);
  const undo = (changeset: string) => takeBack(id, doc, () => unskip(changeset));

  let list = $state<HTMLElement>();
  let busy = $state(false);
  async function grow() {
    const from = items.length;
    const here = document.activeElement;
    wanted.set(rule, from + MORE);
    busy = true;
    if (it?.next && it.items.length < want()) await doc.again();
    busy = false;
    await tick();
    // The button goes away with the last part. The keyboard goes on at the first new thing.
    if (here && !here.isConnected) list?.children[from]?.querySelector("button")?.focus();
  }

  const bar: Bar | undefined = $derived.by(() => {
    // Also under the way back of the last Done: new mail can come while the page is open.
    if (did.shows !== "goes" && takes) return { main: { label, act: finish } };
    return near(1) ? { main: { label: "Next", act: () => walk(1) } } : undefined;
  });
  const menu = [{ label: "See the rule", note: "And change it", act: () => open(`rule/${rule}`, { place: "settings", list: "" }) }];
</script>

{#if it}
  <Page title={it.bundle.name} face={{ icon: "mail", square: true }} line="Your rule keeps these together" more={menu} {bar}>
    {#if done}
      <Result title="You marked these as done" text={did.shows !== "goes" && it.count ? "What is below still waits for you." : "You find them in Activity."} undo={changeset && did.back ? { label: "Undo", act: () => undo(changeset) } : undefined} />
    {/if}
    {#if did.wrong}<p class="box look" role="alert">{did.wrong}</p>{/if}
    {#if items.length && did.shows !== "goes"}
      <ul bind:this={list}>
        {#each items as item (item.id)}
          {@const who = item.publisher ?? item.issuer ?? other(item)}
          <li data-k="l:{item.id}"><Line face={faceOf(item, who)} title={party(who) || item.title} sub={party(who) ? item.title : ""} date={item.published ?? item.latest?.at ?? item.created} act={() => open(item.id)} /></li>
        {/each}
      </ul>
      {#if it.count > items.length}<p class="note"><Btn label={it.count - items.length > MORE ? "Show more" : `Show all ${it.count.toLocaleString("en-US")}`} busy={busy ? "Loading" : ""} tiny act={() => void grow()} /></p>{/if}
    {:else if !done && !did.late}
      <!-- After an Undo with no read, the page does not know what is here. `did.wrong` says that. -->
      <p class="note">New mail that your rule puts here comes to your brief.</p>
    {/if}
    <!-- The new things come first, and the way back of the last Done stays. -->
    {#if !done && changeset && did.back}
      <p class="note">You marked older things here as done. <Way label="Undo" act={() => undo(changeset)} /></p>
    {/if}
    {#if doc.error}<p class="note" role="alert">Iris could not read this again, so it can be old. {doc.error}</p>{/if}
  </Page>
{:else}
  <Lost from={doc} name="bundle" />
{/if}

<style>
  ul {
    margin-top: 24px;
    border-top: 1px solid var(--tint-line);
  }
</style>
