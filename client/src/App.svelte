<script lang="ts">
  import { access } from "./access.svelte.ts";
  import { followSignIn, get, loadBrief, loadChange, loadOutbox, NEWER_MAIL, own, type Changeset, type GatePage, type HandledPage, type LedgerPage, type JobDetail, type JobPage, type MatterList, type MatterView, type Item as ItemData, type Message as MessageData, type Page, type Policy, type ReplyStart, type Status } from "./api";
  import { home } from "./format";
  import { pageSize } from "./jobs";
  import type { Measures as MeasuresData } from "./measures";
  import { href, MORE, NAV, parse, SECTIONS, type Route } from "./route";
  import Setup from "./views/Setup.svelte";
  import Brief from "./views/Brief.svelte";
  import List from "./views/List.svelte";
  import Records from "./views/Records.svelte";
  import Item from "./views/Item.svelte";
  import StartPage from "./views/StartPage.svelte";
  import Mail from "./views/Mail.svelte";
  import Measures from "./views/Measures.svelte";
  import Ask from "./views/Ask.svelte";
  import Rules from "./views/Rules.svelte";
  import Review from "./views/Review.svelte";
  import Handled from "./views/Handled.svelte";
  import Ledger from "./views/Ledger.svelte";
  import Outbox from "./views/Outbox.svelte";
  import Write from "./views/Write.svelte";
  import Gate from "./views/Gate.svelte";
  import Jobs from "./views/Jobs.svelte";
  import Job from "./views/Job.svelte";
  import Matters from "./views/Matters.svelte";
  import Matter from "./views/Matter.svelte";
  import PolicyNotice from "./views/PolicyNotice.svelte";
  import SignInNotice from "./views/SignInNotice.svelte";
  import Notices from "./views/Notices.svelte";
  import { refresh as refreshStop, watch as watchStop } from "./stop.svelte.ts";
  import Stop from "./views/Stop.svelte";
  import Accounts from "./views/Accounts.svelte";

  let hash = $state(typeof location === "undefined" ? "" : location.hash);
  let route: Route = $derived(parse(hash));
  let active = $derived(route.view === "home" || route.view === "section" || route.view === "bundle" || route.view === "handled" || route.view === "gate" ? "#/brief" : `#/${hash.replace(/^#\/?/, "").split("/")[0]}`);

  $effect(() => {
    const update = () => {
      // A sign-in address opened in this tab: the access state shows a failure.
      if (/^#code=/.test(location.hash)) return void followSignIn().then(() => (hash = location.hash));
      hash = location.hash;
      refreshStop();
      if (moreOpen) document.getElementById("more")?.hidePopover();
      scrollTo(0, 0);
    };
    addEventListener("hashchange", update);
    // A stop from the terminal shows when the tab comes back.
    addEventListener("focus", refreshStop);
    refreshStop();
    // A stop from the terminal also shows in a tab that stays open and focused.
    const unwatch = watchStop();
    return () => {
      removeEventListener("hashchange", update);
      removeEventListener("focus", refreshStop);
      unwatch();
    };
  });

  // Read the status one time at start, so a view opened from a link also shows an account that needs sign-in.
  // svelte-ignore state_referenced_locally
  if (typeof location !== "undefined" && !["home", "setup", "brief"].includes(route.view)) get("status").catch(() => {});

  // Line icons of the phone tabs, drawn on a 24px grid.
  const ICONS: Record<string, string> = {
    "#/brief": "M5 6h14M5 12h14M5 18h9",
    "#/matters": "M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
    "#/ask": "M4.5 6.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H10l-4 3.5v-3.5h0.5a2 2 0 0 1-2-2z",
    "#/review": "M4 12.5l4.5 4.5L20 6.5",
    more: "M5.5 12h.01M12 12h.01M18.5 12h.01",
  };
  const JOB_STATES = ["needs_you", "working", "waiting", "done"] as const;
  const TITLES = { commitment: "Commitments", conversation: "Conversations", feed: "Feed", signal: "Signals" };
  // The main views show in the top bar, and on a phone in the tabs. "More" opens the other views.
  let inMore = $derived(MORE.some((g) => g.views.some(([link]) => link === active)));
  let moreOpen = $state(false);
  let more: HTMLElement | undefined = $state();
  // On a wide screen, the menu opens under its button, inside the window.
  function place(event: ToggleEvent) {
    if (event.newState !== "open" || !more) return;
    const button = document.querySelector("header button[popovertarget=more]")?.getBoundingClientRect();
    if (button?.width) more.style.setProperty("--x", `${button.left}px`);
  }
  const back = () => (history.length > 1 ? history.back() : (location.hash = "#/brief"));

</script>

<!-- The Mac app drags its window by the empty part of this bar and of its
     view row (apps/mac). A link still opens its view. -->
<header data-tauri-drag-region>
  <a class="name touch" href="#/brief">
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="var(--color-primary)" stroke-width="2" />
      <circle class="pupil" cx="12" cy="12" r="3.5" fill="var(--color-primary)" />
    </svg>
    Iris
  </a>
  <nav aria-label="Views" data-tauri-drag-region>
    {#each NAV as [link, label] (link)}
      <a href={link} aria-current={active === link ? "page" : undefined}>{label}</a>
    {/each}
    <button type="button" popovertarget="more" class:current={inMore && active !== "#/write"}>
      More
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 6.5l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
  </nav>
  <div class="tools">
    <a class="btn write" href="#/write" aria-current={active === "#/write" ? "page" : undefined}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M10.5 2.5l3 3-7.5 7.5H3v-3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" /></svg>
      Write
    </a>
    <Stop place="button" />
  </div>
</header>

<nav class="tabs" aria-label="Main views">
  {#each NAV as [link, label] (link)}
    <a href={link} aria-current={active === link ? "page" : undefined}>
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d={ICONS[link]} /></svg>
      {label}
    </a>
  {/each}
  <button type="button" popovertarget="more" class:current={inMore}>
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d={ICONS.more} /></svg>
    More
  </button>
</nav>
<div id="more" popover bind:this={more} onbeforetoggle={place} ontoggle={(e) => (moreOpen = (e as ToggleEvent).newState === "open")}>
  {#each MORE as group (group.name)}
    <section aria-label={group.name}>
      <p class="group">{group.name}</p>
      <ul>
        {#each group.views as [link, label, hint] (link)}
          <!-- A view closes More, also the view that is open, where the hash does not change. -->
          <li class:narrow={link === "#/write"}>
            <a href={link} aria-label={label} aria-current={active === link ? "page" : undefined} onclick={() => document.getElementById("more")?.hidePopover()}>{label}<span class="hint" aria-hidden="true">{hint}</span></a>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</div>

{#snippet failed(error: unknown)}
  {#if own(error)}<p class="say error" role="alert">{own(error)}</p>{/if}
{/snippet}

<main>
  <Stop place="band" />
  {#if access.problem}<p class="say warning" role="alert">{access.problem}</p>{/if}
  <SignInNotice />
  <Notices fold={route.view !== "home" && route.view !== "brief"} />
  {#if access.none && !["home", "setup", "brief"].includes(route.view)}
    <p class="say problem">Iris has no account yet. <a href="#/setup">Set up Iris</a> to copy your mail.</p>
  {/if}
  {#if route.view === "item" || route.view === "start" || route.view === "mail" || route.view === "section" || route.view === "bundle" || route.view === "handled" || route.view === "gate" || route.view === "job" || route.view === "matter" || (route.view === "write" && (route.thread || route.draft))}
    <button class="back" type="button" onclick={back}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" /></svg>
      Back
    </button>
  {/if}
  {#key hash}
    {#if route.view === "home" || route.view === "setup" || route.view === "brief"}
      {#await get<Status>("status") then status}
        {#if route.view === "setup" || home(status, route.view === "brief" ? "brief" : "home") === "setup"}
          <Setup {status} />
        {:else}
          <PolicyNotice />
          {#await loadBrief() then brief}<Brief {brief} {status} />{:catch error}{@render failed(error)}{/await}
        {/if}
      {:catch error}{@render failed(error)}
      {/await}
    {:else if route.view === "section"}
      {@const key = route.key}
      {#await get<Page>(`brief/${key}?limit=50`) then page}
        <List title={SECTIONS[key]} {page} more={`brief/${key}?limit=50`} cursor="after" expiring={key === "signals"} act />
      {:catch error}{@render failed(error)}{/await}
    {:else if route.view === "bundle"}
      {@const rule = route.rule}
      {#await Promise.all([get<Page>(`brief/bundle-${rule}?limit=50`), get<Policy>("policy").catch(() => null)]) then [page, policy]}
        <List title={policy?.rules.find((r) => r.id === rule)?.name ?? `Rule ${rule}`} theirs {page} more={`brief/bundle-${rule}?limit=50`} cursor="after" act />
      {:catch error}{@render failed(error)}{/await}
    {:else if route.view === "handled"}
      {#await Promise.all([get<HandledPage>("handled?limit=50"), get<Page & { count: number }>("brief/hidden?limit=50")]) then [changes, hidden]}
        <Handled {changes} {hidden} />
      {:catch error}{@render failed(error)}{/await}
    {:else if route.view === "history"}
      {#await get<LedgerPage>("ledger?limit=50") then page}
        <Ledger {page} />
      {:catch error}{@render failed(error)}{/await}
    {:else if route.view === "outbox"}
      {#await loadOutbox() then first}
        <Outbox {first} />
      {:catch error}{@render failed(error)}{/await}
    {:else if route.view === "write"}
      {#if route.draft}
        {#await loadChange(route.draft) then start}
          {#if "closed" in start}
            {@const d = start.closed}
            <p class="say problem" role="status">
              {#if d.newer_mail && d.thread}{NEWER_MAIL} <a href={href.reply(d.thread)}>Write a new reply</a>{:else}This draft cannot change now. <a href="#/write">Write a new mail</a>{/if}
            </p>
          {:else}<Write {start} />{/if}
        {:catch error}{@render failed(error)}{/await}
      {:else if route.thread}
        {@const thread = route.thread}
        {#await get<ReplyStart>(`threads/${encodeURIComponent(thread)}/reply`) then reply}<Write start={{ thread, reply }} />{:catch error}{@render failed(error)}{/await}
      {:else}
        {#await get<Status>("status") then status}<Write start={{ accounts: status.accounts }} />{:catch error}{@render failed(error)}{/await}
      {/if}
    {:else if route.view === "gate"}
      {@const path = route.declined ? "gate/declined?limit=50" : "gate?limit=50"}
      {#await get<GatePage>(path) then page}
        <Gate {page} title={route.declined ? "Senders that you ignored" : "From senders you do not know"} declinedList={route.declined} more={path} />
      {:catch error}{@render failed(error)}{/await}
    {:else if route.view === "list"}
      {@const form = route.form}
      {#await get<Page>(`items?form=${form}&limit=50`) then page}<List title={TITLES[form]} {page} more={`items?form=${form}&limit=50`} />{:catch error}{@render failed(error)}{/await}
    {:else if route.view === "records"}
      {@const type = route.type}
      {#await get<Record<string, number>>("records") then counts}<Records {counts} {type} />{:catch error}{@render failed(error)}{/await}
    {:else if route.view === "item"}
      {#await get<ItemData>(`items/${encodeURIComponent(route.id)}`) then item}<Item {item} />{:catch error}{@render failed(error)}{/await}
    {:else if route.view === "start"}
      {#await get<ItemData>(`items/${encodeURIComponent(route.id)}`) then item}<StartPage {item} />{:catch error}{@render failed(error)}{/await}
    {:else if route.view === "mail"}
      {#await get<MessageData>(`messages/${encodeURIComponent(route.id)}`) then message}<Mail {message} />{:catch error}{@render failed(error)}{/await}
    {:else if route.view === "ask"}
      <Ask />
    {:else if route.view === "measures"}
      {#await get<MeasuresData>("measures") then measures}<Measures {measures} />{:catch error}{@render failed(error)}{/await}
    {:else if route.view === "review"}
      {#await Promise.all([get<{ changesets: Changeset[] }>("changesets"), get<Status>("status")]) then [open, status]}
        <Review changesets={open.changesets} mode={status.mode === "observe" ? "observe" : "apply"} />
      {:catch error}{@render failed(error)}{/await}
    {:else if route.view === "jobs"}
      {#await Promise.all(JOB_STATES.map((state) => get<JobPage>(`jobs?state=${state}&limit=${pageSize(state)}`))) then [needs_you, working, waiting, done]}
        <Jobs pages={{ needs_you, working, waiting, done }} />
      {:catch error}{@render failed(error)}{/await}
    {:else if route.view === "job"}
      {#await get<JobDetail>(`jobs/${encodeURIComponent(route.id)}`) then detail}
        <Job {detail} />
      {:catch error}{@render failed(error)}{/await}
    {:else if route.view === "matters"}
      {#await get<MatterList>("matters") then list}<Matters {list} />{:catch error}{@render failed(error)}{/await}
    {:else if route.view === "matter"}
      {#await get<MatterView>(`matters/${encodeURIComponent(route.id)}`) then view}<Matter {view} />{:catch error}{@render failed(error)}{/await}
    {:else if route.view === "accounts"}
      {#await get<Status>("status") then status}<Accounts {status} />{:catch error}{@render failed(error)}{/await}
    {:else if route.view === "rules"}
      {#await get<Policy>("policy") then policy}<Rules {policy} />{:catch error}{@render failed(error)}{/await}
    {/if}
  {/key}
</main>

<footer class="site">Iris runs on your machine.</footer>

<style>
  header {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: var(--space-6);
    min-height: var(--space-16);
    box-sizing: border-box;
    padding: env(safe-area-inset-top) max(var(--space-6), env(safe-area-inset-right)) 0 max(var(--space-6), env(safe-area-inset-left));
    background: var(--color-background);
  }
  /* The page fades out under the bar, so the bar needs no line. */
  header::after {
    content: "";
    position: absolute;
    inset: 100% 0 auto;
    height: var(--space-4);
    background: linear-gradient(var(--color-background), transparent);
    pointer-events: none;
  }
  /* The Mac app (apps/mac) sets data-shell="mac": the window buttons sit at
     the left of this bar, and the menu bar of the Mac names the app. */
  :global(:root[data-shell="mac"]) header {
    padding-left: calc(var(--space-16) + var(--space-8));
  }
  :global(:root[data-shell="mac"]) .name {
    display: none;
  }
  .name {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-family: var(--font-family-voice);
    font-size: var(--font-size-1);
    text-decoration: none;
  }
  /* The pupil opens a little when you point at the name. */
  .pupil {
    transform-origin: 12px 12px;
    transition: transform var(--transition-normal);
  }
  .name:hover .pupil {
    transform: scale(1.4);
  }
  nav {
    flex: 1;
    display: flex;
    gap: var(--space-1);
    margin-left: calc(-1 * var(--space-3));
  }
  nav a,
  nav button {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    flex: none;
    padding: var(--space-2) var(--space-3);
    border: 0;
    border-radius: var(--radius-full);
    background: none;
    color: var(--color-text-muted);
    font: inherit;
    text-decoration: none;
    cursor: pointer;
    transition: color var(--transition-fast), background var(--transition-fast);
  }
  nav a:hover,
  nav button:hover {
    color: var(--color-text);
    background: var(--tint-text);
  }
  header nav [aria-current="page"],
  header nav .current {
    color: var(--color-text);
    background: var(--tint-text);
  }
  .tools {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--space-2);
    margin-left: auto;
  }
  /* A narrow window: the views move closer together. If they still do not fit,
     they scroll, so Write and Stop always stay inside the window. */
  @media (min-width: 601px) and (max-width: 720px) {
    header {
      gap: var(--space-4);
    }
    nav {
      min-width: 0;
      gap: 0;
      padding-block: var(--space-1);
      overflow-x: auto;
      scrollbar-width: none;
    }
    nav a,
    nav button {
      padding-inline: var(--space-2);
    }
  }
  .write[aria-current="page"] {
    background: var(--tint-text-strong);
  }
  main {
    max-width: var(--page-column);
    margin: 0 auto;
    padding: var(--space-6) max(var(--space-6), env(safe-area-inset-right)) var(--space-16) max(var(--space-6), env(safe-area-inset-left));
  }
  .back {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    margin: 0 0 var(--space-3) calc(-1 * var(--space-1));
    padding: var(--space-1) var(--space-2) var(--space-1) 0;
    border: 0;
    border-radius: var(--radius-full);
    background: none;
    color: var(--color-text-muted);
    font: inherit;
    font-size: var(--font-size--1);
    cursor: pointer;
    transition: color var(--transition-fast);
  }
  .back:hover {
    color: var(--color-text);
  }
  .back svg {
    transition: transform var(--transition-fast);
  }
  .back:hover svg {
    transform: translateX(-2px);
  }
  .site {
    max-width: var(--page-column);
    margin: 0 auto;
    padding: var(--space-6) max(var(--space-6), env(safe-area-inset-right)) max(var(--space-8), env(safe-area-inset-bottom)) max(var(--space-6), env(safe-area-inset-left));
    color: var(--color-text-faint);
    font-size: var(--font-size--1);
  }
  /* The page on a wide screen: a margin for the section names, then the column
     (docs/DESIGN.md, "The page"). The bar uses the same two edges. */
  @media (min-width: 960px) {
    header {
      display: grid;
      grid-template-columns: var(--page-margin) minmax(0, 1fr) auto;
      column-gap: var(--page-gap);
      padding-inline: max(var(--space-6), calc((100% - var(--page-width)) / 2));
    }
    :global(:root[data-shell="mac"]) header {
      padding-left: max(var(--space-6), calc((100% - var(--page-width)) / 2));
    }
    .name {
      justify-self: start;
    }
    header nav {
      grid-column: 2;
    }
    main,
    .site {
      box-sizing: border-box;
      max-width: calc(var(--page-width) + 2 * var(--space-6));
      padding-left: calc(var(--space-6) + var(--page-margin) + var(--page-gap));
      padding-right: var(--space-6);
    }
    main {
      position: relative;
      min-height: calc(100vh - var(--space-32) - var(--space-12));
    }
    /* Back sits in the margin, on the line of the title. */
    .back {
      position: absolute;
      left: var(--space-6);
      margin-top: var(--space-2);
      margin-left: calc(-1 * var(--space-1));
    }
  }
  /* The menu of the other views. */
  #more {
    position: fixed;
    box-sizing: border-box;
    margin: 0;
    border: 0;
    border-radius: var(--radius-xl);
    background: var(--color-background-elevated);
    color: var(--color-text);
    box-shadow: inset 0 0 0 1px var(--color-border), 0 var(--space-6) var(--space-16) color-mix(in srgb, black 35%, transparent);
  }
  #more ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .group {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    color: var(--color-text-faint);
    font-size: var(--font-size--1);
  }
  #more a {
    display: block;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-lg);
    font-weight: 500;
    text-decoration: none;
    transition: background var(--transition-fast);
  }
  #more a:hover {
    background: var(--tint-text);
  }
  #more a[aria-current="page"] {
    background: var(--tint-primary);
    color: var(--color-primary);
  }
  .hint {
    display: block;
    color: var(--color-text-muted);
    font-size: var(--font-size--1);
    font-weight: 400;
  }
  @media (min-width: 601px) {
    #more {
      --width: min(736px, calc(100vw - var(--space-8)));
      --top: calc(env(safe-area-inset-top) + var(--space-16) - var(--space-1));
      inset: var(--top) auto auto max(var(--space-4), min(var(--x, 0px), calc(100vw - var(--width) - var(--space-4))));
      width: var(--width);
      /* A short window: the menu scrolls, so each view stays in reach. */
      max-height: calc(100dvh - var(--top) - var(--space-4));
      overflow-y: auto;
      padding: var(--space-3);
    }
    #more:popover-open {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: var(--space-2);
      animation: drop var(--transition-fast);
    }
    /* The top bar has Write as a button. */
    .narrow {
      display: none;
    }
  }
  @keyframes drop {
    from {
      opacity: 0;
      transform: translateY(calc(-1 * var(--space-1)));
    }
  }
  /* A touch screen: each control is at least the size of a finger tip. */
  @media (max-width: 600px), (any-pointer: coarse) {
    main :global(:is(button, summary, select, input:not([type="checkbox"], [type="radio"]))) {
      min-width: var(--size-touch);
      min-height: var(--size-touch);
    }
    /* A link that stands alone, not in a sentence, has the class "touch". */
    :global(.touch) {
      display: inline-flex;
      align-items: center;
      min-width: var(--size-touch);
      min-height: var(--size-touch);
    }
    header nav :is(a, button) {
      justify-content: center;
      box-sizing: border-box;
      min-width: var(--size-touch);
      min-height: var(--size-touch);
    }
  }
  /* The height of the phone tabs. An element that sticks to the bottom of the screen sits above it. */
  :global(:root) {
    --tabs-height: 0px;
  }
  .tabs {
    display: none;
  }
  /* A phone: the tabs stay at the bottom, in reach of the thumb. */
  @media (max-width: 600px) {
    :global(:root) {
      --tabs-height: calc(var(--space-16) + env(safe-area-inset-bottom));
    }
    header {
      position: static;
      justify-content: space-between;
      padding: env(safe-area-inset-top) max(var(--space-4), env(safe-area-inset-right)) 0 max(var(--space-4), env(safe-area-inset-left));
    }
    header nav,
    .write {
      display: none;
    }
    main {
      padding: var(--space-2) max(var(--space-4), env(safe-area-inset-right)) var(--space-12) max(var(--space-4), env(safe-area-inset-left));
    }
    .site {
      padding: var(--space-6) max(var(--space-4), env(safe-area-inset-right)) calc(var(--space-8) + var(--tabs-height)) max(var(--space-4), env(safe-area-inset-left));
    }
    .tabs {
      position: fixed;
      inset: auto 0 0;
      z-index: 2;
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      gap: 0;
      margin: 0;
      padding: 0 max(var(--space-2), env(safe-area-inset-right)) env(safe-area-inset-bottom) max(var(--space-2), env(safe-area-inset-left));
      /* A shadow line, not a border, so that the bar is exactly --tabs-height high. */
      box-shadow: 0 -1px 0 var(--color-border-subtle);
      background: var(--color-background-elevated);
    }
    .tabs a,
    .tabs button {
      flex-direction: column;
      justify-content: center;
      min-height: var(--space-16);
      padding: 0;
      border-radius: 0;
      font-size: var(--font-size--2);
      font-weight: 500;
    }
    .tabs :is(a, button):hover {
      background: none;
    }
    .tabs button svg {
      stroke-width: 3;
    }
    .tabs svg {
      fill: none;
      stroke: currentColor;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .tabs [aria-current="page"],
    .tabs .current {
      color: var(--color-primary);
    }
    #more {
      inset: auto max(var(--space-2), env(safe-area-inset-right)) calc(var(--tabs-height) + var(--space-2)) max(var(--space-2), env(safe-area-inset-left));
      width: auto;
      /* A short screen: the list scrolls, so each view stays in reach. */
      max-height: calc(100dvh - var(--tabs-height) - var(--space-4) - max(var(--space-2), env(safe-area-inset-top)));
      overflow-y: auto;
      padding: var(--space-2);
    }
    #more ul {
      display: grid;
      grid-template-columns: 1fr 1fr;
    }
    #more a {
      display: flex;
      align-items: center;
      min-height: var(--size-touch);
      box-sizing: border-box;
    }
    .hint {
      display: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    nav a,
    nav button,
    .pupil,
    .back,
    .back svg,
    #more a {
      transition: none;
    }
    #more:popover-open {
      animation: none;
    }
  }
</style>
