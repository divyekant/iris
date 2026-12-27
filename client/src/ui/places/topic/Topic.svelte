<!--
  One topic: all that belongs together, on one page. Edit changes its name and takes things out, and saves both at once.
  What Iris wants to add stands first, because the person decides about it.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { post, type Item, type MatterView } from "../../../api";
  import { backs, draft } from "../../draft.svelte.ts";
  import { held, unhold } from "../../hold.svelte.ts";
  import type { Live } from "../../load.svelte.ts";
  import { reach } from "../../more";
  import { change } from "../../motion";
  import { nav, open } from "../../nav.svelte.ts";
  import { tell } from "../../notice.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Input from "../../parts/Input.svelte";
  import Near from "../../parts/Near.svelte";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import type { Bar } from "../../parts/types";
  import { shortDay } from "../../say";
  import { refresh } from "../../sources";
  import { settle } from "../../settled.svelte.ts";
  import { about, clean, decide, failed, items, parts, wrongName } from "../../topic";
  import { next } from "../../walk.svelte.ts";
  import { wayBack } from "../../way-back.svelte.ts";

  let { thing, view }: { thing: Live<MatterView>; view: MatterView } = $props();
  const matter = $derived(view.matter);
  const id = $derived(matter.id);
  const yours = $derived(matter.status === "confirmed");
  const sections = $derived(parts(view));
  const all = $derived(sections.flatMap((part) => part.items));

  const send = (verb: "edit" | "delete", body: object) =>
    thing.write(async () => {
      const next = await post<MatterView>(`matters/${id}/${verb}`, body);
      if (verb === "edit") return next;
    });

  // Each answer to a suggestion waits 5 seconds for Undo: the engine never suggests a thing again that the person refused.
  const keys = (item: Item) => ({ add: `add/${id}/${item.id}`, no: `not/${id}/${item.id}` });
  function answer(item: Item, add: boolean) {
    const { [add ? "add" : "no"]: key } = keys(item);
    const change = add ? { add: [item.id] } : { remove: [item.id] };
    void decide(key, id, item.title, add ? "added it" : "saved your answer", "", () => send("edit", change), () => !!thing.data?.additions?.some((one) => one.id === item.id)).then((ok) => {
      // The brief asks about the topic as long as one suggestion waits. Only the engine knows that.
      if (ok && !thing.data?.additions?.length) settle(id, add ? "You added it" : "You said no", "done", Promise.resolve());
    });
  }

  /** The answer that the person gave to a suggestion, until it fails. One that went in counts while the thing is still in the topic. */
  function answered(item: Item) {
    const { add, no } = keys(item);
    const [yes, refused] = [held(add), held(no)];
    if (refused && refused.state !== "failed") return { step: refused, key: no, title: "You said no" };
    if (yes && yes.state !== "failed" && (yes.state !== "done" || all.some((one) => one.id === item.id))) return { step: yes, key: add, title: "You added this" };
  }
  // The engine drops a suggestion after its answer. Here it keeps its place, with what the person did.
  let kept: Item[] = [];
  const suggested = $derived.by(() => {
    const now = view.additions ?? [];
    const old = kept.filter((item) => answered(item) || now.some((one) => one.id === item.id));
    return (kept = [...old, ...now.filter((item) => !old.some((one) => one.id === item.id))]);
  });

  // svelte-ignore state_referenced_locally (each page starts new)
  const mine = draft(`edit/${id}`, () => matter.title);
  const edits = $derived(mine.on && yours);
  // A thing that went in the meantime counts no more.
  const out = $derived(mine.out.filter((mark) => all.some((item) => item.id === mark)));
  const left = $derived(all.length - out.length);
  const why = $derived(wrongName(mine.name));
  const changed = $derived(clean(mine.name) !== matter.title || out.length > 0);
  let asked = $state(false);

  function edit() {
    asked = false;
    mine.begin();
  }
  const leave = () => change(mine.drop);
  async function save() {
    asked = true;
    if (mine.sent || why || !left) return;
    if (!changed) return leave();
    const [topic, old, title, away] = [id, matter.title, clean(mine.name), out];
    const has = (item: string) => !!thing.data && parts(thing.data).some((part) => part.items.some((one) => one.id === item));
    // An answer can get lost after the engine saved. The topic then shows the change.
    const saved = () => thing.data?.matter.title === title && !away.some(has);
    const work = () => send("edit", { ...(title !== old && { title }), ...(away.length && { remove: away }) }).catch((e) => (saved() ? undefined : Promise.reject(e)));
    const undo = { label: "Undo", act: () => void back() };
    // The engine takes both back with an edit the other way. What somebody changed after the save stays.
    async function back() {
      const add = away.filter((item) => !has(item));
      const name = title !== old && thing.data?.matter.title === title;
      backs[topic] = { undo: { ...undo, busy: "One moment" } };
      try {
        if (name || add.length) await send("edit", { ...(name && { title: old }), ...(add.length && { add }) });
        change(() => delete backs[topic]);
      } catch (e) {
        const { status = 500 } = e as { status?: number };
        const why = failed(e, "took the change back");
        // A refusal stays one, so Undo goes away. After other trouble, one more press can work.
        change(() => (backs[topic] = { why, undo: status < 500 ? undefined : undo }));
        if (nav.page !== topic) tell({ text: why, about: title, bad: true });
      }
      void refresh();
    }
    try {
      await mine.send(work, (e) => failed(e, "saved the change"));
      change(() => {
        mine.drop();
        backs[topic] = { undo };
      });
    } catch {
      if (nav.page !== topic) tell({ text: mine.why, about: title, bad: true });
    }
    // The list shows the name and the count.
    void refresh();
  }

  const back = $derived(backs[id]);
  $effect(() => {
    const topic = id;
    return () => void delete backs[topic];
  });

  // Your answer to the suggestion that this topic was. A topic that you deleted has none that stands.
  const mark = $derived(matter.decided ?? "");
  const answers = wayBack(untrack(() => id), (d) => d.kind === "topic", () => mark, () => thing.again());
  const refused = $derived(!yours && !!answers.step);

  let asks = $state(false);
  const gone = $derived(held(`delete/${id}`));
  const deleted = $derived(gone && gone.state !== "failed");
  function erase() {
    asks = false;
    void decide(`delete/${id}`, id, matter.title, "deleted this topic", "You deleted it", () => send("delete", {}));
  }

  const more = $derived(yours && !edits && !deleted ? [{ label: "Edit", note: "Its name and its items", act: edit }, { label: "Delete", note: "The items stay in Iris", act: () => (asks = true) }, ...(answers.step ? [{ label: "Take it back", note: "It is a suggestion again", act: answers.step.act }] : [])] : []);
  const bar = $derived.by((): Bar | undefined => {
    if (asks) return { ask: { title: "Delete this topic?", text: "Its items stay in Iris. Iris does not suggest this group again.", no: { label: "Keep it", act: () => (asks = false) }, yes: { label: "Delete it", tone: "danger", act: erase } } };
    if (deleted) return next();
    if (edits) return { no: mine.sent ? undefined : { label: "Cancel", act: leave }, main: { label: "Save", tone: "go", off: !changed || !!why || !left, busy: mine.sent ? "One moment" : "", act: () => void save() } };
  });

  // A long part shows its start.
  const FIRST = 12;
  let full = $state<string[]>([]);
  function showAll(title: string) {
    const from = document.activeElement;
    const rows = from?.closest(".note")?.previousElementSibling;
    change(() => (full = [...full, title]), { then: () => reach(rows, FIRST, from) });
  }
  const shown = (part: { title: string; items: Item[] }) => (full.includes(part.title) || part.items.length <= FIRST ? part.items : part.items.slice(0, FIRST));
</script>

<Page
  title={edits ? "Edit this topic" : matter.title} voice={edits} face={{ icon: "topic", square: true }}
  line={yours ? `Your topic. ${items(all.length)} since ${shortDay(matter.decided ?? matter.created)}` : refused ? "Not one of your topics" : "Not one of your topics. You said no to it, or you deleted it"}
  {more} {bar}
>
  {#if gone && deleted}
    <Result title="You deleted this topic" text="Its items stay in Iris. Iris does not suggest this group again." undo={gone.state === "waits" ? { label: "Undo", act: () => unhold(`delete/${id}`) } : undefined} />
  {:else}
    {#if gone?.why}<p class="box look" role="alert">{gone.why}</p>{/if}
    {#if answers.why}<p class="box look" role="alert">{answers.why}</p>{/if}
    {#if refused}<Result title="You said no to this topic" text="Iris does not suggest this group again." undo={answers.step} />{/if}
    {#if thing.error}
      <div class="box look"><span>Iris could not read this topic again, so it can be old. {thing.error}</span><div class="two"><Btn label="Try again" tiny act={() => void thing.again()} /></div></div>
    {/if}
    {#if back && yours && !edits}<Result title="You changed this topic" text={back.why} undo={back.undo} />{/if}
    {#if mine.why}<p class="box look" role="alert">{mine.why}</p>{/if}
    {#if edits}<fieldset disabled={mine.sent}><Input label="Name" bind:value={mine.name} why={asked || clean(mine.name).length > 80 ? why : ""} /></fieldset>{/if}

    {#if yours && !edits && suggested.length}
      <section>
        <h2 class="voice">Iris suggests</h2>
        {#each suggested as item (item.id)}
          {@const on = answered(item)}
          {@const why = on ? "" : (held(keys(item).add) ?? held(keys(item).no))?.why}
          {#if on}
            <Result title={on.title} text={item.title} undo={on.step.state === "waits" ? { label: "Undo", act: () => unhold(on.key) } : undefined} />
          {:else}
            <div class="line">
              <span><strong>Add “{item.title}”?</strong><small class="fine muted">{about(item)}</small></span>
              <span class="two"><Btn label="No" more=": {item.title}" tiny act={() => answer(item, false)} /><Btn label="Add it" more=": {item.title}" tiny act={() => answer(item, true)} /></span>
            </div>
            {#if why}<p class="box look" role="alert">{why}</p>{/if}
          {/if}
        {/each}
      </section>
    {/if}

    {#each sections as part (part.title)}
      {#if edits}
        <section>
          <h2 class="voice">{part.title}</h2>
          <fieldset disabled={mine.sent}>
          {#each shown(part) as item (item.id)}
            {@const gone = out.includes(item.id)}
            <div class="line" class:gone>
              <span><strong>{item.title}</strong><small class="fine muted">{gone ? "Leaves this topic when you save" : about(item)}</small></span>
              <Btn label={gone ? "Keep" : "Remove"} more=" {item.title}" tiny act={() => mine.turn(item.id)} />
            </div>
          {/each}
          </fieldset>
        </section>
      {:else}
        <Near title={part.title} rows={shown(part).map((item) => ({ id: item.id, title: item.title, sub: about(item), act: () => open(item.id) }))} />
      {/if}
      {#if shown(part).length < part.items.length}<p class="note"><Btn label="Show {part.items.length - FIRST} more" tiny act={() => showAll(part.title)} /></p>{/if}
    {/each}
    {#if edits && asked && !left}<p class="box look" role="alert">A topic keeps one item or more. To take away all of them, delete the topic.</p>{/if}
    {#if !all.length}<p class="note">This topic is empty. The mails of its items left your mailbox.</p>{/if}
  {/if}
</Page>

<style>
  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .line {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    min-height: 60px;
    padding: 8px 0;
  }
  strong,
  small {
    display: block;
    overflow-wrap: anywhere;
  }
  strong {
    font-weight: 500;
    line-height: 1.25rem;
  }
  .gone strong {
    color: var(--color-text-muted);
  }
  .two {
    margin: 0;
  }
  .two :global(.btn) {
    min-width: 52px;
  }
</style>
