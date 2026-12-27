<!--
  Start a job (`job/new`), or give a thing to Iris (`give/c-`, `give/v-`): what should get done, until when, and who does it.
  From a thing, the page shows each mail that the job reads, and the engine gives the job exactly these.
-->
<script lang="ts" module>
  import { formOf, keepForm, type Form } from "../job-start";

  // What the person wrote stays when the page closes or loads again, until the job starts.
  const forms: Record<string, Form> = $state({});
  // The forms that go out now. Nobody can change one then, also on a page that opened again.
  const starting: Record<string, boolean> = $state({});
  // Closes what the page said about a form that stayed. On the desktop, these words stand on the button of the form.
  const said: Record<string, () => void> = {};
</script>

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { access } from "../../access.svelte.ts";
  import { get, own, post, type Item, type Job, type JobDetail, type ModelSetting } from "../../api";
  import { refresh, stopState } from "../../stop.svelte.ts";
  import { sameDue, startIris } from "../../jobs";
  import { byThread, dueDate, dueValue, keepDue, type Preview } from "../../start";
  import { able, dollars, lacks, named } from "../job";
  import { amount, wrong } from "../job-edit";
  import { inOrder, mailOf, readable } from "../job-mail";
  import { dayIn, keepProgram, markOf } from "../job-start";
  import { live } from "../load.svelte.ts";
  import { change } from "../motion";
  import { open, pick } from "../nav.svelte.ts";
  import { tell } from "../notice.svelte.ts";
  import Btn from "../parts/Btn.svelte";
  import Choice from "../parts/Choice.svelte";
  import Input from "../parts/Input.svelte";
  import Line from "../parts/Line.svelte";
  import Page from "../parts/Page.svelte";
  import Way from "../parts/Way.svelte";
  import type { Bar } from "../parts/types";
  import { fullDay } from "../say";
  import { settle } from "../settled.svelte.ts";

  let { id }: { id: string } = $props();
  const page = untrack(() => id);
  const thing = page.startsWith("give/") ? page.slice(5) : "";
  const item = thing ? live<Item>(`items/${thing}`) : undefined;
  const mails = thing ? live<Preview>(`items/${thing}/job`) : undefined;
  const model = live<ModelSetting>("model");

  const blank = (): Form => ({ goal: "", request: crypto.randomUUID() });
  untrack(() => {
    const old = forms[page] ?? formOf(page);
    if (old) forms[page] = old;
  });
  const f = $derived(forms[page] ?? blank());
  const set = (change: Partial<Form>) => keepForm(page, (forms[page] = { ...(forms[page] ?? blank()), ...change }));
  function clear() {
    delete forms[page];
    keepForm(page);
  }
  const it = $derived(item?.data);
  const due = $derived(f.due ?? (it ? dueDate(it) : ""));
  const can = $derived(able(model.data));
  // Iris, also when it has no key: the page says what it needs. Only the person gives the job to another agent.
  const who = $derived(f.who ?? "iris");
  const off = $derived(model.ready && who === "iris" && !can);
  const usual = $derived(dollars(model.data?.jobs.limit_usd ?? "0.5"));
  const limit = $derived(f.limit ?? usual);
  const halt = $derived(stopState.stopped);
  let picks = $state(false);
  const busy = $derived(!!starting[page]);
  // The person can go to another page while the job starts. Then the new job does not take the place of that page.
  let here = true;
  onDestroy(() => (here = false));
  let trouble = $state("");

  const bad = $derived(wrong({ goal: f.goal.trim() ? f.goal : undefined, due, limit: who === "iris" ? limit : undefined, may: {}, cut: {} }));
  /** A day in the words is not the date of the job until the person says so. */
  const day = $derived(due ? undefined : dayIn(f.goal));
  const list = $derived(mails?.data?.messages ?? []);
  const groups = $derived(byThread(list).map((g) => ({ ...g, messages: inOrder(g.messages) })));
  /** The words of the mail that made the thing. A mail that the job cannot read can be dangerous, and Iris never quotes one. */
  const quote = $derived(it?.sources?.find((s) => s.role === "origin" && s.quote && list.some((m) => m.id === s.message && m.readable))?.quote);
  // `Live` keeps the last state after a refusal: a thing that closed still has its mails here.
  const lost = $derived(!!access.problem || !!item?.error || !!mails?.error);
  // A request with no sure answer can have made the job. The same request finds that job, also after the thing closed, and when Iris cannot work now.
  const again = $derived(!!f.asked || !!f.made);
  const ready = $derived(model.ready && !!who && (!off || again) && !!f.goal.trim() && !Object.keys(bad).length && (!thing || again || (!!it && !!mails?.data && !lost)));
  const NONE = "Iris got no answer from its engine. Your words are still here.";

  async function start() {
    if (busy || !ready) return;
    starting[page] = true;
    trouble = "";
    // What the page says now. The fields stay as they are until the answer, so no word gets lost.
    const goal = f.goal.trim();
    const by = who;
    const most = by === "iris" ? amount(limit) : "";
    const { due: day, until: old } = f;
    // A second try sends the same moment as the first one.
    const until = old !== undefined ? old : it ? dueValue(it, due) : keepDue(undefined, due);
    const ids = list.map((m) => m.id);
    let first = false;
    let agrees = true;
    try {
      // One request makes one job. After the person saw that job, only other words or another day ask for a new one: not the ones of the job, and not the ones that made it.
      if (f.shown !== undefined && ![f.shown, f.sent].includes(markOf(goal, due))) set({ request: crypto.randomUUID(), made: undefined, shown: undefined, sent: undefined, asked: undefined });
      // A new mail can come before the second try. The job reads the mails of the first one, so it is not the job that the page shows now.
      agrees = !f.asked || !mails?.data || reads(ids);
      if (f.made) return await goOn(f.made, goal, until, by, most, agrees);
      // From here to the answer, the engine can have the job. Until it says no, each try names the mails of the first one: these are the mails of the job, or the engine refuses them.
      const messages = f.asked ?? ids;
      first = f.sent === undefined;
      // What the page chose for the person can change before a second try: the date of the thing, who can do it, the usual limit. Each try sends what the person saw at the first one.
      set({ due, until, who: by, ...(most ? { limit } : {}), asked: messages, sent: f.sent ?? markOf(goal, due) });
      const send = () => post<Job | null>("jobs", { goal, due: until, request: f.request, ...(thing ? { item: thing, messages } : {}) });
      const job = await send().catch(async (e) => {
        // A copy of a tab has the same request. This form sent nothing before, so a job with other words is the one of the other tab.
        const theirs = first && !thing && e.body?.same ? await get<JobDetail>(`jobs/${e.body.job}`) : undefined;
        if (!theirs || says(theirs.job, goal, until)) throw e;
        set({ request: crypto.randomUUID() });
        return send();
      });
      if (!job?.id) throw new Error("The answer has no job.");
      set({ made: job.id });
      await (agrees ? begin(job.id, goal, by, most) : goOn(job.id, goal, until, by, most, false));
    } catch (e) {
      const { status = 0, body } = e as { status?: number; body?: { job?: string; same?: boolean } };
      // From a thing, the copy of a tab does not know which mails the job of the other tab reads.
      if (status === 409 && body?.job) return body.same && !(first && thing) ? await goOn(body.job, goal, until, by, most, agrees) : taken(body.job);
      // The engine looks for the job of this request first, so a sure "no" says that there is none.
      if (status === 404 || status === 409) set({ asked: undefined, sent: undefined, due: day, until: old });
      trouble = own(e) || NONE;
      // The thing or its mail can be different now, and the page shows both.
      if (status) await Promise.all([item?.again(), mails?.again()]);
    } finally {
      delete starting[page];
      if (trouble && !here) tell({ text: "The job did not start", about: trouble, step: { label: "Look at it", act: () => open(page) }, bad: true });
    }
  }
  /** The job of this form reads the mails `ids`, and no other ones. */
  const reads = (ids: string[]) => [...(f.asked ?? [])].sort().join() === [...ids].sort().join();
  /** The person sees the job of this form now, and it is not as they chose. `same`: it has the words and the day of the form. */
  const seen = (same: boolean) => set({ shown: same ? markOf(f.goal.trim(), due) : "" });
  const says = (job: Job, goal: string, until: string | null) => job.goal === goal && sameDue(job.due, until);
  /** The job has each choice of this form, also who does it. */
  const has = (d: JobDetail, goal: string, until: string | null, by: string, most: string) =>
    says(d.job, goal, until) && d.session?.agent === by && d.session.end !== "launch_failed" && (by !== "iris" || Number(d.cost?.limit_usd) === Number(most));
  /** This form made the job before, and its start did not end. It goes on, if the job still says the same and reads the same mails (`agrees`). This form changes nothing that a job says or reads. */
  async function goOn(job: string, goal: string, until: string | null, by: string, most: string, agrees: boolean) {
    const d = await get<JobDetail>(`jobs/${job}`).catch(() => null);
    if (!d) return void (trouble = NONE);
    const same = agrees && says(d.job, goal, until);
    if (d.session || d.job.state !== "working" || !same) {
      if (agrees && has(d, goal, until, by, most)) clear();
      else {
        // Somebody works on the job, or it ended, or it has other words.
        seen(same);
        const text = d.session?.end === "launch_failed" ? "The job is here, but it did not start" : d.session || d.job.state !== "working" ? "This job started before" : "This job is here already";
        said[page] = tell({ text, about: `${agrees ? "" : "It does not read the same mails. "}What you chose is still in the form`, step: here ? undefined : { label: "Open it", act: () => open(job) } });
        return arrive(job, "");
      }
      return arrive(job, goal);
    }
    await begin(job, goal, by, most);
  }
  /** Another form or program made a job for the thing. The person sees that job. This form changes nothing in it, and stays, also when the job has the same words: they prove nothing. */
  function taken(job: string) {
    set({ asked: undefined, sent: undefined });
    said[page] = tell({ text: "This job has it already", about: "What you chose is still in the form", step: here ? undefined : { label: "Open it", act: () => open(job) } });
    arrive(job, "");
  }
  /** The job is there. Its limit goes out with its start, so it never costs more than the person said. */
  async function begin(job: string, goal: string, by: string, most: string) {
    if (by !== "iris") keepProgram(job, by);
    else {
      let fault: unknown;
      // An answer can be lost, or come with no words. Then the job itself says what the engine did.
      const sent = async (work: Promise<JobDetail | null>) => (await work.catch((e) => ((fault ??= e), null))) ?? (await get<JobDetail>(`jobs/${job}`).catch(() => null));
      const priced = (d: JobDetail | null) => !!d && Number(d.cost?.limit_usd) === Number(most);
      // `unstarted`: the engine refuses it if an agent got the job since the last read, also if that agent is done already.
      const put = () => sent(post<JobDetail>(`jobs/${job}/limit`, { limit_usd: most, unstarted: true }));
      // Another tab or the Terminal can stop or resume Iris since the last read. If nobody knows, the engine decides: it refuses a start while Iris is stopped.
      await refresh();
      const halted = stopState.known && stopState.stopped;
      const d = await (halted ? put() : sent(startIris(job, most, true)));
      const live = !!d?.session && !d.session.end;
      const over = !!d && d.job.state !== "working";
      // The job had no session before. A fast one can ask or finish before the answer comes, so its end does not say that it did not start.
      const ran = d?.session?.agent === "iris" && d.session.end !== "launch_failed" && priced(d);
      // While Iris is stopped, a job that waits for its start is all that the person asked for.
      const bad = !ran && !(halted && !d?.session && !over);
      // Another agent has the job, or Iris at another price, or the job ended. Then this form changes nothing for it.
      const other = bad && (!!d?.session || over);
      // The job keeps the limit of the person for its next start. If it does not, the form says so: another try goes on with this job.
      if (!other && !priced(d) && (!bad || !d || !priced(await put()))) return void (trouble = "The job is here, but Iris did not save what it costs you at most. Try it again.");
      if (bad) {
        // The form keeps what the person chose. Another try with the same words goes on with this job.
        seen(true);
        const why = live ? "An agent works on it already." : !other || d?.session?.end === "launch_failed" ? "Iris could not start it." : "Something else changed it first.";
        said[page] = tell({ text: "The job is here, but it did not start", about: `${own(fault) || why} What you chose is still in the form.`, step: here ? undefined : { label: "Open it", act: () => open(job) }, bad });
        return arrive(job, "");
      }
    }
    if (thing) settle(thing, `${named(by)} has a job for it`, "done", Promise.resolve());
    clear();
    arrive(job, goal);
  }
  /** Show the job. `goal`: what to say when the person is on another page. */
  function arrive(job: string, goal: string) {
    if (here) pick(job);
    else if (goal) tell({ text: "Your new job is ready", about: goal, step: { label: "Open it", act: () => open(job) } });
  }

  // The person is back at the form.
  untrack(() => said[page]?.());
  // The person can start the job of this form from the page of the job. Then the form did its work. An empty `shown` says that
  // the job is not as the form says, and with a new mail of the thing it is not either: then the form stays.
  untrack(() => {
    const { made, shown } = f;
    if (!made || !shown || busy) return;
    void Promise.all([get<JobDetail>(`jobs/${made}`), thing ? get<Preview>(`items/${thing}/job`) : null]).then(([d, now]) => {
      const { goal, until, who = "", limit = "" } = f;
      const same = has(d, goal.trim(), until ?? null, who, amount(limit)) && (!now || reads(now.messages.map((m) => m.id)));
      if (!busy && f.made === made && f.shown === shown && same) clear();
    }, () => {});
  });

  const bar: Bar | undefined = $derived.by(() => {
    const retry: Bar | undefined = lost ? { main: { label: "Try again", act: () => (again && ready ? void start() : ((trouble = ""), void Promise.all([item?.again(), mails?.again()]))) } } : undefined;
    if (thing && (retry || !it || !mails?.data)) return retry;
    return {
      tell: halt ? "Iris is stopped. The job waits until you press Resume and start it." : undefined,
      no: f.goal.trim() ? { label: "Discard", off: busy, act: () => busy || clear() } : undefined,
      main: { label: who === "iris" && !halt ? "Start the job" : "Make the job", tone: "go", off: !ready, busy: busy ? "Starting" : undefined, act: () => void start() },
    };
  });
  const WHO = $derived([
    { value: "iris", title: "Iris", text: can ? "Starts at once" : "Cannot do it now" },
    { value: "claude-code", title: "Claude Code", text: "From Anthropic. You start it" },
    { value: "codex", title: "Codex", text: "From OpenAI. You start it" },
  ]);
  const gone = $derived(item?.status === 404 || mails?.status === 404);
</script>

{#if thing && (!it || !mails?.data)}
  {#if lost}<Page title={gone ? "Iris does not have this any more." : "You cannot start a job from this now."} voice line={item?.error || mails?.error} bar={gone && !again ? undefined : bar} />{/if}
{:else}
  <Page title="New job" voice {bar}>
    {#if it}
      <p class="muted">From <Way label="“{it.title}”" act={() => open(thing)} /></p>
      {#if quote}<blockquote>{quote}</blockquote>{/if}
    {/if}
    {#if !thing}<Choice label="What you start" bare slim value="job" options={[{ value: "write", title: "Write a mail" }, { value: "job", title: "Give Iris a job" }]} act={() => pick("write")} />{/if}
    <p class="note">{who ? named(who) : "The one who does it"} asks you before it sends a mail, and before each change that your rules do not allow.</p>
    {#if trouble}<div class="box bad" role="alert"><b>The job did not start</b><span>{trouble}</span></div>
    {:else if thing && lost}<div class="box bad" role="alert"><b>You cannot start a job from this now</b><span>{item?.error || mails?.error || "Iris does not answer."}</span></div>{/if}
    <Input label="What should get done?" kind="area" hint="For example: Send Dana my comments on section 4." why={bad.goal} still={busy} bind:value={() => f.goal, (v) => set({ goal: v })} />
    <Input label="Due" kind="date" hint="No date" why={bad.due} still={busy} bind:value={() => due, (v) => set({ due: v, until: undefined })} />
    {#if day}
      <p class="day note">“{day.said}” in your words sets no date. <Btn label="Due on {fullDay(day.day)}" tiny act={() => busy || set({ due: day.day, until: undefined })} /></p>
    {/if}
    {#if !model.ready}<p class="note">Iris looks at who can do it.</p>
    {:else if picks || !can || who !== "iris"}
      {#if off}
        <div class="box look"><b>Iris cannot do it now</b><span>{lacks(model.data)} <Way label="Add a key in Settings" act={() => open("model", { place: "settings", list: "" })} /></span></div>
      {/if}
      <Choice label="Who does it" value={who} options={WHO} still={busy} why={who ? "" : "Say who does this job."} act={(v) => set({ who: v, picked: true })} />
      {#if who === "iris"}
        <Input label="The AI costs you at most, in USD" kind="number" why={bad.limit} still={busy} note="This is the cost of the work, not of what you buy. The job stops at this amount and asks you." bind:value={() => limit, (v) => set({ limit: v })} />
      {:else if who}
        <p class="note">You start {named(who)} yourself, with a command. The next page shows it.</p>
      {/if}
    {:else}
      <div class="box who">
        <span><b>Iris does it</b><small class="fine muted">{halt ? "It starts when you say so" : "It starts at once"}. The AI costs you at most {dollars(amount(limit))} USD. It buys nothing without your yes.</small></span>
        <Btn label="Edit" tiny more="who does it, and what it costs" act={() => change(() => (picks = true))} />
      </div>
    {/if}
    {#if thing}
      {#if list.length === 1}<h2 class="voice">It reads this mail, and no other mail</h2>{:else}<h2 class="voice">It reads these {list.length} mails, and no other mail</h2>{/if}
      {#if readable(list) < list.length}<p class="note">It cannot read {(list.length - readable(list)).toLocaleString("en-US")} of them now.</p>{/if}
      {#each groups as g (g.thread)}
        {#if groups.length > 1}<h3 class="fine muted">{g.messages[0].readable ? g.subject : "A mail that the job cannot read now"}</h3>{/if}
        {#each g.messages as m (m.id)}<Line {...mailOf(m)} act={() => open(m.id)} />{/each}
      {/each}
    {/if}
  </Page>
{/if}

<style>
  .who {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .who small {
    display: block;
  }
  .day {
    margin-top: 8px;
  }
  /* The words of a mail, with a mark at the side. A box looks like a field here. */
  blockquote {
    margin: 12px 0 16px;
    padding-left: 12px;
    box-shadow: inset 2px 0 var(--color-primary);
    overflow-wrap: anywhere;
  }
  h3 {
    margin: 16px 0 0;
    font-weight: 500;
    overflow-wrap: anywhere;
  }
</style>
