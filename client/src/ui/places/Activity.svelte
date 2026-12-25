<!-- Activity: what waits for you, the mails that leave, the jobs, and what Iris did. -->
<script lang="ts">
  import { headline, history, jobs, leaving } from "../activity";
  import { box, clock, hidden, jobsOf, ledger, requests, Steady } from "../activity.svelte.ts";
  import { open, show } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Group from "../parts/Group.svelte";
  import { NAMES } from "../route";
  import { screen } from "../screen.svelte.ts";
  import { walks } from "../walk.svelte.ts";
  import ActivityRows from "./ActivityRows.svelte";
  import ActivityTop from "./ActivityTop.svelte";

  /** A group shows this many rows, and its full list shows the rest. */
  const ROWS = 12;
  const [asks, works, waits, changes, sends, steps, kept] = [jobsOf("needs_you"), jobsOf("working"), jobsOf("waiting"), requests(), box(), ledger(), hidden()];
  const lists = [asks, works, waits, changes, sends, steps, kept];
  const time = clock(() => (sends.data?.sends.length ? 1000 : 30_000));

  const job = $derived(jobs({ needs_you: asks.data, working: works.data, waiting: waits.data }, changes.data, time.now));
  const past = $derived(history(steps.data?.entries ?? [], kept.data?.count, time.now));
  const board = new Steady(
    lists,
    () => [
      { name: "asks", things: job.needs_you },
      { name: "outbox", things: sends.data ? leaving(sends.data, time.now) : [] },
      { name: "jobs", things: [...job.still, ...job.working, ...job.waiting] },
      ...past,
    ],
    (id) => /^(l-|hidden$)/.test(id) || (id.startsWith("j-") && !!(works.data?.next || waits.data?.next)),
  );

  const known = $derived(!!(asks.data && changes.data && sends.data));
  const empty = $derived(lists.every((l) => l.data !== undefined) && board.groups.every((g) => !g.things.length));
  const title = $derived(empty ? "Nothing runs now." : known ? headline(board.of("asks"), board.of("outbox")) : NAMES.activity);
  // The newest steps, day by day. "What happened" is the title of today.
  const days = $derived.by(() => {
    let left = ROWS;
    const all = board.groups.slice(3).map((g) => ({ ...g, things: g.things.slice(0, Math.max(0, left)), left: (left -= g.things.length) }));
    const some = all.filter((g) => g.things.length);
    return { cut: left < 0 || !!steps.data?.next, groups: some[0]?.name === "Today" ? some : [{ name: "Today", things: [] }, ...some] };
  });
  const NAME: Record<string, string> = { asks: "Waits for you", outbox: "Outbox", jobs: "Jobs", Today: "What happened" };
  walks(() => board.lane((group) => NAME[group] ?? group));
  const start = () => open("job/new");
</script>

{#snippet group(name: string, title: string, list: string)}
  {@const rows = board.of(name)}
  <ActivityRows rows={rows.slice(0, ROWS)} none={name === "jobs" ? "No job runs now." : ""} more={rows.length > ROWS ? () => show(list) : undefined} label="Show all in {title}" />
{/snippet}

<ActivityTop {title} {board} reads={[["your jobs", asks], ["your jobs", works], ["your jobs", waits], ["the requests of your jobs", changes], ["the Outbox", sends], ["what happened", steps], ["what your rules hide", kept]]}>
  {#if empty}Jobs, mail that leaves and changes by Iris show here.{/if}
</ActivityTop>
{#if empty}
  {#if screen.small}<p class="start"><Btn label="New job" tone="go" act={start} /></p>{/if}
{:else}
  {#if board.of("asks").length}<Group title="Waits for you">{@render group("asks", "Jobs", "jobs")}</Group>{/if}
  {#if board.of("outbox").length}<Group title="Outbox" way={() => show("outbox")}>{@render group("outbox", "Outbox", "outbox")}</Group>{/if}
  {#if works.data && waits.data}
    <Group title="Jobs" way={() => show("jobs")}>
      {#snippet end()}<Btn label="New job" icon="plus" tiny act={start} />{/snippet}
      {@render group("jobs", "Jobs", "jobs")}
    </Group>
  {/if}
  {#if steps.data}
    {#each days.groups as { name, things }, n (name)}
      <Group title={n ? name : "What happened"} way={n ? undefined : () => show("history")}>
        <ActivityRows rows={things} none="Nothing yet today." more={days.cut && n === days.groups.length - 1 ? () => show("history") : undefined} label="Show older" />
      </Group>
    {/each}
  {/if}
{/if}

<style>
  .start {
    padding: 16px 20px;
  }
</style>
