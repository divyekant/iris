<!--
  The band over the full width, for the two states that change each page: Iris is stopped, and Iris does not
  answer. It says what is wrong and holds the way out. It also asks the engine again, so the band goes by itself.
-->
<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { access } from "../../access.svelte.ts";
  import { loadOutbox, UNREACHABLE, type Outbox } from "../../api";
  import { copyText } from "../../format";
  import { act, pending, refresh, stopState } from "../../stop.svelte.ts";
  import { lacks, live, wake } from "../load.svelte.ts";
  import { change } from "../motion";
  import { tell } from "../notice.svelte.ts";
  import { screen } from "../screen.svelte.ts";
  import { patient } from "../sources";
  import { leave, trouble, type Fix, type Trouble } from "../trouble";
  import Btn from "./Btn.svelte";

  // The mails that leave after Resume. A view that changes the Outbox reads the same thing. This reads all its pages,
  // because only the send itself says if it can leave. So it reads nothing while Iris runs.
  const outbox = live<Outbox>("outbox", () => (stopState.stopped || stopState.busyAction === "stop" ? 5000 : undefined), loadOutbox);
  const mails = $derived(outbox.data && !outbox.data.next ? outbox.data.sends.filter((s) => s.leaves && s.readable && !s.bcc_check).length : undefined);
  // How many reads in a row got an answer that does not say if Iris is stopped.
  let misses = $state(0);
  // The last problem, until the page read all again after it.
  let held = $state("");
  let looking = $state(false);
  const away = $derived(access.problem === UNREACHABLE);
  const problem = $derived(access.problem || held || (lacks() ? UNREACHABLE : ""));
  const next = $derived(trouble({ problem, stop: stopState, wanted: stopState.known ? "" : pending(), lost: misses > 1, mails }));

  let asks: Promise<string> | undefined;
  /** Ask the engine if Iris is stopped, and give the problem when no answer came. One question at a time. */
  const check = (): Promise<string> => (asks ??= refresh().then(() => {
    misses = stopState.known || access.problem ? 0 : misses + 1;
    asks = undefined;
    return stopState.known ? "" : access.problem;
  }));
  const every = $derived(away || (!stopState.known && !access.problem) ? 5000 : stopState.stopped && (stopState.live || stopState.busy) ? 2000 : 30_000);
  const seen = () => document.visibilityState !== "hidden" && void check();
  $effect(() => {
    const timer = setInterval(seen, every);
    return () => clearInterval(timer);
  });
  onMount(() => void check());
  // Iris was away, so the page can be old: it reads all again. The band stays until that ended, and as long as a thing of
  // the page got no answer. One read can fail each time while the others work, so there are 5 seconds between two looks.
  let nth = 0;
  let rest = 0;
  async function look() {
    const mine = ++nth;
    looking = true;
    const done = await patient(Promise.all([check(), wake()]));
    if (mine !== nth) return;
    [looking, held, rest] = [false, access.problem || (done?.[0] ?? ""), performance.now() + 5000];
  }
  $effect(() => {
    if (access.problem) held = access.problem;
    else if (problem && !looking) {
      const timer = setTimeout(look, rest - performance.now());
      return () => clearTimeout(timer);
    }
  });
  // After a Stop and a Resume, each page shows the state of now at once.
  let stopped = false;
  $effect(() => {
    if (stopped === stopState.stopped) return;
    stopped = stopState.stopped;
    if (!access.problem) untrack(() => void look());
  });

  // What the person sees. It changes with a motion, after the page of now is drawn.
  let shown = $state.raw<Trouble | null>(null);
  let box = $state<HTMLElement>();
  // The person pressed Stop on this page. That button goes away, so the keyboard goes on at the band.
  let mine = false;
  $effect(() => {
    if (stopState.busyAction === "stop") mine = true;
    if (JSON.stringify(next) !== untrack(() => JSON.stringify(shown))) void tick().then(show);
  });
  function show() {
    if (JSON.stringify(next) === JSON.stringify(shown)) return;
    const had = mine || !!box?.contains(document.activeElement);
    change(() => (shown = next), {
      band: true,
      then() {
        // Only the first band after the press moves the keyboard: a page with its own Stop looks after its buttons.
        mine = false;
        if (!had || (document.activeElement && document.activeElement !== document.body)) return;
        (box ?? document.querySelector<HTMLElement>(".pane article, .list button"))?.focus({ preventScroll: true });
      },
    });
  }

  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => () => clearTimeout(timer));
  async function copy() {
    const code = box?.querySelector("code");
    if (!code) return;
    clearTimeout(timer);
    if (await copyText(code.textContent ?? "")) {
      copied = true;
      timer = setTimeout(() => (copied = false), 2000);
      return;
    }
    getSelection()?.selectAllChildren(code);
    tell({ text: "Your browser did not copy it", about: "The command is selected. Copy it with the keyboard." });
  }
  async function resume() {
    await act("resume");
    // Only a real resume gives a note.
    if (!stopState.note) return;
    stopState.note = "";
    await patient(outbox.again());
    const n = mails;
    tell({ text: "Iris runs again", about: `${n ? `${leave(n)[0].toUpperCase()}${leave(n).slice(1)} in one minute. ` : ""}Start a job again if the stop ended it.` });
  }
  const FIX: Record<Fix, () => { label: string; act: () => void }> = {
    stop: () => ({ label: pending() === "stop" || (stopState.stopped && stopState.known) ? "Stop again" : "Stop Iris", act: () => void act("stop") }),
    resume: () => ({ label: !stopState.known ? "Resume again" : "Resume", act: () => void resume() }),
    check: () => ({ label: "Check again", act: () => void check() }),
    copy: () => ({ label: copied ? "Copied" : "Copy the command", act: () => void copy() }),
    reload: () => ({ label: "Load again", act: () => location.reload() }),
  };
  // Nobody types a command on the phone, so it has no button for it.
  const fixes = $derived(shown?.fixes.filter((f) => f !== "copy" || !screen.small) ?? []);
  const words = $derived(((screen.small && shown?.short) || shown?.text || "").split("`"));
</script>

<svelte:window onfocus={seen} />
<svelte:document onvisibilitychange={seen} />

<div class="says" aria-live="polite">
  {#if shown}
    <section class="band" class:many={fixes.length > 1} aria-label={shown.title.replace(/\.$/, "")} tabindex="-1" data-tauri-drag-region bind:this={box}>
      <p data-tauri-drag-region><b>{shown.title}</b> {#each words as part, i (i)}{#if i % 2}<code>{part}</code>{:else}{part}{/if}{/each}</p>
      {#if fixes.length}<span class="fixes">{#each fixes as name (name)}<Btn {...FIX[name]()} k="band:{name}" />{/each}</span>{/if}
    </section>
  {/if}
</div>

<style>
  .says {
    grid-row: 1;
    grid-column: 1 / -1;
  }
  .band {
    display: flex;
    align-items: center;
    gap: 8px 24px;
    min-height: 60px;
    padding: 8px 24px;
    background: var(--color-warning);
    color: var(--color-on-warning);
    outline: none;
  }
  p {
    flex: 1;
    overflow-wrap: anywhere;
    text-wrap: pretty;
  }
  code {
    background: color-mix(in srgb, var(--color-on-warning) 12%, transparent);
  }
  .fixes {
    display: flex;
    flex: none;
    gap: 8px;
  }
  /* The window buttons of the Mac app stand over the start of the band. */
  :global(:root[data-shell="mac"]) .band {
    padding-left: 96px;
  }
  .band :global(.btn),
  .band :global(.btn:hover) {
    background: var(--color-on-warning);
    color: var(--color-warning);
  }
  .band :global(.btn:hover) {
    background: color-mix(in srgb, var(--color-on-warning) 84%, var(--color-warning));
  }
  .band :global(:focus-visible) {
    outline-color: var(--color-on-warning);
  }
  @media (max-width: 880px) {
    .band {
      gap: 8px 16px;
      padding: 8px 16px;
      /* The strip of the clock over the band has its color too. */
      box-shadow: 0 -64px 0 var(--color-warning);
      font-size: var(--font-size--1);
      line-height: 1.25rem;
    }
    /* Two buttons have a line of their own. */
    .many {
      flex-wrap: wrap;
    }
    .many p {
      flex-basis: 100%;
    }
  }
</style>
