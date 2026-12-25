<!-- One notice at the edge of the window: what happened, and Undo. On the phone it stands above the bar. -->
<script lang="ts">
  import { dock } from "../dock.svelte.ts";
  import { goOn, hold, hush, notice, undo } from "../notice.svelte.ts";
  import Btn from "./Btn.svelte";
  import Icon from "./Icon.svelte";

  const now = $derived(notice());
  // Where the keyboard was. It goes back there when the notice takes the focus with it.
  let before: HTMLElement | null = null;
  const gone = () => () => {
    // A part that leaves the page gives no `pointerleave` and no `focusout`.
    hold("pointer", false), hold("focus", false);
    if (document.activeElement === document.body) before?.focus({ preventScroll: true });
    before = null;
  };
</script>

<div class="notices" class:top={dock.mode === "field" || dock.mode === "ask"} aria-live="polite">
  {#if now}
    {#key now}
      <div
        class="notice" class:bad={now.bad} role="group" aria-label={now.text} {@attach gone}
        onpointerenter={() => hold("pointer", true)} onpointerleave={() => hold("pointer", false)}
        onfocusin={(e) => {
          hold("focus", true);
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) before = e.relatedTarget as HTMLElement | null;
        }}
        onfocusout={(e) => (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) || hold("focus", false)}
      >
        <p><b>{now.text}</b>{#if now.about}<span class="fine muted">{now.about}</span>{/if}</p>
        {#if now.step}<Btn {...now.step} tiny act={goOn} />{/if}
        {#if now.undo}<Btn label="Undo" tiny act={undo} />{/if}
        <button type="button" class="shut" onclick={hush}><Icon name="close" size={16} line={2} /><span class="unseen">Close</span></button>
      </div>
    {/key}
  {/if}
</div>

<style>
  .notices {
    position: absolute;
    z-index: 9;
    right: 0;
    bottom: 0;
    width: clamp(344px, 100vw - 1304px, 392px);
    pointer-events: none;
  }
  .notice {
    position: absolute;
    right: 16px;
    bottom: 16px;
    left: 16px;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 56px;
    padding: 8px 8px 8px 20px;
    border-radius: var(--radius-xl);
    background: color-mix(in srgb, var(--color-text) 14%, var(--color-page));
    box-shadow: 0 0 0 1px var(--tint-line), var(--shadow);
    pointer-events: auto;
  }
  .bad {
    background: color-mix(in srgb, var(--color-error) 16%, var(--color-page));
    box-shadow: 0 0 0 1px var(--color-error), var(--shadow);
  }
  .bad b {
    color: var(--color-error);
  }
  p {
    flex: 1;
    line-height: 1.25rem;
  }
  b,
  p span {
    display: block;
    overflow: hidden;
    overflow-wrap: anywhere;
    text-overflow: ellipsis;
  }
  .shut {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--radius-full);
  }
  .shut::after {
    content: "";
    position: absolute;
    inset: -6px;
  }
  /* With less room, the notice stands over the end of the list. */
  @media (max-width: 1240px) {
    .notices {
      right: auto;
      left: 88px;
      width: clamp(376px, 31vw, 480px);
    }
  }
  @media (max-width: 880px) {
    .notices {
      z-index: 6;
      right: 0;
      /* 8px above the bar. `--room` ends 32px above it. */
      bottom: calc(var(--room) - 24px);
      left: 0;
      width: auto;
    }
    .notice {
      right: 8px;
      bottom: 0;
      left: 8px;
    }
    /* The field or a question fills the end of the window. */
    .top {
      z-index: 9;
      top: 0;
      bottom: auto;
    }
    .top .notice {
      top: calc(8px + env(safe-area-inset-top));
      bottom: auto;
    }
  }
</style>
