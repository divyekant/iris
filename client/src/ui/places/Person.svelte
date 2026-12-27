<!-- A sender that you do not know (`p-`): Accept lets the sender into the brief, and Ignore keeps the sender out. -->
<script lang="ts">
  import { answerSender, get, type OneSender } from "../../api";
  import { answer, bring, later, step, takeBack } from "../answer.svelte.ts";
  import { find, from } from "../brief";
  import { addPage } from "../../format";
  import { live } from "../load.svelte.ts";
  import { face } from "../mail";
  import { open } from "../nav.svelte.ts";
  import { opened, reader, type Origin as Mail } from "../origin";
  import Facts from "../parts/Facts.svelte";
  import Lost from "../parts/Lost.svelte";
  import Near from "../parts/Near.svelte";
  import Origin from "../parts/Origin.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import type { Bar } from "../parts/types";
  import { ago, backOn } from "../say";
  import { known, source } from "../sources";
  import { near, walk } from "../walk.svelte.ts";

  let { id }: { id: string } = $props();
  const read = reader();
  // svelte-ignore state_referenced_locally (each page starts new)
  const doc = live<OneSender & { from: Mail[] }>(`sender:${id}`, 60_000, async () => {
    const it = await get<OneSender>(`senders/${id}`);
    return { ...it, from: await Promise.all(it.mails.map(read)) };
  });
  const fresh = opened(doc);
  const it = $derived(doc.status === 404 ? undefined : doc.data);
  const brief = source("brief");

  // svelte-ignore state_referenced_locally
  const did = step(id, doc);
  /** You take back the trust in a sender that Iris held. Then Iris holds the sender again, and asks nothing. */
  const freed = $derived(did.shows === "back" && it?.answer === "trusted");
  /** Your answer is taken back, and the next read failed. Iris can know the person now, and then there is no question. So the page asks nothing before it can read again. */
  const unsure = $derived(did.shows === "back" && did.late);
  /** The answer of the person, at once, also before the engine has it. */
  const said = $derived(did.as ? did.as.is : did.shows === "back" ? (freed || unsure ? null : "waiting") : it?.away?.until ? "later" : it?.answer);
  const day = $derived((did.as ? did.as.day : it?.away?.until) ?? "");
  /** Your yes: at the gate, or to a mail that Iris held. */
  const yes = $derived(said === "accepted" || said === "trusted");
  function say(verb: "accept" | "decline") {
    const yes = verb === "accept";
    answer(id, yes ? "Accepted" : "Ignored", doc, () => answerSender(id, verb, "waiting"), "done", { is: yes ? "accepted" : "declined" });
  }
  function wait(day: string) {
    // A read can end before the engine gets this. The answer is about what the page shows now, at the press.
    const seen = it?.newest ? [it.newest] : [];
    answer(id, backOn(day), doc, () => later(id, day, seen), "later", { is: "later", day });
  }
  /** The decision that set the sender aside, as the page shows it: another window can have set another day since then. */
  const record = $derived(did.made ? did.made.record : it?.away?.record);
  /** The number of the answer that the page shows: another window can have given the same one again since then. */
  const decision = $derived(did.made ? did.made.decision : it?.decision);
  function undo() {
    // What the page shows changes with the press, so take both now.
    const [is, mark, number] = [said, record, decision];
    takeBack(id, doc, () => (is === "accepted" || is === "declined" || is === "trusted" ? answerSender(id, "reopen", is, number) : bring(id, mark ?? undefined)));
  }

  // The address of a person that you know, with another name behind it, is not that person yet.
  const twin = $derived(it?.known_as ?? "");
  /** The sender chose the name, and it can be a company. So a sentence of Iris does not use it: the title has it. */
  const one = $derived(twin || !it?.name ? "this address" : "this sender");
  const title = $derived((!twin && it?.name) || (it?.address ?? ""));
  const line = $derived(
    // The card says your answer, so this line says who it is.
    yes || said === "declined" ? (title === it?.address ? "" : it?.address)
    : freed || it?.kind === "hostile" ? "Iris keeps this address out of your brief" : it?.kind === "person" && !unsure ? "You know this person" : it?.kind === "service" ? "A company or a service"
    : unsure ? "" : twin ? "A new address" : "A new sender",
  );
  const chip = $derived(said === "waiting" && it ? find(known(), [id])?.chip : undefined);
  const draft = $derived(said === "waiting" && it?.items.some((item) => item.ready?.includes("draft")));

  const facts = $derived(!it ? [] : [
    ...(twin ? [{ name: "Name in the mail", value: it.name ?? "" }, { name: "The address that you know", value: twin }] : it.name ? [{ name: "Address", value: it.address }] : []),
    ...(it.first ? [{ name: "First mail", value: ago(it.first) }] : []),
    { name: "Mails", value: it.count.toLocaleString("en-US") },
  ]);
  /** What came from here, the things to read too: one of these can be in a bundle, and then it is not in `items`. */
  const came = $derived(it ? addPage(it.items, it.letters) : []);
  const bar: Bar | undefined = $derived.by(() => {
    if (said !== "waiting") return near(1) ? { main: { label: "Next", act: () => walk(1) } } : undefined;
    return {
      tell: `Accept lets ${one} into your brief. Ignore keeps it out.`,
      no: { label: "Ignore", act: () => say("decline") },
      // With a warning on the page, no answer is the easy one.
      later: { act: wait },
      main: { label: "Accept", tone: twin ? undefined : "go", act: () => say("accept") },
    };
  });
  const ignored = $derived(brief.data?.declined ?? 0);
  const more = $derived(ignored ? [{ label: "Senders that you ignored", note: ignored.toLocaleString("en-US"), act: () => open("ignored") }] : []);
</script>

{#snippet aside()}
  <Facts {facts} />
  {#if yes && came.length}
    <Near title="What came from {one}" rows={came.map((item) => ({ id: item.id, title: item.title, sub: item.ready?.includes("draft") ? "Draft ready" : undefined, act: () => open(item.id) }))} />
  {/if}
{/snippet}

{#if it}
  <Page {title} face={{ ...face(from(it), it.kind === "service"), tone: said === "waiting" ? "new" : undefined }} {line} {chip} {more} {bar} {aside}>
    {#if yes}
      <Result title={said === "trusted" ? `You said that ${one} is safe` : `You accepted ${one}`} text="New mail from {one} comes to your brief." undo={did.back ? { label: "Undo", act: undo } : undefined} />
    {:else if said === "declined"}
      <Result title="You ignored {one}" text="New mail from {one} stays out of your brief. The sender does not see that." undo={did.back ? { label: "Undo", act: undo } : undefined} />
    {:else if said === "later"}
      <Result title={backOn(day)} text="Until then, {one} is under “Later” at the end of your brief." undo={did.brings && record ? { label: "Bring it back", act: undo } : undefined} />
    {/if}
    {#if did.wrong}<p class="box look" role="alert">{did.wrong}</p>{/if}
    {#if twin && !yes && said !== "declined"}
      <div class="box look"><b>Look at the address</b><span>You know a person with this name at {twin}. This is a new address. Accept it only if you know that it is the same person.</span></div>
    {/if}
    <Origin from={it.from} fresh={fresh()} old={doc.failed && !did.wrong} items={came} again={() => void doc.again()} />
    {#if draft}<p class="note">Iris wrote an answer in your style. You see it when you accept {one}.</p>{/if}
  </Page>
{:else}
  <Lost from={doc} name="sender" />
{/if}
