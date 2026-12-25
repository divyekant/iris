<!-- A command for the terminal, or an address, with a button that copies it. -->
<script lang="ts">
  import { copyText } from "../../format";
  import Btn from "./Btn.svelte";

  let { text, what = "the command" }: { text: string; what?: string } = $props();
  let state = $state<"" | "done" | "failed">("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function copy() {
    clearTimeout(timer);
    state = (await copyText(text)) ? "done" : "failed";
    timer = setTimeout(() => (state = ""), 2000);
  }
  $effect(() => () => clearTimeout(timer));
</script>

<div class="command">
  <!-- The keyboard can scroll a long command. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <code tabindex="0">{text}</code>
  <Btn label={state === "done" ? "Copied" : "Copy"} more={what} tiny act={copy} />
</div>
{#if state === "failed"}<p class="note" role="alert">Your browser did not copy it. Select the text and copy it.</p>{/if}

<style>
  .command {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    margin-top: 8px;
    padding: 0 8px 0 16px;
    border-radius: var(--radius-lg);
    background: var(--tint-text);
  }
  code {
    flex: 1;
    overflow: auto hidden;
    padding: 0;
    background: none;
    scrollbar-width: none;
    white-space: nowrap;
  }
  .command :global(.btn) {
    min-width: 72px;
  }
</style>
