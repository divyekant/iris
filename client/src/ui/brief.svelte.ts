// The brief that the person sees: the answers of the engine, the time, and what the person did since.
import { tick, untrack } from "svelte";
import { watch } from "../clock";
import { copying, nextDay, nextExpiry } from "../format";
import { arrange, groups, needs, NOTHING, type Board } from "./brief";
import { change } from "./motion";
import { nav, pick } from "./nav.svelte.ts";
import { screen } from "./screen.svelte.ts";
import { answers } from "./settled.svelte.ts";
import { patient, source } from "./sources";
import { suspects } from "./suspect.svelte.ts";
import { walks } from "./walk.svelte.ts";
import { zoned } from "./zoned.svelte.ts";

/** How many things need the person, with the new ones, for the page beside the list. It is not there while Iris does not know it. */
export const waits: { count?: number } = $state({});
// The desktop has a place for a page beside the list, so each visit opens the first thing by itself. But when the
// person closed a page and things still waited, no page opens until they open one.
let closed = false;
/** After this time in another window, the person comes to the brief again. A shorter look away changes nothing. */
const AWAY = 5 * 60_000;

/** What the list of the brief shows. Call it while the component of the list starts. */
export function briefNow() {
  // While the first copy runs, the brief grows all the time.
  const pace = (): number => (copying(status.data ?? null).length ? 5000 : 60_000);
  const brief = source("brief", pace);
  const status = source("status", pace);
  // The brief has the new senders itself. An older engine leaves them out.
  const has = () => !!brief.data?.gate;
  const rest = {
    policy: source("policy"), gate: source("gate", () => (has() ? undefined : 60_000)), watches: source("watches"), notices: source("notices"),
    questions: source("questions"), idle: source("idle"), changes: source("changes"), matters: source("matters"),
  };
  const all = [brief, status, ...Object.values(rest)];

  let now = $state.raw(new Date());
  // True while the first answers of a visit come: then nothing is new.
  let first = $state(true);
  // When the brief itself does not load, or not in time, the others show. Each day in a row needs the zone of the owner.
  const some = $derived(zoned() && (!first || !!brief.data || !!brief.error));
  const fresh = $derived.by(() => {
    if (!some) return [];
    const { policy, gate, watches, notices, questions, idle, changes, matters } = rest;
    return groups({
      brief: brief.data ?? NOTHING, status: status.data, policy: policy.data, gate: gate.data, watches: watches.data, notices: notices.data,
      questions: questions.data, idle: idle.data, changes: changes.data, matters: matters.data, suspects: { watches: suspects(watches), notices: suspects(notices) },
    }, now);
  });
  let board: Board | undefined;
  // The first brief that comes late is not new when the person asked for it, or when it moves no row.
  let full = false;
  let asked = false;
  const free = () => !full && !!brief.data && (asked || !board?.places.some((p) => p.here));
  let turn = $state(0);
  const shown = $derived.by(() => {
    void turn;
    if (!some) return { groups: [], news: 0 };
    const next = arrange(fresh, { board, page: nav.page, answers, all: first || !board || free() });
    board = next.board;
    full ||= !!brief.data;
    return next;
  });
  const need = $derived(shown.groups.filter(needs));
  const count = $derived(need.reduce((sum, g) => sum + g.count, 0));
  $effect(() => {
    waits.count = brief.data && !first ? count + shown.news : undefined;
    return () => (waits.count = undefined);
  });

  /** Show each new thing. */
  const accept = (all: true | "quiet" = true) =>
    change(() => {
      board = arrange(fresh, { board, page: nav.page, answers, all }).board;
      turn++;
    });
  /** A visit starts. What came before that moment is not "new", so it goes in directly. */
  let visit = 0;
  let opened = false;
  async function come() {
    const mine = ++visit;
    opened = false;
    if (!first) change(() => (first = true));
    // What comes later is new.
    await patient(Promise.all(all.map((thing) => thing.quiet())));
    if (mine === visit) first = false;
  }
  let had = nav.page;
  $effect(() => {
    if (nav.place !== "brief") return;
    if (nav.page) closed = false;
    // After the answer to the last thing, the page closes too. That is the end of the list, not a wish of the person.
    else if (had) closed = untrack(() => !brief.data || count > 0);
    had = nav.page;
  });
  // The first list of a visit can come late, for example after "Try again".
  $effect(() => {
    if (opened || first || !brief.data) return;
    opened = true;
    const top = need[0]?.things[0];
    // After this effect, because a step of the screen draws at once.
    if (top && !closed && !screen.small && nav.place === "brief") void tick().then(() => nav.page || pick(top.id));
  });
  $effect(() => {
    untrack(come);
    const hidden = () => document.visibilityState !== "visible";
    let left = hidden() ? Date.now() : Infinity;
    const back = () => {
      if (hidden()) return void (left = Date.now());
      // The timers of a computer that slept are late, and a code can be over now.
      change(() => (now = new Date()));
      if (Date.now() - left >= AWAY) void come();
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      visit++;
      document.removeEventListener("visibilitychange", back);
    };
  });
  // A code ends at its minute, and at midnight each "Today" is over.
  const until = $derived([nextExpiry(brief.data?.signals.items ?? [], now), nextDay(now)].filter((t) => t !== undefined).sort((a, b) => Date.parse(a) - Date.parse(b))[0]);
  $effect(() => watch(until, (time) => change(() => (now = time))));

  walks(() => {
    const group = shown.groups.find((g) => g.things.some((t) => t.id === nav.page));
    if (!group) return undefined;
    // What needs the person is one way through all of its groups.
    const one = needs(group);
    return { pages: (one ? need.flatMap((g) => g.things) : group.things).map((t) => t.id), name: one ? undefined : group.name, done: Object.hasOwn(answers, nav.page) };
  });

  return {
    brief,
    status,
    accept,
    /** Read the brief again. */
    retry: () => ((asked = true), brief.again()),
    get now() { return now; },
    get groups() { return shown.groups; },
    /** How many new things wait for a press. */
    get news() { return shown.news; },
    /** How many things need the person. */
    get count() { return count; },
    /** A part of the brief did not load. The list of the new senders is a part only while the brief does not have them. */
    get part() { return !!brief.data && (!!brief.data.later?.next || all.some((thing) => thing.error && (thing !== rest.gate || !has()))); },
  };
}
