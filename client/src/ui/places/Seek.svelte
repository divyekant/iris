<!-- The one field of Find: search while you type, or ask a question. On the phone it stands on the bar, near the thumb. -->
<script lang="ts">
  import { change } from "../motion";
  import Icon from "../parts/Icon.svelte";
  import { screen } from "../screen.svelte.ts";
  import { enter, seek } from "../seek.svelte.ts";

  let field: HTMLInputElement;
  // On the desktop, the place opens with the cursor in the field. The keyboard of a phone would hide the list.
  $effect(() => {
    if (!screen.small && !document.activeElement?.closest(".pane, .notice")) field.focus({ preventScroll: true });
  });
  function type(text: string) {
    // The first letter brings the results in place of the lists, and the results start at their top.
    if (!text.trim() !== !seek.text.trim()) change(() => seek.type(text));
    else seek.type(text);
    field.closest(".list")?.querySelector(".roll")?.scrollTo({ top: 0 });
  }
  function clear() {
    type("");
    field.focus();
  }
  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (screen.small) field.blur();
    void enter();
  }
</script>

<form class="seek" role="search" onsubmit={submit}>
  <Icon name="find" line={1.8} />
  <input
    bind:this={field} type="text" autocomplete="off" spellcheck="false" enterkeyhint="search" maxlength="500"
    aria-label="Search or ask" placeholder="Search, or ask a question"
    value={seek.text} oninput={() => type(field.value)} onkeydown={(e) => e.key === "Escape" && seek.text && clear()}
  />
  {#if seek.text}<button type="button" aria-label="Clear the search" onclick={clear}><Icon name="close" line={2} /></button>{/if}
</form>

<style>
  .seek {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    height: 44px;
    margin: 8px 16px 0 24px;
    padding-left: 16px;
    border-radius: var(--radius-full);
    background: var(--color-page);
  }
  .seek:focus-within {
    outline: 2px solid var(--color-primary);
  }
  input {
    height: 44px;
    outline: 0;
    text-overflow: ellipsis;
  }
  button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-full);
    color: var(--color-text-muted);
  }
  button:hover {
    color: var(--color-text);
  }

  @media (max-width: 880px) {
    /* tokens.css gives the place above the bar, or above the keyboard (`--low`). */
    .seek {
      position: absolute;
      z-index: 3;
      right: 8px;
      bottom: var(--low);
      left: 8px;
      height: 56px;
      margin: 0;
      background: var(--color-dock);
      box-shadow: 0 0 0 1px var(--tint-line), var(--shadow);
    }
    input,
    button {
      height: 56px;
    }
    button {
      width: 56px;
    }
  }
</style>
