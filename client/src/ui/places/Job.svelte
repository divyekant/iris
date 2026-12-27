<!--
  A job (`j-`): the question that it asks, or what it does now, and what happened (docs/specs/2026-12-25-new-look.md).
  The engine has the state, so what the person did here shows from the job itself after its 5 seconds.
-->
<script lang="ts" module>
  import { held, hold, sure, unhold } from "../hold.svelte.ts";

  type Kind = "answer" | "cancel" | "complete" | "wake" | "run";
  const SAID: Record<Kind, string> = { answer: "You answered", cancel: "You ended it", complete: "You marked it as done", wake: "You ended the wait", run: "Iris does it" };
  // What the person does with a job stays when its page closes.
  const steps: Record<string, { key: string; kind: Kind; words: string; done: (d: JobDetail) => boolean; }> = $state({});
  /** The question that the words in the field belong to, by the time of the question. */
  const about: Record<string, string> = $state({});
  let count = 0;
</script>

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { access } from "../../access.svelte.ts";
  import { own, UNREACHABLE, type JobDetail, type ModelSetting } from "../../api";
  import { answerJob, endJob, startIris, wakeJob } from "../../jobs";
  import { stopState } from "../../stop.svelte.ts";
  import { clock } from "../activity.svelte.ts";
  import { jobVersion } from "../brief";
  import { able, asker, chip, command, doer, dollars, heading, lacks, limit, line, named, passed, phase, programs, question, reply, resumes, says, waits } from "../job";
  import { programOf } from "../job-start";
  import { live } from "../load.svelte.ts";
  import { change } from "../motion";
  import { open } from "../nav.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Command from "../parts/Command.svelte";
  import Lost from "../parts/Lost.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import Steps from "../parts/Steps.svelte";
  import Way from "../parts/Way.svelte";
  import type { Bar, Item, Step } from "../parts/types";
  import { settle } from "../settled.svelte.ts";
  import { near, walk } from "../walk.svelte.ts";
  import { words } from "../words.svelte.ts";
  import JobSide from "./JobSide.svelte";

  let { id }: { id: string } = $props();
  // Each page starts new, so its address never changes.
  const job = untrack(() => id);
  const doc = live<JobDetail>(`jobs/${job}`, 5000);
  const model = live<ModelSetting>("model");
  const mine = words(job);
  /** The program that the person chose at the start of the job. */
  const program = programOf(job);

  const d = $derived(doc.data);
  const now = $derived(steps[job]);
  const goes = $derived(now && held(now.key));
  const busy = $derived(goes?.state === "waits" || goes?.state === "runs");
  const lost = $derived(!!doc.error || !!access.problem);
  const halt = $derived(stopState.stopped);
  /** An agent that does not start changes nothing in the job. Only the time says it. */
  const time = clock(() => (at === "soon" ? 1000 : 30_000));
  const at = $derived(d && phase(d, time.now.getTime()));
  const q = $derived(d && question(d));
  const who = $derived(d ? doer(d) : "");
  /** What the person said: it goes out now, or it is the last thing that happened. */
  const said = $derived(busy && now.kind === "answer" ? now.words : (q && at !== "asks" ? d?.job.events.at(-1)?.answer : undefined));
  const ending = $derived(busy && (now.kind === "cancel" || now.kind === "complete") ? now.kind : undefined);
  /** The person ended the job, here or before. */
  const end = $derived(ending ?? (at === "done" && d?.job.events.at(-1)?.by === "person" ? d.job.end : undefined));

  // Iris starts an agent, or stops one: the page asks more often until it knows.
  $effect(() => {
    if (at !== "soon" && at !== "starts" && at !== "ends") return;
    const timer = setInterval(() => doc.tick(), 1000);
    return () => clearInterval(timer);
  });
  // The words belong to the question that the person saw when they began to write.
  $effect.pre(() => {
    if (at === "asks" && !mine.text.trim()) about[job] = d!.job.updated;
  });
  const other = $derived(at === "asks" && !!mine.text.trim() && about[job] !== d?.job.updated);

  /** Do a step of the person once. Its key is new each time, because a job can come back to the person. `done`: the job shows that the engine did exactly this step, and not a step of another tab. It decides when no sure answer came. */
  function run(kind: Kind, work: () => Promise<JobDetail | null>, done: (d: JobDetail) => boolean, words = ""): Promise<boolean> {
    if (busy) return Promise.resolve(false);
    const key = `${job}:${++count}`;
    const was = jobVersion(d!.job, d!.session?.id);
    change(() => void (steps[job] = { key, kind, words, done }));
    const end = hold(key, () => doc.write(work, done), why);
    settle(job, SAID[kind], "done", sure(end), was);
    return end;
  }
  function why(e: unknown): string {
    const code = (e as { status?: number }).status;
    if (now?.kind === "run" || now?.kind === "wake") return own(e) || "This did not work.";
    if (code === 409 || code === 404) return now?.kind === "answer" ? "The job does not ask this any more. Here is the job as it is now." : "The job changed, so Iris did not end it. Here is the job as it is now.";
    if (code === undefined || code >= 500 || (e as Error).message === UNREACHABLE) return "Iris got no answer from its engine. Here is the job as it is now.";
    return own(e) || "This did not work.";
  }
  /** Say this to the job. `typed`: the words come from the field, and go back there when they do not go out. */
  async function answer(text: string, typed = false) {
    const { question, updated, events } = d!.job;
    if (typed) mine.text = "";
    const gone = await run("answer", () => answerJob({ id: job, question, updated }, text), (d) => d.job.events[events.length]?.answer === text, text);
    // The words come back with their question, so they do not answer one that came in these 5 seconds.
    if (!gone && typed && !mine.text) (mine.text = text), (about[job] = updated);
  }
  /** Iris has a new session on the job, at the price that the page said. */
  const started = (usd: string, before?: string) => (d: JobDetail) => d.session?.agent === "iris" && d.session.id !== before && Number(d.cost?.limit_usd) === Number(usd);
  /** The person ended the job, and in this way. */
  const ended = (kind: "cancel" | "complete") => (d: JobDetail) => d.job.state === "done" && d.job.end === kind && d.job.events.at(-1)?.by === "person";
  /** End the wait. The engine starts no agent then, and this page starts none: a start that cannot come would leave the job with no wait and no agent. */
  function wake() {
    const events = d!.job.events.length;
    void run("wake", () => wakeJob(job, events), (d) => {
      const next = d.job.events[events];
      return next?.by === "person" && next.state === "working";
    });
  }
  function undo() {
    unhold(now.key);
    change(() => void delete steps[job]);
  }
  const back: Step | undefined = $derived(goes?.state === "waits" ? { label: "Undo", act: undo } : undefined);
  // A later read can still show that the engine did it.
  const failed = $derived(goes?.state === "failed" && !!d && !now.done(d));
  // A page that starts new does not say what went wrong before.
  onDestroy(() => {
    if (steps[job] && held(steps[job].key)?.state === "failed") delete steps[job];
  });

  let asks = $state<"" | "cancel" | "complete">("");
  let shell = $state(false);
  const idle = $derived(at === "stopped" || at === "tries" || at === "new");
  const can = $derived(able(model.data));
  const shows = $derived(!!d && idle && !end && !busy && (shell || (!!program && d.session?.agent !== "iris") || (model.ready && !can)));
  /** Iris or a program goes on with the job after these 5 seconds. */
  const starts = $derived(busy && (now.kind === "run" || now.kind === "wake") ? now.kind : undefined);
  const card = $derived(said !== undefined || !!end || !!starts);

  const more = $derived.by((): Item[] => {
    if (!d || busy || lost || at === "done") return [];
    return [
      ...(idle && can && !shows ? [{ label: "Run it by command", note: "With a program on your computer", act: () => (shell = true) }] : []),
      { label: "Edit the job", note: "Goal, date, mail, and what it may do", act: () => open(`edit/${job}`) },
      { label: "Mark as done", note: "You have what you wanted", act: () => (asks = "complete") },
      { label: "End the job", note: "The steps stay in Activity", act: () => (asks = "cancel") },
    ];
  });
  const go: Bar | undefined = $derived(near(1) ? { main: { label: "Next", act: () => walk(1) } } : undefined);
  const long = $derived([...mine.text.trim()].length > 10_000);
  const bar: Bar | undefined = $derived.by(() => {
    if (!d || busy) return go;
    if (lost) return { tell: "Iris does not answer, so you cannot decide now.", main: { label: "Try again", act: () => void doc.again() } };
    if (asks) {
      const kind = asks;
      return { ask: {
        title: kind === "cancel" ? "End this job?" : "Mark this job as done?",
        text: "The job stops, and Iris deletes its copy of the mail. You cannot start this job again. The steps stay in Activity.",
        no: { label: "Keep it", act: () => (asks = "") },
        yes: { label: kind === "cancel" ? "End it" : "It is done", tone: kind === "cancel" ? "danger" : "go", act: () => { asks = ""; void run(kind, () => endJob(job, kind), ended(kind)); } },
      } };
    }
    if (at === "asks" && q) {
      const due = q.by === "engine";
      const [one, two] = due ? [undefined, "Go on"] : q.options?.length === 2 ? q.options : [undefined, q.options?.[0]];
      const after = !resumes(d) ? "After your answer, you start the job." : halt ? "Iris is stopped. The job goes on after you press Resume." : `${who} goes on with your answer.`;
      const say = (text: string): Step => ({ label: text, act: () => void answer(text) });
      return {
        words: {
          hint: two ? "Other answer" : "Your answer", title: `Your answer to ${asker(d, q)}`, top: after, empty: "Write your answer first.",
          get text() { return mine.text; }, set text(value) { mine.text = value; },
          check: other ? "The question changed. Read it first, then press “Keep my words”." : long ? "This is too long. Write at most 10,000 characters." : undefined,
          send: { label: "Answer", off: long || other, act: () => long || other || void answer(mine.text.trim(), true) },
        },
        tell: resumes(d) && !halt ? `${after} It asks you before it sends a mail.` : after,
        no: due ? { label: "End the job", act: () => (asks = "cancel") } : one ? say(one) : undefined,
        main: two ? say(two) : undefined,
      };
    }
    if (idle && halt) return { ...go, tell: "Iris is stopped, so no job can start. Press Resume first." };
    if (idle && can) {
      const usd = limit(d, model.data!);
      return { tell: `If Iris does it, the AI costs you at most ${dollars(usd)} USD.`, main: { label: "Let Iris do it", tone: "go", act: () => void run("run", () => startIris(job, usd), started(usd, d!.session?.id)) } };
    }
    if (at === "waits") {
      const label = d.job.wait?.thread ? "Go on without the reply" : "Go on now";
      return { tell: "This ends the wait. Then you choose who goes on with the job.", main: { label, act: wake } };
    }
    return go;
  });

  const head = $derived(d ? heading(end ? { ...d, job: { ...d.job, state: "done" } } : d) : { title: "", rest: "" });
  const lead = $derived(d ? says(d, time.now, halt) : "");
  const goesOn = $derived(busy ? (d && !resumes(d) ? "" : halt ? `${who} goes on with the job after you press Resume.` : `${who} goes on with the job.`) : lead);
  /** A request of the job that waits for the person. */
  const open1 = $derived(d?.changesets.find((c) => waits(c)));
  const list = $derived(d ? passed(d, open, time.now) : []);
</script>

{#snippet aside()}<JobSide {job} {who} full />{/snippet}

{#if d}
  <Page title={head.title} face={{ icon: who === "Iris" || (q?.by === "engine" && at === "asks") ? "iris" : "agent", square: true }} line={line(d, busy ? now.kind : undefined)} chip={card ? undefined : chip(d, time.now)} {bar} {aside} {more}>
    {#if end}
      <Result
        title={end === "cancel" ? "You ended this job" : "You marked this job as done"} undo={back}
        text={ending ? "In 5 seconds the job stops, and Iris deletes its copy of the mail." : "The job stopped, and Iris deletes its copy of the mail. The steps stay in Activity."}
      />
    {:else if said !== undefined}
      <Result title="You answered" undo={back} text="“{said}”">{goesOn}</Result>
    {/if}
    {#if starts}
      <Result
        title={starts === "run" ? "Iris does this job" : "You ended the wait"} undo={back}
        text={starts === "wake" ? "Then you choose who goes on with the job." : back ? "Iris starts in 5 seconds." : "Iris starts now."}
      />
    {/if}
    {#if failed}<div class="box look" role="alert"><b>That did not work</b><span>{goes?.why}</span></div>{/if}
    {#if other && !busy}<div class="box look" role="status"><b>The question changed</b><span>{asker(d, q!)} asks something else now. Your words are still in the field.</span><p><Btn label="Keep my words" tiny act={() => (about[job] = d!.job.updated)} /></p></div>{/if}
    {#if head.rest}<p class="lead words">{head.rest}</p>{/if}
    {#if q?.why && q.by !== "engine" && !end}<p class={head.rest ? "note" : "lead"}>{q.why}</p>{/if}
    {#if lead && !card}<p class="lead">{lead}</p>{/if}
    {#if !card && at === "waits" && reply(d)}<p class="on"><Way label="Read the mail" act={() => open(reply(d))} /></p>{/if}
    {#if !card && open1}<p class="on"><Way label="Answer its request" act={() => open(open1.id)} /></p>{/if}
    {#if shows}
      {@const all = programs(d, program)}
      {#if model.ready && !can && !program}<div class="box look"><b>Iris cannot do it now</b><span>{lacks(model.data)} <Way label="Add a key in Settings" act={() => open("model", { place: "settings", list: "" })} /></span></div>{/if}
      <h2 class="voice">Start it by command</h2>
      {#each all as p (p)}
        <Command text={command(d, p)} what="the command for {named(p)}" />
      {/each}
      <p class="note">Run {all.length > 1 ? "one of these" : "this"} in the Terminal of the computer that runs Iris. For another program, write its name from your own list.</p>
    {/if}
    {#if at === "done" || end}<h2 class="voice">What happened</h2>{:else}<h2 class="voice">What happened so far</h2>{/if}
    <Steps steps={list} />
  </Page>
{:else}
  <Lost from={doc} name="job" />
{/if}

<style>
  .words {
    white-space: pre-line;
  }
  .on {
    margin-top: 8px;
  }
</style>
