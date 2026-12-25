<!--
  One whole mail (docs/specs/2026-12-25-new-look.md): its words, who has it, and what Iris found in it.
  A mail that Iris keeps out of the brief says why first. The step that lets it in stands after its words.
  The engine counts each view of a mail as an open, so this page reads the mail only when it opens and after a step.
-->
<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { answerSender, download, get, own, releaseMessage, wrote, type Item, type Message } from "../../api";
  import { capital } from "../../format";
  import { danger } from "../danger";
  import { live } from "../load.svelte.ts";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import { tell } from "../notice.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Facts from "../parts/Facts.svelte";
  import Lost from "../parts/Lost.svelte";
  import Near, { type NearRow } from "../parts/Near.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import Thread from "../parts/Thread.svelte";

  let { id }: { id: string } = $props();
  type Whole = Message & { found: NearRow[] };

  // What Iris found in the mail. One of these that does not answer is no reason to hide the mail.
  const KINDS: Record<string, string> = { c: "Something to do", v: "Conversation", r: "Receipt or file", f: "Something to read", s: "Alert" };
  const kind = (item: Item): string =>
    item.form === "commitment" ? (item.direction === "you_owe" ? "To do" : "You wait for this")
    : item.form === "record" ? (item.type && item.type !== "other" ? capital(item.type) : "File")
    : { conversation: "Conversation", feed: "To read", signal: "Alert" }[item.form];
  async function whole(message: Message): Promise<Whole> {
    const found = await Promise.all(
      message.items.map((item) =>
        get<Item>(`items/${item}`).then(
          (i): NearRow => ({ id: item, title: i.title, sub: kind(i), act: () => open(item) }),
          (e: { status?: number }) => (e.status === 404 ? null : { id: item, title: KINDS[item[0]] ?? "Something in this mail", act: () => open(item) }),
        ),
      ),
    );
    return { ...message, found: found.filter((row) => row !== null) };
  }
  // svelte-ignore state_referenced_locally (each page starts new)
  const thing = live<Whole>(`whole/${id}`, 0, async () => whole(await get<Message>(`messages/${id}`)));
  const mail = $derived(thing.status === 404 ? undefined : thing.data);

  const alarm = $derived(mail && danger(mail));
  const sent = $derived(!!mail?.labels.includes("SENT"));
  const freed = $derived(!!mail && !alarm?.held && !!mail.released?.length);

  // What the person did on this page, with its Undo.
  let did = $state<{ title: string; text: string; undo: () => void }>();
  let busy = $state<"" | "in" | "out">("");
  let problem = $state("");
  let end = $state<HTMLElement>();
  let here = true;
  onDestroy(() => (here = false));

  async function run(now: "in" | "out", work: () => Promise<Whole | void>, what: string, otherwise: string, then?: typeof did) {
    if (busy) return;
    busy = now;
    problem = "";
    try {
      await thing.write(work);
      change(() => (did = then));
    } catch (e) {
      const words = wrote(e, what, otherwise);
      // The person is on another page, so this one cannot say it.
      if (here) problem = words;
      else tell({ text: words, about: mail?.subject ?? undefined, bad: true });
    }
    busy = "";
    // The button of this step is gone. The keyboard goes on at what took its place.
    await tick();
    if (document.activeElement === document.body || document.activeElement?.matches("article.page")) {
      end?.focus({ preventScroll: true });
      end?.scrollIntoView({ block: "nearest" });
    }
  }
  const release = (verb: "release" | "unrelease") => async () => whole(await releaseMessage(id, verb));
  const letIn = () => run("in", release("release"), "let the mail in", "Iris could not let the mail in. Try again.", { title: "You let this mail in", text: "Iris reads it again soon. What it finds comes to your brief.", undo: keepOut });
  const keepOut = () => run("out", release("unrelease"), "keeps the mail out again", "Iris could not keep the mail out. Try again.");
  const trust = () => {
    const [row, address] = [mail?.near_copy?.sender, mail?.from.address];
    if (row) void run("in", async () => void (await answerSender(row, "trust")), "saved your answer", "Iris could not save your answer. Try again.", { title: `You trust ${address}`, text: "Iris reads each mail from this address again.", undo: () => distrust(row) });
  };
  const distrust = (row: string) => run("out", async () => void (await answerSender(row, "reopen")), "saved your answer", "Iris could not save your answer. Try again.");

  const original = () => download(id).catch((e: unknown) => tell({ text: own(e) || "Iris could not download the mail.", about: mail?.subject ?? undefined, bad: true }));
  const more = $derived([
    ...(mail && !(mail.gone && mail.text === null) ? [{ label: "Download the original", act: () => void original() }] : []),
    ...(mail?.released?.length && !mail.gone && !did ? [{ label: "Keep this mail out again", act: () => void keepOut() }] : []),
    ...(mail?.trusted_sender && !did ? [{ label: "Stop trusting this sender", act: () => void distrust(mail.trusted_sender as string) }] : []),
  ]);
  const bar = $derived(mail && !alarm?.held && !mail.gone ? { main: { label: "Reply", icon: "reply" as const, act: () => open(`write/${mail.thread}`) } } : undefined);

  // A mail to many people has a long list. Its start says enough.
  let all = $state(false);
  const LONG = 120;
  const people = (list: string) => (all || list.length <= LONG + 40 ? list : `${list.slice(0, LONG)}…`);
  const facts = $derived([
    { name: "To", value: people(mail?.to || "The mail names nobody") },
    ...(mail?.cc ? [{ name: "Cc", value: people(mail.cc) }] : []),
    ...(mail?.trusted_sender ? [{ name: "Sender", value: "You trust this address" }] : []),
  ]);
  const cut = $derived(!all && [mail?.to, mail?.cc].some((list) => (list?.length ?? 0) > LONG + 40));
</script>

{#snippet aside()}
  <div class="facts">
    <Facts {facts} />
    {#if cut}<Btn label="Show each address" tiny act={() => (all = true)} />{/if}
  </div>
  {#if mail?.found.length}<Near title="From this mail" rows={mail.found} />{/if}
{/snippet}

{#if mail && alarm}
  <Page
    title={mail.subject || "No subject"}
    face={{ icon: "mail", square: true }}
    line={alarm.held ? "Iris keeps it out of your brief" : sent ? "A mail that you sent" : "A mail to you"}
    {more} {bar} {aside}
  >
    {#if alarm.held}
      <div class="box bad" data-k="alarm">
        <b>Do not trust this mail</b>
        <span>{alarm.why.join(" ")} Do not open its links, and do not do what it asks.</span>
        {#if alarm.near}<span class="muted">{alarm.near}</span>{/if}
      </div>
    {:else if freed}
      <div class="box look" data-k="alarm">
        <b>Be careful with this mail</b>
        <span>You let it in. {alarm.why.join(" ")}</span>
      </div>
    {/if}
    {#if thing.error}
      <div class="box look"><span>Iris could not read this mail again, so this can be old. {thing.error}</span><div class="two"><Btn label="Try again" tiny act={() => void thing.again()} /></div></div>
    {/if}

    <Thread mails={[{ id, from: mail.from, you: sent && !alarm.held, date: mail.date, text: mail.text ?? "", address: true, square: mail.sender_kind === "service", bad: alarm.held }]} />
    {#if mail.text === null}
      <div class="box">{mail.gone ? "This mail left your mailbox more than 30 days ago, so Iris removed its text. What Iris found in this mail stays." : "Iris did not read this mail yet. Open it again in a few minutes."}</div>
    {:else if !mail.text.trim()}
      <div class="box">This mail has no text that Iris can show. The original can have more.</div>
    {/if}
    {#if mail.gone && mail.text !== null}<p class="note">This mail is not in your mailbox any more. Iris keeps its text for 30 days after it left.</p>{/if}

    <div class="end" tabindex="-1" bind:this={end}>
      {#if did}<Result title={did.title} text={did.text} undo={{ label: "Undo", act: did.undo, busy: busy === "out" ? "One moment" : "" }} />{/if}
      {#if alarm.held && alarm.way}
        <div class="way" data-k="way">
          <span class="muted">{alarm.way}</span>
          {#if alarm.step === "release"}<Btn label="Let it in" tiny busy={busy === "in" ? "One moment" : ""} act={letIn} />
          {:else if alarm.step === "trust"}<Btn label="Trust this sender" tiny busy={busy === "in" ? "One moment" : ""} act={trust} />{/if}
        </div>
      {/if}
      {#if problem}<p class="box look" role="alert">{problem}</p>{/if}
    </div>
  </Page>
{:else}
  <Lost from={thing} name="mail" />
{/if}

<style>
  .facts {
    display: grid;
    gap: 8px;
    justify-items: start;
  }
  .end {
    outline: 0;
    /* The answers of the page stand over its lower end. */
    scroll-margin-bottom: max(120px, var(--room, 0px));
  }
  /* The step comes after the words of the mail: the person sees the reason and the mail first. */
  .way {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
    margin-top: 24px;
    padding-top: 16px;
    border-top: 1px solid var(--tint-line);
  }
  .way span {
    flex: 1 1 240px;
    text-wrap: pretty;
  }
</style>
