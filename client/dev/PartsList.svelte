<script lang="ts">
  import { nav, pick, show } from "../src/ui/nav.svelte.ts";
  import { tell } from "../src/ui/notice.svelte.ts";
  import Btn from "../src/ui/parts/Btn.svelte";
  import Group from "../src/ui/parts/Group.svelte";
  import Head from "../src/ui/parts/Head.svelte";
  import Row from "../src/ui/parts/Row.svelte";
  import Way from "../src/ui/parts/Way.svelte";

  import { walks } from "../src/ui/walk.svelte.ts";
  import { here, push, said } from "./parts-state.svelte.ts";

  let open = $state(false);
  const row = (id: string, sub: string) => ({ id, on: nav.page === id, sub: said[id] ?? sub, calm: !!said[id], act: () => pick(id) });
  const now = $derived(here("c-1", "c-2"));
  const wait = $derived(here("v-1", "c-3", "c-4"));
  walks(() => {
    const pages = [now, wait].find((ids) => ids.includes(nav.page));
    return pages && { pages, name: pages === wait ? "Can wait" : undefined, done: nav.page === "c-3" };
  });
</script>

<Head title="Four things wait for you." over="Tuesday, November 17"><Way label="Iris handled 18 mails for you" act={() => show("history", "activity")} /></Head>
<Group title="Now">
  {#if here("s-1").length}
    <Row {...row("s-1", "Ends at 10:13 AM")} title="Example Bank code" face={{ text: "EB", square: true }}>
      {#snippet quick()}<Btn label="481 920" icon="copy" tiny act={() => tell({ text: "Copied", about: "Example Bank code" })} />{/snippet}
    </Row>
  {/if}
  {#if here("c-1").length}<Row {...row("c-1", "Harbor Property")} push={push("c-1", "Send the signed form", { asks: true })} title="Send the signed form for the office to the people of Harbor Property before the end of the week" face={{ text: "HP", square: true }} chip={{ text: "2 days late", tone: "late" }} />{/if}
  {#if here("c-2").length}<Row {...row("c-2", "Dana Whitfield. Draft ready")} push={push("c-2", "Review contract section 4")} title="Review contract section 4" face={{ text: "DW" }} chip={{ text: "Today", tone: "soon" }} />{/if}
</Group>
<Group title="Can wait">
  {#snippet end()}<Btn label="Show all" tiny act={() => show("todo", "find")} />{/snippet}
  {#if here("v-1").length}<Row {...row("v-1", "Sam Ortiz: Are you free for dinner? I found a place near the station that has a table for six.")} push={push("v-1", "Dinner on Thursday?", { asks: true, late: true })} title="Dinner on Thursday?" said face={{ text: "SO" }} chip={{ text: "Thursday" }} />{/if}
  {#if here("c-3").length}<Row {...row("c-3", "You accepted Maria")} title="Maria Ruiz" face={{ text: "MR", tone: "new" }} calm />{/if}
  {#if here("c-4").length}<Row {...row("c-4", "Iris cannot read new mail")} push={push("c-4", "Sign in to Gmail again", { late: true, fails: true })} title="Sign in to Gmail again" face={{ text: "!", tone: "fix" }} chip={{ text: "14", tone: "plain" }} />{/if}
</Group>
<Group title="Topics" way={() => show("topics", "find")}>
  {#if here("g-1").length}<Row {...row("g-1", "9 items")} title="Northwind contract" face={{ icon: "topic", square: true }} />{/if}
</Group>
<Group title="To read" sum="Shop news and 2 letters" fold={{ open, act: () => (open = !open) }}>
  <Row {...row("m-9", "Mail Weekly, issue 214")} title="Smaller inboxes, one year later" face={{ text: "MW", square: true }} />
</Group>
