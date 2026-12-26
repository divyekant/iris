<!-- All accounts. The address of the old page "Accounts" comes here. On the desktop, the list beside it has the same rows. -->
<script lang="ts">
  import type { Status } from "../../../api";
  import { live } from "../../load.svelte.ts";
  import { open } from "../../nav.svelte.ts";
  import Near from "../../parts/Near.svelte";
  import Page from "../../parts/Page.svelte";
  import { accountRow } from "../../settings";
  import Lost from "./Lost.svelte";

  const status = live<Status>("status", 30_000);
</script>

<Page title="Your accounts" voice line="Your brief shows the mail of all accounts in one list.">
  <Lost of={status} what="your accounts" />
  {#if status.data}
    <Near
      title="Mailboxes"
      rows={[
        ...status.data.accounts.map((a) => ({ id: `${a.id}`, title: a.address, sub: accountRow(a).sub, act: () => open(`account/${a.id}`) })),
        { id: "new", title: "Add an account", sub: "Gmail, Outlook or another one", act: () => open("account/new") },
      ]}
    />
  {/if}
</Page>
