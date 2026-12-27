<!-- The menu "Add it to a topic", from More on the page of a thing: the topics of the person, or a new one. -->
<script lang="ts">
  import type { Joining } from "../join.svelte.ts";
  import { clean, wrongName } from "../topic";
  import Btn from "./Btn.svelte";
  import Input from "./Input.svelte";
  import Menu from "./Menu.svelte";

  let { join, close }: { join: Joining; close: () => void } = $props();
  let name = $state("");
  let asked = $state(false);
  const why = $derived(wrongName(name));
  function make() {
    asked = true;
    if (why) return;
    close();
    join.make(clean(name));
  }
</script>

<Menu label="Add it to a topic" items={join.topics.map((topic) => ({ label: topic.title, act: () => join.add(topic) }))} {close}>
  {#if join.error}<p class="fine" role="alert">Iris cannot show your topics now. {join.error}</p>{/if}
  <form onsubmit={(e) => (e.preventDefault(), make())}>
    <Input label="Name of a new topic" bind:value={name} why={asked || clean(name).length > 80 ? why : ""} />
    <div class="end"><Btn label="Add" act={make} /></div>
  </form>
</Menu>

<style>
  p {
    padding: 8px 12px;
  }
  form {
    padding: 0 12px 8px;
  }
  .end {
    margin-top: 8px;
    text-align: right;
  }
</style>
