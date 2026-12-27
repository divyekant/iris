<!-- One account: how its copy goes, what it needs from you, and the way to remove it. -->
<script lang="ts" module>
  import type { Account } from "../../../api";

  // The accounts that you removed in this window. The engine does not give them any more, and the page must still say what happened.
  // `key` names one removal: the engine can give the number to a new account later.
  // `unsure`: at this `moment`, no answer said if the removal runs. `lost`: there was no answer at all.
  const removed: Record<string, { account: Account; key: string; unsure?: { at: number; lost: boolean } }> = $state({});
  let count = 0;
</script>

<script lang="ts">
  import { postStatus, silence, wrote, type Status } from "../../../api";
  import { accountNames, signIn } from "../../../format";
  import { host, lead, line, todo } from "../../accounts";
  import { held, hold, unhold } from "../../hold.svelte.ts";
  import { live, moment } from "../../load.svelte.ts";
  import { open } from "../../nav.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Command from "../../parts/Command.svelte";
  import Facts, { type Fact } from "../../parts/Facts.svelte";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import Track from "../../parts/Track.svelte";
  import Way from "../../parts/Way.svelte";
  import { agoAt } from "../../say";
  import { copies } from "../../settings";
  import Lost from "./Lost.svelte";

  let { id }: { id: string } = $props();
  const status = live<Status>("status", 10_000);
  // svelte-ignore state_referenced_locally
  const number = Number(id.split("/")[1]);

  const accounts = $derived(status.data?.accounts ?? []);
  const now = $derived(accounts.find((a) => a.id === number));
  const account = $derived(now ?? removed[number]?.account);
  const step = $derived(removed[number] && held(removed[number].key));
  // Only a status that has the account no more says that it is gone: the engine can answer while its delete runs.
  // After the step, an account that the engine does not remove is a new one with this number, if the status is new.
  const phase = $derived(
    !now ? "gone" : step?.state === "waits" ? "waits" : now.state === "removing" || step?.state === "runs" || (step?.state === "done" && status.error) ? "going" : "",
  );
  const doubt = $derived(!phase && now?.address === removed[number]?.account.address ? removed[number]?.unsure : undefined);
  // The last look is from before the doubt.
  const blind = $derived(!!doubt && status.since <= doubt.at);
  // A failure inside the engine (5xx) ended the request, and the state of the account says if the delete goes on. A request
  // with no answer can still start, so the doubt stays. You can remove the account again: the engine checks the address, and
  // a second removal goes on where the first one is.
  const unsure = $derived(blind || !!doubt?.lost);
  const needs = $derived(!phase && now ? todo(now) : undefined);
  // An older engine counts only the mails of all accounts together.
  const mails = $derived(phase ? undefined : (now?.messages ?? (accounts.length === 1 ? status.data?.messages : undefined)));
  const n = (count: number) => count.toLocaleString("en-US");
  const facts = $derived<Fact[]>([
    ...(mails ? [{ name: "Mails that Iris copied", value: now && copies(now) === "first" && mails.total ? `${n(mails.fetched)} of ${n(mails.total)}` : n(mails.fetched) }] : []),
    ...(!phase && now?.last_sync?.ended && copies(now) !== "first" ? [{ name: copies(now) === "failed" ? "Last try" : "Last copy", value: agoAt(now.last_sync.ended) }] : []),
  ]);

  let asks = $state(false);
  function remove(a: Account) {
    asks = false;
    const key = `account/${number}/${++count}`;
    removed[number] = { account: $state.snapshot(a) as Account, key };
    void hold(
      key,
      async () => {
        // Not in the queue of the status: the engine answers after the delete of the mail, and the page must go on until then.
        try {
          // Each page takes the names of the accounts from this answer too. It is null when a newer status came first.
          const after = await postStatus(`accounts/${number}/remove`, { address: a.address });
          // The answer has the accounts of now. So a read that fails after it changes nothing.
          if (after) await status.write(async () => after);
        } catch (e) {
          if (silence(e) || ((e as { status?: number }).status ?? 0) >= 500) removed[number].unsure = { at: moment(), lost: silence(e) };
          throw e;
        } finally {
          await status.again();
        }
      },
      (e) => wrote(e, "removed this account", "Iris could not remove this account. Try again."),
    );
  }
</script>

{#snippet aside()}<Facts {facts} />{/snippet}

{#if account && status.data}
  <Page
    title={account.address}
    face={{ icon: "mail", square: true }}
    line={line(account, accountNames(accounts)[`a-${number}`])}
    more={phase || asks || blind ? [] : [{ label: "Remove this account", note: "Your mailbox stays", act: () => (asks = true) }]}
    bar={asks && !phase
      ? {
          ask: {
            title: `Remove ${account.address}?`,
            text: `Iris deletes the mail of this account from this machine, and the files of its jobs. What waits for this account does not happen. The mailbox at ${host(account)} does not change. The record of what you and Iris did stays: drafts, the reasons of changes, the events and notes of jobs, and the titles of topics that you decided. It can hold words of this mail. Backups keep their copy. You can add the account again later.`,
            no: { label: "Keep it", act: () => (asks = false) },
            yes: { label: "Remove it", tone: "danger", act: () => remove(account) },
          },
        }
      : undefined}
    aside={facts.length ? aside : undefined}
  >
    {#if phase !== "gone"}<Lost of={status} what="this account" />{/if}
    {#if phase === "gone"}
      <Result title="You removed this account" text="Iris deleted its mail from this machine. The mailbox at {host(account)} did not change." />
    {:else if phase === "waits"}
      <Result title="Iris removes this account" text="It deletes the mail of this account from this machine." undo={{ label: "Undo", act: () => unhold(removed[number].key) }} />
    {:else if phase === "going"}
      <p class="lead">Iris deletes the mail of this account from this machine now. This page says when it is done.</p>
    {:else}
      {#if unsure}
        <div class="box" role="alert">
          <b>Iris does not know if it removed this account</b>
          <span>The removal can still run. This page looks again by itself.{#if !blind}{" "}You can also remove the account again.{/if}</span>
          <span class="two"><Btn label="Check again" tiny act={() => void status.again()} /></span>
        </div>
      {:else if step?.state === "failed"}<div class="box bad" role="alert"><b>{step.why}</b></div>{/if}
      {#if account.state === "needs_sign_in"}
        <div class="box look"><b>{signIn(account).who} stopped the sign-in</b><span>Iris copies no new mail from this account until you sign in again.</span></div>
      {:else}
        <p class="lead">{lead(account)}</p>
        {#if mails?.total && copies(account) === "first"}<Track part={mails.fetched / mails.total} label="How much of the mailbox Iris copied" />{/if}
        {#if account.state === "read_only"}<p>Iris can only read this mailbox. The changes that you approve wait.</p>{/if}
      {/if}
      {#if needs}
        <h2 class="voice">{needs.title}</h2>
        <p class="note">{needs.how}</p>
        <Command text={needs.command} />
        <p class="note">This page goes on by itself.</p>
      {/if}
    {/if}
  </Page>
{:else}
  <Page title={status.data ? "This account is not here any more" : "An account"} voice line={status.data ? "Somebody removed it." : ""}>
    <Lost of={status} what="this account" />
    {#if status.data}<p class="note"><Way label="Look at your accounts" act={() => open("accounts")} /></p>{/if}
  </Page>
{/if}
