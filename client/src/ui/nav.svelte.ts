// Where the person is, and the way back. The address says the place, the list and the page.
// The history entry keeps the way back, so that it holds after a page load.
import { followSignIn } from "../api";
import { change, type Way } from "./motion";
import { address, NAMES, parse, type Place, type Spot } from "./route";
import { screen } from "./screen.svelte.ts";

type Entry = {
  /** The addresses of the pages under the open page. */
  trail: string[];
  /** True when the list of the phone is the history entry before this one. */
  below: boolean;
  /** Where the person opened this list from, when that was another place. */
  up: string;
};

const here = () => (typeof location === "undefined" ? "" : location.hash);
function entry(): Entry {
  const { trail, below, up } = (typeof history === "undefined" ? null : (history.state as Partial<Entry> | null)) ?? {};
  return { trail: Array.isArray(trail) ? trail.filter((x) => typeof x === "string") : [], below: below === true, up: typeof up === "string" ? up : "" };
}

export const nav: Spot & Entry = $state({ ...parse(here()), ...entry() });

// The title of each page that was open, for the name of the way back.
const titles: Record<string, string> = $state({});
// The page that was open in each place, so that a place opens where the person left it.
const kept: Partial<Record<Place, Spot>> = {};

function enter(spot: Spot, how: "pushState" | "replaceState", next: Partial<Entry> = {}, way?: Way): void {
  const same = spot.place === nav.place && spot.list === nav.list;
  const state: Entry = { trail: [], below: false, up: same ? nav.up : "", ...next };
  // A step to the address that is open already adds no history.
  history[address(spot) === here() ? "replaceState" : how](state, "", address(spot));
  change(() => Object.assign(nav, spot, state), way);
}
const now = (): Spot => ({ place: nav.place, list: nav.list, page: nav.page });

/** Open a place. A second press on the open place goes to its main list. */
export function go(place: Place): void {
  const same = nav.place === place;
  if (!same) kept[nav.place] = now();
  const last = same || screen.small ? undefined : kept[place];
  enter(last ?? { place, list: "", page: "" }, "pushState");
}

/** Open a list. The way up goes back to the place that it was opened from. */
export function show(list: string, place: Place = nav.place): void {
  enter({ place, list, page: "" }, "pushState", { up: place === nav.place ? "" : address(now()) }, { from: "right" });
}

/** Go up from a list: to the place that it was opened from, or to the main list of its place. */
export const up = (): void => enter(nav.up ? parse(nav.up) : { place: nav.place, list: "", page: "" }, "pushState", { up: "" }, { from: "left" });

/** The name of what `up` opens. */
export const upName = (): string => NAMES[nav.up ? parse(nav.up).place : nav.place];

/** Open a row of the list. On the desktop the page takes the place of the open one, so a walk through the list adds no history. */
export function pick(page: string, way?: Way): void {
  const sheet = screen.small && !nav.page;
  enter({ ...now(), page }, sheet ? "pushState" : "replaceState", { below: sheet || (screen.small && nav.below) }, way);
}

/** Open a page from a page. The way back goes to the page that is open now. */
export function open(page: string, spot: Partial<Spot> = {}): void {
  const trail = nav.page ? [...nav.trail, address(now())] : [];
  enter({ ...now(), ...spot, page }, "pushState", { trail, below: !nav.page || nav.below }, { from: "right" });
}

/** Go back from a page: to the page under it, or to the list. */
export function back(): void {
  if (nav.trail.length || nav.below) history.back();
  else enter({ ...now(), page: "" }, "replaceState", {}, { from: "left" });
}

/** Tell the title of the open page. */
export const called = (title: string): void => void (titles[address(now())] = title);

/** The name of what `back` opens. */
export function backName(): string {
  const last = nav.trail.at(-1);
  return last ? (titles[last] ?? NAMES[parse(last).place]) : NAMES[nav.list || nav.place];
}

/** Follow the back and forward buttons of the browser, and a new address in the address bar. */
export function follow(): void {
  // An address of the old look changes to the address of now.
  history.replaceState(entry(), "", address(nav));
  addEventListener("popstate", () => {
    // A sign-in address that the person opens in this tab. api.ts loads the page again with the token.
    if (/^#code=/.test(here())) return void followSignIn();
    const next = entry();
    change(() => Object.assign(nav, parse(here()), next), { from: next.trail.length < nav.trail.length ? "left" : "right" });
  });
}
