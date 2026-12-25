<!-- The list of all settings. Each row says how the setting is now, so most of the time you open none. -->
<script lang="ts">
  import { access } from "../../access.svelte.ts";
  import type { Policy, Status } from "../../api";
  import type { Measures } from "../../measures";
  import { stopState } from "../../stop.svelte.ts";
  import type { IconName } from "../icons";
  import { live, type Live } from "../load.svelte.ts";
  import { check, recheck, refused } from "../model.svelte.ts";
  import { nav, pick } from "../nav.svelte.ts";
  import Group from "../parts/Group.svelte";
  import Head from "../parts/Head.svelte";
  import Row from "../parts/Row.svelte";
  import { screen } from "../screen.svelte.ts";
  import { accountRow, headline, measuresRow, modelRow, modeRow, rulesRow, type ModelSetting, type Said } from "../settings";

  const policy = live<Policy>("policy", 30_000);
  const model = live<ModelSetting>("model", 60_000);
  check(model);
  recheck(model);
  const measures = live<Measures>("measures", 60_000);
  const status = live<Status>("status", 30_000);

  // On the desktop, the first setting opens by itself, so the page beside the list is never empty.
  $effect(() => {
    if (!screen.small && nav.place === "settings" && !nav.page) queueMicrotask(() => nav.place === "settings" && !nav.page && pick("mode"));
  });

  const offline = $derived(!!access.problem);
  /** The words of a row. The line keeps its place while the first answer is on its way. */
  function said<T>(thing: Live<T>, words: (data: T) => Said): Said {
    if (thing.data !== undefined) {
      const now = words(thing.data);
      // The last read failed, so nobody knows if this is still true.
      return thing.error ? { ...now, sub: `Last known: ${now.sub}` } : now;
    }
    return { sub: thing.ready && !offline ? "Iris could not read this" : "\u00a0" };
  }
  const row = (page: string, icon: IconName, title: string, { sub, needs }: Said, on = nav.page === page) => ({
    id: page, title, sub, on, face: { icon, square: true }, chip: needs ? ({ text: "Needs you", tone: "late" } as const) : undefined, act: () => pick(page),
  });
</script>

<Head title={offline ? "Settings" : headline(policy.error ? undefined : policy.data, stopState)} />
<Group title="Iris">
  <Row {...row("mode", "toggle", "What Iris may do", offline ? { sub: "Not known, until Iris answers" } : said(policy, (p) => modeRow(p, stopState)))} />
  <Row {...row("rules", "rules", "Your rules", said(policy, rulesRow), /^(rules|rule\/.*|suggested\/.*)$/.test(nav.page))} />
  <Row {...row("model", "spark", "What reads your mail", said(model, (m) => modelRow(m, refused())))} />
  <Row {...row("measures", "bars", "How much Iris helps", said(measures, measuresRow))} />
</Group>
<Group title="Your mail">
  {#each status.data?.accounts ?? [] as a (a.id)}
    <Row {...row(`account/${a.id}`, "mail", a.address, said(status, () => accountRow(a)))} />
  {:else}
    <!-- With no answer, an empty list would say that you have no account. -->
    {#if !status.data && status.ready}<Row {...row("accounts", "mail", "Your accounts", said(status, () => ({ sub: "" })))} />{/if}
  {/each}
  <Row {...row("account/new", "plus", "Add an account", { sub: "Gmail, Outlook or another one" })} />
  <Row {...row("zone", "clock", "Time zone", said(status, (s) => ({ sub: s.time_zone?.replaceAll("_", " ") ?? "The one of the machine that runs Iris" })))} />
</Group>
