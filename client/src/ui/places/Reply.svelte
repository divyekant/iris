<!-- A reply on a page of its own: the conversation, and the field for your words. -->
<script lang="ts">
  import type { DraftContent } from "../../api";
  import { from } from "../brief";
  import { dock } from "../dock.svelte.ts";
  import { face, firm } from "../mail";
  import { halted } from "../leaving.svelte";
  import { back, inside, open, shut } from "../nav.svelte.ts";
  import Leaves from "../parts/Leaves.svelte";
  import Mine from "../parts/Mine.svelte";
  import Page from "../parts/Page.svelte";
  import Thread from "../parts/Thread.svelte";
  import type { Bar } from "../parts/types";
  import { replyTo } from "../reply.svelte.ts";
  import { screen } from "../screen.svelte.ts";

  let { thread, draft, every }: { thread: string; draft?: DraftContent; every?: number } = $props();
  // svelte-ignore state_referenced_locally
  const reply = replyTo(thread, { draft, every });
  const halt = halted();
  const { start } = $derived(reply);
  const mails = $derived((start?.conversation ?? []).map((m) => ({ id: m.id, from: m.from, you: m.you, date: m.received, text: m.text ?? "Iris has not read this mail yet.", square: firm(m) && !m.you, bad: m.hostile })));
  const title = $derived(start?.topic.replace(/^(\s*re\s*:\s*)+/i, "") || (start ? "No subject" : reply.tell ? "Iris cannot open this conversation." : ""));
  const who = $derived(start?.parent.from);
  function discard() {
    reply.discard();
    if (draft) back();
  }
  async function remove() {
    // The page of the mail in the Outbox can be under this one. It has nothing more to show.
    if (draft && (await reply.delete(!!halt.why))) (inside(draft.draft) ? shut : back)();
  }
  const bar = $derived<Bar>({
    words: reply.words, tell: reply.tell,
    small: reply.whole ? [{ label: "Delete draft", icon: "trash", act: remove, busy: reply.deleting ? "Deleting" : undefined }] : (reply.shut || reply.words) && reply.touched && !reply.words?.send.busy ? [{ label: "Discard", icon: "trash", act: discard }] : undefined,
    main: reply.shut ? reply.shut.step : reply.over ? { label: "Write a new reply", tone: "go", act: () => open(`write/${thread}`) } : undefined,
  });
  // Who opens a draft wants to change it, so its field on the phone is open from the start.
  let begun = false;
  $effect(() => {
    if (begun || !draft || !screen.small || !dock.bar?.words) return;
    begun = true;
    dock.write();
  });
</script>

<Page
  {title} voice={!start} face={who && face(from(who), firm(start?.conversation.at(-1)))}
  line={start ? reply.who : reply.tell} bar={start ? bar : reply.retry && { main: reply.retry }}
>
  {#if mails.length}<Thread {mails} before={start?.earlier} />{/if}
  {#if (reply.retry || reply.shut) && reply.body}<Mine title="Your {reply.kind} to {reply.who}" text={reply.body} />{/if}
  <Leaves {reply} />
</Page>
