<!--
  Choose the mail that a job can read (`reads/j-`). A tick reads the conversation first, because the engine gives the job
  exactly the mails that the person saw here. If one came in since then, the engine refuses, and the page shows the new state.
-->
<script lang="ts" module>
  import type { StartMessage } from "../../start";

  type Pick = { thread: string; subject: string; mails?: StartMessage[]; why?: string; /** The newest read of the mails. An answer to an older one changes nothing. */ turn?: number };
  // The ticks stay when the person opens a mail to read it.
  const picks: Record<string, Pick[]> = $state({});
  let reading = 0;
  // The jobs that get mail now. Nobody can change the ticks then, also on a page that opened again.
  const adding: Record<string, boolean> = $state({});
</script>

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { access } from "../../access.svelte.ts";
  import { get, own, type DatedMail, type JobDetail } from "../../api";
  import { addThread } from "../../jobs";
  import type { Preview } from "../../start";
  import { doer } from "../job";
  import { found, hits as told, inOrder, mailOf, readable, title } from "../job-mail";
  import { live } from "../load.svelte.ts";
  import { change } from "../motion";
  import { back, open } from "../nav.svelte.ts";
  import { tell } from "../notice.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Input from "../parts/Input.svelte";
  import Line from "../parts/Line.svelte";
  import Lost from "../parts/Lost.svelte";
  import Page from "../parts/Page.svelte";
  import Switch from "../parts/Switch.svelte";
  import Way from "../parts/Way.svelte";
  import type { Bar } from "../parts/types";
  import { words } from "../words.svelte.ts";

  let { id }: { id: string } = $props();
  const page = untrack(() => id);
  const job = page.replace("reads/", "");
  const doc = live<JobDetail>(`jobs/${job}`, 5000);
  const d = $derived(doc.data);
  const mine = words(page);
  const mind = $derived(picks[job] ?? []);

  const STEP = 50;
  const MOST = 200;
  let limit = $state(STEP);
  let hits = $state.raw<{ q: string; messages: DatedMail[]; hostile?: string[] }>();
  let trouble = $state("");
  const busy = $derived(!!adding[job]);
  // The person can go to another page while the job gets the mail. Then it moves them nowhere.
  let here = true;
  onDestroy(() => (here = false));

  /** What the engine searches for. A space after the last word stays: it says that the word is complete. */
  const query = $derived(mine.text.trim() && mine.text.trimStart());
  // The search runs a moment after the last key. Only the newest one shows.
  let turn = 0;
  $effect(() => {
    const [q, most] = [query, limit];
    const now = ++turn;
    const timer = setTimeout(async () => {
      try {
        // The person still types, so the last word can be the start of a word.
        const next = await get<{ messages: DatedMail[]; hostile?: string[] }>(`search?q=${q ? `${encodeURIComponent(q)}&open=true` : "label:INBOX"}&limit=${most}`);
        if (now === turn) change(() => ((hits = { q, ...next }), (trouble = "")));
      } catch (e) {
        if (now !== turn) return;
        trouble = own(e) || "Iris could not search now.";
        // The mails of other words are no answer to these. What the person ticked stays.
        if (hits?.q !== q) change(() => (hits = undefined));
      }
    }, untrack(() => hits) ? 250 : 0);
    return () => clearTimeout(timer);
  });
  /** The rows are for the words from before the last key. They stay, because a list that blinks at each key is hard to read, but nobody can tick them. */
  const old = $derived(!!hits && hits.q !== query);
  /** The conversations of the job, each with the newest mail that the job can read. A mail that came later is not in the job. */
  const has = $derived(new Map(doc.data?.scope?.map((r) => [r.id, r.newest])));
  // Without words, these are the newest mails. A conversation that the job reads up to its newest mail is no news.
  const threads = $derived(told(hits?.messages ?? [], hits?.hostile).filter((t) => hits?.q || has.get(t.thread) !== t.first));
  const rows = $derived([...mind, ...threads.filter((t) => !mind.some((p) => p.thread === t.thread))]);
  const all = $derived(hits && hits.messages.length >= limit);

  const put = (p: Pick) => change(() => (picks[job] = (picks[job] ?? []).map((x) => (x.thread === p.thread && x.turn === p.turn ? p : x))));
  async function look({ thread, subject }: Pick, why = "") {
    const turn = ++reading;
    picks[job] = (picks[job] ?? []).map((x) => (x.thread === thread ? { ...x, turn } : x));
    try {
      const { messages } = await get<Preview>(`jobs/${job}/scope/${encodeURIComponent(thread)}`);
      put({ thread, subject, mails: inOrder(messages), why, turn });
    } catch (e) {
      put({ thread, subject, why: own(e) || "Iris could not read this conversation.", turn });
    }
  }
  function flip(p: { thread: string; subject: string }) {
    trouble = "";
    if (mind.some((x) => x.thread === p.thread)) return void (picks[job] = mind.filter((x) => x.thread !== p.thread));
    picks[job] = [...mind, { thread: p.thread, subject: p.subject }];
    void look(p);
  }
  // A job can have a mail that it cannot read yet: it reads it when Iris understands it. Each tick goes to the job, or none does: a tick that the job cannot get does not go away in silence.
  const waits = $derived(mind.some((p) => !p.mails && !p.why));
  const poor = $derived(mind.some((p) => !p.mails && !!p.why));
  const ready = $derived(!!mind.length && !waits && !poor);

  async function add() {
    if (busy || !ready) return;
    adding[job] = true;
    trouble = "";
    let n = 0;
    let blind = false;
    for (const p of mind) {
      const ids = p.mails!.map((m) => m.id);
      try {
        await doc.write(() => addThread(job, p.thread, ids));
      } catch (e) {
        // Without an answer, the job can have the conversation, but nobody knows with which mails: another page can add it too. A second try adds exactly these, and does no harm if the job has them.
        trouble = own(e) || "Iris got no answer from its engine. Your ticks are still here.";
        await look(p, (e as { status?: number }).status === 409 ? "This conversation changed. Look at it again." : "");
        continue;
      }
      n++;
      blind ||= readable(p.mails!) < p.mails!.length;
      picks[job] = (picks[job] ?? []).filter((x) => x.thread !== p.thread);
    }
    delete adding[job];
    if (trouble) return here ? undefined : tell({ text: "The job did not get all of the mail", about: trouble, step: { label: "Look at it", act: () => open(page) }, bad: true });
    delete picks[job];
    if (here) mine.text = "";
    tell(blind ? { text: n === 1 ? "The job has this mail" : `The job has these ${n}`, about: "It cannot read all of it yet." } : { text: n === 1 ? "The job can read it now" : `The job can read these ${n} now` });
    if (here) back();
  }
  const over = $derived(d?.job.state === "done");
  const lost = $derived(!!doc.error || !!access.problem);
  const bar: Bar | undefined = $derived(
    !d || over ? undefined
    : lost ? { tell: "Iris does not answer, so you cannot add mail now.", main: { label: "Try again", act: () => void doc.again() } }
    : { tell: poor && mind.length > 1 ? "The job cannot get one of these. Take that one away." : undefined, main: { label: mind.length > 1 ? `Add ${mind.length}` : "Add this mail", tone: "go", off: !ready, busy: busy ? "Adding" : undefined, act: () => void add() } },
  );
</script>

{#if d}
  <!-- The title has the name of a program, and only the fixed words of Iris have its voice. -->
  <Page title={over ? "This job ended, so it reads no mail." : `Which mail can ${d.session ? doer(d) : "it"} read?`} face={{ icon: doer(d) === "Iris" ? "iris" : "agent", square: true }} line="For the job “{d.job.goal}”" {bar}>
    {#if !over}
      <Input label="Search your mail" hint="A name or a word" still={busy} bind:value={() => mine.text, (v) => ((mine.text = v), (limit = STEP))} />
      {#if trouble}<div class="box bad" role="alert"><b>That did not work</b><span>{trouble}</span></div>{/if}
      {#if hits && !hits.q && !old}<p class="note">{threads.length ? "These are your newest mails." : all ? "The job reads your newest mails already." : "Your inbox has no other mail now. Search for an older one."}</p>
      {:else if hits && !old && !threads.length}<p class="note">No mail has these words.</p>{/if}
      <ul class:old aria-busy={old}>
        {#each rows as r (r.thread)}
          {@const p = mind.find((x) => x.thread === r.thread)}
          {@const hit = threads.find((t) => t.thread === r.thread)}
          <li data-k="t:{r.thread}">
            <Switch tick still={busy || (old && !p)} label={p?.mails ? title(p.mails, "Mail that the job cannot read now") : r.subject} note={p ? p.why || (p.mails ? found(p.mails) : "Iris looks at it") : has.has(r.thread) ? "It has this conversation already" : hit?.note} on={!!p} act={() => flip(r)} />
            {#if p?.mails}
              <!-- The job gets each of these, so the person sees each of these. -->
              <div class="mails">{#each p.mails as m (m.id)}<Line {...mailOf(m)} act={() => open(m.id)} />{/each}</div>
            {:else if hit}<p class="under"><Way label="Read it" act={() => open(hit.first)} /></p>{/if}
          </li>
        {/each}
      </ul>
      {#if all}
        {#if limit < MOST}<p class="further"><Btn label="Show more" tiny act={() => (limit = MOST)} /></p>
        {:else}<p class="note">These are the newest {MOST} mails. Write more words to find an older one.</p>{/if}
      {/if}
    {/if}
  </Page>
{:else}
  <Lost from={doc} name="job" />
{/if}

<style>
  ul {
    margin-top: 12px;
  }
  ul {
    transition: opacity var(--time-move) var(--ease);
  }
  .old {
    opacity: 0.6;
  }
  li + li {
    border-top: 1px solid var(--tint-line);
  }
  .under {
    margin: -4px 0 12px 36px;
  }
  .mails {
    margin: 0 0 16px 36px;
    border-top: 1px solid var(--tint-line);
  }
  .further {
    margin-top: 12px;
  }
</style>
