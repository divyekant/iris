<!--
  Who gets a mail. A reply has one line of words until the person changes it, then a line for To, Cc and Bcc. A new
  mail has its lines from the start.
  An address that is not complete is red, and a press on it corrects it.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { get, type Known } from "../../api";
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
  // ---- The people that you know, while you write a name ----
  const id = $props.id();
  let found = $state.raw<Known[]>([]);
  let at = $state(0);
  /** The line that asks, and the number of its last question: a late answer to an older one shows nothing. */
  let line = $state<Field>("to");
  let asked = 0;
  const shut = () => (asked++, (found = []));
  async function asks(field: Field, text: string) {
    reply.typed(field, text);
    const q = people[field].text.trim();
    // A whole address needs no help.
    if (!q || valid(q)) return shut();
    const now = ++asked;
    // Until the answer comes, the list has only people that these letters find, by the rule of the engine: a press never
    // takes another one.
    const word = new RegExp(`(^|[^\\p{L}\\p{N}])${q.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}`, "iu");
    [found, at] = [line === field ? found.filter((p) => word.test(p.name ?? "") || word.test(p.address)) : [], 0];
    line = field;
    const have = new Set(FIELDS.flatMap((f) => people[f].list).map((a) => a.toLowerCase()));
    const known = await get<{ people: Known[] }>(`people?q=${encodeURIComponent(q)}`).then((r) => r.people, () => []);
    if (now === asked) [found, at] = [known.filter((p) => !have.has(p.address.toLowerCase())), 0];
  }
  /** The last press began in the list. Some browsers take the focus from the field before that press ends, and the list must be there until then. */
  let held = false;
  function press(e: Event) {
    const was = held;
    held = !!box?.querySelector(".found")?.contains(e.target as Node);
    const field = box?.querySelector<HTMLInputElement>(`[name="${line}"]`);
    // The press before took nobody, and the field lost the focus.
    if (was && !held && field && field !== document.activeElement) leave(line, field.value);
  }
  function pick(field: Field, person: Known) {
    held = false;
    shut();
    reply.add(field, person);
    void tick().then(() => focus(field));
  }
  function leave(field: Field, text: string) {
    if (held) return;
    shut();
    reply.typed(field, text, true);
  }

  function key(field: Field, e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
    held = false;
    const { value } = e.currentTarget;
    const last = people[field].list.at(-1);
    if (found.length && line === field && !e.isComposing) {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (step) at = (at + step + found.length) % found.length;
      else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) pick(field, found[at]);
      else if (e.key === "Escape") shut();
      else return;
      e.preventDefault();
      return e.stopPropagation();
    }
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      reply.typed(field, value, true);
    } else if (e.key === "Backspace" && !value && last) change(() => reply.take(field, last));
  }
</script>

<svelte:window onpointerdowncapture={press} />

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
          aria-label={NAMES[field]} aria-invalid={!!wrong || undefined} placeholder={people[field].list.length ? "" : "Name or address"}
          role="combobox" aria-autocomplete="list" aria-expanded={line === field && !!found.length} aria-controls="{id}-{field}" aria-activedescendant={line === field && found.length ? `${id}-${at}` : undefined}
          bind:value={() => people[field].text, (text) => void asks(field, text)} onkeydown={(e) => key(field, e)} onblur={(e) => leave(field, e.currentTarget.value)}
        />
        {#if line === field && found.length}
          <!-- A press keeps the focus in the field, or the field makes an address of the first letters. -->
          <div class="found" class:over={!reply.thread} id="{id}-{field}" role="listbox" aria-label="People you know" tabindex="-1" onmousedown={(e) => e.preventDefault()}>
            {#each found as person, i (person.address)}
              <button type="button" role="option" id="{id}-{i}" tabindex="-1" aria-selected={i === at} onpointermove={() => (at = i)} onclick={() => pick(field, person)}><b>{person.name || person.address}</b>{#if person.name}<small class="fine muted">{person.address}</small>{/if}</button>
            {/each}
          </div>
        {/if}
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
  .found {
    flex: 1 0 100%;
    display: grid;
    padding-bottom: 8px;
  }
  /* A new mail has room below the line. The field of a reply has none, so there the list is a part of the line. */
  .over {
    position: absolute;
    top: 100%;
    right: 0;
    left: calc(var(--label) - 12px);
    z-index: 5;
    max-width: 480px;
    padding: 8px;
    border-radius: var(--radius-xl);
    background: color-mix(in srgb, var(--color-text) 8%, var(--color-page));
    box-shadow: 0 0 0 1px var(--tint-line), var(--shadow);
  }
  .found button {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0 16px;
    min-height: 44px;
    padding: 4px 12px;
    border-radius: var(--radius-md);
    line-height: 1.25rem;
    text-align: left;
  }
  .found [aria-selected="true"] {
    background: var(--tint-text);
  }
  @media (max-width: 480px) {
    .over {
      left: 0;
    }
  }
  .found :is(b, small) {
    overflow: hidden;
    max-width: 100%;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .found small {
    font-weight: 400;
  }
</style>
