<!-- The steps to connect a mailbox. What you type goes only into the command below it: Iris does not send it. -->
<script lang="ts" module>
  // What you typed stays while the window is open. Nothing here is a password.
  const typed = $state<Record<string, string>>({});
  let value = $state<Way["value"]>("gmail");
</script>

<script lang="ts">
  import type { Status } from "../../../api";
  import { WAYS, type Way } from "../../accounts";
  import { last } from "../../load.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Choice from "../../parts/Choice.svelte";
  import Command from "../../parts/Command.svelte";
  import Input from "../../parts/Input.svelte";

  // The mailbox that you typed the last time is connected, so this is about another one.
  const known = (last("status") as Status | undefined)?.accounts.some((a) => a.address.toLowerCase() === typed.address?.trim().toLowerCase());
  if (known) for (const key of ["address", "server", "user", "port"]) delete typed[key];
  const way = $derived(WAYS.find((w) => w.value === value) as Way);
</script>

<Choice label="Where the mailbox is" slim options={WAYS} {value} act={(v) => (value = v as Way["value"])} />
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
        {#each ask as { key, label, hint } (key)}<Input {label} {hint} bind:value={() => typed[key] ?? "", (text) => (typed[key] = text)} />{/each}
      </div>
    </li>
  {/each}
  <li>
    <b aria-hidden="true">{way.steps.length + 1}</b>
    <div>
      <strong>Sign in on the machine that runs Iris</strong>
      <p class="fine muted">{way.last}</p>
      <Command text={way.command(typed)} />
      <p class="note">This page goes on by itself.</p>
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
    margin-top: 8px;
  }
</style>
