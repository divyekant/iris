<!-- A page with each part of a form. -->
<script lang="ts" module>
  const form = $state({ name: "", goal: "", key: "", account: "work", limit: "1", tool: "iris", what: "job", ask: true, news: false, first: true, second: false, often: "a" });
</script>

<script lang="ts">
  import Btn from "../src/ui/parts/Btn.svelte";
  import Choice from "../src/ui/parts/Choice.svelte";
  import Command from "../src/ui/parts/Command.svelte";
  import Input from "../src/ui/parts/Input.svelte";
  import Page from "../src/ui/parts/Page.svelte";
  import Switch from "../src/ui/parts/Switch.svelte";
  import Track from "../src/ui/parts/Track.svelte";

  let tried = $state(false);
</script>

<Page title="New job" voice bar={{ no: { label: "Cancel", act: () => (tried = false) }, main: { label: "Start the job", tone: "go", act: () => (tried = true) } }}>
  <Choice slim bare label="What you start" value={form.what} act={(v) => (form.what = v)} options={[{ value: "mail", title: "Write a mail" }, { value: "job", title: "Give Iris a job" }]} />
  <Input label="What should get done?" kind="area" bind:value={form.goal} hint="For example: Send Dana my comments on section 4." why={tried && !form.goal.trim() ? "Write what should get done." : ""} />
  <Choice label="Who does the work" value={form.tool} act={(v) => (form.tool = v)} options={[{ value: "iris", title: "Iris", text: "It can only read and prepare mail." }, { value: "claude", title: "Claude Code", text: "It can also run programs on this machine." }]} />
  <div class="pair">
    <Input label="Account" bind:value={form.account} choices={[["work", "Work, dk@northwind.example"], ["home", "Home, dk@home.example"]]} />
    <Input label="Spending limit in dollars" kind="number" bind:value={form.limit} note="The job stops at this limit." />
  </div>
  <Input label="Key of Anthropic" kind="secret" bind:value={form.key} hint="sk-ant-…" />
  <h2>What it reads</h2>
  <Switch tick label="Northwind contract" note="4 mails" on={form.first} act={() => (form.first = !form.first)} chip={{ text: "New", tone: "plain" }} />
  <Switch tick label="Office lease, with a name that is long enough to stand in two lines on the phone" note="2 mails" on={form.second} act={() => (form.second = !form.second)} />
  <h2>Notices</h2>
  <Switch label="Ask me before each mail" note="Nothing leaves without your answer." on={form.ask} act={() => (form.ask = !form.ask)} />
  <Switch label="Tell me the news" on={form.news} act={() => (form.news = !form.news)} />
  <Choice label="How often" value={form.often} act={(v) => (form.often = v)} slim options={[{ value: "a", title: "Never" }, { value: "b", title: "Each day" }, { value: "c", title: "Each week" }]} />
  <p class="lead" style="margin-top: 24px">Start it in a terminal:</p>
  <Command text="iris job run j-14 --agent iris --account work --limit 1.00 --wait-for-the-answer" />
  <p class="lead" style="margin-top: 24px">Iris copied 12,480 of 38,204 mails.</p>
  <Track part={12480 / 38204} label="Copy of your mail" />
  <Btn label="Test the key" act={() => {}} />
</Page>
