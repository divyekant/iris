<!-- A mail that stopped, as you wrote it, with "Edit" and "Send". It stands in the page of one mail of the Outbox, which shows `bar` and `line`. -->
<script lang="ts">
  import { tick, untrack } from "svelte";
  import { fileLine } from "../../format";
  import type { DraftContent } from "../../api";
  import { open } from "../nav.svelte.ts";
  import Leaves from "../parts/Leaves.svelte";
  import Mine from "../parts/Mine.svelte";
  import type { Bar } from "../parts/types";
  import { mailOf, replyTo } from "../reply.svelte.ts";
  import { halted } from "../leaving.svelte";
  import { byYou, whereabouts } from "../sending.svelte.ts";

  let { draft, every, bar = $bindable(), line = $bindable("") }: { draft: DraftContent; every?: number; bar?: Bar; line?: string } = $props();
  // The words that you changed in this draft and did not send are here too: it is the mail of `write/d-N`.
  // svelte-ignore state_referenced_locally
  const reply = draft.thread ? replyTo(draft.thread, { draft, every }) : mailOf(draft, { every });
  $effect(() => {
    const now = draft;
    untrack(() => reply.renew(now));
  });
  const halt = halted();
  const { words, out, people } = $derived(reply);
  const edit = () => open(`write/${draft.draft}`);
  $effect(() => {
    line = out ? whereabouts(reply, halt.why) : "";
    // Without the conversation there is no form. The words show, and the reason stands beside the way out.
    if (!out && !reply.start) return void (bar = reply.retry && { main: reply.retry, tell: reply.tell });
    // The page reads the draft again and shows where its mail is now.
    if (reply.shut) return void (bar = { tell: reply.tell });
    // Where each send makes a new mail, this one stays as it was, also for another tab. So its Send stands only in the form.
    bar = words && !out && draft.change === "update" ? { main: { ...words.send, tone: words.send.off ? undefined : "go" }, tell: reply.tell } : out ? undefined : { main: { label: "Edit", act: edit }, tell: reply.tell };
  });
  const note = $derived.by(() => {
    if (!draft.send) return "It does not leave before you send it.";
    return draft.send.state === "stopped" && !byYou(draft.send) ? `It did not leave. ${draft.send.reason}` : "Stopped. It does not leave.";
  });
  // What Iris says about the mail stands at its end, so it comes into view.
  let end = $state<HTMLElement>();
  $effect(() => {
    if (words?.wrong || words?.check) void tick().then(() => end?.scrollIntoView({ block: "nearest" }));
  });
  // What stops Send stands at its field, in the form.
  $effect(() => {
    if (reply.miss) edit();
  });
</script>

{#if out}
  <Leaves {reply} />
{:else}
  <Mine title="Your {reply.kind} to {reply.who}" {note} text={reply.body} step={reply.start && !reply.shut ? { label: "Edit", icon: "pen", act: edit } : undefined}>
    {#each ["cc", "bcc"] as const as f (f)}{#if people[f].list.length}<small class="fine muted">{f === "cc" ? "Cc" : "Bcc"} {people[f].list.join(", ")}</small>{/if}{/each}
    {#if reply.files.length}<small class="fine muted">{fileLine(reply.files)}</small>{/if}
  </Mine>
  <div class="end" bind:this={end}>
    {#if words?.check}<p class="box look" role="status">{words.check}</p>{/if}
    {#if words?.wrong}<p class="wrong fine" role="alert">{words.wrong}</p>{/if}
  </div>
{/if}

<style>
  small {
    overflow-wrap: anywhere;
  }
  .end {
    scroll-margin-bottom: 112px;
  }
  /* The bar of the phone. More than its room moves the whole window. */
  @media (max-width: 880px) {
    .end {
      scroll-margin-bottom: var(--room);
    }
  }
  .box {
    margin-top: 16px;
  }
  .wrong {
    margin-top: 16px;
    color: var(--color-error);
  }
</style>
