<!-- The mail that you asked Iris to watch for. -->
<script lang="ts">
  import type { Message, Summary } from "../../api";
  import type { Watch } from "../../watches";
  import { live } from "../load.svelte.ts";
  import { sender } from "../mail";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Facts from "../parts/Facts.svelte";
  import Mail from "../parts/Mail.svelte";
  import Page from "../parts/Page.svelte";
  import Way from "../parts/Way.svelte";
  import type { Step } from "../parts/types";

  let { watch, message, done }: { watch: Watch; message: Summary; done: Step } = $props();
  // svelte-ignore state_referenced_locally -- a page starts new for each watch, and its mail never changes.
  const mail = live<Message>(`messages/${message.id}`);
  // The mail was safe when it came. The person or a later check can say something else.
  const bad = $derived(!!mail.data && (mail.data.sender_kind === "hostile" || mail.data.hostile.some((mark) => !mail.data?.released?.includes(mark))));
  const who = $derived(sender(message.from, false, bad));
</script>

<Page face={{ text: who.face }} line="You asked Iris to watch for this mail" title={message.subject || "(no subject)"} chip={bad ? { text: "Dangerous", tone: "bad" } : undefined} bar={{ main: done }}>
  {#if mail.data?.text != null}
    <div class="came"><Mail from={message.from} date={message.date} text={mail.data.text} {bad} address /></div>
  {:else if mail.data}
    <p class="note">Iris does not have the words of this mail any more.</p>
  {:else if mail.error}
    <p class="note">Iris could not read this mail. {mail.error}</p>
    <p class="retry"><Btn label="Try again" act={() => void mail.again()} /></p>
  {/if}
  <p class="retry"><Way label="Open the mail" act={() => open(message.id)} /></p>
  {#snippet aside()}<Facts facts={[{ name: "Watched for", value: watch.text }]} />{/snippet}
</Page>

<style>
  .came {
    margin-top: 24px;
  }
  .retry {
    margin-top: 16px;
  }
</style>
