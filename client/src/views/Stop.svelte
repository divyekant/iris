<!--
  One Stop for all agent work (card R4-11, docs/specs/2026-11-17-stop.md).
  In the header: the Stop button. While Iris is stopped: a band above each
  view that says so, with Resume. A stop needs no confirmation: it changes
  no mail, and Resume undoes it.
-->
<script lang="ts">
  import { when } from "../format";
  import { act, pending, reread, stopState } from "../stop.svelte.ts";

  let { place }: { place: "button" | "band" } = $props();

  /** The time of the stop: only the clock time on the same day. */
  function since(value: string): string {
    const at = new Date(value);
    return at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString(undefined, { timeStyle: "short" }) : when(value);
  }
  const shared = stopState;
</script>

{#if place === "button" && (!shared.stopped || !shared.known)}
  <button
    class="stop-all"
    type="button"
    disabled={shared.busyAction === "stop"}
    aria-label={shared.busyAction === "stop" ? "Stopping all agent work" : "Stop all agent work"}
    title="Stop all agent work. Each running agent ends. After Resume, run a job again to start it."
    onclick={() => act("stop")}
  >
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2" /></svg>
  </button>
{/if}

{#if place === "band"}
  {#if shared.error}<p class="say error" role="alert">{shared.error}</p>{/if}
  {#if !shared.known}
    <section class="band" role="status" aria-label="Stop state not known">
      <p class="words">{shared.busyAction ? "Iris waits for the answer of the engine." : "Iris does not know if agent work is stopped now."}</p>
      <div class="actions">
        {#if shared.error && !shared.busyAction && pending()}
          <button class="btn again" type="button" disabled={shared.busyAction !== ""} onclick={() => act(pending() || "stop")}>{pending() === "stop" ? "Stop again" : "Resume again"}</button>
        {/if}
        <button class="btn again" type="button" disabled={shared.busyAction !== ""} onclick={() => reread()}>Check again</button>
      </div>
    </section>
  {:else if shared.stopped}
    <section class="band" role="status" aria-label="Iris is stopped">
      <div class="words">
        <p><strong>Iris is stopped</strong>{#if shared.since}{" "}<span class="since">since {since(shared.since)}</span>{/if}.</p>
        {#if shared.live === 0 && !shared.busy}
          <p class="muted">No agent runs, no mailbox change applies and no mail leaves.</p>
        {:else}
          <p class="muted">The stop is not complete yet.</p>
        {/if}
        {#if shared.live > 0}
          <p class="muted">{shared.live === 1 ? "1 agent session still stops" : `${shared.live} agent sessions still stop`}. Press Stop again in a moment.</p>
        {/if}
        {#if shared.busy}
          <p class="muted">A Gmail change was in progress at the stop. <a href="#/history">History</a> shows its result.</p>
        {/if}
      </div>
      <div class="actions">
        {#if shared.live > 0 || shared.busy}
          <button
            class="btn again"
            type="button"
            disabled={shared.busyAction !== ""}
            onclick={() => act("stop")}>Stop again</button>
        {/if}
        <button
          class="btn primary resume"
          type="button"
          disabled={shared.busyAction !== ""}
          onclick={() => act("resume")}>{shared.busyAction === "resume" ? "Resuming" : "Resume"}</button>
      </div>
    </section>
  {:else if shared.note}
    <p class="note" role="status">{shared.note}</p>
  {/if}
{/if}

<style>
  .stop-all {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-full);
    background: var(--tint-text);
    cursor: pointer;
    transition: background var(--transition-fast);
  }
  /* Quiet until you point at it: a stop must be in reach, not in the way. */
  .stop-all svg {
    fill: var(--color-text-muted);
    transition: fill var(--transition-fast);
  }
  .stop-all:is(:hover, :focus-visible) {
    background: var(--tint-error);
  }
  .stop-all:is(:hover, :focus-visible) svg {
    fill: var(--color-error);
  }
  .stop-all:disabled {
    cursor: default;
    opacity: 0.6;
  }
  .band {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3) var(--space-6);
    margin: 0 0 var(--space-6);
    padding: var(--space-3) var(--space-3) var(--space-3) var(--space-6);
    border-radius: var(--radius-xl);
    background: var(--tint-error);
  }
  .band p {
    margin: 0;
  }
  .since {
    color: var(--color-text-muted);
  }
  strong {
    font-weight: 600;
  }
  .actions {
    display: flex;
    gap: var(--space-2);
  }
  .note {
    margin: 0 0 var(--space-6);
    color: var(--color-text-muted);
  }
  @media (max-width: 600px), (any-pointer: coarse) {
    .stop-all {
      width: var(--size-touch);
      height: var(--size-touch);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .stop-all,
    .stop-all svg {
      transition: none;
    }
  }
</style>
