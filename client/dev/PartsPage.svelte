<script lang="ts" module>
  // The words stay when the page closes, as in a real view.
  const kept = $state<Record<string, string>>({});
</script>

<script lang="ts">
  import { open } from "../src/ui/nav.svelte.ts";
  import Page from "../src/ui/parts/Page.svelte";
  import Result from "../src/ui/parts/Result.svelte";
  import Way from "../src/ui/parts/Way.svelte";
  import { goOn } from "./parts-state.svelte.ts";
  import type { Bar } from "../src/ui/parts/types";

  let { id }: { id: string } = $props();
  let said = $state("");
  let asks = $state(false);
  let to = $state("Dana Whitfield");
  const undo = { label: "Undo", act: () => (said = "") };
  const TITLES: Record<string, string> = { "c-2": "Review contract section 4", "c-1": "Send the signed form for the office", "m-9": "Smaller inboxes, one year later" };
  const title = $derived(TITLES[id] ?? `The thing ${id}`);

  const bar: Bar = $derived(
    asks
      ? { ask: { title: "End this job?", text: "The job stops, and its copy of the mail is gone.", no: { label: "Keep it", act: () => (asks = false) }, yes: { label: "End the job", tone: "danger", act: () => ((asks = false), (said = "You ended the job")) } } }
      : said
        ? { main: { label: "Next", tone: "go", act: () => goOn(id, "c-4") } }
        : id === "c-2" || id === "c-4"
          ? {
              later: { act: (day) => (said = `Back on ${day}`), due: "2026-11-17" },
              words: {
                hint: "Reply to Dana", empty: "Write your reply first.", top: id === "c-4" ? people : "Reply to Dana. Iris wrote this for you", check: "“Friday” comes from Iris, not from the mail. Check it before you send.",
                get text() { return kept[id] ?? ""; },
                set text(value) { kept[id] = value; },
                send: { label: "Send", off: !to, act: () => { if (to) (said = "Your reply leaves in one minute"), delete kept[id]; } },
              },
              no: { label: "Done", act: () => (said = "You marked it as done") },
            }
          : id === "m-9"
            ? {}
            : { later: { act: (day) => (said = `Back on ${day}`) }, small: [{ label: "Ask to change", act: () => {} }], no: { label: "No", act: () => (asks = true) }, main: { label: "Approve", tone: "go", act: () => (said = "You approved it") }, tell: "Iris sends the mail to Dana when you approve it." },
  );
</script>

{#snippet people()}To <input aria-label="To" bind:value={to} style="height: 44px" />{/snippet}
{#snippet aside()}<Way label="Northwind contract" act={() => open("g-1")} />{/snippet}

<Page {title} face={{ text: "DW" }} line="Dana Whitfield waits for this" chip={{ text: "Today", tone: "soon" }} bar={id === "m-9" ? undefined : bar} {aside}
  more={[{ label: "Give it to an agent", note: "As a job", act: () => (asks = true) }, { label: "Remove", act: () => {} }]}>
  {#if said}<Result title={said} text="Iris made the changes at 10:04 AM." {undo} />{/if}
  <p style="margin-top: 12px">Legal changed the notice period from 30 to 60 days. Dana signs on Wednesday and waits for your answer.</p>
  <div class="box look"><b>Check this first</b><span>This draft says yes to the 60 days.</span></div>
  <div class="box bad"><b>This mail pretends to come from a bank</b><span>Do not press a link in it.</span></div>
  {#each Array.from({ length: id === "c-1" ? 40 : 3 }, (_, i) => i) as i (i)}<p style="margin-top: 12px">Line {i + 1} of a long mail, so that the page scrolls and the answers stay at the bottom.</p>{/each}
</Page>
