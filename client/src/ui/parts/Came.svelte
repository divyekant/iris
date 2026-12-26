<!-- The files that came with a mail. A press downloads one: Iris opens no file. -->
<script lang="ts" module>
  import { get, type MailFiles } from "../../api";

  /** The files of a mail, or `gone`: why the engine has no list of them any more. */
  export type Files = MailFiles & { gone?: string };
  /** Read them for `live`. A 409 is an answer about this mail and no failure, so it takes the place of an older list. */
  export const came = (id: string) => (): Promise<Files> =>
    get<Files>(`messages/${id}/files`).catch((e: Error & { status?: number }) => {
      if (e.status !== 409) throw e;
      return { version: "", files: [], cut: false, blocked: null, gone: e.message };
    });
</script>

<script lang="ts">
  import { downloadFile, own } from "../../api";
  import { bytes } from "../../format";
  import type { Live } from "../load.svelte.ts";
  import { tell } from "../notice.svelte.ts";
  import Btn from "./Btn.svelte";
  import Icon from "./Icon.svelte";

  let {
    id, from, held, unread,
  }: {
    /** The mail. */
    id: string;
    from: Live<Files>;
    /** Iris keeps the mail out now. The list can be from before that. */
    held: boolean;
    /** The page says already that Iris does not have the text of this mail, so a failure here is no news. */
    unread: boolean;
  } = $props();
  // The words of the engine, for a list from before Iris kept the mail out.
  const HELD = "This mail can be hostile, so Iris does not give its files.";
  const now = $derived(from.data);
  const list = $derived(now?.files ?? []);
  const blocked = $derived(held || !!now?.blocked);
  let busy = $state<number>();

  async function save(file: Files["files"][number]) {
    if (busy !== undefined || !now) return;
    busy = file.index;
    try {
      await downloadFile(id, now.version, file);
    } catch (e) {
      // A 409: the mail has other files now, or Iris keeps it out now. Then the name of a file is not for the person any more.
      const old = (e as { status?: number }).status === 409;
      if (old) {
        // That list is over, also for the next page that shows it.
        from.data = undefined;
        void from.again();
      }
      tell({ text: own(e) || "Iris could not download the file.", about: old ? undefined : file.name, bad: true });
    }
    busy = undefined;
  }
</script>

{#if blocked}
  {#if (held || !from.error) && (list.length || now?.cut)}
    <!-- The names are words of the sender, and Iris never quotes a dangerous mail. -->
    <p class="note" data-k="files">{list.length ? `This mail has ${list.length === 1 ? "1 file" : `${list.length} files`}${now?.cut ? " or more" : ""}.` : "This mail can have files."} {now?.blocked ?? HELD}</p>
  {/if}
{:else if list.length || now?.cut}
  <section data-k="files">
    <h2 class="voice">Files</h2>
    {#each list as file (file.index)}
      <button type="button" aria-label="Download {file.name}, {bytes(file.size)}" aria-disabled={busy !== undefined} onclick={() => void save(file)}>
        <Icon name="doc" size={20} />
        <span class="theirs">{file.name}</span>
        <small class="fine muted">{busy === file.index ? "One moment" : bytes(file.size)}</small>
        <Icon name="download" size={16} />
      </button>
    {/each}
    {#if now?.cut}<p class="fine muted">This mail can have more files. The original has all of them.</p>{/if}
  </section>
{/if}
{#if (from.error || now?.gone) && !unread && !held}
  <div class="box look" data-k="files"><span>{list.length && !blocked ? "Iris could not read the files of this mail again, so this can be old." : "Iris cannot show if this mail has files."} {from.error || now?.gone}</span><div class="two"><Btn label="Try again" tiny act={() => void from.again()} /></div></div>
{/if}

<style>
  section {
    margin-top: 24px;
  }
  button {
    display: flex;
    align-items: center;
    gap: 12px;
    width: calc(100% + 24px);
    min-height: 44px;
    margin: 0 -12px;
    padding: 8px 12px;
    border-radius: var(--radius-lg);
    text-align: left;
    transition: background var(--time-fast) var(--ease);
  }
  button:hover {
    background: var(--tint-text);
  }
  button :global(svg) {
    flex: none;
    opacity: 0.7;
  }
  button:hover :global(svg:last-child) {
    color: var(--color-primary);
    opacity: 1;
  }
  span {
    flex: 0 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
    font-weight: 500;
  }
  small {
    flex: none;
    margin-right: auto;
  }
</style>
