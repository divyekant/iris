<!-- The topics (docs/specs/2026-12-25-new-look.md): those that Iris suggests, then those of the person. The engine calls them matters. -->
<script lang="ts">
  import type { Matter } from "../../api";
  import { count } from "../../format";
  import { draft } from "../draft.svelte.ts";
  import { held } from "../hold.svelte.ts";
  import { inside, nav, pick } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Group from "../parts/Group.svelte";
  import Head from "../parts/Head.svelte";
  import Row from "../parts/Row.svelte";
  import { suggests } from "../say";
  import { source } from "../sources";
  import { clean, items, place, type Board } from "../topic";
  import { walks } from "../walk.svelte.ts";

  const list = source("matters");
  // A topic that the person decided about keeps its place until the list opens again.
  let kept: Board = { suggested: [], yours: [] };
  const board = $derived.by(() => (kept = list.data ? place(kept, list.data) : kept));
  const status = $derived(new Map([...(list.data?.proposed ?? []), ...(list.data?.confirmed ?? [])].map((m) => [m.id, m.status])));
  /** The step `key` of this tab waits, runs or is done. Undo and a failure end it. */
  const goes = (key: string) => !["failed", undefined].includes(held(key)?.state);
  /** What the person decided about it in this tab. It counts at once, as on its page and in the brief, and not only when the engine has it. */
  function said(m: Matter, suggested: boolean): string {
    if (goes(`delete/${m.id}`)) return "You deleted it";
    if (!suggested) return "";
    if (goes(`no/${m.id}`)) return "You said no";
    return status.has(m.id) && goes(`make/${m.id}`) ? "You made this topic" : "";
  }
  const open = (m: Matter, suggested: boolean) => status.get(m.id) === (suggested ? "proposed" : "confirmed") && !said(m, suggested);
  /** A topic that the engine gets now has the name that the person gave it. */
  const name = (m: Matter) => (status.get(m.id) === "proposed" && goes(`make/${m.id}`) && clean(draft(`make/${m.id}`, () => m.title).name)) || m.title;

  function sub(m: Matter, suggested: boolean): string {
    const now = status.get(m.id);
    const mine = said(m, suggested);
    if (mine) return mine;
    // Another tab can answer it, and the engine drops a topic when its mails go.
    if (!now) return `${suggested ? "You said no" : "You deleted it"}, or its mails changed`;
    if (suggested) return now === "confirmed" ? "You made this topic" : `${items(m.items.length)} that can belong together`;
    const waits = (id: string) => !goes(`not/${m.id}/${id}`) && !["waits", "runs"].includes(held(`add/${m.id}/${id}`)?.state ?? "");
    const more = m.additions?.filter(waits).length ?? 0;
    return `${items(m.items.length)}${more ? `. Iris has ${count(more, "more item", "more items")} for it` : ""}`;
  }
  walks(() => {
    const suggested = board.suggested.some((m) => m.id === nav.page);
    const rows = suggested ? board.suggested : board.yours;
    const here = rows.find((m) => m.id === nav.page);
    return here && { pages: rows.filter((m) => m === here || open(m, suggested)).map((m) => m.id), name: suggested ? "Iris suggests" : "Yours", done: !open(here, suggested) };
  });
</script>

{#snippet rows(all: Matter[], suggested: boolean)}
  {#each all as m (m.id)}
    <Row id={m.id} title={suggested && open(m, true) ? suggests(m) : name(m)} sub={sub(m, suggested)} face={{ icon: "topic", square: true }} on={inside(m.id)} calm={!open(m, suggested)} act={() => pick(m.id)} />
  {/each}
{/snippet}

<Head title="Topics" />
{#if board.suggested.length}<Group title="Iris suggests">{@render rows(board.suggested, true)}</Group>{/if}
{#if board.yours.length}<Group title="Yours">{@render rows(board.yours, false)}</Group>{/if}
{#if list.ready && list.error}
  <p class="note">{list.data ? "Iris could not read your topics again, so they can be old." : "Iris cannot show your topics now."} {list.error} <Btn label="Try again" tiny act={() => void list.again()} /></p>
{:else if list.data && !board.suggested.length && !board.yours.length}
  <p class="note">You have no topics yet. When mails from two or more conversations belong together, for example a trip or a lease, Iris suggests a topic here.</p>
{/if}
