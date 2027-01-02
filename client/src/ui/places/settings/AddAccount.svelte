<!-- Add an account: where the mailbox is, then one step after the other. The page says it when the account is there. -->
<script lang="ts">
  import type { Status } from "../../../api";
  import { live, moment } from "../../load.svelte.ts";
  import { open } from "../../nav.svelte.ts";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import Way from "../../parts/Way.svelte";
  import Connect from "./Connect.svelte";
  import Lost from "./Lost.svelte";
  import Short from "./Short.svelte";

  const status = live<Status>("status", 5_000);
  // The accounts that were there before. The first answer can be from an earlier page, so the page waits for the one of
  // now. The steps come after it: an account that you add with them is always a new one.
  const opened = moment();
  let asked = $state(false);
  let before = $state.raw<number[]>();
  void status.again().then(() => (asked = true));
  $effect(() => {
    if (!before && status.data && status.since > opened) before = status.data.accounts.map((a) => a.id);
  });
  const added = $derived(before ? (status.data?.accounts ?? []).filter((a) => !before?.includes(a.id)) : []);
</script>

<Page title="Add an account" voice line="Its mail joins your brief.">
  {#each added as { id, address } (id)}
    <Result title="{address} is connected" text="Iris copies its mail now.">
      <Way label="Look at the account" act={() => open(`account/${id}`)} />
    </Result>
    <Short {id} />
  {/each}
  {#if before}<Connect done={() => void status.again()} />{:else if asked}<Lost of={status} what="your accounts" after={opened} />{/if}
</Page>
