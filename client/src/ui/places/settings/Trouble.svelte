<!-- Why nobody can change the rules here now. Without a way out on this page, it leads to the page of the rules. -->
<script lang="ts">
  import type { Policy } from "../../../api";
  import { change } from "../../motion";
  import { open } from "../../nav.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Way from "../../parts/Way.svelte";
  import { changes } from "../../rules";
  import { block } from "../../settings";

  let { policy, first = "" }: { policy: Policy; /** On another page: what the person can do after it, such as "change what Iris may do". */ first?: string } = $props();
  const why = $derived(block(policy));
  const file = $derived(policy.file);
  const BLOCKED = {
    broken: "Iris cannot use your rules, so it changes nothing",
    invalid: "The file with your rules has an error",
    changed: "Your rules changed outside Iris",
    missing: "The file with your rules is missing",
  };
  /** The place and the words of an error of the file. */
  const at = ({ line, message }: { line: number; message: string }) => `${line ? `Line ${line}: ` : ""}${message}`;
  const list = $derived(changes(policy));
  let whole = $state(false);
</script>

{#if why}
  <div class="box look">
    <b>{BLOCKED[why]}</b>
    {#if first}
      <span>Solve that first. Then you can {first}.</span>
      <Way label="Look at your rules" act={() => open("rules")} />
    {:else}
      {#if policy.error}<span>{at(policy.error)}. Correct it in the file policy.toml. Then say yes to the change here.</span>{/if}
      {#if file.state === "invalid"}
        <span class="error">{at(file.error)}</span>
        {#if !policy.error}<span>Iris uses your old rules, below, until you correct the file.{file.sha256 ? " If you drop your edit, Iris keeps a copy of it." : ""}</span>{/if}
      {:else if file.state === "changed"}
        {#if !policy.error}<span>Iris uses the old rules, below, until you say yes.</span>{/if}
        <ul>
          {#each list as { tag, title, text, was }, i (i)}
            <li><span class="tag fine">{tag}</span><div><strong>{title}</strong><p>{text}</p>{#if was}<p class="fine muted">Before: {was}</p>{/if}</div></li>
          {:else}
            <li>Only comments or spaces changed. The rules are the same.</li>
          {/each}
        </ul>
        <span><Btn label={whole ? "Hide the file" : "Show the file"} tiny open={whole} act={() => change(() => (whole = !whole))} /></span>
        <!-- The keyboard can scroll a long line. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        {#if whole}<pre tabindex="0">{file.text}</pre>{/if}
      {:else if file.state === "missing" && policy.version !== null}
        <span>Iris still uses the rules below. It can write the file (policy.toml) again.</span>
      {/if}
    {/if}
  </div>
{/if}

<style>
  ul {
    display: grid;
    gap: 12px;
    margin: 4px 0;
  }
  li {
    display: flex;
    gap: 12px;
    overflow-wrap: anywhere;
  }
  .tag {
    flex: none;
    width: 64px;
    line-height: 1.5rem;
  }
  .error {
    overflow-wrap: anywhere;
  }
  pre {
    overflow: auto;
    max-height: 320px;
    margin: 0;
    padding: 12px;
    border-radius: var(--radius-md);
    background: var(--tint-text);
    font: var(--font-size--1) / 1.25rem var(--font-family-mono);
  }
</style>
