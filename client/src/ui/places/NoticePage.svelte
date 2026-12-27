<!-- A mail that one of your rules told you about (`n-`). -->
<script lang="ts">
  import { accountFact } from "../../access.svelte.ts";
  import { get } from "../../api";
  import { doneNotice } from "../../notices";
  import { answer, reopenNotice, step, takeBack, type OneNotice } from "../answer.svelte.ts";
  import { live } from "../load.svelte.ts";
  import { face, firm, sender } from "../mail";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import { leave, opened, reader, unsure, way, type Origin as Mail } from "../origin";
  import Facts from "../parts/Facts.svelte";
  import Lost from "../parts/Lost.svelte";
  import Origin from "../parts/Origin.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import type { Bar } from "../parts/types";
  import { near, walk } from "../walk.svelte.ts";

  let { id }: { id: string } = $props();
  const mail = reader();
  // svelte-ignore state_referenced_locally (each page starts new)
  const doc = live<OneNotice & { from: Mail }>(`notice:${id}`, 60_000, async () => {
    const it = await get<OneNotice>(`notices/${id}`);
    return { ...it, from: await mail(it.message?.id) };
  });
  const fresh = opened(doc);
  const it = $derived(doc.status === 404 ? undefined : doc.data);

  // svelte-ignore state_referenced_locally
  const did = step(id, doc);
  /** The page shows an answer at once, also before the engine has it. */
  const done = $derived(did.shows === "goes" || (did.shows !== "back" && !!it?.done));
  const finish = () => answer(id, "Done", doc, () => doneNotice(id));
  const undo = () => takeBack(id, doc, () => reopenNotice(id));

  const from = $derived(it?.message?.from);
  const bad = $derived(!!it && unsure(it.from));
  /** The mail is the newest that the page knows about its sender (`reader`). Without any mail, nothing says who sent it. */
  const square = $derived(!it?.message || firm(it.from.mail ?? it.message));
  const who = $derived(from ? sender(from, false, bad).name : (it?.title ?? ""));
  /** With a model that did not read it, the mail can be anything. So Iris gives no button for its page, and no words of it as its own. */
  const unknown = $derived(it?.checked === false);
  const goes = $derived(unknown ? undefined : way(it?.from.mail));
  let went = $state(false);
  const bar: Bar | undefined = $derived.by(() => {
    if (done) return near(1) ? { main: { label: "Next", act: () => walk(1) } } : undefined;
    const end = { label: "Done", act: finish };
    if (!goes?.href) return { main: { ...end, tone: "go" } };
    const { host } = goes;
    // The buttons keep their places. After the page, Done is the next step.
    return {
      tell: `The page is on ${host}.`,
      no: { ...end, tone: went ? "go" : undefined },
      main: { label: went ? "Open it again" : "Open the page", icon: "outside", tone: went ? undefined : "go", act: () => void leave(doc, fresh, () => goes?.href).then((out) => out && change(() => (went = true))) },
    };
  });
  const more = $derived(it?.from.mail ? [{ label: "Open the whole mail", act: () => open(it.from.mail?.id ?? "") }] : []);
</script>

{#snippet aside()}{#if it}<Facts facts={[{ name: "Rule", value: it.rule_name, act: () => open(`rule/${it.rule}`, { place: "settings", list: "" }) }, ...accountFact(it.from.mail?.account)]} />{/if}{/snippet}

{#if it?.job}
  <Page title={it.text} face={{ icon: "agent", square: true }} line="This job needs your answer" bar={{ main: { label: "Open the job", tone: "go", act: () => open(it.job ?? "") } }} />
{:else if it}
  <Page title={unknown ? it.title : it.message ? it.message.subject || "No subject" : it.text} face={face({ kind: "sender", name: (!bad && from?.name) || undefined, address: from?.address ?? it.title }, square)} line={[unknown ? "" : who, "You asked for this notice"].filter(Boolean).join(". ")} {more} {bar} aside={it.rule === null ? undefined : aside}>
    {#if done}<Result title={did.yours ? "You marked this as done" : "This is done"} text="It is out of your brief. The mail stays in your mailbox." undo={did.back ? { label: "Undo", act: undo } : undefined} />{/if}
    {#if did.wrong}<p class="box look" role="alert">{did.wrong}</p>{/if}
    {#if unknown}<p class="note">No model read this mail, so Iris does not know if it is safe. No link of it opens here.</p>{/if}
    <Origin from={[it.from]} fresh={fresh()} old={doc.failed && !did.wrong} shut={unknown} again={() => void doc.again()} />
  </Page>
{:else}
  <Lost from={doc} name="notice" />
{/if}
