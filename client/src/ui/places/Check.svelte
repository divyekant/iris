<!-- The changes that Iris could not confirm: the mails to look at, the way to them at Gmail, and "I looked at it". -->
<script lang="ts">
  import { untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { get, own, post, type LedgerEntry, type LedgerUnknown } from "../../api";
  import { things } from "../activity";
  import { brief } from "../activity.svelte.ts";
  import { doubt, unsureRow } from "../did";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Mails from "../parts/Mails.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import Way from "../parts/Way.svelte";
  import { reopen, settle } from "../settled.svelte.ts";
  import { near, walk } from "../walk.svelte.ts";

  /** The page shows this many changes, and this many mails of each one, before a press. */
  const [CHANGES, ROWS] = [5, 12];
  const now = brief();
  // The engine still sends what the person looked at until the next read.
  const seen = new SvelteSet<string>();
  const unsure = $derived(now.data?.unconfirmed);
  const ids = $derived((unsure?.entries ?? []).filter((id) => !seen.has(id)));
  const waiting = $derived(unsure?.waiting ?? 0);
  // The brief names 200 changes at most. This many older ones come after the answers, each with one mail or more.
  const older = $derived(unsure?.more ?? 0);
  // Iris still checks, or the older changes come next, and nothing else stands on the page: it reads again until they are
  // there. With mails on the page it does not, because the next ones would move them.
  const watch = $derived(waiting + older > 0 && !ids.length);
  $effect(() => {
    if (!watch) return;
    const timer = setInterval(() => document.visibilityState === "visible" && now.tick(), 10_000);
    return () => clearInterval(timer);
  });
  let most = $state(CHANGES);

  type Part = { entry: LedgerEntry; mails: LedgerUnknown };
  let parts = $state.raw<Record<string, Part>>({});
  let problem = $state("");
  const missing = $derived(ids.slice(0, most).filter((id) => !parts[id]).join());
  async function read(list: string[]) {
    problem = "";
    // Each change stands alone: one that Iris cannot read does not hide the others.
    const got = await Promise.allSettled(list.map(async (id): Promise<[string, Part]> => {
      const [entry, mails] = await Promise.all([get<LedgerEntry>(`ledger/${id}`), get<LedgerUnknown>(`ledger/${id}/unknown?limit=${ROWS}`)]);
      return [id, { entry, mails }];
    }));
    parts = { ...parts, ...Object.fromEntries(got.flatMap((g) => (g.status === "fulfilled" ? [g.value] : []))) };
    const bad = got.find((g) => g.status === "rejected");
    if (bad) problem = own(bad.reason) || "Iris does not answer now.";
  }
  $effect(() => void (missing && read(missing.split(","))));
  let reads = $state("");
  /** Read the next mails to check of one change. */
  async function next(id: string) {
    const { entry, mails } = parts[id];
    reads = id;
    try {
      const got = await get<LedgerUnknown>(`ledger/${id}/unknown?limit=${ROWS}&after=${mails.next}`);
      parts = { ...parts, [id]: { entry, mails: { messages: [...mails.messages, ...got.messages], next: got.next } } };
      problem = "";
    } catch (err) {
      problem = own(err) || "Iris does not answer now.";
    }
    reads = "";
  }

  /** The mails that wait, as the brief counts them, without those that the person looked at since that read. */
  const looks = $derived((unsure?.entries ?? []).filter((id) => seen.has(id)).reduce((all, id) => all + (parts[id]?.entry.unknown ?? 0), 0));
  const count = $derived(waiting + older + (ids.length ? Math.max(ids.length, (unsure?.messages ?? 0) - looks) : 0));
  // One mail: its way to Gmail is the next step of the page.
  const only = $derived(count === 1 && ids.length === 1 ? parts[ids[0]]?.mails.messages.map((m) => unsureRow(m))[0]?.href : undefined);

  let busy = $state(false);
  let failed = $state("");
  async function looked() {
    // Only what stood on the page. The next changes come after it.
    const entries = ids.slice(0, most).filter((id) => parts[id]);
    const done = () => change(() => entries.forEach((id) => seen.add(id)));
    busy = true;
    failed = "";
    const work = now.write(async () => {
      await post("ledger/unconfirmed/dismiss", { entries });
      done();
    });
    // With nothing left to check, the row in the brief is answered. It stays at its place until the person leaves the page.
    if (mine >= count) settle("check", "You looked at it", "done", work);
    try {
      await work;
    } catch (err) {
      // The answer can get lost after the engine stored it. The brief that was read after it knows.
      if (!now.error && now.data?.unconfirmed && !entries.some((id) => now.data!.unconfirmed!.entries.includes(id))) done();
      else failed = ((err as { status?: number }).status && own(err)) || "Iris does not know if this is stored.";
    }
    busy = false;
  }
  // The answer is only for what the person saw. When another change waits, also one that came during the answer, the row asks again.
  $effect(() => {
    if (count && !busy) untrack(() => reopen("check"));
  });
  // The answer is for each mail of the changes on the page, and the button names them. Other changes can wait behind them, and
  // a change can have more mails than the page shows.
  const part = $derived(ids.slice(0, most).flatMap((id) => parts[id] ?? []));
  const mine = $derived(part.reduce((n, p) => n + (p.entry.unknown ?? 0), 0));
  const label = $derived.by(() => {
    const n = mine.toLocaleString("en-US");
    if (mine < count) return mine === 1 ? "I looked at this one" : `I looked at these ${n}`;
    return part.some((p) => p.mails.next) ? `I looked at all ${n}` : `I looked at ${count === 1 ? "it" : "them"}`;
  });
  const ok = $derived({ label, act: () => void looked(), busy: busy ? "Storing" : "" });
  const bar = $derived(!ids.some((id) => parts[id]) ? undefined : { ...(only ? { no: ok, main: { label: "Open it in Gmail", act: () => {}, href: only, tone: "go" as const } } : { main: { ...ok, tone: "go" as const } }), tell: failed });
</script>

{#if count}
  <Page title="Check {things(count, 'mail')} in your mailbox" face={{ text: "!", square: true, tone: "fix" }} line="Iris needs you" {bar}>
    {#each ids.slice(0, most) as id (id)}
      {@const part = parts[id]}
      {#if part}
        <section>
          <p class="lead">{doubt(part.entry, part.mails.messages.some((m) => m.gmail))}</p>
          <Mails rows={part.mails.messages.map((m) => ({ ...unsureRow(m), ...(only && { href: undefined }) }))} act={(m) => open(m)} />
          <p class="more">
            {#if part.mails.next}<Btn label="Show more" tiny busy={reads === id ? "Reading" : ""} act={() => void next(id)} />{/if}
            <Way label="See the change" act={() => open(id)} />
          </p>
        </section>
      {/if}
    {/each}
    {#if ids.length > most}<p class="more"><Btn label="Show more" tiny act={() => (most += CHANGES)} /></p>{/if}
    {#if older && !ids.length}
      {#if now.error}
        <p class="note" role="alert">Iris could not read the older changes. {now.error}</p>
        <p class="more"><Btn label="Try again" tiny act={() => void now.again()} /></p>
      {:else}<p class="lead" role="status">The older changes come now.</p>{/if}
    {/if}
    {#if waiting}<p class="lead">Iris still checks {things(waiting, "mail")}. You can say that you looked at {waiting === 1 ? "it" : "them"} when the check ends.</p>{/if}
    {#if problem}<p class="note" role="alert">Iris could not read each change. {problem}</p>{/if}
    {#if problem && missing}<p class="more"><Btn label="Try again" tiny act={() => void read(missing.split(","))} /></p>{/if}
  </Page>
{:else if seen.size}
  <Page title="You checked your mailbox" face={{ text: "!", square: true }} line="Iris could not confirm a change" bar={near(1) ? { main: { label: "Next", act: () => walk(1) } } : undefined}><Result title="You looked at it" text="It is not in your brief any more. You find the change in Activity." /></Page>
{:else if now.data}
  <Page title="Nothing to check." voice line="Iris confirmed each change." />
{:else if now.ready}
  <Page title="Iris could not read this." voice line={now.error}><p class="more"><Btn label="Try again" act={() => void now.again()} /></p></Page>
{/if}

<style>
  section + section {
    margin-top: 32px;
  }
  .more {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    margin-top: 12px;
  }
</style>
