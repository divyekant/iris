<!-- A topic that Iris suggests: its name, and what goes into it. The answer waits 5 seconds for Undo. After that, "Take it back" stands there while the engine can go back. -->
<script lang="ts">
  import { untrack } from "svelte";
  import { post, type MatterView } from "../../../api";
  import { origin } from "../../../format";
  import { draft } from "../../draft.svelte.ts";
  import { held, unhold } from "../../hold.svelte.ts";
  import type { Live } from "../../load.svelte.ts";
  import { open } from "../../nav.svelte.ts";
  import Input from "../../parts/Input.svelte";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import Tick from "../../parts/Tick.svelte";
  import Way from "../../parts/Way.svelte";
  import { suggests } from "../../say";
  import { about, clean, decide, items, parts, wrongName } from "../../topic";
  import { next } from "../../walk.svelte.ts";
  import { wayBack } from "../../way-back.svelte.ts";

  let { thing, view, go }: { thing: Live<MatterView>; view: MatterView; go: () => void } = $props();
  const id = $derived(view.matter.id);
  const all = $derived(parts(view).flatMap((part) => part.items));

  // svelte-ignore state_referenced_locally (each page starts new)
  const mine = draft(`make/${id}`, () => view.matter.title);
  const kept = $derived(all.filter((item) => !mine.out.includes(item.id)));
  // What is missing shows after the first press.
  let asked = $state(false);
  const why = $derived(wrongName(mine.name));

  const make = $derived(held(`make/${id}`));
  const no = $derived(held(`no/${id}`));
  const on = $derived([make, no].find((step) => step && step.state !== "failed"));
  const problem = $derived(on ? "" : (make ?? no)?.why);

  // Another tab can answer first. Then the page shows the topic, and not the question with its failure.
  const asks = () => thing.data?.matter.status === "proposed" && thing.status !== 404;
  const send = (verb: "confirm" | "decline", body: object) => thing.write(() => post<MatterView>(`matters/${id}/${verb}`, body)).then(mine.drop);
  function yes() {
    asked = true;
    if (why || !kept.length) return;
    const body = { title: clean(mine.name), items: kept.map((item) => item.id) };
    void decide(`make/${id}`, id, body.title, "made this topic", "You made this topic", () => send("confirm", body), asks);
  }
  const refuse = () => void decide(`no/${id}`, id, view.matter.title, "saved your answer", "You said no", () => send("decline", {}), asks);
  const back = wayBack(untrack(() => view.matter.id), (d) => d.kind === "topic", () => (view.matter.status === "proposed" ? "" : (view.matter.decided ?? "")), () => thing.again());
  const undo = $derived(on?.state === "waits" ? { label: "Undo", act: () => unhold(on === make ? `make/${id}` : `no/${id}`) } : on?.state === "done" ? back.step : undefined);
  const bar = $derived(
    on ? next() : {
      no: { label: "No", act: refuse },
      main: { label: kept.length === all.length || !kept.length ? "Make this topic" : `Make it with ${kept.length}`, tone: "go" as const, off: !!why || !kept.length, act: yes },
    },
  );
</script>

<Page title={on ? clean(mine.name) || view.matter.title : suggests(view.matter)} face={{ icon: "topic", square: true }} line="Iris suggests a topic" {bar}>
  {#if back.why}<p class="box look" role="alert">{back.why}</p>{/if}
  {#if on && on === make}
    <Result title="You made this topic" text="{items(kept.length)}. You find it in Find, under Topics." {undo}>
      {#if on.state === "done"}<Way label="Open this topic" act={go} />{/if}
    </Result>
  {:else if on}
    <Result title="You said no" text="Iris does not suggest this group again." {undo} />
  {:else}
    {#if problem}<p class="box look" role="alert">{problem}</p>{/if}
    <Input label="Name" bind:value={mine.name} why={asked ? why : ""} />
    <p class="lead">These can belong together. A topic keeps them on one page. Uncheck what does not belong.</p>
    <div>
      {#each all as item (item.id)}
        <Tick on={!mine.out.includes(item.id)} title={item.title} sub={about(item)} act={() => mine.turn(item.id)}>
          {#if item.sources.length}<Way label="Read it" act={() => open(origin(item))} />{/if}
        </Tick>
      {/each}
    </div>
    {#if asked && !kept.length}<p class="box look" role="alert">Keep one item or more, or press No.</p>{/if}
  {/if}
</Page>
