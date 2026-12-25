<!-- Something to read (`f-`): a newsletter, or another mail that asks nothing from you. So no sentence has the violet mark. -->
<script lang="ts">
  import { access } from "../../access.svelte.ts";
  import { quiet } from "../../act";
  import { get, type OneSender } from "../../api";
  import { origin, party } from "../../format";
  import { answer, decide, decided, step, takeBack, undecide, type Decided } from "../answer.svelte.ts";
  import { shop } from "../brief";
  import { live } from "../load.svelte.ts";
  import { open } from "../nav.svelte.ts";
  import { by, distrusted, opened, reader, type Origin as Mail } from "../origin";
  import Facts from "../parts/Facts.svelte";
  import Lost from "../parts/Lost.svelte";
  import Near from "../parts/Near.svelte";
  import Origin from "../parts/Origin.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import type { Bar } from "../parts/types";
  import { ago } from "../say";
  import { near, walk } from "../walk.svelte.ts";

  let { id }: { id: string } = $props();
  const mail = reader();
  // svelte-ignore state_referenced_locally (each page starts new)
  const doc = live<Decided & { from: Mail }>(`read:${id}`, 60_000, async () => {
    const it = await decided(id);
    return { ...it, from: await mail(origin(it.item)) };
  });
  const fresh = opened(doc);
  const it = $derived(doc.status === 404 ? undefined : doc.data);
  const item = $derived(it?.item);
  // What else came from here is not a reason to wait: without it the page has less, and it still shows the mail.
  const sender = $derived(item?.publisher?.sender);
  let others = $state.raw<OneSender["letters"]>([]);
  $effect(() => {
    if (sender) void get<OneSender>(`senders/${sender}`).then((s) => (others = s.letters.filter((i) => i.id !== id).slice(0, 3)), () => {});
  });

  // svelte-ignore state_referenced_locally
  const did = step(id, doc);
  /** The page shows an answer at once, also before the engine has it. */
  const done = $derived(did.shows === "goes" || (did.shows !== "back" && item?.status === "skipped"));
  const verb = $derived(item && quiet(item)?.verb);
  const finish = () => verb && answer(id, "Done", doc, () => decide(id, verb));
  /** The way back of the answer that the page shows. */
  const entry = $derived(did.made ? did.made.entry : it?.undo);
  const undo = (entry: string) => takeBack(id, doc, () => undecide(id, entry));

  const bad = $derived(!!it && distrusted(it.from));
  const who = $derived(it && by(it.item.publisher, bad));
  const line = $derived([party(who), ago(item?.published)].filter(Boolean).join(", "));
  const facts = $derived([
    ...(it?.from.mail?.from.address ? [{ name: "From", value: it.from.mail.from.address }] : []),
    ...(item?.account && access.accounts[item.account] ? [{ name: "Account", value: access.accounts[item.account] }] : []),
  ]);
  const bar: Bar | undefined = $derived.by(() => {
    if (verb && !done) return { main: { label: "Done", act: finish } };
    return near(1) ? { main: { label: "Next", act: () => walk(1) } } : undefined;
  });
  const more = $derived(it?.from.mail ? [{ label: "Open the whole mail", act: () => open(it.from.mail?.id ?? "") }] : []);
</script>

{#snippet aside()}
  {#if facts.length}<Facts {facts} />{/if}
  {#if others.length}
    <Near title="More from this sender" rows={others.map((other) => ({ id: other.id, title: other.title, sub: ago(other.published), act: () => open(other.id) }))} />
  {/if}
{/snippet}

{#if it && item}
  <Page title={bad ? "Something to read" : item.title} face={shop(who)} {line} {more} {bar} aside={facts.length || others.length ? aside : undefined}>
    {#if done}
      <Result title={did.yours ? "You marked this as done" : "This is done"} text="You find it in Activity." undo={entry && did.back ? { label: "Undo", act: () => undo(entry) } : undefined} />
    {/if}
    {#if did.wrong}<p class="box look" role="alert">{did.wrong}</p>{/if}
    <Origin from={[it.from]} fresh={fresh()} old={doc.failed && !did.wrong} square again={() => void doc.again()} />
  </Page>
{:else}
  <Lost from={doc} name="mail" />
{/if}
