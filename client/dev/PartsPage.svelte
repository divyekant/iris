<script lang="ts" module>
  // The words stay when the page closes, as in a real view. Iris wrote the reply of c-4.
  const kept = $state<Record<string, string>>({ "c-4": "Hi Dana,\n\nthe 60 days are fine for us. I sign on Wednesday, when legal has the last version.\n\nThank you" });
</script>

<script lang="ts">
  import { open } from "../src/ui/nav.svelte.ts";
  import Page from "../src/ui/parts/Page.svelte";
  import Result from "../src/ui/parts/Result.svelte";
  import Way from "../src/ui/parts/Way.svelte";
  import { goOn, said } from "./parts-state.svelte.ts";
  import type { Bar, Words } from "../src/ui/parts/types";

  let { id }: { id: string } = $props();
  let asks = $state(false);
  let to = $state("Dana Whitfield");
  const undo = { label: "Undo", act: () => void delete said[id] };
  const TITLES: Record<string, string> = { "c-2": "Review contract section 4", "c-1": "Send the signed form for the office", "m-9": "Smaller inboxes, one year later" };
  const title = $derived(TITLES[id] ?? `The thing ${id}`);

  const words = (hint: string, title: string, label: string, done: string, more: Partial<Words> = {}): Words => ({
    hint, title, empty: "Write some words first.", ...more,
    get text() { return kept[id] ?? ""; },
    set text(value) { kept[id] = value; },
    send: { label, off: !to, act: () => { if (to) (said[id] = done), delete kept[id]; } },
  });
  const later = { act: (day: string) => (said[id] = `Back on ${day}`), due: "2026-11-17" };
  const bar = $derived.by((): Bar => {
    if (asks) return { ask: { title: "End this job?", text: "The job stops, and its copy of the mail is gone.", no: { label: "Keep it", act: () => (asks = false) }, yes: { label: "End the job", tone: "danger", act: () => ((asks = false), (said[id] = "You ended the job")) } } };
    if (said[id]) return { main: { label: "Next", tone: "go", local: true, act: () => goOn(id) } };
    if (/^c-[24]$/.test(id)) return {
      later,
      words: words("Reply to Dana", "Your reply to Dana", "Send", "Your reply leaves in one minute", {
        empty: "Write your reply first.", top: id === "c-4" ? people : "To Dana", open: { label: "Reply", icon: "reply" },
        check: "“Wednesday” comes from Iris, not from the mail. Check it before you send.", by: id === "c-4" ? "Iris wrote this for you" : "",
      }),
      no: { label: "Done", act: () => (said[id] = "You marked it as done") },
    };
    // A question with its answers, and a line for another answer.
    if (id === "v-1") return {
      later, tell: "The agent asks you again before it pays.", words: words("Other answer", "Your answer", "Answer", "You answered"),
      no: { label: "Pay 2,400 EUR", act: () => (said[id] = "You said yes") }, main: { label: "Ask Brightline", act: () => (said[id] = "You said no") },
    };
    return {
      later, words: words("Ask for a change", "You ask for a change", "Ask to change", "You asked for a change", { open: { label: "Change", icon: "talk" } }),
      no: { label: "No", act: () => (asks = true) }, main: { label: "Approve", tone: "go", act: () => (said[id] = "You approved it") }, read: "Read the mail", tell: "Iris sends the mail to Dana when you approve it.",
    };
  });
</script>

{#snippet people()}To <input aria-label="To" bind:value={to} style="height: 44px" />{/snippet}
{#snippet aside()}<Way label="Northwind contract" act={() => open("g-1")} />{/snippet}

<Page {title} face={{ text: "DW" }} line="Dana Whitfield waits for this" chip={{ text: "Today", tone: "soon" }} bar={id === "m-9" ? undefined : bar} {aside}
  more={[{ label: "Give it to an agent", note: "As a job", act: () => (asks = true) }, { label: "Remove", act: () => goOn(id) }]}>
  {#if said[id]}<Result title={said[id]} text="Iris made the changes at 10:04 AM." {undo} />{/if}
  <p style="margin-top: 12px">Legal changed the notice period from 30 to 60 days. Dana signs on Wednesday and waits for your answer.</p>
  <div class="box look"><b>Check this first</b><span>This draft says yes to the 60 days.</span></div>
  <div class="box bad"><b>This mail pretends to come from a bank</b><span>Do not press a link in it.</span></div>
  {#each Array.from({ length: id === "c-1" ? 40 : 2 }, (_, i) => i) as i (i)}<p style="margin-top: 12px">Line {i + 1} of a long mail, so that the page scrolls and the answers stay at the bottom.</p>{/each}
  {#if id === "c-3" || id === "c-1"}<p class="box" data-read="text">Hi Dana, did you have time to sign the renewal? We need it by December 1.</p>{/if}
</Page>
