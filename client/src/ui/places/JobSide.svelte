<!-- Beside a page that belongs to a job: the job, who does it, and when it is due. -->
<script lang="ts">
  import type { JobDetail } from "../../api";
  import { live } from "../load.svelte.ts";
  import { open } from "../nav.svelte.ts";
  import Facts, { type Fact } from "../parts/Facts.svelte";
  import { fullDay } from "../say";

  let { job, who, facts = [] }: { job: string; who: string; facts?: Fact[] } = $props();
  // svelte-ignore state_referenced_locally
  const now = live<JobDetail>(`jobs/${job}`);
  const it = $derived(now.data?.job);
</script>

<Facts
  facts={[
    { name: "Job", value: it?.goal ?? "Open the job", act: () => open(job) },
    { name: "Who does it", value: who === "Iris" ? who : `${who}, a program on your computer` },
    ...(it?.due ? [{ name: "Due", value: fullDay(it.due) }] : []),
    ...facts,
  ]}
/>
