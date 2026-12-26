<!-- Under the words of a mail: Iris writes for you, and the files. -->
<script lang="ts">
  import { change } from "../motion";
  import type { Reply } from "../reply.svelte.ts";
  import Btn from "./Btn.svelte";
  import File from "./File.svelte";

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
  <File name={file.name} size={file.size} drop={() => change(() => reply.detach(file), { then: () => clip?.querySelector("button")?.focus() })} />
{/each}
