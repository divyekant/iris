<!-- Each change that Iris made and each job that ended, day by day, the newest first. Older ones come after a press. -->
<script lang="ts">
  import { history } from "../activity";
  import { clock, hidden, jobsOf, ledger, Steady } from "../activity.svelte.ts";
  import Group from "../parts/Group.svelte";
  import { NAMES } from "../route";
  import { walks } from "../walk.svelte.ts";
  import ActivityRows from "./ActivityRows.svelte";
  import ActivityTop from "./ActivityTop.svelte";

  const [steps, ended, kept] = [ledger(), jobsOf("done"), hidden()];
  const time = clock(() => 30_000);
  const board = new Steady([steps, ended, kept], time, () => history(steps.data, ended.data, kept.data?.count, time.now), () => true);
  const older = $derived([steps, ended].filter((list) => list.data?.next));
  walks(() => board.lane());
</script>

<ActivityTop title={NAMES.history} {board} reads={[["what happened", steps], ["your jobs", ended], ["what your rules hide", kept]]}>
  {#if board.empty && board.current}Iris did not change anything yet, and no job ended.{/if}
</ActivityTop>
{#each board.groups as { name, things }, n (name)}
  <Group title={name}><ActivityRows rows={things} more={older.length && n === board.groups.length - 1 ? () => board.more(...older) : undefined} label="Show older" /></Group>
{/each}
