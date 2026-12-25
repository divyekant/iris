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

  const pages = { needs_you: jobsOf("needs_you"), working: jobsOf("working"), waiting: jobsOf("waiting"), done: jobsOf("done") };
  const changes = requests();
  const lists = [...Object.values(pages), changes];
  const time = clock(() => 30_000);
  const all = $derived(jobs({ needs_you: pages.needs_you.data, working: pages.working.data, waiting: pages.waiting.data, done: pages.done.data }, changes.data, time.now));
  const board = new Steady(
    lists,
    () => [
      { name: "Waits for you", things: all.needs_you },
      { name: "Stands still", things: all.still },
      { name: "Works now", things: all.working },
      { name: "Waits for a reply or a day", things: all.waiting },
      { name: "Ended", things: all.done },
    ],
    (id) => id.startsWith("j-") && lists.some((l) => !!(l.data as { next?: string | null } | undefined)?.next),
  );
  const OF: Record<string, (typeof pages)["done"]> = { "Works now": pages.working, "Waits for a reply or a day": pages.waiting, Ended: pages.done };
  const empty = $derived(lists.every((l) => l.data !== undefined) && board.groups.every((g) => !g.things.length));
  walks(() => board.lane());
</script>

<ActivityTop title="Jobs" {board} reads={[["your jobs", pages.needs_you], ["your jobs", pages.working], ["your jobs", pages.waiting], ["the jobs that ended", pages.done], ["the requests of your jobs", changes]]}>
  {#if empty}A job is a goal with limits. For example: “Get the signed contract from Dana before Friday.”{/if}
</ActivityTop>
<p class="start"><Btn label="New job" icon="plus" tiny act={() => open("job/new")} /></p>
{#each board.groups as { name, things } (name)}
  {#if things.length}<Group title={name}><ActivityRows rows={things} more={OF[name]?.data?.next ? () => board.more(OF[name]) : undefined} /></Group>{/if}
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
