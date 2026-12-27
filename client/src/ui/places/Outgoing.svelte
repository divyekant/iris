<!-- One mail of the Outbox (`d-N`): it leaves in a minute, it waits, it left, or it stopped and the person can send it again. -->
<script lang="ts">
  import type { DraftContent } from "../../api";
  import { FLAGS } from "../../review";
  import { halted, outbox } from "../leaving.svelte";
  import { live } from "../load.svelte.ts";
  import { open } from "../nav.svelte.ts";
  import Leaves from "../parts/Leaves.svelte";
  import Mine from "../parts/Mine.svelte";
  import Page from "../parts/Page.svelte";
  import type { Bar } from "../parts/types";
  import { Sending, whereabouts } from "../sending.svelte.ts";
  import Stopped from "./Stopped.svelte";

  let { id, every = 2000 }: { id: string; every?: number } = $props();
  // The page starts again for another mail.
  // svelte-ignore state_referenced_locally
  const kept = live<DraftContent>(`drafts/${id}`, every);
  const mail = new Sending(kept);
  // svelte-ignore state_referenced_locally
  const halt = halted(undefined, every);
  const { data } = $derived(kept);
  // The Outbox knows what to look at before the mail leaves.
  const box = outbox();
  const flags = $derived(mail.going ? (box.data?.sends.find((s) => s.draft === id)?.flags ?? []) : []);
  /** What `Stopped` gives to this page: its answers, and its line from the next press on Send on. */
  let bar = $state.raw<Bar>();
  let again = $state("");
  /** Another mail has these words now. A press on Send here would send them a second time. */
  const later = $derived(mail.going || mail.left || data?.trashed ? "" : (data?.next ?? ""));
  // From the press on, the mail of `Stopped` is the one that shows. The Outbox knows it a moment later.
  const own = $derived((!!data?.change && !later) || !!again);
  const line = $derived(again || (!data ? "" : data.trashed ? "This draft is in the trash of your mailbox" : later ? "A newer mail has these words" : data.send ? whereabouts(mail, halt.why) : "This mail is a draft"));
  const closed = $derived(data && !data.change && (!data.send || (mail.state.state === "stopped" && !mail.left)) && !again);
  /** The engine does not have it, or not any more: an older answer says nothing about the mail of now. */
  const lost = $derived(!!kept.error && (!data || kept.status === 404) && !again);
  const next = $derived.by<Bar | undefined>(() => {
    if (lost) return { main: { label: "Try again", tone: "go", act: () => void kept.again() } };
    if (own) return bar;
    if (data && later) return { main: { label: "Open the newer mail", tone: "go", act: () => open(later) } };
    if (!data) return undefined;
    if (!closed) return undefined;
    // Only a newer mail stops a reply that a new one can take the place of. The conversation can be in the bin.
    const { thread, newer_mail } = data;
    return { main: newer_mail && thread ? { label: "Write a new reply", tone: "go", act: () => open(`write/${thread}`) } : { label: "Write a new mail", tone: "go", act: () => open("write") } };
  });
</script>

{#if lost}
  <Page title="Iris cannot open this mail." voice line={kept.status === 404 ? "It changed in your mail program, or its account is not in Iris any more." : kept.error} bar={next} />
{:else if data}
  <Page title={data.subject || "No subject"} face={{ text: "Y" }} {line} bar={next}>
    {#if own}<Stopped draft={data} {every} bind:bar bind:line={again} />{:else if data.send && !later && !data.trashed}
      {#each flags as flag (flag)}<p class="box look">{FLAGS[flag] ?? flag}</p>{/each}
      <Leaves reply={mail} />
    {:else}
      <Mine title="Your {mail.kind} to {mail.names(data.to)}" note={later || data.trashed ? "This one does not leave." : data.newer_mail ? "A new mail came into its conversation, so Iris cannot send this one." : "Iris cannot send this draft now."} text={data.body} />
    {/if}
  </Page>
{/if}
