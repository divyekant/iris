<!-- The form of what reads your mail: where the text goes, the key or the server, and the model. The first start uses it too. -->
<script lang="ts">
  import Btn from "../../parts/Btn.svelte";
  import Choice from "../../parts/Choice.svelte";
  import Input from "../../parts/Input.svelte";
  import { rate } from "../../model";
  import type { Reader } from "../../model.svelte.ts";

  let { form }: { form: Reader } = $props();
  const why = (field: string) => (form.problem.field === field ? form.problem.text : "");
  const saved = $derived(!!form.same?.has_key);
  const refused = $derived(saved && form.proof.state === "refused");
  const listed = $derived(form.models?.find((m) => m.id === form.model));
  // A model with no known price comes last. The model of now is always there, also when the provider does not list it.
  const choices = $derived.by((): [string, string][] => {
    const known = [...(form.models ?? [])].sort((a, b) => Number(a.price_in === null) - Number(b.price_in === null));
    const all = known.map((m): [string, string] => [m.id, m.name]);
    return form.model && !listed ? [[form.model, form.model], ...all] : form.model ? all : [["", "Choose a model"], ...all];
  });
  const price = $derived(form.by === "anthropic" && !form.priceless ? rate(listed ?? { price_in: null, price_out: null }) : "");
</script>

<Choice
  label="Where the AI runs"
  options={[
    { value: "anthropic", title: "Anthropic", text: "Fast. It gets your mail text." },
    { value: "local", title: "My own server", text: "No mail text leaves this machine." },
  ]}
  value={form.by}
  act={(v) => form.put("provider", v)}
  why={why("provider")}
/>
{#if form.by === "anthropic"}
  <Input
    label="API key"
    kind="secret"
    hint={refused ? "Paste a new key" : saved ? "Saved. Paste a new key to change it" : "Paste your key"}
    why={why("key")}
    note={saved ? "Iris keeps the key encrypted on this machine and never shows it again." : "An API key is a password for Claude. You pay Anthropic for what Iris reads. Iris keeps the key encrypted on this machine and never shows it again."}
    bind:value={() => form.typed.key ?? "", (v) => form.put("key", v)}
  />
  {#if !saved || refused}<p class="get"><Btn label="Get a key" href="https://platform.claude.com/settings/keys" tiny /></p>{/if}
{:else if form.by === "local"}
  <Input
    label="Address of your AI server"
    hint="http://localhost:11434/v1"
    why={why("base_url")}
    note="The server must run on the machine that runs Iris, and have the API of OpenAI."
    bind:value={() => form.server, (v) => form.put("base_url", v)}
  />
{/if}
{#if form.by && (form.models?.length || form.model || form.mute || (form.by === "local" && why("model")))}
  {#if form.models?.length || (form.by === "anthropic" && !form.mute)}
    <Input label="Model" {choices} why={why("model")} note={price} bind:value={() => form.model, (v) => form.put("model", v)} />
  {:else}
    <Input label="Model" why={why("model")} note={form.models ? "Add a model to your server, then test it again." : !form.mute ? "" : form.by === "local" ? "Your server does not answer now. You can write the name of its model." : "Iris could not get the list of the models. You can write the ID of one, such as claude-opus-5-6."} bind:value={() => form.model, (v) => form.put("model", v)} />
  {/if}
  {#if form.priceless}
    <div class="pair">
      <Input label="USD for 1 million tokens that it reads" kind="number" bind:value={() => form.price("price_in"), (v) => form.put("price_in", v)} why={why("price")} />
      <Input label="USD for 1 million tokens that it writes" kind="number" bind:value={() => form.price("price_out"), (v) => form.put("price_out", v)} />
    </div>
    <p class="note">{form.known ? "Iris counts with these prices. Change them only if they are wrong." : "Iris does not know the price of this model. The provider shows it on its page."}</p>
  {:else if form.correctable}
    <p class="get"><Btn label="Correct the price" tiny act={() => form.correct()} /></p>
  {/if}
{:else if form.by === "anthropic"}
  <p class="note">Iris starts with the model that costs the least to read a usual mail. You can change it after the test.</p>
{/if}

<style>
  .get {
    margin-top: 8px;
  }
</style>
