<!-- One change that Iris made: who decided it, its mails, and the way back while there is one. -->
<script lang="ts">
  import { tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { accountFact } from "../../access.svelte.ts";
  import { own, post, type LedgerEntry } from "../../api";
  import { step, things } from "../activity";
  import { changed, inList, mailsOf, more } from "../activity.svelte.ts";
  import { card, facts, mailRow, redoLabel, top, undoLabel } from "../did";
  import { Live, live } from "../load.svelte.ts";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Facts from "../parts/Facts.svelte";
  import Mails from "../parts/Mails.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import { refresh } from "../sources";

  let { id }: { id: string } = $props();
  /** This many mails stand on the page before a press. */
  const ROWS = 12;
  /** The engine takes this many mails in one request. */
  const MOST = 200;

  // The page starts new for each change (App.svelte), so `id` stays the same.
  const [entry, mails] = untrack(() => [live<LedgerEntry>(`ledger/${id}`, 10_000), mailsOf(id)]);
  const e = $derived(entry.data ?? inList(id));
  const row = $derived(e && step(e));
  const all = $derived(mails.data?.messages ?? []);
  let long = $state(false);
  // The step that did the undo. "Do it again" is the undo of that step.
  const by = $derived(e?.undone_by);
  const later = $derived(by ? new Live<LedgerEntry>(`ledger/${by}`) : undefined);
  // It reads after each read of the change, so both answers are of now.
  $effect(() => {
    void entry.reads;
    untrack(() => later?.tick());
  });
  const shown = $derived(long ? all : all.slice(0, ROWS));
  const rest = $derived(shown.length < all.length || !!mails.data?.next);

  // The page asks again, because the Undo can go away without a press: a mail can change again in the mailbox. While Iris
  // works on the change, it asks more often. It reads the mails each time, because the entry can say the same
  // while one more undo of a part starts or ends.
  const works = $derived(!!e && (e.state === "writing" || e.undo_open || later?.data?.undo_open));
  $effect(() => {
    if (!works) return;
    const timer = setInterval(() => document.visibilityState === "visible" && (entry.tick(), mails.tick()), 2000);
    return () => clearInterval(timer);
  });
  const now = $derived(e && [e.state, e.returned, e.undo_open, later?.data?.state].join());
  let was = untrack(() => now);
  $effect(() => {
    if (now === was) return;
    // The change and its undo are two answers. The last one can be of before the end of the other, so both come again.
    if (was) {
      void entry.again();
      void mails.again();
      changed();
      // The things of its mails can be in the brief again, or go from it.
      void refresh();
    }
    was = now;
  });

  // The mails that the person takes for an undo of only some of them.
  const picked = new SvelteSet<string>();
  let picks = $state(false);
  const free = $derived(new Set(all.filter((m) => m.can_undo).map((m) => m.id)));
  const chosen = $derived([...picked].filter((m) => free.has(m)));
  function pick(on: boolean) {
    picked.clear();
    picks = on;
  }

  let busy = $state<"" | "all" | "some" | "again">("");
  let problem = $state("");
  let box = $state<HTMLElement>();
  // A step with no answer. The next reads can show that it started, and then the page knows it.
  let unsure = $state<{ of: "all" | "some" | "again"; left: string[]; says: string }>();
  const started = $derived.by(() => {
    if (!unsure) return false;
    if (unsure.left.length) return unsure.left.every((m) => !free.has(m));
    const thing = unsure.of === "again" ? later?.data : e;
    return !!thing && !thing.can_undo && (thing.undo_open || thing.state === "undone");
  });
  const trouble = $derived(problem || (unsure && !started ? unsure.says : ""));
  /** Undo the change, only some of its mails, or the undo itself. */
  async function undo(what: "all" | "some" | "again") {
    const [thing, of] = what === "again" ? [later!, by!] : [entry, id];
    const only = what === "some" ? chosen : [];
    busy = what;
    problem = "";
    unsure = undefined;
    // The mails that the engine took. A large undo needs more than one request, and a later one can fail.
    let sent = 0;
    try {
      await thing.write(async () => {
        let last: LedgerEntry | undefined;
        do {
          last = await post<LedgerEntry>(`ledger/${of}/undo`, only.length ? { messages: only.slice(sent, sent + MOST) } : {});
          sent = Math.min(sent + MOST, only.length);
        } while (sent < only.length);
        return last;
      });
      change(() => pick(false));
    } catch (err) {
      const status = (err as { status?: number }).status;
      // A 409 is a definite no. With no answer, or with a fault of the engine, the step can have started.
      const lost = status === undefined || status >= 500;
      const others = `the other ${(only.length - sent).toLocaleString("en-US")}`;
      const part = sent && `Iris undoes this for ${things(sent, "mail")}.`;
      await mails.again();
      if (!lost) problem = part ? `${part} It did not start for ${others}. ${own(err)}` : `Iris did not do this. ${own(err)}`;
      else {
        unsure = { of: what, left: only.slice(sent), says: part ? `${part} It does not know if it started for ${others}.` : "Iris does not know if this started. The page shows the change as it is now." };
        if (started) change(() => pick(false));
      }
    }
    void mails.again();
    busy = "";
    // The button can be gone now. The keyboard goes on at the card.
    await tick();
    if (document.activeElement === document.body) box?.focus({ preventScroll: true });
  }
  const back = $derived.by(() => {
    if (!e || picks) return undefined;
    if (e.can_undo) return { label: undoLabel(e), act: () => void undo("all"), busy: busy === "all" ? "Undoing" : "" };
    const label = redoLabel(e, later?.data);
    return label ? { label, act: () => void undo("again"), busy: busy === "again" ? "Starting" : "" } : undefined;
  });
  const bar = $derived(
    picks
      ? {
          no: { label: "Cancel", act: () => pick(false) },
          main: { label: chosen.length > 1 ? `Undo ${chosen.length.toLocaleString("en-US")} mails` : "Undo 1 mail", tone: "go" as const, icon: "undo" as const, off: !chosen.length, busy: busy === "some" ? "Undoing" : "", act: () => void (chosen.length && undo("some")) },
          tell: chosen.length ? "The other mails stay as they are." : "Choose the mails that go back.",
        }
      : undefined,
  );
</script>

{#snippet aside()}{#if e}<Facts facts={[...facts(e).map(({ name, value, opens }) => ({ name, value, act: opens ? () => open(opens) : undefined })), ...accountFact(e.account, e.account_removed)]} />{/if}{/snippet}

{#if e && row}
  {@const { title, text } = card(e, later?.data)}
  <Page title={row.title} face={row.face} line={top(e)} {bar} {aside}>
    {#if e.why && !e.undo_of}<p class="lead">{e.why}</p>{/if}
    <div tabindex="-1" bind:this={box}>
      <Result {title} {text} undo={back}>
        {#if trouble}<span role="alert">{trouble}</span>{/if}
      </Result>
    </div>
    {#if all.length || mails.error}
      <div class="head">
        <h2 class="voice">{e.messages === 1 ? "The mail" : "The mails"}</h2>
        {#if !picks && free.size > 1}<Btn label="Undo only some" tiny act={() => pick(true)} />{/if}
      </div>
    {/if}
    {#if all.length}
      <Mails rows={shown.map((m) => mailRow(m))} act={picks ? (m) => void (picked.delete(m) || picked.add(m)) : (m) => open(m)} picked={picks ? picked : undefined} can={(m) => free.has(m)} />
      {#if rest}<p class="more"><Btn label={long || mails.data?.next ? "Show more" : `Show all ${all.length.toLocaleString("en-US")}`} tiny act={() => (long ? void more(mails) : (long = true))} /></p>{/if}
    {/if}
    {#if mails.error}<p class="note" role="alert">Iris could not read the mails of this change. {mails.error}</p><p class="more"><Btn label="Try again" tiny act={() => void mails.again()} /></p>{/if}
  </Page>
{:else if entry.ready}
  <Page title={entry.status === 404 ? "Iris does not have this change." : "Iris could not read this change."} voice line={entry.status === 404 ? "" : entry.error}>
    {#if entry.status !== 404}<p class="more"><Btn label="Try again" act={() => void entry.again()} /></p>{/if}
  </Page>
{/if}

<style>
  .head {
    display: flex;
    align-items: end;
    justify-content: space-between;
    gap: 12px;
  }
  .more {
    margin-top: 12px;
  }
  div:focus {
    outline: none;
  }
</style>
