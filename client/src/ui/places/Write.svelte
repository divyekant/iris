<!-- The page "Write": a new mail (`write`), a reply (`write/t-N`), or a draft that the person opens again (`write/d-N`). -->
<script lang="ts">
  import { get, own, type DraftContent } from "../../api";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import Page from "../parts/Page.svelte";
  import { keptOf, takenOf } from "../reply.svelte.ts";
  import Letter from "./Letter.svelte";
  import Reply from "./Reply.svelte";

  let { id, every = 2000 }: { id: string; every?: number } = $props();
  const thing = $derived(id.split("/")[1] ?? "");

  // A draft is a start value. A read after Send must not take the page away.
  let draft = $state.raw<DraftContent>();
  let wrong = $state("");
  async function read(): Promise<void> {
    wrong = "";
    const mine = takenOf(thing) ?? keptOf(thing);
    try {
      const next = await get<DraftContent>(`drafts/${thing}`);
      change(() => (draft = next));
    } catch (e) {
      // A mail that is on its way, and words of the person in this window, show without the draft.
      const gone = mine && (e as { status?: number }).status === 404;
      if (gone) change(() => (draft = { draft: thing, account: "", thread: mine.thread || null, to: [], cc: [], bcc: [], subject: "", body: "", attachments: [], change: null }));
      else wrong = own(e);
    }
  }
  $effect(() => {
    if (thing.startsWith("d-")) void read();
  });
  // The Undo of a delete, or the mail program, takes the draft out of the trash. The page then shows it.
  $effect(() => {
    const at = thing;
    if (!closed || !draft?.trashed) return;
    const timer = setInterval(async () => {
      const next = document.visibilityState === "visible" ? await get<DraftContent>(`drafts/${at}`).catch(() => undefined) : undefined;
      if (next && !next.trashed && at === thing) change(() => (draft = next));
    }, every);
    return () => clearInterval(timer);
  });
  // With words of the person in this window, the page shows them and says why they cannot leave.
  const closed = $derived(draft && !draft.change && !takenOf(thing) && !keptOf(thing));
</script>

{#if !thing}
  <Letter {every} />
{:else if thing.startsWith("t-")}
  <Reply thread={thing} {every} />
{:else if wrong}
  <Page title="Iris cannot open this draft." voice line={wrong} bar={{ main: { label: "Try again", tone: "go", act: () => void read() } }} />
{:else if draft && closed}
  {@const { thread, next, trashed } = draft}
  {@const again = !trashed && draft.newer_mail && thread}
  <Page
    title="This draft cannot change now." voice
    line={trashed ? "It is in the trash of your mailbox." : next ? "A newer mail has its words." : again ? "A new mail came into its conversation. Write a new reply." : "Iris sends it, sent it, or cannot write to its account."}
    bar={{ main: next ? { label: "Open the newer mail", tone: "go", act: () => open(next) } : again ? { label: "Write a new reply", tone: "go", act: () => open(`write/${thread}`) } : { label: "Write a new mail", tone: "go", act: () => open("write") } }}
  />
{:else if draft?.thread}
  <Reply thread={draft.thread} {draft} {every} />
{:else if draft}
  <Letter {draft} {every} />
{/if}
