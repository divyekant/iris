<!-- A name or a title in one text. When it is a long address, it breaks after its "@". -->
<script lang="ts">
  let { text }: { text: string } = $props();
</script>

{#each text.split(/(?<=@)/) as part, i (i)}{#if i}<wbr />{/if}{part}{/each}
