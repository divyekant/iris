<!-- Beside a page that belongs to a job: the job, who does it, and when it is due. `full`: the page is the job. -->
<script lang="ts">
  import type { JobDetail } from "../../api";
  import { clock } from "../activity.svelte.ts";
  import { allowed } from "../job-edit";
  import { question, refMails, refName, spent } from "../job";
  import { live } from "../load.svelte.ts";
  import { open } from "../nav.svelte.ts";
  import Facts, { type Fact } from "../parts/Facts.svelte";
  import Near from "../parts/Near.svelte";
  import Way from "../parts/Way.svelte";
  import { agoAt, fullDay } from "../say";
  import { source } from "../sources";

  let { job, who, facts = [], full = false }: { job: string; who: string; facts?: Fact[]; full?: boolean } = $props();
  const time = clock(() => 30_000);
  // svelte-ignore state_referenced_locally
  const now = live<JobDetail>(`jobs/${job}`);
  // svelte-ignore state_referenced_locally
  const policy = full ? source("policy") : undefined;
  const d = $derived(now.data);
  const it = $derived(d?.job);
  const over = $derived(it?.state === "done");
  // What the page says already is not a fact beside it.
  const all = $derived.by((): Fact[] => {
    const due = it?.due ? [{ name: over || Date.parse(it.due) < time.now.getTime() ? "Was due" : "Due", value: fullDay(it.due) }] : [];
    const by = who === "Iris" || (full && !d?.session) ? [] : [{ name: "Who does it", value: `${who}, a program on your computer` }];
    if (!full) return [{ name: "Job", value: it?.goal ?? "Open the job", act: () => open(job) }, ...(by.length ? by : [{ name: "Who does it", value: who }]), ...due, ...facts];
    if (!d || !it) return [];
    const cost = spent(d);
    return [
      ...(due.length ? due : [{ name: "Due", value: "No date" }]), { name: "Started", value: agoAt(it.created) }, ...by, ...(cost ? [{ name: "Spent", value: cost }] : []),
      ...(question(d) ? [{ name: "Job", value: it.goal }] : []),
      ...(!over && policy?.data ? [{ name: "May do without asking", value: allowed(policy.data, job), act: () => open(`edit/${job}`) }] : []),
    ];
  });
  const reads = $derived((d?.scope ?? []).map((r, i) => {
    // Iris can read a mail again and drop the thing that it found there. Then only the mail is left.
    const page = r.kind === "item" && r.label !== null ? r.id : r.newest;
    return { id: r.id ?? `${i}`, title: refName(r), sub: refMails(r), act: page ? () => open(page) : undefined };
  }));
</script>

<Facts facts={all} />
{#if full && reads.length}<Near title={over ? "Mail that it read" : "Mail that it reads"} rows={reads} />
{:else if full && d && !over}
  <section>
    <h2 class="voice">Mail that it reads</h2>
    <p class="note">None yet.</p>
    <Way label="Choose the mail" act={() => open(`reads/${job}`)} />
  </section>
{/if}
