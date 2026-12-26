<!--
  One change of a request: what it does, why, and the first mails that it touches. While the request waits
  for you, you take it or leave it. After your answer, a sign keeps the place of the check box.
-->
<script lang="ts">
  import type { Action } from "../../api";
  import { key, mail, targets } from "../../review";
  import { asks, detail, LOOK, type Lined } from "../change";
  import { checks, type Letter as Mail } from "../letter";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Icon from "../parts/Icon.svelte";
  import Letter from "../parts/Letter.svelte";
  import Line from "../parts/Line.svelte";
  import Switch from "../parts/Switch.svelte";
  import Way from "../parts/Way.svelte";
  import Mails, { MORE } from "./Mails.svelte";

  let { request, action: a, lines = [], letter, from, on, sign, note = "", quiet = false, bare = false, flip }: {
    /** The ID of the request. */
    request: string;
    action: Action;
    /** The first mails. The others come with a press. */
    lines?: Lined[];
    /** The mail that this change writes. */
    letter?: Mail;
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
    /** The title of the page says already what this change does. */
    bare?: boolean;
    flip?: () => void;
  } = $props();

  const all = $derived(targets(a));
  const things = $derived(!!a.targets.items?.length);
  const draft = $derived(a.targets.drafts?.[0]);
  const first = $derived(quiet || mail(a) ? [] : lines);
  const name = $derived(asks(a, letter && { [key(a)]: letter }));
  let pages = $state(0);
  const seen = $derived(Math.min(all.length, first.length + pages * MORE));
  const next = $derived(Math.min(MORE, all.length - seen));
  /** A mail that answers a conversation has the way to its newest mail. The others come with a press. */
  const more = $derived(all.length > 0 && !(mail(a) && all.length === 1 && letter?.about));
  const label = $derived(mail(a) && !seen ? (next === all.length ? `Show the conversation: ${all.length === 1 ? "1 mail" : `${all.length} mails`}` : `Show ${MORE} of the ${all.length.toLocaleString("en-US")} mails of the conversation`) : all.length === 1 ? "Show it" : next === all.length - seen ? `Show all ${all.length.toLocaleString("en-US")}` : `Show ${MORE}${seen ? " more" : ""} of ${all.length.toLocaleString("en-US")}`);
  const why = $derived(on === false ? "Iris leaves this out" : (a.why ?? ""));
</script>

<li data-k="p:{key(a)}" class:marked={!!flip || !!sign}>
  {#if flip}
    <Switch tick label={name} note={why} on={!!on} act={flip} />
  {:else if !bare || why}
    <div class="name">
      {#if sign}<i class="sign"><Icon name={sign === "yes" ? "tick" : "close"} size={16} line={2} /></i>{/if}
      <span>{#if !bare}<strong>{name}</strong>{/if}{#if why}<small class="fine muted">{why}</small>{/if}</span>
    </div>
  {/if}
  {#if from !== undefined}<p class="look under fine muted">It comes from version {a.revision}{from ? `, which said: “${from}”` : "."}</p>{/if}
  {#if mail(a)}
    <div class="under">
      {#if note}<p class="look fine muted">{note}</p>{/if}
      {#if letter?.about}<p class="look fine muted">It answers <Way label="“{letter.about.subject}”" act={() => open(letter.about?.id ?? "")} /></p>{/if}
      {#if letter?.late && !quiet}<div class="box look"><b>A new mail came into this conversation</b><span>It came after this answer was written. If this mail does not fit any more, say no.</span></div>{/if}
      {#if letter}<Letter {letter} look={checks(a, letter)} {quiet} />
      {:else if quiet && draft}<p class="look note">The draft can be different now, so its words are not here. <Way label="Open the draft" act={() => open(`write/${draft}`)} /></p>
      {:else}<p class="look note">Iris does not have the words of this mail{quiet ? " any more" : " yet"}.</p>{/if}
    </div>
  {:else}
    <div class="under">
      {#each detail(a) as line, i (i)}<p class="look">{line}</p>{/each}
      {#if on !== false}
        {#each a.flags as flag (flag)}{#if LOOK[flag]}<p class="look fine">{LOOK[flag]}</p>{/if}{/each}
        {#if note}<p class="look fine muted">{note}</p>{/if}
      {/if}
    </div>
  {/if}
  {#if more}
    <div class="under">
      {#if first.length || pages}
        <div class="mails">
          {#each first as { id, gone, ...line } (id)}<Line {...line} act={gone ? undefined : () => open(id)} />{/each}
          {#each { length: pages } as _, i (i)}
            {@const from = first.length + i * MORE}
            <Mails ids={all.slice(from, from + MORE)} {things} of="{request}:{key(a)}:{from}" />
          {/each}
        </div>
      {/if}
      {#if next > 0}<p class="further"><Btn {label} tiny more={`: ${name}`} k={`b:more:${key(a)}`} act={() => change(() => pages++)} /></p>{/if}
    </div>
  {/if}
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
