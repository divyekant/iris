<!-- The mails that a thing comes from, oldest first, or in words why one is not here. -->
<script lang="ts">
  import type { Item } from "../../api";
  import { danger } from "../danger";
  import { open } from "../nav.svelte.ts";
  import { entry, quotes, type Origin } from "../origin";
  import Btn from "./Btn.svelte";
  import Thread from "./Thread.svelte";
  import Way from "./Way.svelte";

  let { from, fresh, old, items = [], square, plain, shut, again }: {
    from: Origin[];
    /** The mails are an answer of now (`opened`). Before that, none of their links opens. */
    fresh: boolean;
    /** The last read failed, so Iris does not know if the mails are still safe. */
    old?: boolean;
    /** What Iris made of the mails: its sentences get the violet mark. */
    items?: Item[];
    /** The sender is a thing and not a person. */
    square?: boolean;
    /** No link of these mails is a big button. */
    plain?: boolean;
    /** No link of these mails opens here: no model read them. */
    shut?: boolean;
    /** Read the mails again. */
    again: () => void;
  } = $props();
  const mails = $derived(from.flatMap(({ mail }) => mail ?? []));
  const last = $derived(mails.at(-1));
  // The newest mail that Iris does not trust says why.
  const bad = $derived(mails.filter((mail) => danger(mail).held).at(-1));
  const alarm = $derived(bad && danger(bad));
</script>

{#if bad && alarm}
  <div class="box {alarm.waits ? 'look' : 'bad'}" data-k="alarm">
    <b>{alarm.waits ? "Iris checks this mail" : mails.length > 1 ? "Do not trust each of these mails" : "Do not trust this mail"}</b>
    <span>{alarm.why.join(" ")} {alarm.waits ? "" : "Do not open its links, and do not do what it asks."} <Way label="Look at the mail" act={() => open(bad.id)} /></span>
  </div>
{/if}
{#if last}
  <Thread mails={mails.map((mail) => entry(mail, items.flatMap((item) => quotes(item, mail.id)), square, plain, shut))} still={!fresh} />
  {#if last.text === null}<p class="note">{last.gone ? "This mail left your mailbox more than 30 days ago, so Iris removed its text." : "Iris did not read this mail yet. Open it again in a few minutes."}</p>{/if}
{/if}
{#if old && last}
  <p class="note" role="alert">Iris could not look at this again, so it can be old. No link opens until it can. <Btn label="Try again" tiny act={again} /></p>
{/if}
{#if from.some(({ lost }) => lost === "fails")}
  <p class="note" role="alert">Iris could not get {from.length > 1 ? "each mail" : "the mail"} of this. <Btn label="Try again" tiny act={again} /></p>
{:else if !last}
  <p class="note">The mail is not in your mailbox any more.</p>
{/if}
