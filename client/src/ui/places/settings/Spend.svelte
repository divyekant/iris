<!-- What the mail that waits costs, and how much Iris may spend. The first start uses it too. -->
<script lang="ts">
  import { onMount } from "svelte";
  import Btn from "../../parts/Btn.svelte";
  import Input from "../../parts/Input.svelte";
  import { costs } from "../../model";
  import type { Money } from "../../model.svelte.ts";

  let { money, left = "" }: { money: Money; /** What Iris can still spend now, in words. */ left?: string } = $props();
  onMount(() => void money.look());
</script>

{#if money.lost}
  <div class="box" role="alert">
    <b>Iris does not know what your mail costs</b>
    <span>{money.lost}</span>
    <span class="two"><Btn label="Try again" tiny act={() => void money.look()} /></span>
  </div>
{:else if money.estimate}
  <p class="lead">{costs(money.estimate)}</p>
  <Input
    label="Iris may spend"
    kind="number"
    why={money.problem}
    note={`${left ? `This amount takes the place of the ${left} that Iris can still spend. ` : "Iris makes no paid call before you approve. "}It stops at this amount and asks you again.`}
    bind:value={() => (money.typed ?? `${money.amount} USD`), (v) => ([money.typed, money.problem] = [v, ""])}
  />
  {#if money.small && !money.problem}<p class="note">This is less than the mail that waits costs. Iris stops before it read all of it.</p>{/if}
{/if}
