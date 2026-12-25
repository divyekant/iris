<!-- One thing that Iris keeps from a mail, such as a receipt: its fields, and the way to the mail that they come from. -->
<script lang="ts">
  import { access } from "../../access.svelte.ts";
  import type { Item } from "../../api";
  import { origin } from "../../format";
  import { joining } from "../join.svelte.ts";
  import { live } from "../load.svelte.ts";
  import { open } from "../nav.svelte.ts";
  import AddTopic from "../parts/AddTopic.svelte";
  import Btn from "../parts/Btn.svelte";
  import Facts from "../parts/Facts.svelte";
  import Lost from "../parts/Lost.svelte";
  import Near from "../parts/Near.svelte";
  import Page from "../parts/Page.svelte";
  import { facts, heading, kindOf } from "../records";

  let { id }: { id: string } = $props();
  // svelte-ignore state_referenced_locally (each page starts new)
  const thing = live<Item>(`items/${id}`, 60_000);
  // svelte-ignore state_referenced_locally
  const join = joining(id);
  const item = $derived(thing.status === 404 ? undefined : thing.data);
  const kind = $derived(kindOf(item?.type));
  // One mail with no words of its own needs no list.
  const mails = $derived(item && (item.sources.length > 1 || item.sources[0]?.quote) ? item.sources : []);
  const ROLE = { origin: "The mail that it comes from", update: "A later mail changed it", evidence: "Another mail about it" };
  const account = $derived(Object.keys(access.accounts).length > 1 ? access.accounts[item?.account ?? ""] : undefined);
</script>

{#snippet topics(close: () => void)}<AddTopic {join} {close} />{/snippet}
{#snippet aside()}
  {#if item}
    <Facts facts={[...(mails.length ? [] : [{ name: "The whole mail", value: "Read it", act: () => open(origin(item)) }]), ...join.facts, ...(account ? [{ name: "Account", value: account }] : [])]} />
  {/if}
{/snippet}

{#if item}
  <Page title={heading(item)} face={{ icon: kind.icon, square: true }} line="{kind.one}, from your mail" more={join.can ? [{ label: "Add to a topic", menu: topics }] : []} {aside}>
    {#if thing.error}
      <div class="box look"><span>Iris could not read this again, so it can be old. {thing.error}</span><div class="two"><Btn label="Try again" tiny act={() => void thing.again()} /></div></div>
    {/if}
    {#if item.status === "gone"}<p class="box">The mail is not in your mailbox any more. Iris keeps what it found.</p>{/if}
    <dl>
      {#each facts(item) as { name, lines } (name)}
        <div><dt class="fine muted">{name}</dt><dd>{#each lines as line, i (i)}<span>{line}</span>{/each}</dd></div>
      {/each}
    </dl>
    {#if mails.length}
      <Near title="From your mail" rows={mails.map(({ message, role, quote }) => ({ id: message, title: ROLE[role], sub: quote && `“${quote}”`, act: () => open(message) }))} />
    {/if}
  </Page>
{:else}
  <Lost from={thing} name="thing" />
{/if}

<style>
  dl {
    margin: 16px 0 0;
  }
  dl div {
    display: grid;
    grid-template-columns: minmax(96px, 144px) minmax(0, 1fr);
    gap: 16px;
    padding: 8px 0;
  }
  dl div + div {
    border-top: 1px solid var(--tint-line);
  }
  dt,
  dd {
    line-height: 1.25rem;
  }
  dd {
    display: grid;
    gap: 4px;
    margin: 0;
    font-weight: 500;
    overflow-wrap: anywhere;
  }
</style>
