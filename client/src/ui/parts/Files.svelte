<!-- Under the words of a mail: Iris writes for you, and the files. -->
<script lang="ts">
  import { bytes } from "../../format";
  import { change } from "../motion";
  import type { Reply } from "../reply.svelte.ts";
  import Btn from "./Btn.svelte";
  import Icon from "./Icon.svelte";

  let { reply }: { reply: Reply } = $props();
  let input = $state<HTMLInputElement>();
  let clip = $state<HTMLElement>();
  function chosen() {
    const files = [...(input?.files ?? [])];
    // The same file again is a new choice.
    if (input) input.value = "";
    void reply.attach(files);
  }
</script>

<!-- With no model, Iris cannot write. -->
{#if reply.at?.status.data?.model !== false}
  <Btn label={reply.byIris ? "Write it again" : "Write it for me"} icon="spark" tiny busy={reply.drafting ? "Iris writes" : ""} act={() => void reply.write()} k="wr" />
{/if}
<span bind:this={clip}><Btn label="Attach" icon="clip" tiny busy={reply.adding ? "Attaching" : ""} act={() => input?.click()} k="clip" /></span>
<input bind:this={input} type="file" multiple hidden aria-label="Files" onchange={chosen} />
{#each reply.files as file (file.sha256 + file.name)}
  <span class="file fine" title={file.name}>
    <span>{file.name}</span><small class="fine muted">{bytes(file.size)}</small>
    <button type="button" aria-label="Remove {file.name}" onclick={() => change(() => reply.detach(file), { then: () => clip?.querySelector("button")?.focus() })}><Icon name="close" size={12} line={2.4} /></button>
  </span>
{/each}

<style>
  .file {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    height: 32px;
    padding-left: 12px;
    border-radius: var(--radius-full);
    background: var(--tint-text);
  }
  .file > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small {
    flex: none;
  }
  button {
    position: relative;
    display: grid;
    flex: none;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--radius-full);
    color: var(--color-text-muted);
  }
  button::after {
    content: "";
    position: absolute;
    inset: -6px;
  }
</style>
