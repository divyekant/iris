<!--
  One change of a request: what it does, why, and the first mails that it touches. While the request waits
  for you, you take it or leave it. After your answer, a sign keeps the place of the check box.
-->
<script lang="ts">
  import type { Action } from "../../api";
  import { key, targets } from "../../review";
  import { asks, detail, LOOK, type Lined } from "../change";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Icon from "../parts/Icon.svelte";
  import Line from "../parts/Line.svelte";
  import Switch from "../parts/Switch.svelte";
  import Mails, { MORE } from "./Mails.svelte";

  let { request, action: a, lines = [], from, on, sign, note = "", quiet = false, flip }: {
    /** The ID of the request. */
    request: string;
    action: Action;
    /** The first mails. The others come with a press. */
    lines?: Lined[];
    /** The reason of the older version that this change comes from. */
    from?: string | null;
    /** With `flip`: the person takes this change. */
    on?: boolean;
    /** The answer of the person, when the changes got different ones. */
    sign?: "yes" | "no";
    /** What your rules say about it, or what became of it. */
    note?: string;
    /** The mails stay closed until the person asks for them. */
    quiet?: boolean;
    flip?: () => void;
  } = $props();

  const all = $derived(targets(a));
  const things = $derived(!!a.targets.items?.length);
  const first = $derived(quiet ? [] : lines);
  let pages = $state(0);
  const seen = $derived(Math.min(all.length, first.length + pages * MORE));
  const next = $derived(Math.min(MORE, all.length - seen));
  const label = $derived(all.length === 1 ? "Show it" : next === all.length - seen ? `Show all ${all.length.toLocaleString("en-US")}` : `Show ${MORE}${seen ? " more" : ""} of ${all.length.toLocaleString("en-US")}`);
  const why = $derived(on === false ? "Iris leaves this out" : (a.why ?? ""));
</script>

<li data-k="p:{key(a)}" class:marked={!!flip || !!sign}>
  {#if flip}
    <Switch tick label={asks(a)} note={why} on={!!on} act={flip} />
  {:else}
    <div class="name">
      {#if sign}<i class="sign"><Icon name={sign === "yes" ? "tick" : "close"} size={16} line={2} /></i>{/if}
      <span><strong>{asks(a)}</strong>{#if why}<small class="fine muted">{why}</small>{/if}</span>
    </div>
  {/if}
  <div class="under">
    {#if from !== undefined}<p class="look fine muted">It comes from version {a.revision}{from ? `, which said: “${from}”` : "."}</p>{/if}
    {#each detail(a) as line, i (i)}<p class="look">{line}</p>{/each}
    {#if on !== false}
      {#each a.flags as flag (flag)}{#if LOOK[flag]}<p class="look fine">{LOOK[flag]}</p>{/if}{/each}
      {#if note}<p class="look fine muted">{note}</p>{/if}
    {/if}
    {#if first.length || pages}
      <div class="mails">
        {#each first as { id, gone, ...line } (id)}<Line {...line} act={gone ? undefined : () => open(id)} />{/each}
        {#each { length: pages } as _, i (i)}
          {@const from = first.length + i * MORE}
          <Mails ids={all.slice(from, from + MORE)} {things} of="{request}:{key(a)}:{from}" />
        {/each}
      </div>
    {/if}
    {#if next > 0}<p class="further"><Btn {label} tiny more={`: ${asks(a)}`} k={`b:more:${key(a)}`} act={() => change(() => pages++)} /></p>{/if}
  </div>
</li>

<style>
  li {
    padding: 8px 0 16px;
  }
  li + :global(li) {
    border-top: 1px solid var(--tint-line);
  }
  .name {
    display: flex;
    gap: 12px;
    min-height: 44px;
    padding: 8px 0;
  }
  .name span {
    flex: 1;
    overflow-wrap: anywhere;
  }
  strong,
  small {
    display: block;
  }
  strong {
    font-weight: 500;
    line-height: 1.5rem;
  }
  .sign {
    display: grid;
    flex: none;
    place-items: center;
    width: 24px;
    height: 24px;
    color: var(--color-text-muted);
  }
  .marked .under {
    padding-left: 36px;
  }
  .look {
    overflow-wrap: anywhere;
    padding-bottom: 8px;
  }
  .mails {
    border-top: 1px solid var(--tint-line);
  }
  .further {
    margin-top: 8px;
  }
</style>
