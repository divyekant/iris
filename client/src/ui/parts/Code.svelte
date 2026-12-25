<!-- The code of a row, to copy with one press. It says at the place of the press that it worked. -->
<script lang="ts">
  import { copyText } from "../../format";
  import { change } from "../motion";
  import { tell } from "../notice.svelte.ts";
  import Btn from "./Btn.svelte";

  let { id, code }: { id: string; code: string } = $props();
  const digits = $derived(/^\d{6}$/.test(code) ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function copy() {
    clearTimeout(timer);
    // The browser can refuse it. Then the code stands there as text, to select.
    if (!(await copyText(code))) return tell({ text: "Your browser did not copy the code", about: code, bad: true });
    change(() => (copied = true));
    timer = setTimeout(() => change(() => (copied = false)), 2000);
  }
  $effect(() => () => clearTimeout(timer));
</script>

<span><Btn label={copied ? "Copied" : digits} icon={copied ? "tick" : "copy"} more={copied ? "" : "Copy the code"} tiny k="b:code {id}" act={() => void copy()} /></span>

<style>
  span :global(.btn) {
    font-family: var(--font-family-mono);
    font-size: var(--font-size-0);
  }
</style>
