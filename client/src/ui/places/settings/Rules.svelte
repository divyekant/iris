<!-- Your rules, the strict ones first. A change of the file outside Iris waits here for your yes. -->
<script lang="ts" module>
  /** What happened to the file with the rules at the last press. It stays while the window is open and nothing new comes. */
  let filed = $state<{ title: string; text: string; version: number | null }>();
</script>

<script lang="ts">
  import { post, wrote, type Policy } from "../../../api";
  import { today } from "../../../act";
  import { example } from "../../../rules";
  import { live } from "../../load.svelte.ts";
  import { change } from "../../motion";
  import { open } from "../../nav.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Near from "../../parts/Near.svelte";
  import Page from "../../parts/Page.svelte";
  import Result from "../../parts/Result.svelte";
  import type { Bar } from "../../parts/types";
  import { because, KINDS, kindOf, none, noteOf, runsNow, sentence } from "../../rules";
  import { stopState } from "../../../stop.svelte.ts";
  import { block } from "../../settings";
  import Lost from "./Lost.svelte";
  import Trouble from "./Trouble.svelte";

  const policy = live<Policy>("policy", 10_000);
  const now = $derived(policy.data);
  const file = $derived(now?.file);
  const runs = $derived(runsNow(now?.mode ?? "observe", stopState));
  const LINE = {
    observe: "Iris only looks now, so it changes nothing yet. Your brief follows the rules already.",
    stopped: "Iris is stopped now, so it changes nothing. Your brief still follows the rules.",
    unknown: "Your brief follows the rules. Iris does not know if the rest is stopped now.",
    apply: "Iris follows them in each account.",
  };
  const why = $derived(now ? block(now) : "");

  // A yes or a no is for the file that you looked at. So the page keeps that one when the file changes again, until you ask for the new one.
  // An answer from before this visit counts too: it is what the page shows first.
  let looked = $state.raw<Policy>();
  $effect(() => {
    if (!why) looked = undefined;
    else looked ??= now;
  });
  const other = (a: Policy | undefined, b: Policy | undefined) => a?.version !== b?.version || JSON.stringify(a?.file) !== JSON.stringify(b?.file);
  const newer = $derived(!!looked && !!why && other(looked, now));

  type Answer = Policy & { saved?: string | null };
  let busy = $state<"" | "confirm" | "discard">("");
  let problem = $state("");
  async function send(step: "confirm" | "discard", body: unknown, said: (copy: string | null | undefined) => { title: string; text: string }) {
    if (busy) return;
    change(() => ([busy, problem, filed] = [step, "", undefined]));
    let failed = "";
    let done: typeof filed;
    const before = policy.data;
    try {
      await policy.write(async () => {
        const answer = await post<Answer>(`policy/${step}`, body);
        done = { ...said(answer.saved), version: answer.version };
        return answer;
      }, (now) => {
        // Another window can drop the file and then change the rules. So the active text of now must be the file that you saw.
        // Before the first yes there is no active text (null), and a discard leaves no file.
        const text = step === "discard" ? before?.sha256 : before && "sha256" in before.file ? before.file.sha256 : undefined;
        if (block(now) || now.sha256 !== text) return false;
        done = { ...said(null), version: now.version };
        return true;
      });
    } catch (e) {
      failed = wrote(e, "changed your rules", "Iris could not do this. Try again.");
    }
    change(() => ([busy, problem, filed] = ["", failed, failed ? undefined : done]));
  }
  const copy = (name: string | null | undefined) => (name ? `Iris kept a copy of your file, with the name ${name}.` : "");
  // The engine drops only the file that you saw.
  const seen = () => ({ seen: file?.state === "missing" ? "missing" : file && "sha256" in file ? file.sha256 : null });
  const drop = () => send("discard", seen(), (name) => ({ title: "Iris keeps the old rules", text: copy(name) }));
  const again = () => send("discard", seen(), () => ({ title: "The file is there again", text: "It has the rules below." }));

  const bar = $derived.by((): Bar | undefined => {
    if (!file) return undefined;
    if (!why) return { main: { label: "Add a rule", icon: "plus", act: () => open("rule/new") } };
    const waits = busy === "discard" ? "Iris does it" : undefined;
    if (newer) return { main: { label: "Look at the new change", act: () => change(() => (looked = now)) } };
    if (file.state === "changed") {
      // The hash of the file that the page shows now. If the file changes again, the engine refuses the yes.
      const { sha256 } = file;
      return {
        no: { label: "Keep the old rules", busy: waits, act: () => void drop() },
        main: { label: "Use the new rules", tone: "go", busy: busy === "confirm" ? "Iris does it" : undefined, act: () => void send("confirm", { sha256 }, () => ({ title: "Iris uses the new rules now", text: "They are below." })) },
      };
    }
    // Nobody can name a file that Iris cannot read or that is too large, so only you can take it away.
    if (file.state === "invalid" && file.sha256) return { main: { label: "Drop my edit", busy: waits, act: () => void drop() } };
    if (file.state === "missing") return { main: { label: "Write the file again", tone: "go", busy: waits, act: () => void again() } };
  });

  const groups = $derived(KINDS.map((k) => ({ ...k, rules: (now?.rules ?? []).filter((r) => kindOf(r) === k.kind) })).filter((g) => g.rules.length));
  let byFile = $state(false);
</script>

<Page title="Your rules" voice line={!now?.rules.length ? "" : LINE[runs]} {bar}>
  <Lost of={policy} what="your rules" />
  {#if now}
    {#if problem}<div class="box bad" role="alert"><b>{problem}</b></div>{/if}
    {#if newer}<div class="box look" role="status"><b>The file changed again</b><span>Below is what you looked at. Look at the new change before you decide.</span></div>{/if}
    <Trouble policy={newer && looked ? looked : now} />
    {#if filed && !why && filed.version === now.version}<Result title={filed.title} text={filed.text} />{/if}
    {#if now.proposals?.length}
      <div class="group"><Near title="Iris suggests" note="Iris saw what you say yes to and what you hide. A rule starts only after your yes." rows={now.proposals.map((p) => ({ id: `s${p.id}`, title: p.rule.name, sub: because(p, runs), act: () => open(`suggested/${p.id}`) }))} /></div>
    {/if}
    {#each groups as { kind, title, note, rules } (kind)}
      <div class="group"><Near {title} note={noteOf({ kind, note }, runs)} rows={rules.map((r) => ({ id: `${r.id}`, title: r.name, sub: sentence(r), act: () => open(`rule/${r.id}`) }))} /></div>
    {:else}
      {#if why !== "broken"}<p class="lead">{none(runs)}</p>{/if}
    {/each}
    <div class="file">
      <Btn label="Change them in a file" icon={byFile ? "up" : "down"} tone="word" tiny open={byFile} act={() => change(() => (byFile = !byFile))} />
      {#if byFile}
        <p class="note">The rules are in the file policy.toml, in the data folder on the machine that runs Iris. Iris asks you here before it uses a change of that file.</p>
        <p class="note">{now.version === null && file?.state === "missing" ? "There is no such file yet. This is a first one:" : "To add a rule, write it at the end of the file. For example:"}</p>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <pre tabindex="0">{example(today(new Date()), now.version === null && file?.state === "missing" ? now.mode : null, now.next_id)}</pre>
      {/if}
    </div>
  {/if}
</Page>

<style>
  .group {
    margin-top: 32px;
  }
  .file {
    margin: 32px 0 0 -12px;
  }
  .file > :global(:not(.btn)) {
    margin-left: 12px;
  }
  pre {
    overflow: auto;
    margin: 12px 0 0;
    padding: 12px 16px;
    border-radius: var(--radius-lg);
    background: var(--tint-text);
    font: var(--font-size--1) / 1.25rem var(--font-family-mono);
  }
</style>
