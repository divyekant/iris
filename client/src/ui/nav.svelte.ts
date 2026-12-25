// Where the person is, and the way back. The address says the place, the list and the page.
// The history entry keeps the way back, so that it holds after a page load.
import { followSignIn } from "../api";
import { change, type Way } from "./motion";
import { address, NAMES, parse, type Place, type Spot } from "./route";
import { screen } from "./screen.svelte.ts";
import { fresh } from "./scroll";

type Entry = {
  /** The addresses of the pages under the open page. */
  trail: string[];
  /** True when the history entry before this one is the last page of the trail. */
  below: boolean;
  /** How many history entries go away when the person closes the page: the pages under it, and the way to its list. */
  deep: number;
  /** The number of the history entry. It tells Forward from Back. */
  at: number;
  /** Where the person opened this list from, when that was another place. */
  up: string;
  /** The address of the old look that opened this. A part that is not built yet leads to exactly this address there. Card R6-47 removes it. */
  old: string;
};

const here = () => (typeof location === "undefined" ? "" : location.hash);
function entry(): Entry {
  const { trail, below, deep, at, up, old } = (typeof history === "undefined" ? null : (history.state as Partial<Entry> | null)) ?? {};
  return { trail: Array.isArray(trail) ? trail.filter((x) => typeof x === "string") : [], below: below === true, deep: Number.isInteger(deep) ? Number(deep) : 0, at: Number.isInteger(at) ? Number(at) : 0, up: typeof up === "string" ? up : "", old: typeof old === "string" ? old : "" };
}
/** The page of the address, and its way back. An address that is not one of the new look stays in `old`. */
function read(): Spot & Entry {
  const hash = here();
  const spot = parse(hash);
  return { ...spot, ...entry(), ...(hash.length > 2 && hash !== address(spot) && { old: hash }) };
}

export const nav: Spot & Entry = $state(read());

// The title of each page that was open, for the name of the way back.
const titles: Record<string, string> = $state({});
// What was open in each place, with its way back, so that a place opens where the person left it.
const kept: Partial<Record<Place, { spot: Spot } & Pick<Entry, "trail" | "up">>> = {};
const now = (): Spot => ({ place: nav.place, list: nav.list, page: nav.page });

function enter(spot: Spot, how: "pushState" | "replaceState", next: Partial<Entry> = {}, way?: Way): void {
  // The thing is open already: it keeps its way back.
  if (address(spot) === address(nav)) return;
  if (spot.place !== nav.place) kept[nav.place] = { spot: now(), trail: [...nav.trail], up: nav.up };
  const same = spot.place === nav.place && spot.list === nav.list;
  const state: Entry = { trail: [], below: false, deep: 0, at: nav.at + (how === "pushState" ? 1 : 0), up: same ? nav.up : "", old: "", ...next };
  history[how](state, "", address(spot));
  change(() => Object.assign(nav, spot, state), way);
}

/** Open a place. A second press on the open place goes to its main list. */
export function go(place: Place): void {
  const last = nav.place === place || screen.small ? undefined : kept[place];
  enter(last?.spot ?? { place, list: "", page: "" }, "pushState", last && { trail: last.trail, up: last.up });
}

/** Open a list. The way up goes back to the place that it was opened from. */
export function show(list: string, place: Place = nav.place): void {
  fresh(address({ place, list, page: "" }));
  enter({ place, list, page: "" }, "pushState", { up: place === nav.place ? "" : address(now()) }, { from: "right" });
}

/** Go up from a list: to the place that it was opened from, or to the main list of its place. */
export function up(): void {
  const spot = nav.up ? parse(nav.up) : { place: nav.place, list: "", page: "" };
  const last = kept[spot.place];
  const next = nav.up && last && address(last.spot) === nav.up ? { trail: last.trail, up: last.up } : { up: "" };
  enter(spot, "pushState", next, { from: "left" });
}

/** The name of what `up` opens. */
export const upName = (): string => NAMES[nav.up ? parse(nav.up).place : nav.place];

/** The open page belongs to the row `id`: it is the page of that thing, or a step of it, such as `edit/j-12`. */
export const stands = (id: string): boolean => nav.page === id || nav.page.endsWith(`/${id}`);

/** Open a row of the list. On the desktop the page takes the place of the open one, so a walk through the list adds no history. */
export function pick(page: string, way?: Way): void {
  const sheet = screen.small && !nav.page;
  fresh(address({ ...now(), page }));
  enter({ ...now(), page }, sheet ? "pushState" : "replaceState", { deep: sheet ? 1 : nav.deep }, way);
}

/** Open a page from a page. The way back goes to the page that is open now. */
export function open(page: string, spot: Partial<Spot> = {}): void {
  const trail = nav.page ? [...nav.trail, address(now())] : [];
  fresh(address({ ...now(), ...spot, page }));
  enter({ ...now(), ...spot, page }, "pushState", { trail, below: !!nav.page, deep: nav.deep + 1 }, { from: "right" });
}

/** Put another page in the place of the open one, with the same way back. */
export const swap = (page: string): void => enter({ ...now(), page }, "replaceState", { trail: [...nav.trail], below: nav.below, deep: nav.deep });

/** Go back from a page: to the page under it, or to the list. */
export function back(): void {
  const last = nav.trail.at(-1);
  if (!last) leave({ ...now(), page: "" });
  else if (nav.below) history.back();
  else enter(parse(last), "replaceState", { trail: nav.trail.slice(0, -1), deep: nav.deep }, { from: "left" });
}

/** The page is open, or the person went on from it to the open one. Its row stays lit. */
export const inside = (page: string): boolean => nav.page === page || nav.trail.some((from) => parse(from).page === page);

/** Close the page, and each page under it, so that the list is free. */
export const shut = (): void => leave({ ...(nav.trail[0] ? parse(nav.trail[0]) : now()), page: "" });

// The list that opens at the end of a jump over closed pages.
let goal: Spot | null = null;
/**
 * Open `list`, with no closed page behind it: the browser goes back to the entry before them, and `arrive` puts the list there.
 * The closed pages are now ahead. Forward opens them again, one at a time, as in each browser.
 * With no entry before them (a notice, or a row on the desktop) the list takes the entry of the page.
 */
function leave(list: Spot): void {
  if (!nav.deep) return enter(list, "replaceState", {}, { from: "left" });
  goal = list;
  history.go(-nav.deep);
}

/** Tell the title of the open page. */
export const called = (title: string): void => void (titles[address(now())] = title);

/** The name of what `back` opens. */
export function backName(): string {
  const last = nav.trail.at(-1);
  return last ? (titles[last] ?? NAMES[parse(last).place]) : NAMES[nav.list || nav.place];
}

/** Follow the buttons of the browser, a link, a new address in the address bar, and the Mac app, which sets the address for a notice. */
export function follow(): void {
  // An address of the old look changes to the address of now.
  history.replaceState({ ...entry(), old: nav.old }, "", address(nav));
  const arrive = ({ type }: Event) => {
    // A sign-in address that the person opens in this tab. api.ts loads the page again with the token.
    if (/^#code=/.test(here())) return void followSignIn();
    let next = read();
    // The end of a jump is a `popstate`. A late `hashchange` belongs to the step before it.
    if (goal && type === "popstate") {
      if (address(goal) !== address(next)) next = { ...goal, trail: [], below: false, deep: 0, at: next.at, up: "", old: "" };
      goal = null;
    }
    if (history.state === null) next.at = nav.at + 1;
    // Forward from another page than the one under this page: the person closed that one, and its entry shows the list now.
    if (next.at > nav.at && address(nav) !== next.trail.at(-1)) next.below = false;
    const { trail, below, deep, at, up, old } = next;
    history.replaceState({ trail, below, deep, at, up, old }, "", address(next));
    // A new address gives two events. The second one finds the page open already.
    if (address(next) === address(nav)) return void Object.assign(nav, next);
    change(() => Object.assign(nav, next), { from: trail.length < nav.trail.length ? "left" : "right" });
  };
  addEventListener("popstate", arrive);
  addEventListener("hashchange", arrive);
}
