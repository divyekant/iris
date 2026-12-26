<!--
  The first start: connect the mailbox, copy the mail, choose what reads it, and approve the cost. One step at a time,
  with no places around it. The iris grows with the copy, and it is complete only when the copy is complete.
-->
<script lang="ts">
  import type { Account, Status } from "../../api";
  import { across, copying, signIn } from "../../format";
  import { todo } from "../accounts";
  import { dock } from "../dock.svelte.ts";
  import { first, keep } from "../first.svelte.ts";
  import { copied, halted, ours, step, type Kept } from "../first";
  import { live, type Live } from "../load.svelte.ts";
  import { reader, spending } from "../model.svelte.ts";
  import { change } from "../motion";
  import Answers from "../parts/Answers.svelte";
  import Btn from "../parts/Btn.svelte";
  import Chip from "../parts/Chip.svelte";
  import Command from "../parts/Command.svelte";
  import Icon from "../parts/Icon.svelte";
  import Iris from "../parts/Iris.svelte";
  import Track from "../parts/Track.svelte";
  import Way from "../parts/Way.svelte";
  import type { Bar } from "../parts/types";
  import { screen } from "../screen.svelte.ts";
  import { copies, some, type ModelSetting } from "../settings";
  import Connect from "./settings/Connect.svelte";
  import Lost from "./settings/Lost.svelte";
  import Reads from "./settings/Reads.svelte";
  import Spend from "./settings/Spend.svelte";

  let { status }: { status: Live<Status> } = $props();
  const setting = live<ModelSetting>("model", 5_000);
  const form = reader(setting);
  const money = spending(setting);

  const now = $derived(status.data && ours(status.data));
  const real = $derived(now && step(now, setting.data, first.kept));
  const at = $derived(real === "cost" && first.again === "model" ? "model" : real);
  const stop = $derived(now && halted(now));
  /** The mailbox that copies now, or that is ready. Undefined: each copy that is not complete stopped. */
  const account = $derived(now && (copying(now)[0] ?? (stop ? undefined : now.accounts[0])));
  const part = $derived(now ? copied(now) : 0);
  const mails = $derived(now?.messages ?? { fetched: 0, total: 0, understood: 0 });
  /** Iris removes another mailbox now. */
  const going = $derived(status.data?.accounts.length !== now?.accounts.length);
  // The phone shows the upper half of the iris. It turns, so that the place where it grows is always in sight.
  const turn = $derived(Math.min(0, 60 - part * 360));
  const n = (count: number) => count.toLocaleString("en-US");

  // The first start that a browser shows is begun there, at each step: a copy that completes must not take it away.
  // Without a mailbox, each earlier answer of this browser is about a mailbox that is gone.
  $effect(() => {
    if (real === "connect" || (real && !first.kept)) keep("begun");
  });

  let side = $state<HTMLElement>();
  /** Go to another step. The keyboard and the screen reader go on at its title. */
  const to = (work: () => void, back = false) =>
    change(work, {
      from: back ? "left" : "right",
      then: () => side?.querySelector("article")?.focus(),
    });
  const goes = (kept: Kept, back = false) => to(() => ((first.again = ""), keep(kept)), back);

  async function save() {
    const same = first.again;
    if (await form.save()) to(() => first.again === same && (first.again = ""));
  }
  async function approve() {
    if (await money.approve()) to(() => {});
  }
  // The copy began a moment ago, so no mail waits yet. The cost of nothing helps nobody, so ask again.
  $effect(() => {
    if (at !== "cost" || part === 1 || money.estimate?.messages !== 0) return;
    // One at a time: the next one waits for the end of the last one.
    let over = false;
    let timer = setTimeout(async function look() {
      await money.look();
      if (!over) timer = setTimeout(look, 5_000);
    }, 5_000);
    return () => ((over = true), clearTimeout(timer));
  });

  const back = (act: () => void) => ({ label: "Back", local: true, act });
  const bar = $derived.by((): Bar | undefined => {
    // A stopped copy needs the sign-in first. The other steps do not wait for it.
    if (at === "copy") return { main: { label: "Go on", tone: stop && !account ? undefined : "go", local: true, act: () => goes("read") } };
    if (at === "model") {
      const saved = !!setting.data?.model && !form.dirty;
      return {
        no: back(() => goes("begun", true)),
        main: saved ? { label: "Go on", tone: "go", local: true, act: () => to(() => (first.again = "")) } : { label: "Test and save", tone: "go", busy: form.busy ? "Iris tests it" : undefined, act: () => void save() },
      };
    }
    if (at === "cost")
      return {
        no: back(() => to(() => (first.again = "model"), true)),
        main: { label: "Approve", tone: "go", off: !money.estimate?.code, busy: money.busy ? "Iris saves it" : undefined, act: () => void approve() },
      };
    if (at === "ready") return { main: { label: "Open the brief", tone: "go", local: true, act: () => goes("done") } };
    return undefined;
  });
  // On the phone, the answers are in the bar of the frame.
  $effect(() => (screen.small && bar ? dock.take({ get bar() { return bar; }, unread: () => "", read() {} }) : undefined));

  const STAGES = ["Connect", "Copy", "Read"];
  const stage = $derived(at === "connect" ? 0 : at === "copy" ? 1 : 2);
  const other = $derived(["", "list"].includes(form.problem.field) ? form.problem.text : "");
</script>

{#snippet skip(text: string)}<p class="note">{text} <Way label="Do this later" act={() => goes("done")} /></p>{/snippet}

{#snippet again(of: Account)}
  {@const next = todo(of)}
  {#if next}
    <div class="box look"><b>{next.title}</b><span>{next.how}</span></div>
    <Command text={next.command} />
  {/if}
{/snippet}

<div class="start" data-k="start">
  <div class="left" data-tauri-drag-region><div class="eyes" style:transform={screen.small ? `rotate(${turn}deg)` : undefined}><Iris part={Math.max(0.04, part)} late={!!stop} /></div></div>
  <main class="pane" bind:this={side}>
    {#key at}
      <div class="scroll">
        <article class="page" tabindex="-1" aria-label="The first start">
          <div class="text">
            <ol class="stage fine muted" aria-label="Steps">
              {#each STAGES as name, i (name)}
                <li aria-current={i === stage ? "step" : undefined}>
                  {#if i === 1 ? part === 1 && !stop : i < stage}<Icon name="tick" size={16} line={2.2} />{/if}
                  {name}{#if i === 1 && stop}<Chip text="Stopped" tone="late" />{:else if i === 1 && stage > 1 && part < 1 && !going}{" "}<span class="part">{Math.floor(part * 100)}%</span>{:else if i === 1 ? part === 1 : i < stage}<span class="unseen">, done</span>{/if}
                </li>
              {/each}
            </ol>

            {#if at === "connect"}
              <h1 class="voice">Connect your mailbox.</h1>
              <p class="lead">Iris copies your mail to the machine that runs it. The copy changes nothing in your mailbox.</p>
              <Connect />
            {:else if at === "copy" && now}
              {#if stop && !account}
                <h1 class="voice">The copy stopped.</h1>
                <p class="lead">{signIn(stop).who} stopped the sign-in of {stop.address}.{#if !going}{" "}Iris copied {n(mails.fetched)} of {mails.total ? n(mails.total) : "all"} mails{across(now)}.{/if}</p>
                {@render again(stop)}
                <p class="note">Nothing in your mailbox changed. After you sign in, the copy goes on from here. This page goes on by itself.</p>
              {:else if account && part === 1}
                <h1 class="voice">Your mail is here.</h1>
                <p class="lead">Iris copied {going ? "the mail" : some(mails.fetched, "mail")} from {account.address}{across(now) && " and your other accounts"}.</p>
                <p class="note">Iris only reads. Nothing in your mailbox changed.</p>
              {:else if account}
                <h1 class="voice">Iris copies your mail.</h1>
                <p class="lead">{#if mails.total}{n(mails.fetched)} of {n(mails.total)} mails{across(now) || ` from ${account.address}`}.{:else if going}Iris removes another mailbox now. After that, you see here how far the copy of {account.address} is.{:else}Iris looks at how much mail {account.address} has.{/if}</p>
                {#if !going}<Track {part} label="Mails that Iris copied" />{/if}
                {#if copies(account) === "failed"}<div class="box" role="status"><b>The last try failed</b><span>Iris tries again each minute. What it copied stays.</span></div>{/if}
                <p class="note">Iris only reads. Nothing in your mailbox changes. The copy goes on while you do the next step.</p>
                {#if stop}
                  <h2 class="voice">One copy stopped.</h2>
                  <p class="note">{signIn(stop).who} stopped the sign-in of {stop.address}. After you sign in, its copy goes on.</p>
                  {@render again(stop)}
                {/if}
              {/if}
            {:else if at === "model"}
              <h1 class="voice">Choose what reads your mail.</h1>
              <p class="lead">An AI reads each mail for you, one time. You decide where the text goes.</p>
              {#if other}<div class="box bad" role="alert"><b>{other}</b></div>{/if}
              <Reads {form} />
              {#if !setting.data?.model}{@render skip("Without an AI, Iris uses only simple rules.")}{/if}
            {:else if at === "cost"}
              <h1 class="voice">How much may Iris spend?</h1>
              <Spend {money} />
              {#if part < 1 && money.estimate}<p class="note">This is the cost of the mail that is here now. {copying(now ?? null).length ? "The copy still runs, so more mail comes." : "More mail comes after you sign in again."}</p>{/if}
              {@render skip("Until you approve an amount, this AI reads no mail.")}
            {:else if at === "ready"}
              {#if !mails.fetched}
                <h1 class="voice">Iris is ready.</h1>
                <p class="lead">Your newest mail comes first. Your brief grows with it.</p>
              {:else if mails.understood < mails.fetched}
                <h1 class="voice">Your newest mail is here.</h1>
                <!-- No "of 40 mails": the copy has your drafts and what you sent too, and Iris does not read those. -->
                <p class="lead">Your brief grows with each mail that Iris reads.{#if mails.understood}{" "}It read {some(mails.understood, "mail")} so far.{/if}</p>
              {:else}
                <h1 class="voice">Your brief is ready.</h1>
                <p class="lead">Iris read {some(mails.fetched, "mail")}.</p>
              {/if}
              <p class="note">You can start now.{#if part < 1 && !stop}{" "}Iris copies your older mail while you work.{/if}</p>
            {:else}
              <Lost of={now ? setting : status} what={now ? "the setting of the AI" : "how far the copy is"} />
            {/if}
            <!-- The step stays when a later read fails, but its words can be old then. -->
            {#if at && status.error}
              <Lost of={status} what="how far the copy is" />
            {:else if at && stage === 2}
              <Lost of={setting} what="the setting of the AI" />
            {/if}
            {#if stop && stage === 2}
              <div class="box look"><b>{account ? "One copy stopped" : "The copy stopped"}</b><span>{signIn(stop).who} stopped the sign-in of {stop.address}.</span><span class="two"><Btn label="Sign in again" tiny act={() => goes("begun", true)} /></span></div>
            {/if}
          </div>
          {#if bar && !screen.small}<Answers {...bar} />{/if}
        </article>
      </div>
    {/key}
  </main>
</div>

<style>
  .start {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 560px);
    grid-row: 2;
    grid-column: 1 / -1;
    overflow: hidden;
    background: var(--color-list);
  }
  .left {
    display: grid;
    place-items: center;
    padding: 32px;
    container-type: size;
  }
  .eyes {
    width: min(560px, 80cqw, 80cqh);
  }
  .pane {
    position: relative;
    overflow: hidden;
    background: var(--color-page);
  }
  .scroll {
    height: 100%;
    overflow: hidden auto;
    scrollbar-width: none;
  }
  .page {
    display: flex;
    flex-direction: column;
    min-height: 100%;
    padding: max(32px, 8vh) 48px 0;
    outline: 0;
  }
  .text {
    padding-bottom: 32px;
  }
  .stage {
    display: flex;
    gap: 24px;
    margin: 0;
  }
  .stage li {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .stage [aria-current] {
    color: var(--color-text);
    font-weight: 600;
  }
  .part {
    font-variant-numeric: tabular-nums;
  }
  h1 {
    margin: 16px 0 0;
    font-size: var(--font-size-4);
    letter-spacing: -0.01em;
    line-height: 2.25rem;
    text-wrap: balance;
  }
  @media (max-width: 1100px) {
    .start {
      grid-template-columns: minmax(0, 1fr) minmax(0, 480px);
    }
    .page {
      padding-inline: 32px;
    }
  }
  /* The phone: the upper half of the iris stands over the sheet, and all of it scrolls. */
  @media (max-width: 880px) {
    .start {
      display: flex;
      flex-direction: column;
      grid-column: 1;
      overflow: hidden auto;
      scrollbar-width: none;
    }
    .left {
      flex: none;
      place-items: end center;
      height: 160px;
      padding: 0;
      overflow: hidden;
      container-type: normal;
    }
    .eyes {
      width: 280px;
      height: 280px;
      margin-bottom: -88px;
      transition: transform var(--time-far) var(--ease);
    }
    .pane {
      flex: 1 0 auto;
      border-radius: 24px 24px 0 0;
    }
    .scroll {
      height: auto;
      overflow: visible;
    }
    .page {
      min-height: 0;
      padding: 24px 20px var(--room, 32px);
    }
    .text {
      padding: 0;
    }
  }
  /* The keyboard is open, or the phone lies on its side: the words need the room. */
  @media (max-width: 880px) and (max-height: 480px) {
    .left {
      display: none;
    }
  }
</style>
