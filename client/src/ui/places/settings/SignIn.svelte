<!-- The sign-in at Google or Microsoft: the way there, the wait, and how it ended. -->
<script lang="ts">
  import { untrack } from "svelte";
  import type { Status } from "../../../api";
  import { signed, type Door } from "../../connect.svelte.ts";
  import { live } from "../../load.svelte.ts";
  import { open } from "../../nav.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Input from "../../parts/Input.svelte";
  import Result from "../../parts/Result.svelte";

  let { door, who, start, fresh = false, done }: {
    door: Door;
    who: string;
    /** Start it again from nothing. Without it, the page has another way to do that beside it. */
    start?: () => void;
    /** It is for a new account. */
    fresh?: boolean;
    /** The account is signed in now. */
    done: () => void;
  } = $props();

  const step = $derived(door.view?.state ?? "waits");
  const over = $derived(step === "done" || step === "failed");
  let lost = $state(false);
  let address = $state("");

  // The page reads the status by its own clock.
  const status = live<Status>("status", () => undefined);
  // One look at a time, until it is over.
  $effect(() => {
    if (!door.at || over) return;
    let gone = false;
    let timer = setTimeout(async function look() {
      await door.look(status);
      if (!gone) timer = setTimeout(look, 2_000);
    }, 2_000);
    return () => ((gone = true), clearTimeout(timer));
  });
  $effect(() => {
    const { view } = door;
    if (view?.state === "done") untrack(() => (signed(view), done()));
  });
</script>

{#if door.busy}
  <p class="note" role="status">Iris gets the sign-in ready…</p>
{:else if door.problem}
  <div class="box bad" role="alert">
    <b>{door.problem}</b>
    {#if start}<span class="two"><Btn label="Try again" tiny act={start} /></span>{/if}
  </div>
{:else if door.at && step === "waits"}
  <p class="go"><Btn label="Sign in at {who}" tone="go" href={door.at.url} /></p>
  <p class="note">It opens in your browser. After the sign-in, this page goes on by itself.</p>
  {#if lost}
    <Input label="The address of that page" bind:value={address} why={door.wrong} note="Is your browser on another machine than Iris? Then the last page cannot open. Copy its whole address, and paste it here." />
    <p class="go"><Btn label="Go on" busy={door.checks ? "Iris checks it" : ""} off={!address.trim()} act={() => void door.answer(address.trim())} /></p>
  {:else}
    <p class="quiet"><Btn label="The last page does not open?" tone="word" tiny local act={() => (lost = true)} /></p>
  {/if}
{:else if door.at && step === "checks"}
  <p class="note" role="status">Iris checks the sign-in…</p>
{:else if door.view && step === "failed"}
  {@const { why, account } = door.view}
  <div class="box bad" role="alert">
    <b>{why}</b>
    <span class="two">
      <!-- A new account has an ID here only if it is not new. -->
      {#if account && fresh}<Btn label="Look at the account" tiny act={() => open(`account/${account}`)} />{/if}
      <Btn label="Try again" tiny act={() => void door.again()} />
    </span>
  </div>
{:else if door.view}
  <Result title="You are signed in" text="Iris reads {door.view.address} now." />
{/if}

<style>
  .go {
    margin-top: 12px;
  }
  /* The words stand below the other words, not the edge of the button. */
  .quiet {
    margin: 4px 0 0 -12px;
  }
</style>
