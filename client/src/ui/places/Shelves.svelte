<!-- A full list of Find: To do, Conversations, Alerts or To read. -->
<script lang="ts">
  import { tick } from "svelte";
  import { BACK, live, type Live } from "../load.svelte.ts";
  import { nav } from "../nav.svelte.ts";
  import { ticking } from "../now.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Group from "../parts/Group.svelte";
  import Head from "../parts/Head.svelte";
  import Rows from "../parts/Rows.svelte";
  import { NAMES } from "../route";
  import { FIRST, further, groups, grown, LISTS, read, short, type Answer, type Group as Shelf } from "../shelves";
  import { grows, opened, rows } from "../shelves.svelte.ts";
  import { onward, walks } from "../walk.svelte.ts";

  // The frame draws this component new for each list.
  const name = nav.list;
  /** The next read only fills the shelves that lost a thing at its time. All other rows stay as they are. */
  let fill = false;
  const list: Live<Answer> = live<Answer>(`list:${name}`, BACK, async () => {
    // A press on "Show more" while this read waits is for the next read, so this one keeps its own numbers.
    const [old, shelf, most, fills] = [list.data, grows[name], { ...rows[name] }, fill];
    fill = false;
    const fresh = await read(name, most);
    if (!old || !(shelf || fills)) return fresh;
    const now = new Date();
    return grown(old, fresh, [...(shelf ? [shelf] : []), ...short(old, now)], now);
  });

  // A code is over at its minute, also while the list is open.
  const time = ticking(() => list.data?.shelves.flatMap((s) => s.items) ?? []);
  $effect(() => {
    if (!list.data || !short(list.data, time.now).length) return;
    fill = true;
    void list.again();
  });
  const all = $derived(list.data ? groups(list.data, time.now) : []);
  const open = (g: Shelf) => !g.fold || !!opened[`${name}/${g.title}`];
  walks(() => ({ pages: all.filter(open).flatMap((g) => g.things.map((t) => t.id)) }));
  const sum = ({ things: [first, ...rest], more }: Shelf) => (more ? `${first.title}, and more` : rest.length ? `${first.title}, and ${rest.length} more` : first.title);

  let box: HTMLElement;
  const busy: Record<string, boolean> = $state({});
  /** The end of the last press on "Show more". Two shelves get their rows one after the other. */
  let turn: Promise<unknown> = Promise.resolve();
  /** The shelf whose next rows did not come. */
  let failed = "";
  function more(shelf: string) {
    if (busy[shelf]) return;
    busy[shelf] = true;
    const from = document.activeElement;
    turn = turn.then(() => grow(shelf, from));
  }
  async function grow(shelf: string, from: Element | null) {
    // A read that runs now can bring other rows. The next rows come after those.
    await list.quiet();
    const things = () => all.find((g) => g.title === shelf)?.things ?? [];
    const old = new Set(things().map((t) => t.id));
    const mine = (rows[name] ??= {});
    const before = mine[shelf];
    mine[shelf] = further(before ?? FIRST);
    grows[name] = shelf;
    await list.again();
    delete grows[name];
    failed = list.error ? shelf : "";
    if (failed) mine[shelf] = before;
    busy[shelf] = false;
    await tick();
    onward(box, things().find((t) => !old.has(t.id))?.id, from);
  }
</script>

<div bind:this={box}>
  <Head title={NAMES[name]} />
  {#each all as g (g.title)}
    <Group title={g.title} sum={sum(g)} fold={g.fold ? { open: open(g), act: () => (opened[`${name}/${g.title}`] = !open(g)) } : undefined}>
      <Rows things={g.things} />
      {#if g.more}<p class="next"><Btn label="Show more" more={`of ${g.title}`} tiny busy={busy[g.title] ? "Iris reads" : ""} act={() => more(g.title)} /></p>{/if}
    </Group>
  {/each}
  <div class="said" role="status">
    {#if list.error}
      <p class="fine">{list.data ? "Iris could not read this list again, so it can be old." : "Iris could not read this list."} {list.error}</p>
      <Btn label="Try again" tiny act={() => (failed ? more(failed) : void list.again())} />
    {:else if list.data && !all.length}
      <p class="muted">{LISTS[name].none}</p>
    {/if}
  </div>
</div>

<style>
  .next {
    padding: 8px 16px;
  }
  .said {
    padding: 16px 16px 0 24px;
  }
  .said:empty {
    display: none;
  }
  .said > :global(.btn) {
    margin-top: 12px;
  }

  @media (max-width: 880px) {
    .next,
    .said {
      padding-left: 20px;
    }
  }
</style>
