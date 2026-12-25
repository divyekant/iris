<!-- Mails below each other, one line each. A press opens a mail. With `picked`, a press takes it or leaves it, for a step that is only for some of them. -->
<script lang="ts" module>
  import type { ChipLook } from "./types";
  export type MailRow = { id: string; name: string; sub: string; face: string; when?: string; chip?: ChipLook; /** The mail is not in the mailbox any more, so it has no page. */ gone?: boolean };
</script>

<script lang="ts">
  import { change } from "../motion";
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
</script>

<ul class="parts">
  {#each rows as { id, name, sub, face, when, chip, gone } (id)}
    {@const off = picked ? !can(id) : gone}
    <li data-k="m:{id}">
      <button type="button" disabled={off} role={picked ? "checkbox" : undefined} aria-checked={picked ? picked.has(id) : undefined} onclick={() => change(() => act(id))}>
        {#if picked}<i class:on={picked.has(id)}><Icon name="tick" size={16} line={2.6} /></i>{:else}<Face text={face} icon={gone ? "mail" : undefined} square />{/if}
        <span class="words"><strong>{name}{#if !off && !picked}<Icon name="ahead" size={12} line={2.4} />{/if}</strong><small class="fine muted">{sub}</small></span>
        {#if chip}<Chip {...chip} />{:else if when}<small class="fine muted">{when}</small>{/if}
      </button>
    </li>
  {/each}
</ul>

<style>
  ul {
    margin-top: 12px;
    border-top: 1px solid var(--tint-line);
  }
  li {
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
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  strong {
    font-weight: 500;
    line-height: 1.25rem;
    transition: color var(--time-fast) var(--ease);
  }
  button:not(:disabled):hover strong {
    color: var(--color-primary);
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
