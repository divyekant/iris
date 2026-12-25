<!-- A mail that you approved: when it leaves, and "Stop it" until the engine takes it. After that, what became of it. -->
<script lang="ts">
  import { leaving } from "../leaving.svelte";
  import Command from "./Command.svelte";
  import Mine from "./Mine.svelte";
  import Track from "./Track.svelte";

  let { draft, title, text, end = "", halt = "", ended }: {
    /** The draft of the mail (`d-N`). */
    draft: string;
    /** "Your mail to Dana". */
    title: string;
    text: string;
    /** What became of it: "Sent at 10:04 AM". Empty while it is in the Outbox. */
    end?: string;
    /** Why Iris makes no change now: "stopped", or "looks" in observe mode. */
    halt?: string;
    /** Read again what the mail belongs to. */
    ended?: () => unknown;
  } = $props();
  // svelte-ignore state_referenced_locally
  const mail = leaving(draft, () => halt, () => ended?.());
  const now = $derived(end ? { note: end } : mail.left);
</script>

<Mine {title} note={now.note} {text} step={!end && (mail.can || mail.busy) ? { label: "Stop it", busy: mail.busy ? "Stops it" : undefined, act: () => void mail.stop() } : undefined}>
  {#if now.part !== undefined}<Track part={now.part} label="The time until it leaves" />{/if}
</Mine>
{#if !end && now.command}<div class="under"><Command text={now.command} /></div>{/if}
{#if !end && mail.wrong}<p class="under note" role="alert">{mail.wrong}</p>{/if}

<style>
  .under {
    margin: 8px 0 0 48px;
  }
  @media (max-width: 880px) {
    .under {
      margin-left: 32px;
    }
  }
</style>
