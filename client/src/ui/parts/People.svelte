<!--
  Who gets a mail. A reply has one line of words until the person changes it, then a line for To, Cc and Bcc. A new
  mail has its lines from the start.
  An address that is not complete is red, and a press on it corrects it.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { change } from "../motion";
  import { FIELDS, valid, type Field, type Reply } from "../reply.svelte.ts";
  import Btn from "./Btn.svelte";
  import Icon from "./Icon.svelte";
  import Entry from "./Entry.svelte";

  let { reply }: { reply: Reply } = $props();
  const NAMES = { to: "To", cc: "Cc", bcc: "Bcc" };
  let box = $state<HTMLElement>();
  let blind = $state(false);
  const { people } = $derived(reply);
  // An address that is not whole must show, so its line is open.
  const open = $derived(!reply.thread || reply.wide || !people.to.list.length || FIELDS.some((f) => people[f].text || reply.bad(f)));
  const has = (f: Field) => people[f].list.length > 0 || !!people[f].text;
  // A new mail shows Cc and Bcc on a press.
  const lines = $derived(FIELDS.filter((f) => f === "to" || blind || has(f) || (f === "cc" && (!!reply.thread || has("bcc")))));
  const focus = (field: Field) => box?.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus();
  /** A step that takes its own button away gives the keyboard to a field. */
  const then = (step: () => void, field: Field) => change(step, { then: () => focus(field) });
  // Send stopped at a line.
  $effect(() => {
    const field = reply.miss;
    if (field && FIELDS.includes(field as Field)) void tick().then(() => focus(field as Field));
  });
  function why(field: Field): string {
    const bad = reply.bad(field);
    if (bad) return `“${bad}” is not a complete address. Press it to correct it.`;
    return reply.miss === field ? "Write an address." : "";
  }
  function key(field: Field, e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
    const { value } = e.currentTarget;
    const last = people[field].list.at(-1);
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      reply.typed(field, value, true);
    } else if (e.key === "Backspace" && !value && last) change(() => reply.take(field, last));
  }
</script>

{#snippet all()}<Btn label="Reply to all" tiny act={() => then(reply.toAll, "cc")} />{/snippet}
{#snippet more()}
  {#if reply.others.length}{@render all()}{/if}
  {#if !lines.includes("bcc")}<Btn label={lines.includes("cc") ? "Bcc" : "Cc or Bcc"} tiny act={() => then(() => (blind = true), lines.includes("cc") ? "bcc" : "cc")} />{/if}
{/snippet}

<div class="people" bind:this={box} inert={!!reply.words?.send.busy}>
  {#if open}
    {#each lines as field (field)}
      {@const wrong = why(field)}
      <Entry label={NAMES[field]} why={wrong} room={!!reply.others.length && !lines.includes("bcc")} end={field === "to" ? more : undefined}>
        {#each people[field].list as address (address)}
          {@const name = reply.name(address)}
          <span class="chip fine" class:bad={!valid(address)} class:look={reply.strange(address)} title={address}>
            {#if valid(address)}<b>{name}</b>{:else}<button type="button" class="fix" aria-label="Correct {address}" onclick={() => then(() => reply.take(field, address, true), field)}>{address}</button>{/if}
            <button type="button" class="x" aria-label="Remove {address}" onclick={() => then(() => reply.take(field, address), field)}><Icon name="close" size={12} line={2.4} /></button>
          </span>
        {/each}
        <input
          class:idle={people[field].list.length && !people[field].text} name={field} type="text" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="next"
          aria-label={NAMES[field]} aria-invalid={!!wrong || undefined} placeholder={people[field].list.length ? "" : "Address"}
          bind:value={() => people[field].text, (text) => reply.typed(field, text)} onkeydown={(e) => key(field, e)} onblur={(e) => reply.typed(field, e.currentTarget.value, true)}
        />
      </Entry>
    {/each}
  {:else}
    <p class="short">
      <span>{reply.remind ? "Remind" : "Reply to"} <b title={people.to.list.join(", ")}>{reply.who}</b>{#each ["cc", "bcc"] as const as f (f)}{#if people[f].list.length}, {NAMES[f]} <b title={people[f].list.join(", ")}>{reply.names(people[f].list)}</b>{/if}{/each}</span>
      <span class="do">
        <Btn label="Add people" tiny act={() => then(() => (reply.wide = true), "cc")} />
        {#if reply.others.length}{@render all()}{/if}
      </span>
    </p>
  {/if}
</div>

<style>
  .short,
  .do {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
  }
  .short {
    justify-content: space-between;
    min-height: 32px;
  }
  .short > span:first-child {
    flex: 1 1 160px;
    overflow-wrap: anywhere;
  }
  b {
    color: var(--color-text);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    height: 32px;
    /* Each row of names is 44px high, so two targets never lie over each other. */
    margin: 6px 0;
    padding-left: 12px;
    border-radius: var(--radius-full);
    background: var(--tint-text-strong);
    color: var(--color-text);
  }
  .chip b,
  .fix {
    overflow: hidden;
    font-weight: 400;
    line-height: 2rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .look {
    background: var(--color-warning);
  }
  .look :is(b, .x) {
    color: var(--color-on-warning);
  }
  .bad {
    background: var(--tint-error);
    color: var(--color-error);
  }
  .chip button {
    position: relative;
  }
  .x {
    display: grid;
    flex: none;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--radius-full);
    color: var(--color-text-muted);
  }
  /*
    On a phone, an empty field with no room beside the last name would make an empty row. Until the person presses the
    line, the field lies behind the names, and a press on a name or on "To" goes to it.
  */
  @media (max-width: 880px) {
    .chip {
      position: relative;
      z-index: 1;
      pointer-events: none;
    }
    .chip button {
      pointer-events: auto;
    }
    .idle:not(:focus) {
      position: absolute;
      inset: 0;
      width: auto;
      max-width: none;
      height: 100%;
    }
  }
  /* The look is 32px high. The target is 44px. */
  .chip button::after {
    content: "";
    position: absolute;
    inset: -6px;
  }
  .fix {
    overflow: visible;
  }
</style>
