<!-- The last read of a page failed, so Iris does not know if its mails are still safe. -->
<script lang="ts">
  import Btn from "./Btn.svelte";
  let { again }: { again: () => void } = $props();
</script>

<p class="note" role="alert">Iris could not look at this again, so it can be old. No link opens until it can. <Btn label="Try again" tiny act={again} /></p>
