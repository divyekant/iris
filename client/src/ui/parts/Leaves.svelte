<!--
  The mail after Send: when it leaves, and "Stop it" for as long as the person can stop it. It stands
  in the page after the mails. It shows nothing before Send, and after a stop the words are back in the field.
-->
<script lang="ts">
  import { iris } from "../../access.svelte.ts";
  import { NO_ANSWER } from "../../api";
  import { fileLine } from "../../format";
  import { halted, noSend, wait } from "../leaving.svelte";
  import { go } from "../nav.svelte.ts";
  import type { Mailed } from "../sending.svelte.ts";
  import { screen } from "../screen.svelte.ts";
  import Command from "./Command.svelte";
  import Mine from "./Mine.svelte";
  import Track from "./Track.svelte";
  import Way from "./Way.svelte";

  let { reply }: { reply: Mailed } = $props();
  let now = $state(Date.now());
  const { out, state: way } = $derived(reply);
  const halt = halted(() => reply.live);
  const held = $derived.by(() => {
    if (way.state === "waiting" && !reply.gone) return wait({ ...way, leaves: way.leaves_at }, now, halt.clock);
    // Iris saves nothing either while it makes no change at all.
    return way.state === "saving" && halt.why ? wait({ sending: true, leaves: null }, now, halt.why) : undefined;
  });
  const counts = $derived(held?.part !== undefined);
  $effect(() => {
    if (!counts) return;
    now = Date.now();
    const clock = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(clock);
  });
  // After Send, the mail and its "Stop it" are in view. The page does not move for a mail that left it before.
  let box = $state<HTMLElement>();
  // svelte-ignore state_referenced_locally
  let known = reply.out?.write;
  $effect(() => {
    if (!box || known === out?.write) return;
    known = out?.write;
    box.scrollIntoView({ block: box.offsetHeight > screen.high / 2 ? "start" : "nearest" });
  });
  const note = $derived.by(() => {
    if (reply.left || way.state === "sent") return reply.left !== "maybe" ? "Sent" : "Iris does not know if this mail left";
    if (way.state === "stopped") return `This mail did not leave. ${way.reason}`;
    if (way.state === "review") return "Waits for your yes";
    if (reply.gone) return "Leaves now";
    return held?.note ?? "Iris saves it";
  });
  const on = $derived(reply.going && way.state !== "stopped");
  const stop = $derived(on && reply.canStop ? { label: "Stop it", act: () => void reply.stop(), busy: reply.stopping ? "Stopping" : undefined } : undefined);
</script>

{#if out}
  <div class="leaves" bind:this={box}>
    <Mine title="Your {reply.kind} to {reply.names(out.to)}" {note} text={out.body} step={stop}>
      {#if out.form?.cc.length}<small class="fine muted">Cc {out.form.cc.join(", ")}</small>{/if}
      {#if out.form?.bcc?.length}<small class="fine muted">Bcc {out.form.bcc.join(", ")}</small>{/if}
      {#if out.form?.files?.length}<small class="fine muted">{fileLine(out.form.files)}</small>{/if}
      {#if held?.part !== undefined}<Track part={held.part} label="The time until it leaves" />{/if}
    </Mine>
    {#if way.state === "stopped" && way.left}
      <p class="note" role="status">{way.left === "yes" ? way.reason : NO_ANSWER}</p>
    {:else if halt.why && held}
      <p class="note" role="status">{way.state === "saving" ? "Iris did not save your mail yet." : "Your mail waits in the Outbox."} You can still stop it.</p>
    {:else if way.state === "waiting" && way.account?.state}
      <p class="note" role="status">Your mail waits in the Outbox. {noSend(way.account)}{#if !way.sending}{" "}Sending is off too. To turn it on, run this on the machine that runs Iris:{/if}</p>
      {#if !way.sending}<Command text={iris("sending on")} />{/if}
    {:else if way.state === "waiting" && !way.sending}
      <p class="note" role="status">Your mail waits in the Outbox. To turn sending on, run this on the machine that runs Iris:</p>
      <Command text={iris("sending on")} />
    {:else if way.state === "waiting" && way.bcc_check}
      <p class="note" role="status">Your mail waits in the Outbox. To check it, run this on the machine that runs Iris:</p>
      <Command text={iris("sending bcc-test")} />
    {:else if way.state === "review"}
      <p class="note" role="status">{way.reason ?? "Iris wants you to look at this mail before it leaves."}</p>
      <Way label="Open your brief" act={() => go("brief")} />
    {:else if on && way.state === "saving"}
      <p class="note" role="status">Iris saves your mail. Then it waits one minute, so that you can stop it.</p>
    {:else if on}
      <!-- These words do not change with the clock, so a screen reader says them once. -->
      <p class="note" role="status">{reply.gone ? "The mail leaves now. Nobody can stop it any more." : "Your mail leaves in one minute. Until then, you can stop it."}</p>
    {/if}
    {#if reply.stuck}<p class="note stuck" role="alert">Iris did not stop it. {reply.stuck}</p>{/if}
  </div>
{/if}

<style>
  /* Above it stands the strip of the phone. */
  .leaves {
    scroll-margin-top: 72px;
  }
  small {
    margin-top: 4px;
    overflow-wrap: anywhere;
  }
  .note {
    text-align: right;
  }
  .stuck {
    color: var(--color-error);
  }
</style>
