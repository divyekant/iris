<!--
  What you decided, day by day, the newest first (issue 1476). A row opens the page of the thing, if it still has one. "Take it
  back" stands on a row only while the engine can go back. Older ones come after a press.
-->
<script lang="ts" module>
  // The names of the rows stay when the list closes, as the presses on them.
  const known = new Map<string, string[]>();
</script>

<script lang="ts">
  import { tick } from "svelte";
  import { clock, decisions, Steady } from "../activity.svelte.ts";
  import { decided, stand, type Stand, type Told } from "../decided";
  import { pick, stands } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Group from "../parts/Group.svelte";
  import Row from "../parts/Row.svelte";
  import { NAMES } from "../route";
  import { walks } from "../walk.svelte.ts";
  import { presses, takeBack } from "../way-back.svelte.ts";
  import ActivityRows from "./ActivityRows.svelte";
  import ActivityTop from "./ActivityTop.svelte";

  const list = decisions(() => (works ? 2000 : 10_000));
  const time = clock(() => 30_000);
  const now = $derived(decided(list.data?.decisions, time.now, known));
  // While the engine takes a decision back, the list asks more often.
  const works: boolean = $derived(now.some((g) => g.things.some((t) => presses[t.id]?.state === "runs" && !t.d.undone)));
  const board = new Steady([list], time, () => now, () => true);
  const here = $derived(new Set(now.flatMap((g) => g.things.map((t) => t.id))));
  /** The list comes in parts, so an older decision can be below the last one that is here. The list has each one from the time of that one. */
  const below = (t: Told) => !!list.data?.next && Date.parse(t.d.at) < Date.parse(list.data.decisions.at(-1)?.at ?? "");

  function see(t: Told): Stand {
    const last = presses[t.id];
    // The engine offers the way back again after it had the press, so the press changed nothing.
    const press = last?.state === "runs" && list.since > last.since && t.d.undo ? undefined : last;
    return stand(t, press, !!list.data && !here.has(t.id) && !below(t));
  }
  const groups = $derived(board.groups.map((g) => ({ name: g.name, things: (g.things as Told[]).map(see) })));
  const rows = $derived(groups.flatMap((g) => g.things));

  // More rows can open one page, for example two answers about one sender. Then the row that you pressed is lit, or else the first one.
  let pressed = $state("");
  const same = $derived(rows.filter((t) => t.page && stands(t.page)));
  const lit = $derived((same.find((t) => t.id === pressed) ?? same[0])?.id);
  walks(() => {
    const group = groups.find((g) => g.things.some((t) => t.id === lit));
    return group && { pages: [...new Set(group.things.map((t) => t.page).filter(Boolean))], name: group.name };
  });

  // A screen reader says how a press ended: the button that had the focus is gone then.
  let heard = $state("");
  const spoken = $derived.by(() => {
    const t = rows.find((row) => row.id === heard);
    return !t || t.back === "busy" ? "" : (t.note ?? (t.chip?.text ? `${t.chip.text}: ${t.title}` : typeof t.sub === "string" ? t.sub : ""));
  });
  let rolls: HTMLElement;
  async function back(t: Stand) {
    heard = t.id;
    await takeBack(t.d);
    await tick();
    // The button is gone, so the keyboard stays with the row.
    if (document.activeElement === document.body) rolls.querySelector<HTMLElement>(`[data-k="r:${CSS.escape(t.id)}"] .row`)?.focus({ preventScroll: true });
  }
  const older = $derived(list.data?.next ? () => board.more(list) : undefined);
</script>

{#snippet one(t: Stand)}
  {#snippet quick()}
    <Btn label="Take it back" more=": {t.title}" tiny busy={t.back === "busy" ? "One moment" : ""} act={() => void back(t)} />
  {/snippet}
  <Row id={t.id} title={t.title} sub={t.sub} said face={t.face} chip={t.chip} calm={t.calm} note={t.note} on={t.id === lit} act={t.page ? () => ((pressed = t.id), pick(t.page)) : undefined} quick={t.back ? quick : undefined} />
{/snippet}

<ActivityTop title={NAMES.decided} {board} reads={[["what you decided", list]]}>
  {#if board.empty && board.current && !older}You did not decide anything yet.{/if}
</ActivityTop>
<p class="unseen" role="status">{spoken}</p>
<div bind:this={rolls}>
  {#each groups as { name, things }, n (name)}
    <Group title={name}><ActivityRows rows={things} more={n === groups.length - 1 ? older : undefined} label="Show older" {one} /></Group>
  {:else}
    {#if older}<ActivityRows rows={[]} more={older} label="Show older" />{/if}
  {/each}
</div>
