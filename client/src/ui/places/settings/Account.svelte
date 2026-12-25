<!-- One account: how its copy goes, what it needs from you, and the way to remove it. -->
<script lang="ts" module>
  // The accounts that you removed in this window. The engine does not give them any more, and the page must still say what happened.
  // `key` names one removal: the engine can give the number to a new account later.
  const removed: Record<string, { account: Account; key: string }> = $state({});
  let count = 0;
</script>

<script lang="ts">
  import { post, wrote, type Account, type Status } from "../../../api";
  import { accountNames, signIn } from "../../../format";
  import { host, lead, line, todo } from "../../accounts";
  import { held, hold, unhold } from "../../hold.svelte.ts";
  import { live } from "../../load.svelte.ts";
  import { open } from "../../nav.svelte.ts";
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
  const needs = $derived(!phase && now ? todo(now) : undefined);
  // The engine counts the mails of all accounts together.
  const mails = $derived(accounts.length === 1 && status.data && !phase ? status.data.messages : undefined);
  const facts = $derived<Fact[]>([
    ...(mails ? [{ name: "Mails on this machine", value: mails.fetched.toLocaleString("en-US") }] : []),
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
          await post<Status>(`accounts/${number}/remove`, { address: a.address });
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
    more={phase || asks ? [] : [{ label: "Remove this account", note: "Your mailbox stays", act: () => (asks = true) }]}
    bar={asks && !phase
      ? {
          ask: {
            title: `Remove ${account.address}?`,
            text: `Iris deletes the mail of this account from this machine, and the files of its jobs. What waits for this account does not happen. The mailbox at ${host(account)} does not change. The record of what you and Iris did stays, and it can hold words of this mail. Backups keep their copy. You can add the account again later.`,
            no: { label: "Keep it", act: () => (asks = false) },
            yes: { label: "Remove it", tone: "danger", act: () => remove(account) },
          },
        }
      : undefined}
    aside={facts.length ? aside : undefined}
  >
    {#if phase === "gone"}
      <Result title="You removed this account" text="Iris deleted its mail from this machine. The mailbox at {host(account)} did not change." />
    {:else if phase === "waits"}
      <Result title="Iris removes this account" text="It deletes the mail of this account from this machine." undo={{ label: "Undo", act: () => unhold(removed[number].key) }} />
    {:else if phase === "going"}
      <p class="lead">Iris deletes the mail of this account from this machine now. This page says when it is done.</p>
    {:else}
      {#if step?.state === "failed"}<div class="box bad" role="alert"><b>{step.why}</b></div>{/if}
      {#if account.state === "needs_sign_in"}
        <div class="box look"><b>{signIn(account).who} stopped the sign-in</b><span>Iris copies no new mail from this account until you sign in again.</span></div>
      {:else}
        <p class="lead">{lead(account)}</p>
        {#if mails && copies(account) === "first"}<Track part={mails.fetched / mails.total} label="How much of the mailbox Iris copied" />{/if}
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
