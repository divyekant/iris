<!-- The mail that you asked Iris to watch for. -->
<script lang="ts">
  import { untrack } from "svelte";
  import type { Message, Summary } from "../../api";
  import type { Watch } from "../../watches";
  import { from } from "../brief";
  import { danger } from "../danger";
  import { live, moment } from "../load.svelte.ts";
  import { face, firm } from "../mail";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Facts from "../parts/Facts.svelte";
  import Mail from "../parts/Mail.svelte";
  import Page from "../parts/Page.svelte";
  import Way from "../parts/Way.svelte";
  import type { Step } from "../parts/types";
  import { learn } from "../suspect.svelte.ts";

  let { watch, others, message, done }: { watch: Watch; /** The other watches that this mail came for. */ others: Watch[]; message: Summary; done: Step } = $props();
  // svelte-ignore state_referenced_locally -- a page starts new for each watch, and its mail never changes.
  const mail = live<Message>(`messages/${message.id}`);
  // The mail was safe when it came. The person, the mail provider or a later check can say something else. So the page
  // shows only what Iris read since it opened: an older answer can have links that are not safe now.
  const opened = moment();
  const before = untrack(() => mail.reads);
  const now = $derived(mail.since > opened ? mail.data : undefined);
  const alarm = $derived(now && danger(now));
  const bad = $derived(!!alarm?.held);
  $effect(() => now && learn(now, mail.since));
  // Iris can learn at any time that a company sent the mail. The mail that the page reads is newer than the list of before.
  // But when the list says something else later, the list is the newest.
  const listed = untrack(() => message.sender_kind);
  const square = $derived(firm(now && message.sender_kind === listed ? now : message));
  // Its row in the brief and in Find has the same face. The name of a dangerous mail proves nothing, so that one gets the face of its address.
  const look = $derived(face(from(bad ? { address: message.from.address } : message.from), square));
</script>

<Page face={look} line="You asked Iris to watch for this mail" title={message.subject || "(no subject)"} chip={alarm?.held ? (alarm.waits ? { text: "Iris checks it", tone: "plain" } : { text: "Dangerous", tone: "bad" }) : undefined} bar={{ main: done }}>
  {#if now?.text != null}
    <div class="came"><Mail {square} from={message.from} date={message.received} text={now.text} {bad} address still={mail.failed} /></div>
  {:else if now}
    <p class="note">Iris does not have the words of this mail any more.</p>
  {/if}
  <!-- Nobody knows if the mail is still safe after a read that failed. So its words stay, and its links do not open. -->
  {#if mail.failed && mail.reads > before}
    <p class="note">{now ? "Iris could not read this mail again, so its links do not open." : "Iris could not read this mail."} {mail.error}</p>
    <p class="retry"><Btn label="Try again" act={() => void mail.again()} /></p>
  {/if}
  <p class="retry"><Way label="Open the mail" act={() => open(message.id)} /></p>
  {#snippet aside()}<Facts facts={[{ name: "Watched for", value: watch.text }, ...(others.length ? [{ name: "And for", value: others.map((w) => w.text).join(", ") }] : [])]} />{/snippet}
</Page>

<style>
  .came {
    margin-top: 24px;
  }
  .retry {
    margin-top: 16px;
  }
</style>
