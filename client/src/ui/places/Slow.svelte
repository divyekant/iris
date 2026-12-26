<!-- The AI that reads the mail does not answer. Iris tries again by itself, so the page says when, and what works until then. -->
<script lang="ts">
  import { own, postStatus, silence, wrote } from "../../api";
  import { silent, unpaid } from "../brief";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import Page from "../parts/Page.svelte";
  import Way from "../parts/Way.svelte";
  import { source } from "../sources";
  import { agoAt } from "../say";

  let waits = $state(false);
  // While Iris calls the AI, the page looks more often. The first try comes in 10 seconds.
  const status = source("status", () => (waits ? 60_000 : 3000));
  const now = $derived(status.data);
  const until = $derived(now?.model_retry_at);
  // This mail needs the money that only the person approves. It does not go on with the next try.
  const held = $derived(unpaid(now));
  const pays = $derived(!!now && !until && silent(now) && !!held);
  $effect(() => void (waits = !!until || pays || (!!now && !silent(now))));
  // At that time the wait is over.
  $effect(() => {
    if (!until) return;
    const timer = setTimeout(() => void status.again(), Math.max(0, Date.parse(until) - Date.now()) + 500);
    return () => clearTimeout(timer);
  });

  let busy = $state(false);
  let wrong = $state("");
  async function tryNow() {
    busy = true;
    wrong = "";
    try {
      // The answer has the status of now, so a read that fails after it changes nothing.
      await status.write(async () => (await postStatus("model/try", {})) ?? undefined);
    } catch (e) {
      // With no answer, the engine can have ended the wait.
      const why = `Iris could not try now. ${own(e)}`.trim();
      change(() => (wrong = silence(e) ? wrote(e, "ended the wait", why) : why));
    }
    change(() => (busy = false));
  }

  const [title, line, text] = $derived.by(() => {
    // `error` is empty when the band above says what is wrong, so the end of the read counts.
    if (!now) return status.ready ? ["Iris could not load this.", "", "It tries again by itself."] : ["", "", ""];
    // No try pays for mail that waits for money, so no state with such mail promises one.
    if (until && held) return ["The AI does not answer", "Iris waits", `Iris calls it again only after ${agoAt(until)}. But the new mail also waits for you: Iris reads it after you say how much Iris may spend.`];
    if (until) return ["The AI does not answer", "Iris waits", `Iris tries again by itself at ${agoAt(until)}. Until then, your brief shows the mail that Iris read before.`];
    if (pays) return ["Iris waits for your answer", "The next try costs money", "The AI did not answer the last time. Say how much Iris may spend, and Iris tries it again."];
    // The status does not say if a call runs now, or if a mail is there for one.
    if (silent(now)) return ["The AI did not answer the last time", "Iris does not wait any more", "Iris tries it again by itself with the next mail that it reads. When the AI answers, the new mail comes to your brief. This can take a minute."];
    if (held) return ["Iris does not wait for the AI now", "Iris waits for your answer", "Iris reads the new mail after you say how much Iris may spend."];
    // The end of the trouble does not prove an answer: a new key ends it too.
    return ["Iris does not wait for the AI now", "", "New mail comes to your brief when Iris has read it."];
  });
</script>

{#if title}
  <Page {title} {line} face={{ icon: "clock", square: true }} bar={until ? { main: { label: "Try now", busy: busy ? "Trying" : "", act: () => void tryNow() }, tell: wrong || (held ? "This ends the wait for the AI. It approves no money." : "") } : undefined}>
    <p class="lead">{text}</p>
    {#if held}
      <p class="note">{held}. <Way label="Say how much Iris may spend" act={() => open("model", { place: "settings", list: "" })} /></p>
    {:else if now && silent(now)}
      <p class="note">If this takes hours, check how you set it up. <Way label="What reads your mail" act={() => open("model", { place: "settings", list: "" })} /></p>
    {/if}
  </Page>
{/if}
