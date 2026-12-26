<!-- A page that answers a mail, with the real reply (`replyTo`) over the fixtures of the dev server. The tests mount it too. -->
<script lang="ts">
  import Page from "../src/ui/parts/Page.svelte";
  import Leaves from "../src/ui/parts/Leaves.svelte";
  import Thread from "../src/ui/parts/Thread.svelte";
  import { replyTo } from "../src/ui/reply.svelte.ts";
  import type { Bar } from "../src/ui/parts/types";

  let { id = "", remind = id === "c-870", thread = remind ? "t-8700" : "t-8841", every }: { id?: string; thread?: string; remind?: boolean; every?: number } = $props();
  // svelte-ignore state_referenced_locally
  const reply = replyTo(thread, { remind, every });
  const mails = $derived((reply.start?.conversation ?? []).map((m) => ({ id: m.id, from: m.from, you: m.you, date: m.received, text: m.text ?? "", bad: m.hostile })));
  const bar = $derived<Bar>({ later: { act: () => {} }, words: reply.words, tell: reply.tell, no: reply.out ? undefined : { label: "Done", act: () => {} }, main: reply.out ? { label: "Next", tone: "go", act: () => {} } : undefined });
</script>

<Page title={reply.start?.topic ?? ""} face={{ text: "PR" }} line={reply.who} {bar}>
  {#if mails.length}<Thread {mails} />{/if}
  <Leaves {reply} />
</Page>
