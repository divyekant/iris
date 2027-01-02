<!-- Activity: what waits for you, the mails that leave, the jobs, and what Iris did. -->
<script lang="ts">
  import { below, headline, history, jobs, leaving, reason } from "../activity";
  import { box, clock, hidden, jobsOf, ledger, requests, Steady } from "../activity.svelte.ts";
  import { halted, OFF } from "../leaving.svelte";
  import { open, show } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Group from "../parts/Group.svelte";
  import StopIris from "../parts/StopIris.svelte";
  import { NAMES } from "../route";
  import { walks } from "../walk.svelte.ts";
  import ActivityRows from "./ActivityRows.svelte";
  import ActivityTop from "./ActivityTop.svelte";

  /** A group shows this many rows, and its full list shows the rest. */
  const ROWS = 12;
  const [work, changes, sends, steps, ended, kept] = [jobsOf("open"), requests(), box(), ledger(), jobsOf("done"), hidden()];
  const lists = [work, changes, sends, steps, ended, kept];
  const time = clock(() => (sends.data?.sends.length ? 1000 : 30_000));
  const halt = halted(() => sends);

  const job = $derived(jobs(work.data, ended.data, changes.data, time.now));
  const past = $derived(history(steps.data, ended.data, kept.data?.count, time.now));
  const board = new Steady(
    lists,
    time,
    () => [
      { name: "asks", things: job.needs_you, asks: true },
      { name: "outbox", things: sends.data ? leaving(sends.data, time.now, halt.clock) : [] },
      { name: "jobs", things: [...job.still, ...job.working, ...job.waiting] },
      ...past,
    ],
    // The days come in parts. A job that ended leaves the group of the jobs.
    (_, group) => !["asks", "outbox", "jobs"].includes(group),
  );

  const why = $derived(reason(board.of("outbox")));
  // Another reason can stand above the mails. Then this one still keeps each mail that waits. A row can stay when its mail is gone.
  const off = $derived(!!sends.data && !sends.data.sending.on && why !== OFF && board.of("outbox").some((row) => !row.calm));
  const known = $derived(!!(work.data && changes.data && sends.data));
  const title = $derived(board.empty && board.current ? "Nothing runs now." : known ? headline(board.of("asks"), board.of("outbox"), board.current) : NAMES.activity);
  // The newest steps, day by day. "What happened" is the title of today.
  const days = $derived.by(() => {
    let left = ROWS;
    const all = board.groups.slice(3).map((g) => ({ ...g, things: g.things.slice(0, Math.max(0, left)), left: (left -= g.things.length) }));
    const some = all.filter((g) => g.things.length);
    return { cut: left < 0 || !!steps.data?.next || !!ended.data?.next, groups: some[0]?.name === "Today" ? some : [{ name: "Today", things: [] }, ...some] };
  });
  const NAME: Record<string, string> = { asks: "Waits for you", outbox: "Outbox", jobs: "Jobs", Today: "What happened" };
  walks(() => board.lane((group) => NAME[group] ?? group));
  const start = () => open("job/new");
</script>

<!-- Only the way to the list: many of its rows are in "What happened" too, and a thing stands one time here. -->
{#snippet answers()}
  <Group title={NAMES.decided} way={() => show("decided")}><p class="why fine muted">Your answers, and the way back while there is one.</p></Group>
{/snippet}
{#snippet group(name: string, title: string, list: string)}
  {@const rows = name === "outbox" ? below(board.of(name), why) : board.of(name)}
  <ActivityRows rows={rows.slice(0, ROWS)} none={name === "jobs" && board.current ? "No job runs now." : ""} more={rows.length > ROWS ? () => show(list) : undefined} label="Show all in {title}" />
{/snippet}

<ActivityTop {title} {board} reads={[["your jobs", work], ["the requests of your jobs", changes], ["the Outbox", sends], ["what happened", steps], ["your jobs", ended], ["what your rules hide", kept]]}>
  {#if board.empty && board.current}Jobs, mail that leaves and changes by Iris show here.{/if}
  <StopIris />
</ActivityTop>
{#if board.empty}
  <p class="start"><Btn label="New job" tone="go" act={start} /></p>
  {@render answers()}
{:else}
  {#if board.of("asks").length}<Group title="Waits for you">{@render group("asks", "Jobs", "jobs")}</Group>{/if}
  {#if board.of("outbox").length}<Group title="Outbox" way={() => show("outbox")}>
      {#if why}<p class="why fine muted">{why}</p>{/if}
      {#if off}<p class="why fine muted">Sending is off, so no mail leaves.</p>{/if}
      {@render group("outbox", "Outbox", "outbox")}
    </Group>{/if}
  {#if work.ready}
    <Group title="Jobs" way={() => show("jobs")}>
      {#snippet end()}<Btn label="New job" icon="plus" tiny act={start} />{/snippet}
      {#if work.data}{@render group("jobs", "Jobs", "jobs")}{/if}
    </Group>
  {/if}
  {@render answers()}
  <!-- The row of what the rules hide comes from another read, and so do the jobs that ended. They show also when the steps do not. -->
  {#if steps.data || (steps.ready && (kept.data?.count || ended.data?.jobs.length))}
    {#each days.groups as { name, things }, n (name)}
      <Group title={n ? name : "What happened"} way={n ? undefined : () => show("history")}>
        <ActivityRows rows={things} none={board.current && steps.data && ended.data ? "Nothing yet today." : ""} more={days.cut && n === days.groups.length - 1 ? () => show("history") : undefined} label="Show older" />
      </Group>
    {/each}
  {/if}
{/if}

<style>
  .start {
    padding: 16px 24px;
  }
  .why {
    padding: 0 16px 4px;
  }
  @media (max-width: 880px) {
    .start {
      padding: 16px 20px;
    }
    .why {
      padding-left: 20px;
    }
  }
</style>
