<!-- Google ends this sign-in after 7 days: why, and what to do about it one time. -->
<script lang="ts">
  import { AUDIENCE } from "../../accounts";
  import { short } from "../../connect.svelte.ts";
  import Btn from "../../parts/Btn.svelte";

  let { id }: { id: number } = $props();
</script>

{#if short(id)}
  <div class="box look">
    <b>Google signs you out after 7 days</b>
    <span>Your app at Google is not published. Press Publish app there. When Google stops this sign-in, sign in one more time.</span>
    <span class="two"><Btn label="Open the page" more="of your app at Google" href={AUDIENCE} tiny /></span>
  </div>
{/if}
