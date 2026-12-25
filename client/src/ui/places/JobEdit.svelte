<!--
  Edit a job (`edit/j-`): its goal, its date, its limit, what it may do without asking, and its mail.
  The form holds only what the person changed. Save sends the calls that are still necessary (job-edit.ts), so a
  second Save after a failure sends only the rest.
-->
<script lang="ts" module>
  import { nothing, type Call, type Edit } from "../job-edit";

  // What the person changed stays while they look at the mail, until they save it.
  const edits: Record<string, Edit> = $state({});
  // The jobs whose edit goes out now. Nobody can change it then, also on a page that opened again.
  const saving: Record<string, boolean> = $state({});
  // The holds of the edits that take mail away. Another page does not stop them.
  const holds: Record<string, string> = $state({});
  let count = 0;
</script>

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { access } from "../../access.svelte.ts";
  import { own, post, type JobDetail, type Policy } from "../../api";
  import { editJob, removeRef } from "../../jobs";
  import { doer, refMails, refName } from "../job";
  import { calls, due, general, goal, limit, may, names, stricter, wrong } from "../job-edit";
  import { programOf } from "../job-start";
  import { held, hold, unhold } from "../hold.svelte.ts";
  import { live } from "../load.svelte.ts";
  import { back, open } from "../nav.svelte.ts";
  import { tell } from "../notice.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Input from "../parts/Input.svelte";
  import Page from "../parts/Page.svelte";
  import Switch from "../parts/Switch.svelte";
  import Way from "../parts/Way.svelte";
  import type { Bar } from "../parts/types";
  import { source } from "../sources";

  let { id }: { id: string } = $props();
  const job = untrack(() => id.replace("edit/", ""));
  const doc = live<JobDetail>(`jobs/${job}`, 5000);
  const policy = source("policy");

  const d = $derived(doc.data);
  const e = $derived(edits[job] ?? nothing());
  const set = (change: (e: Edit) => void) => {
    if (still) return;
    const next = edits[job] ?? nothing();
    change(next);
    edits[job] = next;
    trouble = "";
  };
  const over = $derived(d?.job.state === "done");
  const who = $derived(d ? doer(d) : "");
  const bad = $derived(wrong(e));
  const todo = $derived(d ? calls(e, d, policy.data) : []);
  const cuts = $derived(todo.some((c) => c.to === "cut"));
  const works = $derived(!!d?.session && !d.session.end);
  const busy = $derived(!!saving[job]);
  /** The 5 seconds with Undo, before the edit goes out. */
  const waits = $derived(held(holds[job] ?? "")?.state === "waits");
  const still = $derived(busy || waits);
  // The engine can add a conversation again, but not a thing.
  const gone = $derived((d?.scope ?? []).filter((r) => r.kind === "item" && todo.some((c) => c.to === "cut" && c.ref === r.id)));
  let asks = $state(false);
  // The person can go to another page while the save runs. It goes on to its end, and then it moves them nowhere.
  let here = true;
  onDestroy(() => (here = false));
  let trouble = $state("");

  const rules = (path: string, body: object) => policy.write(() => post<Policy>(path, { version: policy.data?.version, ...body }));
  function send(c: Call): Promise<unknown> {
    switch (c.to) {
      case "job": return doc.write(() => editJob(job, c.goal, c.due));
      case "limit": return doc.write(() => post<JobDetail>(`jobs/${job}/limit`, { limit_usd: c.usd }));
      case "cut": return doc.write(() => removeRef(job, c.ref));
      case "grant": return rules("policy/grant", { job, verbs: c.verbs });
      case "revoke": return rules("policy/remove", { id: c.rule });
    }
  }
  async function save() {
    if (busy) return;
    saving[job] = true;
    trouble = "";
    const sent = new Set<string>();
    // Not `todo`: it stops when the page closes.
    const left = () => (doc.data ? calls(edits[job] ?? nothing(), doc.data, policy.data) : []);
    for (let next = left()[0]; next && !trouble; next = left()[0]) {
      const name = JSON.stringify(next);
      // The engine said yes, but its state is not that. A second try would not end.
      if (sent.has(name)) trouble = "Iris did not keep a part of this. Look at it again.";
      else {
        sent.add(name);
        await send(next).catch((error) => {
          // The read after a lost answer can show that the engine did it.
          if (JSON.stringify(left()[0]) === name) trouble = own(error) || "Iris got no answer from its engine. Your changes are still here.";
        });
      }
    }
    delete saving[job];
    // Each part that is saved is in the form as the engine has it. So the page names only the rest.
    if (trouble && doc.data) trouble = `Not saved: ${names(left(), doc.data, policy.data)}. ${trouble}`;
    if (trouble) return here ? undefined : tell({ text: "Iris did not save all of the job", about: trouble, step: { label: "Look at it", act: () => open(`edit/${job}`) }, bad: true });
    delete edits[job];
    tell({ text: "Saved" });
    if (here) back();
  }
  function press() {
    if (!todo.length || Object.keys(bad).length) return;
    // The person can add a conversation again, so that is no question. But it can stop an agent, so it has the same Undo.
    if (gone.length) asks = true;
    else if (cuts) later();
    else void save();
  }
  function later() {
    asks = false;
    if (still) return;
    void hold((holds[job] = `edit/${job}:${++count}`), save, own);
  }
  function cancel() {
    if (still) return;
    delete edits[job];
    back();
  }
  const lost = $derived(!!doc.error || !!access.problem);
  const bar: Bar | undefined = $derived(
    !d || over ? undefined
    : waits ? { tell: "Iris saves this in 5 seconds.", main: { label: "Undo", act: () => unhold(holds[job]) } }
    : lost ? { tell: "Iris does not answer, so you cannot save now.", main: { label: "Try again", act: () => void doc.again() } }
    : asks && gone.length ? { ask: {
        title: gone.length === 1 ? `Take “${refName(gone[0])}” away for good?` : `Take ${gone.length} things away for good?`,
        text: "You cannot give this back to the job. You can still add a mail to it later.",
        no: { label: "Keep it", act: () => (asks = false) },
        yes: { label: "Take it away", tone: "danger", act: later },
      } }
    : {
        tell: cuts && works ? `${who} stops when you take mail away. You can start it again.` : undefined,
        no: { label: "Cancel", off: busy, act: cancel },
        main: { label: "Save", tone: "go", busy: busy ? "Saving" : undefined, off: !todo.length || Object.keys(bad).length > 0, act: press },
      },
  );
</script>

{#if d}
  <Page title={over ? "This job ended, so you cannot edit it." : "Edit this job"} voice {bar}>
    {#if !over}
      {#if trouble}<div class="box bad" role="alert"><b>Iris did not save all of it</b><span>{trouble}</span></div>{/if}
      <Input label="Goal" kind="area" why={bad.goal} still={still} bind:value={() => goal(e, d), (v) => set((e) => (e.goal = v))} />
      <div class="pair">
        <Input label="Due" kind="date" hint="No date" why={bad.due} still={still} bind:value={() => due(e, d), (v) => set((e) => (e.due = v))} />
        <Input label="The AI costs you at most, in USD" kind="number" note={(d.session ? d.session.agent !== "iris" : programOf(job)) ? "Only if Iris does it" : ""} why={bad.limit} still={still} bind:value={() => limit(e, d), (v) => set((e) => (e.limit = v))} />
      </div>
      <h2 class="voice">It may do without asking</h2>
      {#if policy.data}
        {#each may(policy.data, job) as m (m.key)}
          <Switch still={still} label={m.label} note={m.note} on={e.may[m.key] ?? !!m.rules.length} act={() => set((e) => (e.may[m.key] = !(e.may[m.key] ?? !!m.rules.length)))} />
        {/each}
        {#if policy.data.mode === "observe"}<p class="note">Iris only looks now, so it still asks you for each step. This counts when you choose “Follow my rules”. <Way label="Open Settings" act={() => open("mode", { place: "settings", list: "" })} /></p>{/if}
        {#if stricter(policy.data, job)}<p class="note">Some of your rules ask you first, or say never. They count before these.</p>{/if}
        {@const more = general(policy.data, job)}
        {#if more.length}
          <div class="box">
            <b>Your own rules also allow this</b>
            <!-- A long list belongs to the page of the rules. -->
            {#each more.slice(0, 5) as m, i (i)}<span>{m.label}{m.note ? `. ${m.note}` : ""}</span>{/each}
            {#if more.length > 5}<span>And {more.length - 5} more</span>{/if}
            <span><Way label="Change your rules" act={() => open("rules", { place: "settings", list: "" })} /></span>
          </div>
        {/if}
      {:else if policy.ready}
        <p class="note">Iris could not read your rules, so you cannot change this now.</p>
      {/if}
      <h2 class="voice">Mail that it reads</h2>
      {#each d.scope ?? [] as r, i (r.id ?? i)}
        <!-- Another line can have some of the same mail, so a line that goes away does not say what the job still reads. -->
        {@const ref = r.id}
        {#if ref}<Switch tick still={still} label={refName(r)} note={e.cut[ref] ? "You take this away when you save" : refMails(r)} on={!e.cut[ref]} act={() => set((e) => (e.cut[ref] = !e.cut[ref]))} />{/if}
      {:else}
        <p class="note">None yet.</p>
      {/each}
      <p class="further"><Btn label={d.scope?.length ? "Add more mail" : "Choose the mail"} tiny act={() => open(`reads/${job}`)} /></p>
    {/if}
  </Page>
{:else if doc.ready}
  <Page title={doc.status === 404 ? "Iris does not have this job any more." : "Iris could not get this job."} voice line={doc.error} bar={doc.status === 404 ? undefined : { main: { label: "Try again", act: () => void doc.again() } }} />
{/if}

<style>
  .further {
    margin-top: 12px;
  }
</style>
