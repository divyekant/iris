<!-- What Iris may do by itself, and the one button that stops everything. -->
<script lang="ts">
  import { tick } from "svelte";
  import { post, wrote, type Mode, type Policy } from "../../../api";
  import { act, pending, reread, stopState } from "../../../stop.svelte.ts";
  import { live } from "../../load.svelte.ts";
  import { change } from "../../motion";
  import { open } from "../../nav.svelte.ts";
  import Btn from "../../parts/Btn.svelte";
  import Choice from "../../parts/Choice.svelte";
  import Page from "../../parts/Page.svelte";
  import Way from "../../parts/Way.svelte";
  import { block } from "../../settings";
  import { runs } from "../../trouble";
  import Lost from "./Lost.svelte";

  const policy = live<Policy>("policy");
  const blocked = $derived(policy.data ? block(policy.data) : "");
  const BLOCKED = {
    broken: "Iris cannot use your rules, so it changes nothing",
    invalid: "The file with your rules has an error",
    changed: "Your rules changed outside Iris",
    missing: "The file with your rules is missing",
  };
  const OPTIONS = [
    { value: "observe", title: "Only look", text: "Iris changes nothing. It shows what it would do." },
    { value: "apply", title: "Follow my rules", text: "Iris makes the changes that your rules allow. What your “Never” rules forbid does not happen. Iris asks you about each other change." },
  ];

  // What you pressed, until the engine has it. The newest press counts.
  let picked = $state<Mode>();
  let why = $state("");
  let last = 0;
  async function choose(mode: Mode) {
    const mine = ++last;
    picked = mode;
    why = "";
    let problem = "";
    if (blocked) {
      problem = "Your rules come first.";
      await tick();
    } else
      try {
        // The version is the one of this moment, because an earlier press can have changed it.
        await policy.write(() => post<Policy>("policy/mode", { version: policy.data?.version ?? null, mode }), (now) => now.mode === mode);
      } catch (e) {
        problem = wrote(e, "changed this", "Iris could not change this. Try again.");
      }
    if (mine === last) change(() => ((picked = undefined), (why = problem)));
  }

  const stop = stopState;
  const halted = $derived(stop.stopped && stop.known);
  const unsure = $derived(!stop.known && !stop.busyAction);
  /** What still runs after a Stop, or "". */
  const still = $derived(halted ? runs(stop) : "");
  let part: HTMLElement;
  /** A small button can go away after its press. The keyboard then goes to the button that stays. */
  async function press(step: "stop" | "resume" | "check") {
    await (step === "check" ? reread() : act(step));
    await tick();
    if (document.activeElement === document.body) part?.querySelector("button")?.focus({ preventScroll: true });
  }
</script>

<Page title="What Iris may do" voice>
  <Lost of={policy} what="what it may do" />
  {#if policy.data}
    {#if blocked}
      <div class="box look">
        <b>{BLOCKED[blocked]}</b>
        <span>Solve that first. Then you can change what Iris may do.</span>
        <Way label="Look at your rules" act={() => open("rules")} />
      </div>
    {/if}
    <Choice label="What Iris may do" bare options={OPTIONS} value={picked ?? policy.data.mode} act={(v) => choose(v as Mode)} {why} />
    {#if halted}<p class="note">Iris is stopped now. After you press Resume, it does this again.</p>{/if}
  {/if}

  <h2 class="voice">Stop everything</h2>
  <p class="note">This stops the jobs, the changes in your mailbox and each mail that waits to leave, also yours. After Resume, the changes and the mails go on. A job that this ended does not: you start it again.</p>
  <div class="stop" bind:this={part}>
    <div class="note" role="status">
      {#if unsure}{stop.error || "Iris does not know if it is stopped now."}
      {:else if still}The stop is not complete. {still} Press “Stop again” in a moment.
      {:else if !stop.stopped}{stop.note}{/if}
    </div>
    <!-- One button for both steps, so the keyboard stays on it. While a Resume is on its way, you can stop Iris again. -->
    <Btn {...halted ? { label: "Resume", icon: "resume" } : { label: "Stop Iris", icon: "stop" }} k="b:stop" tiny busy={stop.busyAction === "stop" ? "Iris stops" : ""} act={() => press(halted ? "resume" : "stop")} />
    {#if still}<Btn label="Stop again" tiny icon="stop" act={() => press("stop")} />{/if}
    {#if unsure}
      {#if pending() === "resume"}<Btn label="Resume again" tiny icon="resume" act={() => press("resume")} />{/if}
      <Btn label="Check again" tiny act={() => press("check")} />
    {/if}
  </div>
</Page>

<style>
  .stop {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .stop .note {
    flex-basis: 100%;
    margin: 0;
  }
</style>
