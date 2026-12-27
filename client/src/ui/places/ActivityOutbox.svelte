<!-- Each mail that you approved waits here for one minute before it leaves. Below stand the mails that stopped, and the ones that left. -->
<script lang="ts">
  import { untrack } from "svelte";
  import { iris } from "../../access.svelte.ts";
  import { below, closed, once, outbox, SENT, STOPPED } from "../activity";
  import { box, clock, ended, FEW, Steady } from "../activity.svelte.ts";
  import { halted, HELD, SOON } from "../leaving.svelte";
  import Command from "../parts/Command.svelte";
  import Group from "../parts/Group.svelte";
  import { walks } from "../walk.svelte.ts";
  import ActivityRows from "./ActivityRows.svelte";
  import ActivityTop from "./ActivityTop.svelte";

  const [sends, stopped, sent] = [box(), ended("stopped"), ended("sent")];
  const time = clock(() => (sends.data?.sends.length ? 1000 : 30_000));
  const halt = halted(() => sends);
  const from: Record<string, typeof stopped> = { [STOPPED]: stopped, [SENT]: sent };
  const board = new Steady(
    [sends, stopped, sent],
    time,
    () => once(sends.data ? outbox(sends.data, time.now, halt.clock) : [], closed(stopped.data?.mails, sent.data?.mails, time.now)),
    // These come in parts, so newer ones can push a mail out of the answer.
    (_, group) => !!from[group]?.data?.next,
    // While no mail leaves at all, that reason is the title of all mails that wait.
    () => HELD[halt.clock] ?? "",
  );
  const waits = $derived(board.groups.filter((g) => !g.over));
  // A mail that does not wait any more is in one of the other lists now, so these read it at once.
  const ids = $derived(sends.data?.sends.map((s) => s.draft).join());
  let had: string | undefined;
  $effect(() => {
    if (had !== undefined && ids !== had) untrack(() => void [stopped.again(), sent.again()]);
    had = ids;
  });
  // On the page of a mail, the reason stands with the mail. The strip of the phone has room for one word.
  walks(() => board.lane((group) => (group === SOON || from[group] ? group : "Waits")));
</script>

<ActivityTop title="Outbox" {board} reads={[["the Outbox", sends], ["the mails that stopped", stopped], ["the mails that left", sent]]}>
  {#if sends.data}{!waits.some((g) => g.things.length) && board.current ? "No mail waits to leave. " : ""}Each mail that you approve waits here for one minute, so you can still stop it.{/if}
</ActivityTop>
{#if sends.data && !sends.data.sending.on}
  <div class="off">
    <p>Sending is off, so no mail leaves. To turn it on, use this command on the machine that runs Iris.</p>
    <Command text={iris("sending on")} />
  </div>
{/if}
{#each waits as { name, things }, n (name)}
  <Group title={name}><ActivityRows rows={below(things, name)} more={sends.data?.next && n === waits.length - 1 ? () => board.more(sends) : undefined} /></Group>
{/each}
{#each board.groups.filter((g) => g.over && g.things.length) as { name, things } (name)}
  <Group title={name}><ActivityRows rows={things} part={FEW} more={from[name].data?.next ? () => board.more(from[name], FEW) : undefined} /></Group>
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
