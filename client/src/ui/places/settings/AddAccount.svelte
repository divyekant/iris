<!-- Add an account: where the mailbox is, then one step after the other. The page says it when the account is there. -->
<script lang="ts">
  import type { Status } from "../../../api";
  import { live } from "../../load.svelte.ts";
  import { open } from "../../nav.svelte.ts";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import Way from "../../parts/Way.svelte";
  import Connect from "./Connect.svelte";

  const status = live<Status>("status", 5_000);
  // The accounts that were there before. The first answer can be from an earlier page, so the page waits for the one of now.
  let before = $state.raw<number[]>();
  void status.again().then(() => (before = status.data?.accounts.map((a) => a.id)));
  const added = $derived(before ? (status.data?.accounts ?? []).filter((a) => !before?.includes(a.id)) : []);
</script>

<Page title="Add an account" voice line="Its mail joins your brief.">
  {#each added as { id, address } (id)}
    <Result title="{address} is connected" text="Iris copies its mail now.">
      <Way label="Look at the account" act={() => open(`account/${id}`)} />
    </Result>
  {/each}
  <Connect />
</Page>
