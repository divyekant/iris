<!-- The mails that Iris keeps out of the brief (docs/specs/2026-12-25-new-look.md), of any age, newest first. Each one opens its page, which says why. -->
<script lang="ts">
  import { tick } from "svelte";
  import { get, own, type HeldMail } from "../../api";
  import { capital, count } from "../../format";
  import { live, type Live } from "../load.svelte.ts";
  import { missing, reach, STEP } from "../more";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Lost from "../parts/Lost.svelte";
  import Old from "../parts/Old.svelte";
  import Page from "../parts/Page.svelte";

  type Mails = { count: number; messages: HeldMail[]; next: string | null };
  const FIRST = 12;
  /**
   * The first mails of now: as many as the page had, or `STEP` below the `old` ones. Each read starts at the newest one, also for more of them: another tab can let a mail
   * in, and a new one can come. A mail can move between two answers, so each one has one place.
   */
  async function read(old?: ReadonlySet<string>): Promise<Mails> {
    // The person comes back to as many mails as this page had.
    const first = Math.max(FIRST, thing.data?.messages.length ?? 0);
    let list: Mails = { count: 0, messages: [], next: null };
    do {
      const limit = Math.min(200, missing(list.messages, first, old));
      const page = await get<Mails>(`held?limit=${limit}${list.next ? `&after=${list.next}` : ""}`);
      list = { ...page, messages: [...new Map([...list.messages, ...page.messages].map((m) => [m.id, m])).values()] };
    } while (list.next && missing(list.messages, first, old));
    return list;
  }
  const thing: Live<Mails> = live("held", 60_000, () => read());
  const mails = $derived(thing.data);
  const one = $derived(mails?.count === 1);
  const left = $derived(mails?.next ? Math.max(1, mails.count - mails.messages.length) : 0);

  let list = $state<HTMLElement>();
  let busy = $state(false);
  let problem = $state("");
  async function more() {
    if (busy || !mails) return;
    const from = document.activeElement;
    const old = new Set(mails.messages.map((m) => m.id));
    busy = true;
    problem = "";
    try {
      await thing.write(() => read(old));
    } catch (e) {
      problem = own(e) || "Iris could not read more mails. Try again.";
    }
    busy = false;
    await tick();
    reach(list, mails.messages.map((m) => old.has(m.id)).lastIndexOf(true) + 1, from);
  }
</script>

{#if mails}
  <Page
    title={mails.count ? `${capital(count(mails.count, "dangerous mail", "dangerous mails"))}.` : "No dangerous mail."} voice
    line={mails.count ? `Iris keeps ${one ? "it" : "them"} out of your brief` : "Iris keeps such a mail out of your brief, and shows it here"}
  >
    {#if thing.error}
      <div class="box look"><span>Iris could not read this list again, so it can be old. {thing.error}</span><div class="two"><Btn label="Try again" tiny act={() => void thing.again()} /></div></div>
    {/if}
    <div class="list" bind:this={list}>
      {#each mails.messages as mail (mail.id)}
        <Old from={mail.from} bad date={mail.received} text={mail.subject || "No subject"} act={() => open(mail.id)} />
      {/each}
    </div>
    {#if left}<p class="note"><Btn label="Show {Math.min(left, STEP)} more" busy={busy ? "One moment" : ""} act={more} /></p>{/if}
    {#if problem}<p class="box look" role="alert">{problem}</p>{/if}
  </Page>
{:else}
  <Lost from={thing} name="list" />
{/if}

<style>
  .list {
    margin-top: 16px;
  }
</style>
