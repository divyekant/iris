<!-- Mails, or other things that Iris worked on, below each other. A press opens one. With `picked`, a press takes it or leaves it, for a step that is only for some of them. -->
<script lang="ts" module>
  import type { ChipLook, FaceLook } from "./types";
  export type MailRow = {
    id: string;
    name: string;
    sub: string;
    face: FaceLook;
    when?: string;
    chip?: ChipLook;
    /** It has no page, for example a mail that is not in the mailbox any more. */
    shut?: boolean;
    /** The mail in the mailbox on the web, such as Gmail. */
    at?: { name: string; href: string };
  };
</script>

<script lang="ts">
  import { change } from "../motion";
  import Btn from "./Btn.svelte";
  import Chip from "./Chip.svelte";
  import Face from "./Face.svelte";
  import Icon from "./Icon.svelte";

  let {
    rows, act, picked, can = () => true,
  }: {
    rows: MailRow[];
    act: (id: string) => void;
    /** The mails that the person took. */
    picked?: ReadonlySet<string>;
    /** The step can take this mail. */
    can?: (id: string) => boolean;
  } = $props();
  // The arrow stays on the line of the last word, when that word is short.
  const cut = (name: string) => (name.length - name.lastIndexOf(" ") > 16 ? name.length : name.lastIndexOf(" ") + 1);
</script>

<ul class="parts">
  {#each rows as { id, name, sub, face, when, chip, shut, at } (id)}
    {@const off = picked ? !can(id) : shut}
    <li data-k="m:{id}">
      <button type="button" disabled={off} role={picked ? "checkbox" : undefined} aria-checked={picked ? picked.has(id) : undefined} onclick={() => change(() => act(id))}>
        {#if picked}<i class:on={picked.has(id)}><Icon name="tick" size={16} line={2.6} /></i>{:else}<Face {...face} />{/if}
        <span class="words"><strong>{name.slice(0, cut(name))}<span>{name.slice(cut(name))}{#if !off && !picked}<Icon name="ahead" size={12} line={2.4} />{/if}</span></strong><small class="fine muted">{sub}</small></span>
        {#if chip}<Chip {...chip} />{:else if when}<small class="fine muted">{when}</small>{/if}
      </button>
      {#if at}<Btn label={at.name} href={at.href} tiny />{/if}
    </li>
  {/each}
</ul>

<style>
  ul {
    margin-top: 12px;
    border-top: 1px solid var(--tint-line);
  }
  li {
    display: flex;
    align-items: center;
    gap: 12px;
    border-bottom: 1px solid var(--tint-line);
  }
  button {
    display: grid;
    grid-template-columns: 36px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 56px;
    padding: 8px 0;
  }
  .words > * {
    display: block;
    overflow-wrap: anywhere;
  }
  strong {
    font-weight: 500;
    line-height: 1.25rem;
    transition: color var(--time-fast) var(--ease);
  }
  button:not(:disabled):hover strong {
    color: var(--color-primary);
  }
  strong span {
    white-space: nowrap;
  }
  strong :global(svg) {
    display: inline-block;
    margin-left: 8px;
    opacity: 0.7;
    vertical-align: -1px;
  }
  button:disabled strong {
    color: var(--color-text-muted);
  }
  i {
    display: grid;
    place-items: center;
    justify-self: center;
    width: 24px;
    height: 24px;
    border-radius: var(--radius-md);
    box-shadow: inset 0 0 0 1.5px var(--color-text-muted);
    color: transparent;
  }
  button:disabled i {
    opacity: 0.4;
  }
  .on {
    background: var(--color-primary);
    box-shadow: none;
    color: var(--color-on-primary);
  }
</style>
