<!-- Each mail that you approved waits here for one minute before it leaves. -->
<script lang="ts">
  import { untrack } from "svelte";
  import { outbox } from "../activity";
  import { box, clock, Steady } from "../activity.svelte.ts";
  import { halted, SOON } from "../leaving.svelte";
  import Command from "../parts/Command.svelte";
  import Group from "../parts/Group.svelte";
  import { walks } from "../walk.svelte.ts";
  import ActivityRows from "./ActivityRows.svelte";
  import ActivityTop from "./ActivityTop.svelte";

  const sends = box();
  const time = clock(() => (sends.data?.sends.length ? 1000 : 30_000));
  const halt = halted(() => sends);
  const board = new Steady([sends], time, () => (sends.data ? outbox(sends.data, time.now, halt.clock) : []));
  // With another reason, each mail has another title above it. The titles are right at once, and a new mail still waits for a press.
  let was = untrack(() => halt.clock);
  $effect(() => {
    if (halt.clock !== was) untrack(() => board.regroup());
    was = halt.clock;
  });
  // On the page of a mail, the reason stands with the mail. The strip of the phone has room for one word.
  walks(() => board.lane((group) => (group === SOON ? group : "Waits")));
</script>

<ActivityTop title="Outbox" {board} reads={[["the Outbox", sends]]}>
  {#if sends.data}{board.empty && board.current ? "No mail waits to leave. " : ""}Each mail that you approve waits here for one minute, so you can still stop it.{/if}
</ActivityTop>
{#if sends.data && !sends.data.sending.on}
  <div class="off">
    <p>Sending is off, so no mail leaves. To turn it on, use this command on the machine that runs Iris.</p>
    <Command text="iris sending on" />
  </div>
{/if}
{#each board.groups as { name, things }, n (name)}
  <Group title={name}><ActivityRows rows={things} more={sends.data?.next && n === board.groups.length - 1 ? () => board.more(sends) : undefined} /></Group>
{/each}

<style>
  .off {
    padding: 8px 16px 0 24px;
  }
  @media (max-width: 880px) {
    .off {
      padding-left: 20px;
    }
  }
</style>
