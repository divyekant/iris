<!-- The mails of one conversation, oldest first. The newest is open, and an older mail is one line. A press opens it in its place. -->
<script lang="ts" module>
  import type { ComponentProps, Snippet } from "svelte";
  import Mail from "./Mail.svelte";

  /** `why`: why this mail has no text here. `late`: it came after newer mails, so it is open from the start and says why it stands there. */
  export type ThreadMail = Omit<ComponentProps<typeof Mail>, "end"> & { id: string; why?: string; late?: boolean };
</script>

<script lang="ts">
  import { tick } from "svelte";
  import Btn from "./Btn.svelte";
  import Old from "./Old.svelte";
  import { hiddenMails } from "../say";

  let {
    mails, main = [], before = 0, still = false, files,
  }: {
    mails: ThreadMail[];
    /** The mails that are open from the start, with the newest one. */
    main?: string[];
    /** How many mails are older than the first one here. Iris does not show them. */
    before?: number;
    /** The mails can be old, so no link of them opens. They look the same. */
    still?: boolean;
    /** What stands at the end of a mail: its files. */
    files?: Snippet<[string]>;
  } = $props();

  let opened = $state<string[]>([]);
  let all = $state(false);
  let box: HTMLElement;
  const first = (id: string) => id === mails.at(-1)?.id || main.includes(id) || !!mails.find((m) => m.id === id)?.late;
  const isOpen = (id: string) => first(id) || opened.includes(id);
  // The newest mail must stand near the top: of many closed mails, only the last 2 show. A mail that the person opens shows no other mail.
  const closed = $derived(mails.filter((m) => !first(m.id)));
  const hidden = $derived(all || closed.length <= 3 ? [] : closed.slice(0, -2).filter((m) => !opened.includes(m.id)));
  const list = $derived(mails.filter((m) => !hidden.includes(m)));

  /** Show it, and give the keyboard the first new thing. The line that had it is gone. */
  async function show(id: string, step: () => void) {
    step();
    await tick();
    box.querySelector<HTMLElement>(`[data-mail="${CSS.escape(id)}"]`)?.focus();
  }
</script>

<div class="thread" bind:this={box}>
  {#if before}<p class="note">{hiddenMails(before)}</p>{/if}
  {#if hidden.length}<p class="more"><Btn label="Show {hidden.length} older mails" tiny act={() => show(hidden[0].id, () => (all = true))} /></p>{/if}
  {#each list as { id, why, late, ...mail } (id)}
    <div data-mail={id} data-k="mail:{id}" tabindex="-1">
      {#if isOpen(id)}
        <Mail {...mail} {still}>{#snippet end()}{#if why}<p class="note">{why}</p>{/if}{#if late}<p class="note">This mail came later than its date says.</p>{/if}{@render files?.(id)}{/snippet}</Mail>
      {:else}
        <Old from={mail.from} you={mail.you} date={mail.date} text={mail.text} square={mail.square} bad={mail.bad} act={() => show(id, () => opened.push(id))} />
      {/if}
    </div>
  {/each}
</div>

<style>
  .thread {
    margin-top: 24px;
    border-top: 1px solid var(--tint-line);
  }
  :global(.lead + .thread),
  :global(h2 + .thread) {
    margin-top: 16px;
  }
  /* An open mail ends with a line, as a closed one does. */
  [data-mail]:not(:last-child) > :global(.mail) {
    padding-bottom: 16px;
    border-bottom: 1px solid var(--tint-line);
  }
  .more {
    padding: 8px 0;
    border-bottom: 1px solid var(--tint-line);
  }
</style>
