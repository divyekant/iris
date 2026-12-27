<!--
  A request (`cs-`): a mail to send for you, or changes of your mailbox. What it asks, and your answer.
  The page keeps the version that you read. A newer version shows only after you ask for it, because an
  approval names the changes that you saw (docs/spec/02-changeset-policy-ledger.md, section 5.5).
-->
<script lang="ts" module>
  import { held, hold, sure, unhold } from "../hold.svelte.ts";

  // What the person does with a request stays when its page closes: the answer that goes out now, and what is not ticked.
  type Step = { key: string; yes: string[]; no: string[]; words: string; unsure?: boolean; part?: boolean; end?: boolean };
  const steps: Record<string, Step> = $state({});
  const off: Record<string, boolean> = $state({});
  // The last words that went out with no answer that they arrived. The same words again keep their key, and the engine
  // writes one comment for one key. Other words, and the same words after an answer, are new words with a new key.
  // A page load forgets this and the words in the field. Then the page shows the words that the engine has, so nobody must guess.
  const tries: Record<string, { revision: number; text: string; key: string }> = {};
  let count = 0;
</script>

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { access } from "../../access.svelte.ts";
  import { HOLD } from "../../act";
  import { own, post, silence, type Action, type Changeset, type Status } from "../../api";
  import { key, mail, shown, waits } from "../../review";
  import { stopState } from "../../stop.svelte.ts";
  import { answer, approve, asked, asks, became, did, detail, earlier, ended, fate, listens, looks, nothing, replied, ruled, some, title, waited, wanted, who, type Answer, type Halt } from "../change";
  import { batches, load, type Read } from "../change-read";
  import { outbox } from "../leaving.svelte.ts";
  import { plain, whom } from "../letter";
  import { live, type Live } from "../load.svelte.ts";
  import { change } from "../motion";
  import { nav, open } from "../nav.svelte.ts";
  import Facts from "../parts/Facts.svelte";
  import Leaving from "../parts/Leaving.svelte";
  import Line from "../parts/Line.svelte";
  import Btn from "../parts/Btn.svelte";
  import Lost from "../parts/Lost.svelte";
  import Page from "../parts/Page.svelte";
  import Result from "../parts/Result.svelte";
  import Way from "../parts/Way.svelte";
  import type { Bar, FaceLook, Item, Step as Press } from "../parts/types";
  import { agoAt } from "../say";
  import { settle } from "../settled.svelte.ts";
  import { near, walk } from "../walk.svelte.ts";
  import { wayBack } from "../way-back.svelte.ts";
  import { words } from "../words.svelte.ts";
  import JobSide from "./JobSide.svelte";
  import Part from "./Part.svelte";

  let { id }: { id: string } = $props();
  // Each page starts new, so its address never changes.
  // svelte-ignore state_referenced_locally
  const doc: Live<Read> = live<Read>(`request:${id}`, 5000, () => load(id, doc.data));
  const status = live<Status>("status", 30_000);
  const box = outbox();
  // svelte-ignore state_referenced_locally
  const mine = words(id);

  const now = $derived(steps[id]);
  const goes = $derived(now && held(now.key));
  /** The answer is on its way: the page shows it at once. */
  const busy = $derived(goes?.state === "waits" || goes?.state === "runs");

  // The version that the person reads.
  let kept = $state.raw<Read>();
  /** The person reads this version to decide it. */
  const reads = (r: Read) => r.c.state === "open" && asked(r.c).some(waits) && !wanted(r.c) && !busy;
  $effect.pre(() => {
    const next = doc.data;
    if (next) untrack(() => (kept && next.c.revision > kept.c.revision && next.c.state === "open" && reads(kept)) || (kept = next));
  });
  const it = $derived(kept ?? doc.data);
  const c = $derived(it?.c);
  const fresh = $derived(!!c && !!doc.data && doc.data.c.revision > c.revision);
  // The last read failed, so the page can be old.
  const lost = $derived(!!doc.error || !!access.problem);

  /** The request as the page shows it: the end of a request shows at once, also while it waits for the 5 seconds. */
  const seen = $derived(c && busy && now.end ? ended(c) : c);
  const all = $derived(seen ? asked(seen) : []);
  const waiting = $derived(all.filter(waits));
  /** Why Iris does not make these changes now. A step that Iris does also while it only looks says nothing about another one. */
  const halt = $derived<Halt>(stopState.stopped ? "stopped" : looks(status.data?.mode, waiting.length ? waiting : all) ? "looks" : "");
  /** What Iris holds while it only looks. It does each other change also then. */
  const stays = $derived(waiting.filter((a) => looks("observe", [a])));
  const by = $derived(c ? who(c) : "");
  const face: FaceLook = $derived({ icon: by === "Iris" ? "iris" : "agent", square: true });
  const same = (list: Action[], a: Action) => list.some((b) => key(b) === key(a));
  const tick = (a: Action) => `${id}:${key(a)}`;
  const letters = $derived(it?.letters ?? {});
  /** An approval needs the words of the mail (spec 2, section 5.5). */
  const fits = (a: Action) => !mail(a) || (!!letters[key(a)] && !letters[key(a)].unreadable);
  const chosen = $derived(waiting.filter((a) => fits(a) && !off[tick(a)]));
  const sends = $derived(chosen.filter((a) => a.verb === "send").length);
  /** The request is one mail and nothing else, so the mail is the page. */
  const sole = $derived(all.length === 1 && mail(all[0]) ? all[0] : undefined);

  // While Iris makes a change or takes it back, the page asks more often.
  const works = $derived(!halt && !!it && all.some((a) => a.verb !== "send" && a.decision?.by === "person" && (a.decision.state === "approved" || (a.ledger && it.entries[a.ledger]?.undo_open))));
  $effect(() => {
    if (!works) return;
    const timer = setInterval(() => doc.tick(), 1000);
    return () => clearInterval(timer);
  });

  // What the person wants from the author, while it goes out and after it.
  const pending = $derived(busy && !!now.words);
  const says = $derived(pending ? now.words : c ? wanted(c) : "");
  /** Iris does not know that the last words arrived, so the person goes on with this version and with the words. */
  const doubt = $derived(goes?.state === "failed" && !!now.words);
  /** The person decides this version, also after they asked for another one. */
  let anyway = $state(false);
  const asking = $derived(!!says && !anyway && !doubt && (busy || c?.state === "open"));

  /** The request after the answer that goes out now. */
  function after(r: Read, step: Step): Read {
    if (step.end) return { ...r, c: ended(r.c) };
    const said = (a: Action): Action => ({ ...a, decision: { by: "person", state: step.yes.includes(key(a)) ? "approved" : step.no.includes(key(a)) ? "denied" : (a.decision?.state ?? "approved") } });
    return { ...r, c: { ...r.c, actions: r.c.actions.map((a) => (waits(a) ? said(a) : a)) } };
  }
  const result: Answer | null = $derived(!it || asking ? null : busy && (now.end || now.yes.length || now.no.length) ? answer(after(it, now), goes?.state === "waits" ? "soon" : halt) : answer(it, halt));

  /** Do a step of the person once. Its key is new each time, because a request can come back to the person. */
  function run(step: Partial<Step>, work: () => Promise<unknown>, ms: number): Promise<boolean> {
    if (busy) return Promise.resolve(false);
    const name = `${id}:${++count}`;
    change(() => {
      steps[id] = { yes: [], no: [], words: "", ...step, key: name };
    });
    const end = hold(name, work, why, ms);
    // The row of the brief gets quiet only when nothing of the request waits for the person any more.
    const all = waiting.every((a) => step.yes?.includes(key(a)) || step.no?.includes(key(a)));
    const said = step.end ? "You ended it" : step.words ? "You asked for a change" : !all ? "" : step.yes?.length ? "You approved it" : step.no?.length ? "You said no" : "";
    if (said) settle(id, said, "done", sure(end), `${it?.c.revision}`);
    return end;
  }
  /** Nobody knows if the engine did it. */
  const unsure = (e: unknown) => silence(e) || ((e as { status?: number }).status ?? 500) >= 500;
  function why(e: unknown): string {
    const code = (e as { status?: number }).status;
    steps[id].unsure = unsure(e);
    if (steps[id].part) return "Iris took a part of your answer. The changes with a tick still wait for you.";
    if (code === 409) return "The request changed, so Iris did not do it. Here is the request as it is now.";
    if (steps[id].unsure && steps[id].words) return `Iris does not know if your words arrived. If you send them again, ${by} gets them only one time.`;
    if (steps[id].unsure) return "Iris got no answer from its engine. Here is the request as it is now.";
    return own(e) || "This did not work.";
  }
  const path = `changesets/${encodeURIComponent(untrack(() => id))}`;

  /** Approve these changes, and say no to all others that wait. The engine gets the hash of each change that the page shows. */
  function decide(yes: Action[]) {
    const list = waiting.map((a) => ({ revision: a.revision, n: a.n, approve: yes.includes(a), hash: a.hash }));
    const no = waiting.filter((a) => !yes.includes(a));
    // A no is final, and Iris deletes no draft that it saved, so these wait for 5 seconds. Each other approval has a way back after it.
    void run({ yes: yes.map(key), no: no.map(key) }, () => doc.write(async () => {
      // Each batch is final by itself, so a failure after the first one leaves a part.
      for (const actions of batches(list)) {
        await post(`${path}/decide`, { actions });
        steps[id].part = true;
      }
    }), no.length || yes.some((a) => a.verb === "draft") ? HOLD : 0);
  }
  // The person can go to another page while the no goes out. Then the draft does not take its place.
  let here = true;
  onDestroy(() => (here = false));
  /** Say no to this mail only, and write its draft further. The draft stays, so nothing is lost. */
  async function self(a: Action, draft: string) {
    if (await run({ no: [key(a)] }, () => doc.write(async () => void (await post(`${path}/decide`, { actions: [{ revision: a.revision, n: a.n, approve: false, hash: a.hash }] }))), 0) && here) open(`write/${draft}`);
  }
  /** End the request: no change of it starts any more, also none that a rule allowed. The page shows each one for 5 seconds, with Undo. */
  const withdraw = () => void run({ end: true }, () => doc.write(async () => void (await post(`${path}/withdraw`, {}))), HOLD);
  /** Take back what Iris did. */
  function back(entries: string[]) {
    void run({}, () => doc.write(async () => {
      for (const entry of entries) await post(`ledger/${entry}/undo`, {});
    }), 0);
  }
  async function wish() {
    const text = mine.text.trim();
    const revision = c?.revision ?? 0;
    const send = () => post(`${path}/comments`, tries[id]);
    mine.text = "";
    const was = anyway;
    anyway = false;
    const work = async () => {
      if (tries[id]?.text !== text || tries[id].revision !== revision) tries[id] = { revision, text, key: crypto.randomUUID() };
      // No read says which words came with this key. So after no answer, the same call goes out one more time: its answer says it.
      await send().catch((e) => (unsure(e) ? send() : Promise.reject(e)));
      delete tries[id];
    };
    if (await run({ words: text }, () => doc.write(work), HOLD)) return;
    // Undo, or it did not work: the page is as before, with the words in the field.
    anyway = was;
    if (!mine.text) mine.text = text;
  }
  // With no answer, the read after it says if the engine did it.
  const failed = $derived(goes?.state === "failed" && (doubt || !now.unsure || lost || !result));
  // A page that starts new does not say what went wrong before.
  onDestroy(() => {
    if (steps[id] && held(steps[id].key)?.state === "failed") delete steps[id];
  });
  function undo() {
    unhold(now.key);
    change(() => void delete steps[id]);
  }
  const press: Press | undefined = $derived.by(() => {
    if (goes?.state === "waits") return { label: "Undo", act: undo };
    if (busy || lost || !result?.undo || !it) return undefined;
    if (result.undo !== "back") return { label: result.undo === "all" ? "Take it all back" : "Take it back", act: withdraw };
    return { label: "Undo", act: () => back(result.yes.flatMap((a) => (a.ledger && it.entries[a.ledger]?.can_undo ? a.ledger : []))) };
  });

  // Your no, as the engine has it. It goes back only while the engine says so.
  const noes = $derived(!busy && it && !asking ? (answer(it, halt)?.no ?? []) : []);
  const no = wayBack(untrack(() => id), (d) => d.decision === "deny", () => noes.map((a) => a.decision?.at ?? "").filter(Boolean).sort()[0] ?? "", async () => {
    await doc.again();
    // What waits again has its tick again, as when the request came.
    for (const a of waiting) delete off[tick(a)];
  });
  const refuse = $derived(lost ? undefined : no.step);

  // The author can take long, and the engine still takes an answer to this version.
  const more = $derived.by((): Item[] => {
    if (busy || lost || fresh || !waiting.length || c?.state !== "open") return [];
    if (asking) return [{ label: "Decide now", note: "You do not need the new version", act: () => (anyway = true) }];
    return waiting.flatMap((a) => {
      const draft = letters[key(a)]?.yours;
      return draft ? [{ label: all.length > 1 ? `Write the mail to ${whom(letters[key(a)])} myself` : "Write it myself", note: "It says no to this one", act: () => void self(a, draft) }] : [];
    });
  });

  const long = $derived([...mine.text.trim()].length > 4000);
  const go: Bar | undefined = $derived(near(1) ? { main: { label: "Next", act: () => walk(1) } } : undefined);
  const bar: Bar | undefined = $derived.by(() => {
    if (!c || result || asking) return go;
    if (lost) return { tell: "Iris does not answer, so you cannot decide now.", main: { label: "Try again", act: () => void doc.again() } };
    if (fresh) return { tell: "Your answer is for the newest version only.", main: { label: "Read the new version", tone: "go", local: true, act: () => (kept = doc.data) } };
    // The author writes a new version, so the engine takes no approval of this one.
    if (c.state === "draft") return { tell: `${by} writes a new version. It comes back to your brief.`, no: { label: "No", act: withdraw }, main: go?.main };
    const no: Press = { label: "No", act: () => decide([]) };
    const rest = chosen.length - sends;
    const tell = (): string => {
      const what = waiting.every(mail) ? "mail" : "change";
      if (!chosen.length) return nothing(c);
      if (halt === "stopped") return `${waiting.length === 1 ? `The ${what} waits` : `The ${what}s wait`} until you press Resume.`;
      if (halt) return "";
      if (!sends) return chosen.every(mail) ? "Approve saves it in your drafts. No mail leaves." : "Approve does it at once. You can undo it later.";
      if (box.data && !box.data.sending.on) return sends === 1 ? "Sending is off, so the mail waits." : "Sending is off, so the mails wait.";
      const goes = sends === 1 ? "Approve sends the mail in one minute. You can stop it." : "Approve sends the mails in one minute. You can stop each one.";
      return rest ? `${goes} You can undo the rest later.` : goes;
    };
    return {
      words: listens(c) ? {
        hint: `Ask ${by} for a change`, title: `Your words to ${by}`, top: `${by} sends you a new version.`, empty: "Write what you want to change.",
        get text() { return mine.text; }, set text(value) { mine.text = value; },
        check: long ? "This is too long. Write at most 4,000 characters." : undefined,
        send: { label: "Ask", off: long, act: () => long || void wish() },
        open: { label: "Ask to change", icon: "talk" },
      } : undefined,
      tell: tell(),
      read: chosen.some(mail) ? "Read on" : undefined,
      no: chosen.length ? no : undefined,
      main: chosen.length ? { label: approve(chosen.length, waiting.length), tone: "go", act: () => decide(chosen) } : { ...no, tone: "go" },
    };
  });

  const line = $derived(!c ? "" : c.author.kind === "person" ? "You asked for this" : sole && result?.yes.length ? "You approved this mail" : result ? `${by} asked you` : c.state === "draft" || (asking && !halt) ? `${by} writes a new version` : asking ? `${by} asked for this` : sole ? `${by} wrote a mail` : all.some(mail) ? `${by} asks for your answer` : `${by} asks to change your mailbox`);
  const acted = $derived(!!result?.yes.length);
  const headline = $derived(!result ? "" : !acted ? "This was the request" : goes?.state === "waits" ? "Iris starts with this" : (result.undo === "stop" || result.undo === "all") && halt ? (result.yes.some((a) => a.decision?.state === "applied") ? "What you approved" : "Iris waits with this") : result.yes.every((a) => a.decision?.state === "undone") ? "The changes" : result.yes.some((a) => a.decision?.state === "approved") ? "Iris does this now" : "Iris did this");
  /** What Iris did, or does, beside the mails that leave: each mail has its own card. */
  const others = $derived(result ? result.yes.filter((a) => a.verb !== "send") : []);
  // A mail that waits to leave has its card with "Stop it" in each state of the request: a rule can approve it, and the
  // author can send a new version in its minute. The card stays until the page closes, to say what became of the mail.
  // It comes from the newest answer of the engine, also while the person reads an older version.
  const newest = $derived(doc.data ?? it);
  let went = $state.raw<string[]>([]);
  $effect(() => {
    const now = (newest ? shown(newest.c) : []).filter((a) => a.verb === "send" && waited(a)).map(key);
    untrack(() => now.some((k) => !went.includes(k)) && (went = [...new Set([...went, ...now])]));
  });
  const mails = $derived.by((): Action[] => {
    const mine = result ? result.yes.filter((a) => a.verb === "send") : [];
    // The minute runs on while your answer waits for its 5 seconds, so this is the mail as the engine has it.
    return [...(newest?.c.actions ?? []).filter((a) => a.verb === "send" && !same(mine, a) && !waits(a) && (went.includes(key(a)) || waited(a))), ...mine];
  });
  const hint = (a: Action) => ({ approved: "Your rules allow this. Iris does it without a question when it follows them.", denied: "Your rules say no to this.", in_review: "" })[it?.would[key(a)]?.outcome ?? "in_review"];
  const rules = $derived(seen ? ruled(seen).filter((a) => !same(mails, a)) : []);
  /** The changes that have no card of a mail that leaves. */
  const list = $derived(all.filter((a) => !same(mails, a)));
  const rest = $derived(result ? list.filter((a) => !same([...result.yes, ...result.no], a)) : []);
  /** A change that waits no more: what became of it. */
  const decided = (a: Action) => ({ quiet: true, sign: ["denied", "cancelled", "expired"].includes(a.decision?.state ?? "") ? "no" as const : "yes" as const, note: result && same(result.no, a) ? "" : fate(a) });
  const lead = $derived(c && replied(c) && !result ? replied(c) : "");
  const older = $derived(c ? earlier(c, !!lead, asking && !pending) : []);
  const accounts = $derived([...new Set(all.flatMap((a) => a.targets.accounts ?? []))].map((a) => access.accounts[a]).filter(Boolean));
  const facts = $derived([
    ...(c?.submitted ? [{ name: "Asked at", value: agoAt(c.submitted) }] : []),
    ...(accounts.length ? [{ name: accounts.length > 1 ? "Accounts" : "Account", value: accounts.join(", ") }] : []),
  ]);
  const settings = () => open("mode", { place: "settings", list: "" });
  const entry = (a: Action) => (a.ledger ? () => open(a.ledger as string) : undefined);
</script>

{#snippet part(a: Action, rest: { on?: boolean; sign?: "yes" | "no"; quiet?: boolean; flip?: () => void; note?: string } = {})}
  <Part request={id} action={a} lines={it?.lines[key(a)]} letter={letters[key(a)]} bare={a === sole} from={c && a.revision < c.revision ? (it?.reasons[a.revision] ?? null) : undefined} {...rest} />
{/snippet}

{#snippet step(a: Action)}
  {@const state = a.decision?.state}
  <Line face={{ icon: "iris", square: true }} title={state === "applied" ? did(a, letters) : asks(a, letters)} sub={state === "undone" ? "Undone" : state === "failed" ? "It did not work" : mail(a) ? plain(letters[key(a)]?.subject ?? []) : some(it?.lines[key(a)] ?? [], (a.targets.items ?? a.resolved.messages).length)} all={[...detail(a), a.why ?? ""].filter(Boolean)} act={entry(a)} />
{/snippet}

{#snippet aside()}
  {#if c?.author.job}<JobSide job={c.author.job} who={by} {facts} />{:else}<Facts {facts} />{/if}
{/snippet}

{#if c && it}
  <Page title={title(c, letters)} {face} {line} {bar} {aside} {more}>
    {#if asking}
      <Result title="You asked for a change" undo={press} text="“{says}” {halt === 'stopped' ? `Iris is stopped, so ${by} writes the new version after you press Resume.` : 'The new version comes back to your brief.'}" />
    {:else if result && !(sole && result.yes.length && mails.length)}
      <Result title={result.title} text={result.settings ? "" : result.text} undo={press ?? (acted ? undefined : refuse)}>
        {#snippet children()}{#if result.settings}{result.text} <Way label="Open Settings" act={settings} />{/if}{/snippet}
      </Result>
    {/if}
    {#if failed}<div class="box look" role="alert"><b>That did not work</b><span>{goes?.why}</span></div>{/if}
    {#if no.why}<p class="box look" role="alert">{no.why}</p>{/if}
    {#if fresh && !result && !asking}<div class="box" role="status"><b>There is a new version</b><span>{by} changed this request while you read it.</span></div>{/if}
    {#if lead}<p class="lead">This is the new version. You asked: “{lead}”</p>{/if}
    {#if c.why && !(acted && result && !sole)}<p class={lead ? "note" : "lead"}>{c.why}</p>{/if}
    {#if !result && !asking && halt === "looks" && waiting.length && c.state === "open"}
      <div class="box">
        <b>Iris only looks now</b>
        <span>If you approve, {sole ? "the mail waits" : waiting.length === 1 ? "the change waits" : stays.length < waiting.length ? `${stays.length} of these ${waiting.length} changes ${stays.length === 1 ? "waits" : "wait"}` : "the changes wait"} until you choose “Follow my rules”.{stays.length < waiting.length ? " Iris does the rest at once." : ""} <Way label="Open Settings" act={settings} /></span>
      </div>
    {/if}

    {#each mails as a (key(a))}
      {@const letter = letters[key(a)]}
      <Leaving
        draft={a.targets.drafts?.[0] ?? ""} title={`The mail to ${(letter && whom(letter)) || "its receiver"}`} text={letter ? plain(letter.body) : "Iris does not have the words of this mail any more."}
        end={goes?.state === "waits" && c.actions.some((b) => key(b) === key(a) && waits(b)) ? "Leaves one minute after these 5 seconds" : became(a, (newest ?? it!).c, a.ledger ? newest?.entries[a.ledger] : undefined)} ended={() => doc.again()}
      />
    {/each}

    {#if result}
      {#if others.length || (!acted && list.length)}<h2 class="voice">{headline}</h2>{/if}
      {#if acted}
        <div class="steps">{#each others as a (key(a))}{@render step(a)}{/each}</div>
        {#if result.no.length}
          <div class="over"><h2 class="voice">You said no to this</h2>{#if refuse}<Btn {...refuse} more=": your no" tiny />{/if}</div>
          <ul>{#each result.no as a (key(a))}{@render part(a, { quiet: true, sign: "no" })}{/each}</ul>
        {/if}
        {#if rest.length}
          <h2 class="voice">The other changes</h2>
          <ul>{#each rest as a (key(a))}{@render part(a, decided(a))}{/each}</ul>
        {/if}
      {:else}
        <ul>{#each list as a (key(a))}{@render part(a, all.length > 1 || !result.no.length ? decided(a) : { quiet: true })}{/each}</ul>
      {/if}
    {:else}
      <ul>
        {#each list as a (key(a))}
          {@const free = fits(a) && all.length > 1 && !asking && !fresh && c.state === "open"}
          {@render part(a, !waits(a) ? decided(a) : { quiet: asking && mail(a), note: hint(a), on: fits(a) ? !off[tick(a)] : undefined, flip: free ? () => (off[tick(a)] = !off[tick(a)]) : undefined })}
        {/each}
      </ul>
    {/if}
    {#if rules.length}
      <h2 class="voice">Decided without you</h2>
      <ul>{#each rules as a (key(a))}{@render part(a, decided(a))}{/each}</ul>
    {/if}
    {#if older.length}
      <h2 class="voice">You asked before</h2>
      <ul class="words">{#each older as k, i (i)}<li><p>{k.text}</p><p class="fine muted">{agoAt(k.at)}</p></li>{/each}</ul>
    {/if}
  </Page>
{:else}
  <Lost from={doc} name="request" />
{/if}

<style>
  ul {
    margin-top: 16px;
  }
  .words {
    margin-top: 8px;
  }
  .words li {
    padding: 8px 0;
    overflow-wrap: anywhere;
    white-space: pre-line;
  }
  .words li + li {
    border-top: 1px solid var(--tint-line);
  }
  .over {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .steps:not(:empty) {
    border-top: 1px solid var(--tint-line);
  }
</style>
