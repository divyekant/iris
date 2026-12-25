<!--
  The brief: what needs the person now, in groups, then what can stay quiet
  (docs/specs/2026-12-25-new-look.md, "The groups of the brief").
-->
<script lang="ts">
  import { nav, open, pick, show } from "../nav.svelte.ts";
  import { across, copying } from "../../format";
  import { briefNow } from "../brief.svelte.ts";
  import { beyond, headline, needs, silent, sum, type Group as Rows } from "../brief";
  import { change } from "../motion";
  import Btn from "../parts/Btn.svelte";
  import Code from "../parts/Code.svelte";
  import Group from "../parts/Group.svelte";
  import Head from "../parts/Head.svelte";
  import Hint from "../parts/Hint.svelte";
  import Iris, { MOST } from "../parts/Iris.svelte";
  import Row from "../parts/Row.svelte";
  import Track from "../parts/Track.svelte";
  import Way from "../parts/Way.svelte";
  import { push } from "../push";
  import { clockTime, fullDay, shortDay } from "../say";
  import { screen } from "../screen.svelte.ts";
  import { zoned } from "../zoned.svelte.ts";

  const list = briefNow();
  const brief = $derived(list.brief.data);
  const status = $derived(list.status.data);
  // The line keeps its place while the day is not sure.
  const day = $derived(zoned() ? fullDay(list.now.toISOString()) : "\u00a0");

  // While the first copy runs, the brief grows.
  const copy = $derived(status && copying(status).length ? status.messages : null);
  const n = (count: number) => count.toLocaleString("en-US");

  // The petals stand in the order of the list. What a source has more has its petals too, after the rows of its group.
  const petals = $derived(list.groups.filter(needs).flatMap((g) => {
    const long = g.name === "Now" || g.name === "Iris needs you";
    const more = g.rest.flatMap((r) => Array.from({ length: Math.min(r.n, MOST) }, (_, i) => `${r.of} ${i}`));
    return [...g.things.filter((t) => !t.calm).map((t) => t.id), ...more].map((id, i) => ({ id, gap: !i, long, on: id === nav.page }));
  }));

  // A long group shows its first rows. It never hides the open one.
  const FIRST = 12;
  const MORE = 20;
  let most: Record<string, number> = $state({});
  const limit = (g: Rows) => Math.max(most[g.name] ?? FIRST, g.things.findIndex((t) => t.id === nav.page) + 1);
  const further = (g: Rows) => Math.min(MORE, g.things.length - limit(g));

  // A quiet group is one line. It opens by a press, with its open page, and when nothing else is there.
  let turned: Record<string, boolean> = $state({});
  const fold = (g: Rows) => {
    if (needs(g) || !list.count) return undefined;
    const now = turned[g.name] ?? (!screen.small && g.things.some((t) => t.id === nav.page));
    return { open: now, act: () => ((turned[g.name] = !now), now || list.accept("quiet")) };
  };

  // Only the mails that a rule changed today. The other counts also have the changes that wait or that did not happen.
  const handled = $derived(brief?.handled?.today ?? 0);
  // Say it only when the engine says it now. An old status can be wrong.
  const sure = $derived(list.status.error ? undefined : status);
  const quiet = $derived(!!sure && silent(sure));
  const looks = $derived(!!brief && sure?.mode === "observe" && !Object.keys(brief?.handled?.verbs ?? {}).length);
</script>

{#snippet did()}<Way label={handled ? `Iris handled ${n(handled)} ${handled === 1 ? "mail" : "mails"} today` : "See what Iris did"} act={() => open("handled")} />{/snippet}

{#if !zoned() || (!brief && !list.brief.error)}
  <Head title="Your brief comes now." over={day}>{#if list.groups.length}Here is the rest.{/if}</Head>
  {#if !list.groups.length}<div class="wait" role="status" aria-label="Your brief comes now">{#each { length: screen.small ? 6 : 8 } as _, i (i)}<i></i>{/each}</div>{/if}
{:else if !brief}
  <Head title="Iris could not load your brief." over={day}>Nothing is lost.{#if list.groups.length}{" "}Here is the rest.{/if}</Head>
  <p class="foot"><Btn label="Try again" tone="go" act={() => void list.retry()} /></p>
{:else}
  {#if copy}
    <Head title="Your first brief grows now." over={day}>
      Iris copied {n(copy.fetched)} of {copy.total ? n(copy.total) : "all"} mails{across(status ?? null)}.{#if brief.oldest_fetched}{" "}This brief covers the mail since {shortDay(brief.oldest_fetched)}.{/if}
      <Track part={copy.total ? copy.fetched / copy.total : 0} label="Mails that Iris copied" />
      {#snippet side()}{#if list.count && !screen.small}<Iris look="small" {petals} count={list.count} />{/if}{/snippet}
    </Head>
  {:else if !screen.small}
    <Head title={headline(list.count, list.news)} over={day}>
      {@render did()}
      {#snippet side()}{#if list.count}<Iris look="small" {petals} count={list.count} />{/if}{/snippet}
    </Head>
  {:else if list.count}
    <div class="hero" data-k="hero">
      <Iris look="corner" {petals} count={list.count} />
      <!-- The iris takes the right side, so each line of the title is short. -->
      <Head title={headline(list.count).replace(" ", "\n").replace(" for", "\nfor")} over={day}>{@render did()}</Head>
    </div>
  {:else}
    <div class="bloom" data-k="bloom"><Iris /><Head title={headline(0, list.news)} over={day}>{@render did()}</Head></div>
  {/if}
{/if}

{#if zoned() && (brief || list.brief.error || list.groups.length || quiet)}
  {#if list.news}
    <Hint icon="down" fresh k="news" act={() => list.accept()}>{list.news === 1 ? "1 new thing came in. Show it" : `${n(list.news)} new things came in. Show them`}</Hint>
  {/if}
  {#if quiet}
    <Hint icon="wake" k="slow" on={nav.page === "slow"} act={() => pick("slow")}>The AI does not answer</Hint>
  {/if}

  {#each list.groups as g (g.name)}
    <Group title={g.name} fold={fold(g)} sum={sum(g)}>
      {#each g.things.slice(0, limit(g)) as t (t.id)}
        <Row id={t.id} title={t.title} sub={t.sub} said={t.said} face={t.face} chip={t.chip} calm={t.calm} on={t.id === nav.page} act={() => pick(t.id)} push={push(t, g.name)} quick={t.code ? code : undefined} />
        {#snippet code()}<Code id={t.id} code={t.code ?? ""} />{/snippet}
      {/each}
      {#if further(g) > 0}
        <p class="further"><Btn label="Show {further(g)} more" tiny k="b:more {g.name}" act={() => void (most[g.name] = limit(g) + MORE)} /></p>
      {:else}
        {#each g.rest as r (r.of)}
          {@const { text, list: to } = beyond(r)}
          <p class="under">{#if to}<Way label={text} act={() => show(to, "find")} />{:else}{text}{/if}</p>
        {/each}
      {/if}
    </Group>
  {/each}

  <div class="feet" data-k="foot">
    {#if list.part}<p class="foot" role="status">A part of your brief did not load. Iris tries again each minute.</p>{/if}
    <!-- The page has the dangerous mails of any age, so the way there is always the same. -->
    {#if brief}<p class="foot">{brief.hostile ? `Iris kept ${n(brief.hostile)} dangerous ${brief.hostile === 1 ? "mail" : "mails"} out of your brief in the last 7 days.` : "Iris keeps dangerous mails out of your brief."} <Way label="See all" act={() => open("held")} /></p>{/if}
    {#if brief?.declined}<p class="foot">You ignored {n(brief.declined)} {brief.declined === 1 ? "person" : "people"}. <Way label="See who" act={() => open("ignored")} /></p>{/if}
    {#if brief?.not_understood}<p class="foot">Iris could not read {n(brief.not_understood)} {brief.not_understood === 1 ? "mail" : "mails"}. {brief.not_understood === 1 ? "It is" : "They are"} still in your mailbox.</p>{/if}
    {#if looks}<p class="foot">Iris only looks. It changed nothing in your mailbox.</p>{/if}
  </div>
{/if}

<style>
  .hero {
    position: relative;
    height: 216px;
    margin-bottom: -12px;
    /* The iris goes over the side of the phone. */
    overflow-x: clip;
  }
  .hero :global(.top) {
    position: relative;
    padding-right: 0;
  }
  .hero :global(h1) {
    white-space: pre-line;
  }
  .hero :global(.top > div) {
    flex: none;
  }
  .bloom {
    padding-top: 16px;
    text-align: center;
  }
  .bloom :global(.eye) {
    width: min(304px, 80vw);
    margin: 0 auto;
  }
  .wait {
    padding: 24px 16px 0 24px;
  }
  .wait i {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 56px;
    animation: wait 1.2s var(--ease) infinite alternate;
  }
  .wait i::before {
    content: "";
    width: 36px;
    height: 36px;
    border-radius: var(--radius-full);
    background: var(--tint-text);
  }
  .wait i::after {
    content: "";
    flex: 1;
    height: 28px;
    background:
      linear-gradient(var(--tint-text), var(--tint-text)) 0 0 / 72% 12px no-repeat,
      linear-gradient(var(--tint-text), var(--tint-text)) 0 100% / 48% 12px no-repeat;
  }
  .wait i:nth-child(3n + 2)::after {
    background-size: 56% 12px, 64% 12px;
  }
  .wait i:nth-child(3n)::after {
    background-size: 80% 12px, 36% 12px;
  }
  @keyframes wait {
    from {
      opacity: 0.4;
    }
  }
  .further {
    margin: 8px 16px;
  }
  .under {
    padding: 8px 16px 0;
    color: var(--color-text-muted);
    font-size: var(--font-size--1);
    line-height: 1.25rem;
  }
  .foot {
    padding: 24px 16px 4px 24px;
    color: var(--color-text-muted);
    font-size: var(--font-size--1);
    line-height: 1.25rem;
  }
  .foot + .foot {
    padding-top: 12px;
  }

  @media (max-width: 880px) {
    .wait,
    .foot,
    .under {
      padding-left: 20px;
    }
    .further {
      margin-left: 20px;
    }
  }
</style>
