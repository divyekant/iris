<!-- Each change that Iris made, day by day, the newest first. Older ones come after a press. -->
<script lang="ts">
  import { history } from "../activity";
  import { clock, hidden, ledger, Steady } from "../activity.svelte.ts";
  import Group from "../parts/Group.svelte";
  import { NAMES } from "../route";
  import { walks } from "../walk.svelte.ts";
  import ActivityRows from "./ActivityRows.svelte";
  import ActivityTop from "./ActivityTop.svelte";

  const [steps, kept] = [ledger(), hidden()];
  const time = clock(() => 30_000);
  const board = new Steady([steps, kept], time, () => history(steps.data?.entries ?? [], kept.data?.count, time.now), () => true);
  walks(() => board.lane());
</script>

<ActivityTop title={NAMES.history} {board} reads={[["what happened", steps], ["what your rules hide", kept]]}>
  {#if steps.data && !board.groups.length}Iris did not change anything yet.{/if}
</ActivityTop>
{#each board.groups as { name, things }, n (name)}
  <Group title={name}><ActivityRows rows={things} more={steps.data?.next && n === board.groups.length - 1 ? () => board.more(steps) : undefined} label="Show older" /></Group>
{/each}
