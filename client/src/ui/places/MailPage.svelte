<!--
  One whole mail (docs/specs/2026-12-25-new-look.md): its words, who has it, and what Iris found in it.
  A mail that Iris keeps out of the brief says why first. The step that lets it in stands after its words.
  The engine counts each view of a mail as an open, so this page reads the mail only when it opens and after a step.
-->
<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { accountFact } from "../../access.svelte.ts";
  import { answerSender, download, get, own, releaseMessage, wrote, type GateAnswer, type Item, type Message } from "../../api";
  import { capital } from "../../format";
  import { danger } from "../danger";
  import { live } from "../load.svelte.ts";
  import { firm } from "../mail";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import { tell } from "../notice.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Came, { came } from "../parts/Came.svelte";
  import Facts from "../parts/Facts.svelte";
  import Lost from "../parts/Lost.svelte";
  import Near, { type NearRow } from "../parts/Near.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import Thread from "../parts/Thread.svelte";
  import { refresh } from "../sources";

  let { id }: { id: string } = $props();
  /** `quotes`: the words of this mail that its things come from. */
  type Whole = Message & { found: NearRow[]; quotes: string[] };

  // What Iris found in the mail. One of these that does not answer is no reason to hide the mail.
  const KINDS: Record<string, string> = { c: "Something to do", v: "Conversation", r: "Receipt or file", f: "Something to read", s: "Alert" };
  const kind = (item: Item): string =>
    item.form === "commitment" ? (item.direction === "you_owe" ? "To do" : "You wait for this")
    : item.form === "record" ? (item.type && item.type !== "other" ? capital(item.type) : "File")
    : { conversation: "Conversation", feed: "To read", signal: "Alert" }[item.form];
  async function whole(message: Message): Promise<Whole> {
    const quotes: string[] = [];
    const found = await Promise.all(
      message.items.map((item) =>
        get<Item>(`items/${item}`).then(
          (i): NearRow => {
            quotes.push(...i.sources.flatMap((source) => (source.message === message.id && source.quote ? [source.quote] : [])));
            return { id: item, title: i.title, sub: kind(i), act: () => open(item) };
          },
          (e: { status?: number }) => (e.status === 404 ? null : { id: item, title: KINDS[item[0]] ?? "Something in this mail", act: () => open(item) }),
        ),
      ),
    );
    return { ...message, quotes, found: found.filter((row) => row !== null) };
  }
  // svelte-ignore state_referenced_locally (each page starts new)
  const thing = live<Whole>(`whole/${id}`, 0, async () => whole(await get<Message>(`messages/${id}`)));
  // svelte-ignore state_referenced_locally
  const files = live(`messages/${id}/files`, 0, came(id));
  const mail = $derived(thing.status === 404 ? undefined : thing.data);

  const alarm = $derived(mail && danger(mail));
  const sent = $derived(!!mail?.labels.includes("SENT"));
  const freed = $derived(!!mail && !alarm?.held && !!mail.released?.length);

  // What the person did on this page, with its Undo. `refused`: why the engine cannot undo it any more.
  let did = $state<{ step: "release" | "trust"; undo?: () => void; refused?: string }>();
  let busy = $state<"" | "in" | "out">("");
  let pressed = $state<"release" | "trust" | "look">();
  let problem = $state("");
  let end = $state<HTMLElement>();
  let here = true;
  onDestroy(() => (here = false));

  /** Do `step`, or with `undo` missing take it back. `did` shows the last step, so only the end of that one takes it away. `mine`: this press did it, so its Undo is here. */
  async function run(step: "release" | "trust", work: () => Promise<Whole | void>, what: string, otherwise: string, undo?: () => void, mine = () => true) {
    if (busy) return;
    busy = undo ? "in" : "out";
    pressed = step;
    problem = "";
    try {
      await thing.write(work);
      change(() => (did = undo ? { step, undo: mine() ? undo : undefined } : did?.step === step ? undefined : did));
    } catch (e) {
      const words = wrote(e, what, otherwise);
      const status = (e as { status?: number }).status ?? 0;
      // The person is on another page, so this one cannot say it.
      if (here && !undo && did?.step === step && status >= 400 && status < 500) change(() => (did = { step, refused: words }));
      else if (here) problem = words;
      else tell({ text: words, about: mail?.subject ?? undefined, bad: true });
    }
    // What the mail holds comes to the brief, or leaves it.
    void refresh();
    // Iris gives no file of a mail that it keeps out.
    void files.again();
    busy = "";
    await follow();
  }
  /** The button of this step is gone. The keyboard goes on at what took its place. */
  async function follow() {
    await tick();
    if (document.activeElement === document.body || document.activeElement?.matches("article.page")) {
      end?.focus({ preventScroll: true });
      end?.scrollIntoView({ block: "nearest" });
    }
  }
  const release = (verb: "release" | "unrelease") => async () => whole(await releaseMessage(id, verb));
  const letIn = () => run("release", release("release"), "let the mail in", "Iris could not let the mail in. Try again.", keepOut);
  const keepOut = () => run("release", release("unrelease"), "keeps the mail out again", "Iris could not keep the mail out. Try again.");
  const trust = () => {
    const row = mail?.near_copy?.sender;
    let made: GateAnswer | undefined;
    // Another window can have given the trust before this press. Then its end is under More.
    if (row) void run("trust", async () => void (made = await answerSender(row, "trust")), "saved your answer", "Iris could not save your answer. Try again.", () => void distrust(row, made?.decision), () => made?.changed !== false);
  };
  /** Iris works on the mail now, so the page can be old. */
  async function look() {
    if (busy) return;
    [busy, pressed] = ["in", "look"];
    // The files show when they come. A step on the mail does not wait for them.
    void files.again();
    await thing.again();
    busy = "";
    await follow();
  }
  const steps = { release: () => void letIn(), trust, look: () => void look() };
  const result = $derived.by(() => {
    if (!did) return undefined;
    const title = did.step === "trust" ? `You trust ${mail?.from.address}` : alarm?.held ? "You said that it is honest" : "You let this mail in";
    const text = did.step === "trust" ? "Iris reads each mail from this address again." : alarm?.held ? "" : "Iris reads it again soon. What it finds comes to your brief.";
    return { title, text: did.refused ?? [text, alarm?.held && "Iris still keeps this mail out for its other reasons."].filter(Boolean).join(" ") };
  });
  /** `number`: the trust that this page gave. Without it, the person ends the trust, whoever gave it. */
  const distrust = (row: string, number?: number | null) => run("trust", async () => void (await answerSender(row, "reopen", "trusted", number)), "saved your answer", "Iris could not save your answer. Try again.");

  const original = () => download(id).catch((e: unknown) => tell({ text: own(e) || "Iris could not download the mail.", about: mail?.subject ?? undefined, bad: true }));
  /** The card on the page has the way back of this step, so More does not have it too. */
  const undoes = (step: "release" | "trust") => did?.step === step && !!did.undo;
  const more = $derived([
    ...(mail && !(mail.gone && mail.text === null) ? [{ label: "Download the original", act: () => void original() }] : []),
    ...(mail?.released?.length && !mail.gone && !undoes("release") ? [{ label: alarm?.held ? "Put the reasons back" : "Keep this mail out again", act: () => void keepOut() }] : []),
    ...(mail?.trusted_sender && !undoes("trust") ? [{ label: "Stop trusting this sender", act: () => void distrust(mail.trusted_sender as string) }] : []),
  ]);
  const bar = $derived(mail && !alarm?.held && !mail.gone ? { main: { label: "Reply", icon: "reply" as const, act: () => open(`write/${mail.thread}`) } } : undefined);

  // A mail to many people has a long list. Its start says enough.
  let all = $state(false);
  const LONG = 120;
  const people = (list: string) => (all || list.length <= LONG + 40 ? list : `${list.slice(0, LONG)}…`);
  const lists = $derived([
    { name: "To", value: people(mail?.to || "The mail names nobody") },
    ...(mail?.cc ? [{ name: "Cc", value: people(mail.cc) }] : []),
  ]);
  const rest = $derived([
    ...(mail?.trusted_sender ? [{ name: "Sender", value: "You trust this address" }] : []),
    ...accountFact(mail?.account),
  ]);
  const cut = $derived(!all && [mail?.to, mail?.cc].some((list) => (list?.length ?? 0) > LONG + 40));
</script>

{#snippet aside()}
  <div class="facts">
    <Facts facts={lists} />
    {#if cut}<Btn label="Show each address" tiny act={() => (all = true)} />{/if}
    {#if rest.length}<Facts facts={rest} />{/if}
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
      <div class="box {alarm.waits ? "look" : "bad"}" data-k="alarm">
        <b>{alarm.waits ? "Iris checks this mail" : "Do not trust this mail"}</b>
        <span>{alarm.why.join(" ")} {alarm.waits ? "They stay closed until Iris knows that they are safe." : "Do not open its links, and do not do what it asks."}</span>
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

    <!-- The day when the mail came. The sender chooses the other date, so it is never here. -->
    <Thread mails={[{ id, from: mail.from, you: sent && !alarm.held, date: mail.received, text: mail.text ?? "", quotes: mail.quotes, address: true, square: firm(mail), bad: alarm.held }]} />
    {#if mail.text === null}
      <div class="box">{mail.gone ? "This mail left your mailbox more than 30 days ago, so Iris removed its text. What Iris found in this mail stays." : "Iris did not read this mail yet. Open it again in a few minutes."}</div>
    {:else if !mail.text.trim()}
      <div class="box">This mail has no text that Iris can show. The original can have more.</div>
    {/if}
    {#if mail.gone && mail.text !== null}<p class="note">This mail is not in your mailbox any more. Iris keeps its text for 30 days after it left.</p>{/if}
    <Came {id} from={files} held={alarm.held} unread={mail.text === null} />

    <div class="end" tabindex="-1" bind:this={end}>
      {#if did && result}<Result {...result} undo={did.undo && { label: "Undo", act: did.undo, busy: busy === "out" ? "One moment" : "" }} />{/if}
      {#if alarm.ways.length}
        <div class="ways" data-k="way">
          {#each alarm.ways as { text, step, label } (text)}
            <div class="way">
              <span class="muted">{text}</span>
              {#if step && label}<Btn {label} tiny busy={busy === "in" && pressed === step ? "One moment" : ""} act={steps[step]} />{/if}
            </div>
          {/each}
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
    gap: 12px;
    justify-items: start;
  }
  .end {
    outline: 0;
  }
  /* The step comes after the words of the mail: the person sees the reason and the mail first. */
  .ways {
    margin-top: 24px;
    border-top: 1px solid var(--tint-line);
  }
  .way {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
    padding-top: 16px;
  }
  .way span {
    flex: 1 1 240px;
    text-wrap: pretty;
  }
</style>
