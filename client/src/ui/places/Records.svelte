<!-- Receipts and files (docs/specs/2026-12-25-new-look.md): one row for each type of thing that Iris keeps from the mail. -->
<script lang="ts">
  import { get, type Page } from "../../api";
  import { live } from "../load.svelte.ts";
  import { inside, pick } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Group from "../parts/Group.svelte";
  import Head from "../parts/Head.svelte";
  import Row from "../parts/Row.svelte";
  import { KINDS, kindOf, main } from "../records";
  import { walks } from "../walk.svelte.ts";

  type Type = { type: string; count: number; newest?: string };
  // The rows have one order. A row that does not know its newest thing still opens the table.
  const order = Object.keys(KINDS);
  async function read(): Promise<Type[]> {
    const counts = Object.entries(await get<Record<string, number>>("records")).filter(([, count]) => count);
    const types = await Promise.all(
      counts.map(async ([type, count]) => {
        const [newest] = await get<Page>(`items?form=record&type=${type}&limit=1`).then((page) => page.items, () => []);
        return { type, count, newest: newest && main(newest) };
      }),
    );
    return types.sort((a, b) => (order.indexOf(a.type) + 1 || 99) - (order.indexOf(b.type) + 1 || 99));
  }
  const list = live<Type[]>("types", 60_000, read);
  const page = (type: string) => `type/${type}`;
  walks(() => list.data && { pages: list.data.map(({ type }) => page(type)), name: "From your mail" });
</script>

<Head title="Receipts and files" />
{#if list.data?.length}
  <Group title="From your mail">
    {#each list.data as { type, count, newest } (type)}
      <Row
        id={type} title={kindOf(type).name} sub={count === 1 && newest ? newest : `${count.toLocaleString("en-US")}${newest ? `. Newest: ${newest}` : ""}`}
        face={{ icon: kindOf(type).icon, square: true }} on={inside(page(type))} act={() => pick(page(type))}
      />
    {/each}
  </Group>
{/if}
{#if list.ready && list.error}
  <p class="note">{list.data ? "Iris could not read this list again, so it can be old." : "Iris cannot show your receipts and files now."} {list.error} <Btn label="Try again" tiny act={() => void list.again()} /></p>
{:else if list.data && !list.data.length}
  <p class="note">There is nothing here yet. When a mail brings a receipt, a booking or a ticket, Iris keeps it here.</p>
{/if}
