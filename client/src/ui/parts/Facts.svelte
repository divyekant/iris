<!-- What Iris knows about a thing: a word and its value, below each other. With `act`, the value is a way to a page. -->
<script lang="ts" module>
  export type Fact = { name: string; value: string; act?: () => void };
</script>

<script lang="ts">
  import Way from "./Way.svelte";
  let { facts }: { facts: Fact[] } = $props();
</script>

<dl>
  {#each facts as { name, value, act } (name)}
    <div data-k="f:{name}"><dt class="fine muted">{name}</dt><dd>{#if act}<Way label={value} {act} />{:else}{value}{/if}</dd></div>
  {/each}
</dl>

<style>
  dl {
    display: grid;
    gap: 12px;
    margin: 0;
  }
  dd {
    margin: 0;
    font-weight: 500;
    line-height: 1.25rem;
    overflow-wrap: anywhere;
  }
</style>
