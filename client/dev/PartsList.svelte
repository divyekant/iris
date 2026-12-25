<script lang="ts">
  import { nav, pick, show } from "../src/ui/nav.svelte.ts";
  import Btn from "../src/ui/parts/Btn.svelte";
  import Group from "../src/ui/parts/Group.svelte";
  import Head from "../src/ui/parts/Head.svelte";
  import Row from "../src/ui/parts/Row.svelte";
  import Way from "../src/ui/parts/Way.svelte";

  import { gone } from "./parts-state.svelte.ts";

  let open = $state(false);
  const row = (id: string) => ({ id, on: nav.page === id, act: () => pick(id) });
</script>

<Head title="Four things wait for you." over="Tuesday, November 17"><Way label="Iris handled 18 mails for you" act={() => show("history", "activity")} /></Head>
<Group title="Now">
  {#if !gone.includes("s-1")}
    <Row {...row("s-1")} title="Example Bank code" sub="Ends at 10:13 AM" face={{ text: "EB", square: true }}>
      {#snippet quick()}<Btn label="481 920" icon="copy" tiny act={() => {}} />{/snippet}
    </Row>
  {/if}
  {#if !gone.includes("c-1")}<Row {...row("c-1")} title="Send the signed form for the office to the people of Harbor Property before the end of the week" sub="Harbor Property" face={{ text: "HP", square: true }} chip={{ text: "2 days late", tone: "late" }} />{/if}
  {#if !gone.includes("c-2")}<Row {...row("c-2")} title="Review contract section 4" sub="Dana Whitfield. Draft ready" face={{ text: "DW" }} chip={{ text: "Today", tone: "soon" }} />{/if}
</Group>
<Group title="Can wait">
  {#snippet end()}<Btn label="Show all" tiny act={() => {}} />{/snippet}
  {#if !gone.includes("v-1")}<Row {...row("v-1")} title="Dinner on Thursday?" sub="Sam Ortiz: Are you free for dinner? I found a place near the station that has a table for six." said face={{ text: "SO" }} chip={{ text: "Thursday" }} />{/if}
  {#if !gone.includes("c-3")}<Row {...row("c-3")} title="Maria Ruiz" sub="You accepted Maria" face={{ text: "MR", tone: "new" }} calm />{/if}
  {#if !gone.includes("c-4")}<Row {...row("c-4")} title="Sign in to Gmail again" sub="Iris cannot read new mail" face={{ text: "!", tone: "fix" }} chip={{ text: "14", tone: "plain" }} />{/if}
</Group>
<Group title="Topics" way={() => show("topics", "find")}>
  {#if !gone.includes("g-1")}<Row {...row("g-1")} title="Northwind contract" sub="9 items" face={{ icon: "topic", square: true }} />{/if}
</Group>
<Group title="To read" sum="Shop news and 2 letters" fold={{ open, act: () => (open = !open) }}>
  <Row {...row("m-9")} title="Smaller inboxes, one year later" sub="Mail Weekly, issue 214" face={{ text: "MW", square: true }} />
</Group>
