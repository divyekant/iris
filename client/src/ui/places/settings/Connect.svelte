<!-- The steps to connect a mailbox. The last one happens here, or with a command on the machine that runs Iris. -->
<script lang="ts" module>
  // What you typed stays while the window is open. A password does not: it is not here.
  const typed = $state<Record<string, string>>({});
  let value = $state<Way["value"]>("gmail");
  let terminal = $state(false);
  /** The name of the client file that Iris took. */
  let file = $state("");
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { FAR, quick, wrote, type Status } from "../../../api";
  import { isId, lacks, WAYS, type Way } from "../../accounts";
  import { door } from "../../connect.svelte.ts";
  import { last, live } from "../../load.svelte.ts";
  import { open } from "../../nav.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Choice from "../../parts/Choice.svelte";
  import Command from "../../parts/Command.svelte";
  import Input from "../../parts/Input.svelte";
  import SignIn from "./SignIn.svelte";

  let { done }: { /** Iris has a new account now. */ done: () => void } = $props();
  const [google, microsoft] = [door("gmail"), door("outlook")];

  // The mailbox that you connected the last time is there, so this is about another one.
  const known = (last("status") as Status | undefined)?.accounts.some((a) => a.address.toLowerCase() === typed.address?.trim().toLowerCase());
  if (known) for (const key of ["address", "server", "user", "port"]) delete typed[key];
  if (google.view?.state === "done") (google.drop(), (file = ""));
  if (microsoft.view?.state === "done") (microsoft.drop(), delete typed.id, delete typed.tenant);
  const way = $derived(WAYS.find((w) => w.value === value) as Way);

  let input = $state<HTMLInputElement>();
  function chosen() {
    const [f] = input?.files ?? [];
    // The same file again is a new choice.
    if (input) input.value = "";
    if (!f) return;
    file = f.name;
    // The file of Google is smaller than 1 KB. The engine reads what is in it, and says what is wrong.
    if (f.size > 32_768) return (google.drop(), void (google.problem = "This is not the file from Google."));
    // The engine says what is wrong with a file that the browser cannot read.
    const text = f.text().catch(() => "");
    void google.start(text.then((client) => ({ provider: "gmail", client })));
  }

  // The sign-in starts when the ID is complete, so that the button has its address before the press. The command has its own
  // sign-in, so there is none in the page beside it.
  const tenant = $derived(typed.tenant?.trim() ?? "");
  const ready = $derived(!terminal && isId(typed.id) && (!tenant || isId(tenant)) ? `${typed.id?.trim()} ${tenant}` : "");
  let one = $state(!!untrack(() => tenant));
  // `undefined`: a sign-in of before waits, and nothing here needs it.
  let sent = untrack(() => (microsoft.at ? ready || undefined : ""));
  const register = () => void microsoft.start({ provider: "outlook", client_id: typed.id.trim(), ...(tenant && { tenant }) });
  $effect(() => {
    if (value !== "outlook" || ready === sent) return;
    sent = ready;
    untrack(() => (ready ? register() : microsoft.drop()));
  });

  let password = $state("");
  let busy = $state(false);
  // `account`: Iris has a mailbox with this address already.
  let wrong = $state<{ field: string; why: string; account?: number | null }>({ field: "", why: "" });
  const why = (field: string) => (wrong.field === field ? wrong.why : "");
  const fine = () => (wrong = { field: "", why: "" });
  // The answer can be lost after Iris saved the account. The status has the account then, so the password goes.
  const status = live<Status>("status", () => undefined);
  let sending = $state.raw<{ address: string; had: number[] }>();
  $effect(() => {
    if (!sending || busy || !status.data?.accounts.some((a) => !sending!.had.includes(a.id) && a.address.toLowerCase() === sending!.address)) return;
    sending = undefined;
    password = "";
    fine();
  });
  async function connect() {
    const missing = lacks({ ...typed, password });
    if (missing) return void (wrong = { field: missing[0], why: missing[1] });
    fine();
    busy = true;
    const { address, server, user = "", port = "" } = typed;
    sending = { address: address.trim().toLowerCase(), had: (status.data?.accounts ?? []).map((a) => a.id) };
    try {
      await quick("accounts/imap", { address: address.trim(), host: server.trim(), ...(port.trim() && { port: Number(port) }), ...(user.trim() && { user: user.trim() }), password }, FAR);
      password = "";
    } catch (e) {
      wrong = { field: "all", why: wrote(e, "connected this mailbox", "Iris could not sign in. Try again."), account: (e as { body?: { account?: number | null } }).body?.account };
    }
    busy = false;
    done();
  }
</script>

{#snippet field(key: string, label: string, hint = "")}
  <Input {label} {hint} why={why(key)} still={busy} oninput={fine} bind:value={() => typed[key] ?? "", (text) => (typed[key] = text)} />
{/snippet}

<Choice label="Where the mailbox is" slim options={WAYS} {value} act={(v) => (value = v as Way["value"])} still={busy} />
<p class="note">{way.why}</p>
<ol>
  {#each way.steps as { title, how, to, copy = [], ask = [] }, i (title)}
    <li>
      <b aria-hidden="true">{i + 1}</b>
      <div>
        <strong>{title}</strong>
        {#if how}<p class="fine muted">{how}</p>{/if}
        {#each copy as [what, text] (what)}<Command {text} {what} />{/each}
        {#if to}<p class="to"><Btn label="Open the page" more={title} href={to} tiny /></p>{/if}
        {#each ask as { key, label, hint } (key)}{@render field(key, label, hint)}{/each}
        {#if ask.some(({ key }) => key === "id") && !terminal}
          {#if one}{@render field("tenant", "The ID of the directory")}{:else}<p class="quiet"><Btn label="Your app is for one directory only?" tone="word" tiny local act={() => (one = true)} /></p>{/if}
        {/if}
      </div>
    </li>
  {/each}
  <li>
    <b aria-hidden="true">{way.steps.length + 1}</b>
    <div>
      {#if terminal}
        <strong>Sign in on the machine that runs Iris</strong>
        <p class="fine muted">{way.last}</p>
        <Command text={way.command(typed)} />
        <p class="note">This page goes on by itself.</p>
      {:else if value === "gmail"}
        <strong>Give Iris the file, and sign in</strong>
        <p class="fine muted">{way.end}</p>
        <p class="to">
          <Btn label={file ? "Choose another file" : "Choose the file"} tone={file ? "" : "go"} tiny={!!file} act={() => input?.click()} k="file" />
          {#if file}<span class="fine muted">{file}</span>{/if}
        </p>
        <input bind:this={input} type="file" accept=".json,application/json" hidden aria-label="The file from Google" onchange={() => void chosen()} />
        <SignIn door={google} who="Google" fresh {done} />
      {:else if value === "outlook"}
        <strong>Sign in</strong>
        <p class="fine muted">{way.end}</p>
        {#if ready}<SignIn door={microsoft} who="Microsoft" start={register} fresh {done} />{:else}<p class="note">The button comes when the ID is complete.</p>{/if}
      {:else}
        <strong>Connect it</strong>
        <p class="fine muted">{way.end}</p>
        <Input label="Password" kind="secret" bind:value={password} why={why("password")} oninput={fine} still={busy} />
        {#if why("all")}
          <div class="box bad" role="alert">
            <b>{why("all")}</b>
            {#if wrong.account}{@const { account } = wrong}<span class="two"><Btn label="Look at the account" tiny act={() => open(`account/${account}`)} /></span>{/if}
          </div>
        {/if}
        <p class="to"><Btn label="Connect" tone="go" busy={busy ? "Iris signs in" : ""} act={() => void connect()} /></p>
      {/if}
      <p class="quiet"><Btn label={terminal ? "Do it in this page instead" : "Use a command instead"} tone="word" tiny local act={() => (terminal = !terminal)} /></p>
    </div>
  </li>
</ol>

<style>
  ol {
    display: grid;
    gap: 20px;
    margin: 24px 0 0;
  }
  li {
    display: flex;
    gap: 12px;
  }
  li > b {
    display: grid;
    flex: none;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: var(--radius-full);
    background: var(--tint-text-strong);
    font-size: var(--font-size--1);
    font-weight: 600;
  }
  li > div {
    flex: 1;
    min-width: 0;
  }
  strong {
    font-weight: 500;
  }
  .to {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
  }
  .quiet {
    margin: 4px 0 0 -12px;
  }
  /* With wide letters, the words go past a small phone: they take a second line. */
  .quiet :global(.btn) {
    height: auto;
    min-height: 32px;
    text-align: left;
    white-space: normal;
  }
</style>
