<!-- What an account needs from the person: a new sign-in, or the permission to change mail. -->
<script lang="ts">
  import { untrack } from "svelte";
  import { FAR, quick, wrote, type Account, type Status } from "../../../api";
  import { signIn } from "../../../format";
  import { SCOPES, todo } from "../../accounts";
  import { door } from "../../connect.svelte.ts";
  import { live } from "../../load.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Command from "../../parts/Command.svelte";
  import Input from "../../parts/Input.svelte";
  import SignIn from "./SignIn.svelte";

  let { of, done, bare = false }: { of: Account; /** The account is signed in now. */ done: () => void; /** The page has a title for it already. */ bare?: boolean } = $props();
  const needs = $derived(todo(of));
  const write = $derived(of.state === "read_only");
  const at = $derived(door(`${of.id}${write ? "/write" : ""}`));
  const start = () => void at.start({ account: of.id, ...(write && { write: true as const }) });
  let wants = $state(false);
  let terminal = $state(false);

  // A link must have its address before the press, so the sign-in starts with the page. The engine gives the one that waits.
  // After a good end, only a newer status can say that the account needs one more.
  const status = live<Status>("status", () => undefined);
  const again = $derived(at.view?.state === "done" && status.since > at.ended);
  $effect(() => {
    if (needs && of.provider !== "imap" && (!write || wants)) again ? untrack(start) : untrack(() => !at.at && !at.busy && start());
  });

  let password = $state("");
  let busy = $state(false);
  let problem = $state("");
  async function send() {
    if (!password) return void (problem = "Type the password.");
    [busy, problem] = [true, ""];
    try {
      await quick(`accounts/${of.id}/password`, { password }, FAR);
      password = "";
    } catch (e) {
      problem = wrote(e, "has the new password", "Iris could not sign in. Try again.");
    }
    busy = false;
    done();
  }
</script>

{#if needs}
  {#if !bare}<h2 class="voice">{needs.title}</h2>{/if}
  {#if terminal}
    <p class="note">{needs.how}</p>
    <Command text={needs.command} />
    <p class="note">This page goes on by itself.</p>
  {:else if of.provider === "imap"}
    <Input label="The password of {of.address}" kind="secret" bind:value={password} why={problem} oninput={() => (problem = "")} still={busy} note="Use an app password if your provider has them. Iris keeps it encrypted on the machine that runs it, and never shows it again." />
    <p class="go"><Btn label="Sign in" tone="go" busy={busy ? "Iris signs in" : ""} act={() => void send()} /></p>
  {:else if write && !wants}
    <p class="note">Then Iris can archive, label and draft, after you say yes or with your rules.</p>
    <p class="go"><Btn label="Let Iris change it" act={() => (wants = true)} /></p>
  {:else}
    {#if write}
      <p class="note">First add the permission to your Google project: press “Add or remove scopes”, select gmail.modify, and save. Then sign in, and select each box.</p>
      <p class="go"><Btn label="Open the page" more="of your Google project" href={SCOPES} tiny /></p>
    {/if}
    <SignIn door={at} who={signIn(of).who} {start} {done} />
  {/if}
  <p class="other"><Btn label={terminal ? "Do it in this page instead" : "Use a command instead"} tone="word" tiny local act={() => (terminal = !terminal)} /></p>
{/if}

<style>
  .go {
    margin-top: 12px;
  }
  .other {
    margin: 4px 0 0 -12px;
  }
</style>
