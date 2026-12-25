<!--
  The answer of Iris to a question, with the mails that say so. The newest question is the title.
  The older ones stand above it, and the field below asks the next one. The answer is text, never HTML.
-->
<script lang="ts">
  import { cost, thread, type Turn } from "../../ask.svelte.ts";
  import type { AskSource } from "../../api";
  import { saying, sources } from "../find";
  import { called, open } from "../nav.svelte.ts";
  import { tell } from "../notice.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Near from "../parts/Near.svelte";
  import Page from "../parts/Page.svelte";
  import { goOn } from "../talk";

  const LONGEST = 500;
  const newest = $derived(thread.turns.at(-1));
  const older = $derived(thread.turns.slice(0, -1));
  const mails = $derived(sources(thread.turns));
  // As the engine counts them: a picture such as 🙂 is one character.
  const size = $derived([...thread.draft.trim()].length);
  const long = $derived(size > LONGEST);

  let top = $state<HTMLElement>();
  let seen = thread.turns.at(-1);
  // A new question comes to the top of what the person sees. A visit starts where the last one ended.
  $effect(() => {
    if (newest !== seen && older.length && top) {
      const scroll = top.closest(".scroll") as HTMLElement;
      // A motion can run, and it does not change these places.
      let y = -scroll.offsetTop;
      for (let e: Element | null = top; e instanceof HTMLElement && scroll.contains(e); e = e.offsetParent) y += e.offsetTop;
      scroll.scrollTop = y - 24;
    }
    seen = newest;
  });

  /** Two marks can stand side by side, or one above the other. A press opens the one that is nearest, and a key opens its own. */
  function press(e: MouseEvent & { currentTarget: HTMLElement }) {
    const far = (mark: Element) => {
      const { x, y, width, height } = mark.getBoundingClientRect();
      return Math.hypot(e.clientX - x - width / 2, e.clientY - y - height / 2);
    };
    const all = [...e.currentTarget.closest("p")!.querySelectorAll<HTMLElement>(".mark")];
    const mark = e.detail ? all.reduce((a, b) => (far(b) < far(a) ? b : a)) : e.currentTarget;
    open(mark.dataset.mail!);
  }

  function send() {
    if (long) tell({ text: "This question is too long", about: `Write at most ${LONGEST} characters.`, bad: true });
    else goOn(thread.draft);
  }
  const bar = $derived({
    words: {
      hint: newest ? "Ask another question" : "Ask a question",
      title: "Your question",
      enter: true,
      empty: newest ? "For example: Who booked the hotel?" : "For example: When does my flight leave?",
      check: long ? `This question has ${size} characters. Write at most ${LONGEST}.` : "",
      get text() { return thread.draft; },
      set text(value: string) { thread.draft = value; },
      send: { label: "Ask", off: long, busy: thread.busy ? "Iris reads" : "", act: send },
    },
  });
  $effect(() => called(newest ? "The answer" : "Ask"));
</script>

{#snippet number({ message, stranger }: AskSource)}
  {@const n = mails.findIndex((m) => m.id === message.id) + 1}
  <button type="button" class="mark" data-mail={message.id} aria-label="Mail {n}: {mails[n - 1].title}{stranger ? '. You do not know this sender' : ''}" onclick={press}>{n}</button>
{/snippet}
{#snippet said({ answer, error }: Turn)}
  {#if error}
    <p>{error}</p>
  {:else if answer?.answer == null}
    <p>{answer?.read ? "Your mail does not answer this question." : "Iris found no mail for this question."}</p>
  {:else}
    <p>{#each saying(answer.answer, answer.sources) as { text, last, marks }, k (k)}{text}{#if marks.length}<span class="whole">{last}{@render number(marks[0])}</span>{#each marks.slice(1) as mark, m (m)}{@render number(mark)}{/each}{/if}{/each}</p>
  {/if}
  {#if answer?.read}<p class="fine muted">Iris read {answer.read} {answer.read === 1 ? "mail" : "mails"}.{#if cost(answer.cost_micro_usd)}{" "}{cost(answer.cost_micro_usd)}.{/if}</p>{/if}
{/snippet}

{#if newest}
  <Page title={newest.question} {bar} aside={mails.length ? beside : undefined}>
    {#snippet before()}
      {#each older as turn, i (i)}<section class="turn"><h2 class="theirs">{turn.question}</h2>{@render said(turn)}</section>{/each}
      <div bind:this={top}></div>
    {/snippet}
    <div class="now" role="status">
      {#if newest.answer || newest.error}{@render said(newest)}{:else}<p class="wait muted"><span class="spin"></span>Iris reads your mail</p>{/if}
      {#if newest.answer && newest.answer.answer === null}<p class="hint muted">Try a name, a subject or a date.</p>{/if}
    </div>
    {#if newest.error}<p class="hint"><Btn label="Try again" busy={thread.busy ? "Iris reads" : ""} act={() => goOn(newest.question)} /></p>{/if}
  </Page>
{:else}
  <Page title="Ask your mail." voice line="Iris answers from your mail, and shows the mail that each fact comes from." {bar} />
{/if}
{#snippet beside()}<Near title={newest?.answer?.sources.length ? "From these mails" : "From the answers above"} rows={mails.map((m, i) => ({ ...m, n: i + 1, act: () => open(m.id) }))} />{/snippet}

<style>
  .turn {
    margin-bottom: 24px;
    padding-bottom: 24px;
    border-bottom: 1px solid var(--tint-line);
  }
  h2 {
    margin: 0 0 8px;
    padding: 0;
    font-size: var(--font-size-1);
    font-weight: 600;
    line-height: 1.75rem;
  }
  h2,
  p {
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .fine {
    margin-top: 4px;
  }
  .now > p:first-child {
    margin-top: 12px;
    font-size: var(--font-size-1);
    line-height: 1.75rem;
  }
  .wait {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .hint {
    margin-top: 12px;
  }
  .whole {
    white-space: nowrap;
  }
  .mark {
    position: relative;
    display: inline-grid;
    place-items: center;
    min-width: 20px;
    height: 20px;
    margin: 0 4px;
    padding: 0 4px;
    border-radius: var(--radius-full);
    background: var(--tint-text-strong);
    font-size: var(--font-size--1);
    font-weight: 600;
    line-height: 1;
    vertical-align: 2px;
    transition: background var(--time-fast) var(--ease);
  }
  /* Under a finger, two marks side by side are 44px apart. */
  @media (any-pointer: coarse) {
    .whole + :global(.mark),
    .mark + :global(.mark) {
      margin-left: 20px;
    }
  }
  .mark:hover {
    background: var(--color-primary);
    color: var(--color-on-primary);
  }
  .mark::after {
    content: "";
    position: absolute;
    inset: -12px;
  }
</style>
