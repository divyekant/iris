<!-- A thing to do, a promise of another person (`c-`) or a conversation (`v-`). Todo reads it, and Talk shows it. -->
<script lang="ts" module>
  import { get, type Brief, type Item, type ItemSummary, type Target } from "../../api";
  import { origin } from "../../format";
  import { decided, type Decided } from "../answer.svelte.ts";
  import type { Origin } from "../origin";
  import { known, patient } from "../sources";

  export type Whole = Decided & {
    /** The mail that it comes from. */
    from: Origin;
    /** The conversation of the same mail, when the brief shows both as one row: so one answer ends both. */
    talk?: Decided;
    /** `upTo`: the date of the newest mail that it is about. */
    summary?: ItemSummary & { upTo?: string | null };
  };

  /** What the engine does not have is not there. Each other failure says nothing. */
  const gone = (e: unknown): undefined => {
    if ((e as { status?: number }).status !== 404) throw e;
  };
  /**
   * The conversation that is one row with this thing to do, as in `groups` of brief.ts. The brief knows it by its thread.
   * When it is set aside, only the mail knows it. The brief that this window has can be missing or old, so without the mail
   * the page asks the engine for the brief of now. Without both, the page only says less.
   */
  async function pair(item: Item, from: Origin): Promise<Decided | undefined> {
    const yours = item.form === "commitment" && item.direction === "you_owe";
    // What another person owes to you is a row of its own.
    if (!yours) return undefined;
    // The page shows this thread, so it can name its mails. The conversation of another one stays: the person does not see it here.
    const thread = item.sources.find((s) => s.role === "origin")?.thread;
    const row = (brief?: Brief) => brief?.conversations.items.find((i) => thread && i.thread === thread)?.id;
    let id = row(known().brief) ?? from.mail?.items.find((i) => i.startsWith("v-"));
    if (!from.mail || from.mail.gone) id ??= row(await get<Brief>("brief"));
    return id ? decided(id).catch(gone) : undefined;
  }
</script>

<script lang="ts">
  import { live } from "../load.svelte.ts";
  import { opened, reader } from "../origin";
  import Lost from "../parts/Lost.svelte";
  import Talk from "./Talk.svelte";

  let { id }: { id: string } = $props();
  const mail = reader();
  // What stands around the thing. Without it, or when it does not come soon, the page has less, and it still shows the thing.
  const maybe = <T,>(path: string) => patient(get<T>(path)).catch(() => undefined);
  // svelte-ignore state_referenced_locally (each page starts new)
  const doc = live<Whole>(`todo:${id}`, 60_000, async () => {
    const it = await decided(id);
    const { item } = it;
    const [from, sum] = await Promise.all([mail(origin(item)), maybe<ItemSummary>(`items/${id}/summary`)]);
    const [talk, summary] = await Promise.all([patient(pair(item, from)).catch(() => undefined), sum && dated(sum)]);
    return { ...it, from, talk, summary };
  });
  async function dated(sum: ItemSummary): Promise<Whole["summary"]> {
    const mail = (await maybe<{ messages: Target[] }>(`messages?ids=${encodeURIComponent(sum.based_on)}`))?.messages[0];
    return { ...sum, upTo: mail && !mail.gone ? mail.date : null };
  }
  const fresh = opened(doc);
  const it = $derived(doc.status === 404 ? undefined : doc.data);
  const thread = $derived(it && (it.item.thread ?? it.item.sources.find((s) => s.role === "origin")?.thread ?? it.item.sources[0]?.thread));
</script>

{#if it && thread}
  <Talk {doc} {it} {thread} {fresh} />
{:else}
  <!-- svelte-ignore state_referenced_locally -->
  <Lost from={doc} name={id.startsWith("v-") ? "conversation" : "task"} />
{/if}
