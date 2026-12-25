<!-- All jobs, by what they wait for. The ones that ended are at the end, and come in parts. -->
<script lang="ts">
  import { jobs } from "../activity";
  import { clock, jobsOf, requests, Steady } from "../activity.svelte.ts";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Group from "../parts/Group.svelte";
  import { walks } from "../walk.svelte.ts";
  import ActivityRows from "./ActivityRows.svelte";
  import ActivityTop from "./ActivityTop.svelte";

  const [now, past, changes] = [jobsOf("open"), jobsOf("done"), requests()];
  const lists = [now, past, changes];
  const time = clock(() => 30_000);
  const all = $derived(jobs(now.data, past.data, changes.data, time.now));
  const board = new Steady(
    lists,
    time,
    () => [
      { name: "Waits for you", things: all.needs_you, asks: true },
      { name: "Stands still", things: all.still },
      { name: "Works now", things: all.working },
      { name: "Waits for a reply or a day", things: all.waiting },
      { name: "Ended", things: all.done },
    ],
    // Only the jobs that ended come in parts, and an ended job stays as it is.
    (_, group) => group === "Ended",
  );
  const empty = $derived(lists.every((l) => l.data !== undefined) && board.groups.every((g) => !g.things.length));
  walks(() => board.lane());
</script>

<ActivityTop title="Jobs" {board} reads={[["your jobs", now], ["the jobs that ended", past], ["the requests of your jobs", changes]]}>
  {#if empty}A job is a goal with limits. For example: “Get the signed contract from Dana before Friday.”{/if}
</ActivityTop>
<p class="start"><Btn label="New job" icon="plus" tiny act={() => open("job/new")} /></p>
{#each board.groups as { name, things } (name)}
  {#if things.length}<Group title={name}><ActivityRows rows={things} more={name === "Ended" && past.data?.next ? () => board.more(past) : undefined} /></Group>{/if}
{/each}

<style>
  .start {
    padding: 0 16px 0 24px;
  }
  @media (max-width: 880px) {
    .start {
      padding-left: 20px;
    }
  }
</style>
