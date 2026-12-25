<!-- A login code (large, to copy with one press) or an alert (`s-`). -->
<script lang="ts">
  import { access } from "../../access.svelte.ts";
  import { quiet } from "../../act";
  import { watch } from "../../clock";
  import { liveCode, origin, party } from "../../format";
  import { answer, decide, decided, step, takeBack, undecide, type Decided } from "../answer.svelte.ts";
  import { shop } from "../brief";
  import { copied, copy, digits } from "../copied.svelte.ts";
  import { live } from "../load.svelte.ts";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import { by, distrusted, opened, reader, type Origin as Mail } from "../origin";
  import Facts from "../parts/Facts.svelte";
  import Lost from "../parts/Lost.svelte";
  import Origin from "../parts/Origin.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import type { Bar } from "../parts/types";
  import { agoAt, clockTime } from "../say";
  import { near, walk } from "../walk.svelte.ts";

  let { id }: { id: string } = $props();
  const mail = reader();
  // svelte-ignore state_referenced_locally (each page starts new)
  const doc = live<Decided & { from: Mail }>(`signal:${id}`, 60_000, async () => {
    const it = await decided(id);
    return { ...it, from: await mail(origin(it.item)) };
  });
  const fresh = opened(doc);
  const it = $derived(doc.status === 404 ? undefined : doc.data);
  const item = $derived(it?.item);

  let now = $state.raw(new Date());
  // The timers of a computer that slept are late. A new answer of the engine brings the time of now too.
  $effect(() => void (doc.since && (now = new Date())));
  $effect(() => watch(item?.expires ?? "", (time) => change(() => (now = time))));

  // svelte-ignore state_referenced_locally
  const did = step(id, doc);
  /** The page shows an answer at once, also before the engine has it. */
  const done = $derived(did.shows === "goes" || (did.shows !== "back" && item?.status === "dismissed"));
  const code = $derived(item && !done && liveCode(item, now) ? (item.code ?? "") : "");
  const over = $derived(!!item?.code && !done && !code);
  const verb = $derived(item && !over && quiet(item)?.verb);

  const finish = () => verb && answer(id, "Done", doc, () => decide(id, verb));
  /** The way back of the answer that the page shows. */
  const entry = $derived(did.made ? did.made.entry : it?.undo);
  const undo = (entry: string) => takeBack(id, doc, () => undecide(id, entry));

  const bad = $derived(!!it && distrusted(it.from));
  const who = $derived(it && by(it.item.issuer, bad));
  // The sender of a mail that Iris does not trust can put a false name in the title.
  const name = $derived(bad ? (item?.code ? "A login code" : "An alert") : item?.code && who?.name ? `${who.name} code` : (item?.title ?? ""));
  const when = $derived(it?.from.mail?.received ?? it?.from.mail?.date ?? item?.created);
  const line = $derived([party(who), agoAt(when, now)].filter(Boolean).join(", "));
  const facts = $derived([
    ...(item?.account && access.accounts[item.account] ? [{ name: "Account", value: access.accounts[item.account] }] : []),
    ...(it?.from.mail?.from.address ? [{ name: "From", value: it.from.mail.from.address }] : []),
  ]);
  const seen = $derived(copied(code));
  const bar: Bar | undefined = $derived.by(() => {
    if (!verb || done) return near(1) ? { main: { label: "Next", act: () => walk(1) } } : undefined;
    const end = { label: "Done", act: finish };
    if (!code) return { main: { ...end, tone: "go" } };
    // The buttons keep their places. After the copy, Done is the next step.
    const label = { now: "Copied", before: "Copy it again", "": "Copy the code" }[seen];
    return { no: { ...end, tone: seen ? "go" : undefined }, main: { label, local: true, icon: seen === "now" ? "tick" : "copy", tone: seen ? undefined : "go", act: () => void copy(code) } };
  });
  const more = $derived(it?.from.mail ? [{ label: "Open the whole mail", act: () => open(it.from.mail?.id ?? "") }] : []);
</script>

{#snippet aside()}<Facts {facts} />{/snippet}

{#if it && item}
  <Page title={name} face={shop(who)} {line} {more} {bar} aside={facts.length ? aside : undefined}>
    {#if done}
      <Result title={did.yours ? "You marked this as done" : "This is done"} text="You find it in Activity." undo={entry && did.back ? { label: "Undo", act: () => undo(entry) } : undefined} />
    {:else if code}
      <p class="digits" data-k="digits">{digits(code)}</p>
      {#if item.expires}<p class="note">It ends at {clockTime(item.expires)}. Then it leaves your brief by itself.</p>{/if}
    {:else if over}
      <div class="box" role="status"><b>This code is over</b><span>If you still need one, ask {party(who) || "the sender"} for a new code.</span></div>
    {/if}
    {#if did.wrong}<p class="box look" role="alert">{did.wrong}</p>{/if}
    <Origin from={[it.from]} fresh={fresh()} old={doc.failed && !did.wrong} items={[item]} square plain again={() => void doc.again()} />
  </Page>
{:else}
  <Lost from={doc} name={item?.code ? "code" : "alert"} />
{/if}

<style>
  .digits {
    margin-top: 16px;
    overflow-wrap: anywhere;
    font-family: var(--font-family-mono);
    font-size: var(--font-size-6);
    font-weight: 600;
    line-height: 1.2;
    letter-spacing: 0.04em;
  }
</style>
