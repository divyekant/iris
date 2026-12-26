// What stands where before a change, and the way of each part from there to its new place.
// `data-k` gives a part its name: a part with the same name before and after is the same thing.
import { AFTER, appear, glide, leave, moves, pass, SHOWN, slide, spot, TIME, type Spot } from "./glide";
import type { Way } from "./motion";
import { screen } from "./screen.svelte.ts";

type Part = { e: HTMLElement; r: Spot };
// A part that leaves (`.ghost`) is not a part of the screen any more.
const all = (query: string) => [...document.querySelectorAll<HTMLElement>(query)].filter((e) => !e.closest(".ghost"));
const one = (query: string): HTMLElement | null => all(query)[0] ?? null;
const parts = (query: string): Part[] => all(query).map((e) => ({ e, r: spot(e) as Spot }));
const key = (e: Element) => e.getAttribute("data-k") ?? "";
const part = (query: string): Part | null => parts(query)[0] ?? null;

// The parts of a page that stand one below the other, at each depth. A view adds its own with the class `parts`.
const FLOW = [".text > *", "aside", "aside > *", ".parts > *", ".thread > *", ".thread > * > *", "section > *"].map((q) => `.pane ${q}`).join();
// A group of rows and its title stand still together: the rows and the title move, not the group.
const ROWS = ".roll [data-k]:not([data-k^='g:'], [data-k^='b:'])";
const BUTTONS = ".pane .answers .verbs [data-k^='b:']";

export type Seen = ReturnType<typeof look>;

const outs = new Map<string, number>();
/** Say where the row `id` goes when it leaves the list: a thing that is done goes to the right, a thing for later to the left. */
export const leaves = (id: string, to: "done" | "later"): void => void outs.set(`r:${id}`, to === "done" ? 1 : -1);

/** What the screen shows now. */
export function look() {
  const roll = one(".roll");
  const scroll = one(".pane .scroll");
  const buttons = new Map<string, Part & { said: string; color: string; ink: string; copy: HTMLElement }>();
  for (const { e, r } of parts(BUTTONS)) {
    const { backgroundColor: color, color: ink } = getComputedStyle(e);
    buttons.set(name(e), { e, r, said: e.textContent ?? "", color, ink, copy: e.cloneNode(true) as HTMLElement });
  }
  const say = part(".pane .say");
  return {
    roll,
    rows: new Map(parts(ROWS).map((p) => [key(p.e), p])),
    here: spot(one(".roll .here")),
    pane: part(".pane"),
    scroll: scroll && { e: scroll, r: spot(scroll) as Spot, top: scroll.scrollTop },
    flow: parts(FLOW),
    more: spot(one(".pane .who .more")),
    buttons,
    asked: !!one(".pane .asks"),
    say: say && { ...say, copy: say.e.cloneNode(true) as HTMLElement },
    menu: part(".menu"),
    notice: part(".notice"),
    band: part(".band"),
    dock: dock(),
  };
}

/** The bar of the phone: its box, and each part in it. */
function dock() {
  const box = part(".dock");
  if (!box) return null;
  const bits = parts(".dock :is(.btn, .tab, .into, .tell)").filter(({ e }) => !e.closest(".menu, .say, .asks"));
  const field = part(".dock .say, .dock .asks")?.e.cloneNode(true) as HTMLElement | undefined;
  const steps = bits.map(({ e, r }) => {
    const { opacity: dim, color: ink } = getComputedStyle(e);
    return [key(e), { e, r, said: e.textContent ?? "", copy: e.cloneNode(true) as HTMLElement, dim, ink }] as const;
  });
  return { ...box, field, bits: new Map(steps) };
}

/** The main button is one button for all steps: its color and its words change, not its place. */
const name = (e: Element) => (e.closest(".main") ? "main" : key(e));

/** Show the way from `was` to what the screen shows now. */
export function play(was: Seen, way: Way): void {
  try {
    show(was, way);
  } finally {
    // The side of a row ends with the row, also when nobody saw it leave.
    if (outs.size) {
      const rows = new Set(all(".roll [data-k^='r:']").map(key));
      for (const k of outs.keys()) if (!rows.has(k)) outs.delete(k);
    }
  }
}

function show(was: Seen, way: Way): void {
  if (way.band) return band(was);
  const page = one(".pane .scroll");
  const same = !!page && page === was.scroll?.e;
  if (same) read(was, page);
  else read0 = null;
  const main = one(".pane .answers .main .btn, .dock [data-k='main']");
  const old = was.buttons.get("main") ?? was.dock?.bits.get("main");
  if (main && old && old.said !== main.textContent) new0 = { e: main, at: performance.now() };
  if (!moves()) return;
  // On the phone nobody sees the list while a page is over it.
  if (!screen.small || !page || !was.scroll) list(was, way.push);
  if (same) flow(was);
  else pages(was, page, way);
  answers(was, same);
  bar(was);
  menus(was);
  notice(was);
}

const near = (r: Spot, box: Spot) => r.bottom > box.top && r.top < box.bottom;

/** The rows below a gap close it, a new row comes in at its place, and a row that is done leaves. */
function list(was: Seen, push = 0): void {
  const roll = one(".roll");
  if (!roll) return;
  if (roll !== was.roll) {
    // Another list: it is there at once, and never from nothing, so the surface is never empty.
    if (was.roll) glide(roll, { opacity: 0.5, transform: "translateY(12px)" }, SHOWN);
    return;
  }
  const view = spot(roll) as Spot;
  const now = new Map(parts(ROWS).map((p) => [key(p.e), p]));
  // A row that jumps over other rows crosses their words. It goes out here and comes in there.
  const before = (keys: Iterable<string>, has: (k: string) => boolean) => {
    const out = new Map<string, string>();
    let last = "";
    for (const k of keys) if (k.startsWith("r:") && has(k)) (out.set(k, last), (last = k));
    return out;
  };
  const order0 = before(was.rows.keys(), (k) => now.has(k));
  const order1 = before(now.keys(), (k) => was.rows.has(k));
  let still = true;
  for (const [k, { e, r }] of now) {
    const old = was.rows.get(k);
    if (!old) {
      if (was.rows.size) appear(e, TIME.move, AFTER);
      continue;
    }
    const y = old.r.top - r.top;
    if (Math.abs(y) < 0.5 || (!near(old.r, view) && !near(r, view))) continue;
    if (k.startsWith("r:")) still = false;
    if (order0.get(k) !== order1.get(k) && Math.abs(y) > 120) appear(e, TIME.move, { delay: TIME.fast, fill: "backwards" });
    else slide(e, 0, y);
  }
  for (const [k, { e, r }] of was.rows) {
    if (now.has(k) || e.isConnected || !near(r, view)) continue;
    const row = e.matches("[data-lane]") ? e.querySelector(".row") : null;
    if (!row) {
      leave(e, r, roll.parentElement, { opacity: 0, transform: `translateX(${(outs.get(k) ?? 0) * 40}%)` });
      continue;
    }
    // Your finger pushed it. The row goes on from there, and what the push did stays a moment longer.
    leave(e, r, roll.parentElement, { opacity: 0 }, TIME.move);
    if (push) glide(row, { transform: `translateX(${push}px)` }, { transform: `translateX(${Math.sign(push) * 100}%)` }, TIME.move, { fill: "forwards" });
  }
  // The light behind the open row goes to the next one. After a long way, or when the rows move, it goes out and comes in.
  const here = one(".roll .here");
  const at = spot(here);
  if (!here || !at) return;
  if (!was.here || !still || Math.abs(was.here.top - at.top) > 320) return void appear(here, TIME.fast);
  if (Math.abs(was.here.top - at.top) > 0.5) glide(here, { transform: `translateY(${was.here.top - at.top}px)`, height: `${was.here.height}px` }, { transform: "none", height: `${at.height}px` });
}

/** From one page to another. On the phone a page is a sheet that comes from below, and the next one comes from the side. */
function pages(was: Seen, page: HTMLElement | null, way: Way): void {
  const side = way.from === "left" ? -1 : 1;
  const pane = one(".pane");
  if (screen.small) {
    if (!was.pane && pane) glide(pane, { transform: "translateY(100%)" }, { transform: "none" }, TIME.far);
    else if (was.pane && !pane) leave(was.pane.e, was.pane.r, one(".app"), { transform: "translateY(100%)" }, TIME.far, { transform: "none" });
    else if (was.scroll && page) {
      // The finger can have pushed the old page a part of the way. The new one is at its side.
      const x = was.scroll.r.left - (was.pane?.r.left ?? 0);
      leave(was.scroll.e, was.scroll.r, pane, { transform: `translateX(${-side * 100}%)` }, TIME.far, { transform: "none" });
      glide(page, { transform: `translateX(calc(${side * 100}% + ${x}px))` }, { transform: "none" }, TIME.far);
    }
    // A box that leaves the page forgets how far it scrolled.
    if (was.scroll?.e.closest(".ghost")) was.scroll.e.scrollTop = was.scroll.top;
    return;
  }
  if (!page || !was.scroll) return;
  // The bar and More are the same on each page, so they stand still. Only what you read comes in, at once.
  const from: Keyframe = { opacity: 0.5, transform: way.from ? `translateX(${side * 24}px)` : "translateY(12px)" };
  const more = one(".pane .who .more");
  const at = spot(more);
  const stays = !!at && !!was.more && Math.abs(was.more.left - at.left) < 2 && Math.abs(was.more.top - at.top) < 2;
  for (const e of all(".pane .text > :not(.who), .pane .who > *, .pane aside")) if (e !== more || !stays) glide(e, from, SHOWN);
}

/** The same page with other parts: what stays goes to its new place, what is new comes in, and what is gone fades where it stood. */
function flow(was: Seen): void {
  const high = innerHeight;
  const inside = (r: Spot) => r.bottom > 0 && r.top < high;
  const held = new Set(was.flow.map((p) => p.e));
  const lost = new Set(was.flow.filter((p) => !p.e.isConnected).map((p) => p.e));
  // A part inside of another part goes with it, and adds only its own way.
  const over = <T>(e: Element, has: (n: Element) => T | undefined): T | undefined => {
    for (let n = e.parentElement; n; n = n.parentElement) {
      const got = has(n);
      if (got !== undefined) return got;
    }
  };
  const gone = was.flow.filter(({ e, r }) => lost.has(e) && r.height && inside(r) && !over(e, (n) => (lost.has(n as HTMLElement) ? true : undefined)));
  const fresh = all(FLOW).filter((e) => !held.has(e) && !over(e, (n) => (n.matches(FLOW) && !held.has(n as HTMLElement) ? true : undefined)));
  const drawer = (e: Element) => e.matches("[data-k='res']");
  const wait = gone.length && ![...gone.map((p) => p.e), ...fresh].some(drawer) ? AFTER : {};
  const ways = new Map<Element, number>();
  let moved = false;
  // All is measured before the first part moves.
  for (const [e, r, now] of was.flow.filter((p) => p.e.isConnected && p.r.height).map(({ e, r }) => [e, r, spot(e) as Spot] as const)) {
    const y = r.top - now.top;
    const own = y - (over(e, (n) => ways.get(n)) ?? 0);
    const rests = Math.abs(own) < 1 || !(inside(r) || inside(now));
    ways.set(e, rests ? y - own : y);
    if (rests) continue;
    moved ||= inside(now);
    // A part that was out of sight comes in with no long way.
    if (inside(r) && Math.abs(own) < high * 0.6) slide(e, 0, own, TIME.move, wait);
    else (ways.set(e, 0), appear(e, TIME.fast, { delay: 160, fill: "backwards" }));
  }
  // The answer to a decision opens like a drawer and pushes the page down. Undo closes it the same way.
  const shut: Keyframe = { clipPath: "inset(0 0 100% 0 round 12px)" };
  const wide: Keyframe = { clipPath: "inset(0 0 0% 0 round 12px)" };
  for (const e of fresh) {
    // The words that you sent go up from the field into the page.
    const from = e.matches("[data-k='mine']") && was.say ? Math.min(320, was.say.r.top - (spot(e) as Spot).top) : 0;
    if (from) slide(e, 0, from, TIME.far);
    else if (drawer(e)) glide(e, shut, wide);
    else appear(e, moved ? TIME.fast : TIME.move, moved ? { delay: 80, fill: "backwards" } : AFTER);
  }
  const text = one(".pane .text");
  for (const { e, r } of gone) {
    if (drawer(e)) leave(e, r, text, shut, TIME.move, wide);
    else leave(e, r, text, { opacity: 0 });
  }
}

// Where the person read, before a result came at the top.
let read0: number | null = null;

/** What you decided is before your eyes at once. Undo brings you back to where you read. */
function read(was: Seen, page: HTMLElement): void {
  const had = was.flow.some((p) => p.e.matches("[data-k='res'], [data-k='mine']"));
  const result = one(".pane [data-k='res'], .pane [data-k='mine']");
  if (result && !had) {
    read0 = was.scroll?.top ?? 0;
    const at = spot(result) as Spot;
    const view = spot(page) as Spot;
    if (at.top < view.top + 24) page.scrollTop += at.top - view.top - 24;
  } else if (!result && had && read0 !== null) {
    page.scrollTop = read0;
    read0 = null;
  }
}

/** One bar for all pages: a button that stays goes to its new place, the main button changes its width, its color and its words, and all others fade. */
function answers(was: Seen, same: boolean): void {
  const bar = one(".pane .answers");
  // On the phone the answers cross the screen with their page.
  if (!bar || (!same && screen.small)) return;
  const now = new Map(parts(BUTTONS).map((p) => [name(p.e), p]));
  for (const [k, { e, r }] of now) {
    const old = was.buttons.get(k);
    if (!old) {
      appear(e, TIME.move, AFTER);
      continue;
    }
    if (k !== "main") {
      if (Math.abs(old.r.left - r.left) > 1) slide(e, old.r.left - r.left, 0);
      continue;
    }
    const wider = r.width - old.r.width;
    if (Math.abs(wider) > 1) glide(e, { width: `${old.r.width}px`, minWidth: 0, marginLeft: `${wider}px` }, { width: `${r.width}px`, minWidth: 0, marginLeft: 0 });
    const color = getComputedStyle(e).backgroundColor;
    if (e !== old.e && color !== old.color) glide(e, { backgroundColor: old.color }, { backgroundColor: color }, TIME.fast);
    if (old.said !== e.textContent) relabel(e, old.copy, old.ink);
  }
  for (const [k, { copy, r }] of was.buttons) if (!now.has(k)) leave(copy, r, bar, { opacity: 0 });
  const asks = one(".pane .asks");
  // A question rises a little, so your eye finds it at the bottom.
  if (asks && !was.asked) glide(asks, { opacity: 0, transform: "translateY(16px)" }, SHOWN, TIME.move, AFTER);
  const say = one(".pane .say");
  if (say && !was.say) appear(say);
  else if (say && was.say && same) {
    // The field opens and closes at its top edge. Its bottom edge and the steps under it stand still.
    const high = (spot(say) as Spot).height;
    if (Math.abs(high - was.say.r.height) > 2) glide(say, { height: `${was.say.r.height}px`, overflow: "clip" }, { height: `${high}px`, overflow: "clip" });
  }
  else if (!say && was.say && same && !one(".pane [data-k='mine']")) leave(was.say.copy, was.say.r, bar, { opacity: 0 });
}

/** The bar of the phone keeps its place at the bottom and grows at its top edge. A part that stays goes to its new place, and all others fade. */
function bar(was: Seen): void {
  const now = dock();
  if (!now || !was.dock) return;
  const high = now.r.height;
  if (Math.abs(was.dock.r.height - high) > 2) glide(now.e, { height: `${was.dock.r.height}px`, overflow: "clip" }, { height: `${high}px`, overflow: "clip" });
  // The first line and the last one are two different places: nothing goes from one to the other.
  const line = ({ e, r }: Part, box: Part) => Math.abs(r.bottom - box.r.bottom) < 8 || !!e.closest(".steps");
  for (const [k, { e, r }] of now.bits) {
    const old = was.dock.bits.get(k);
    const stays = old && line(old, was.dock) === line({ e, r }, now);
    if (old && stays) was.dock.bits.delete(k);
    if (!old || !stays) appear(e, TIME.fast, AFTER);
    else if (e.matches(".slot, .tab, .tell")) Math.abs(old.r.left - r.left) > 1 && slide(e, old.r.left - r.left, 0);
    else {
      const x = old.r.left - r.left;
      if (Math.abs(x) > 1 || Math.abs(old.r.width - r.width) > 1)
        glide(e, { width: `${old.r.width}px`, marginRight: `${r.width - old.r.width}px`, transform: `translateX(${x}px)` }, { width: `${r.width}px`, marginRight: 0, transform: "none" });
      if (old.said !== e.textContent) relabel(e, old.copy, old.ink);
    }
  }
  for (const { copy, r, dim } of was.dock.bits.values()) leave(copy, r, now.e, { opacity: 0 }, TIME.fast, { opacity: dim });
  const field = one(".dock .say, .dock .asks");
  if (field && !was.dock.field) appear(field, TIME.move, AFTER);
  else if (!field && was.dock.field) leave(was.dock.field, was.dock.r, now.e, { opacity: 0 });
}

/** The words on the main button change in their place: the old ones go out while the new ones come in. */
function relabel(e: HTMLElement, copy: HTMLElement, ink: string): void {
  const old = document.createElement("i");
  old.className = "ghost was";
  old.inert = true;
  old.setAttribute("aria-hidden", "true");
  // The button takes the color out of its new words, so the old ones keep a color of their own.
  old.style.color = ink;
  old.append(...copy.childNodes);
  pass(old, e, { opacity: 1 }, { opacity: 0 }, TIME.fast);
  // The new words have the color of the button until the old ones are gone.
  glide(e, { color: "transparent" }, { color: getComputedStyle(e).color }, TIME.fast, AFTER);
}

/** A menu grows out of its button, and goes back into it. */
function menus(was: Seen): void {
  const menu = all(".menu")[0];
  const shut = (e: Element): Keyframe => ({ opacity: 0, transform: `translateY(${e.matches(".up") ? 8 : -8}px) scale(.98)` });
  if (menu && !was.menu) glide(menu, shut(menu), SHOWN, TIME.fast);
  else if (menu && was.menu) {
    const high = spot(menu)?.height ?? 0;
    if (Math.abs(high - was.menu.r.height) > 2) glide(menu, { height: `${was.menu.r.height}px`, overflow: "clip" }, { height: `${high}px`, overflow: "clip" });
  } else if (was.menu && !was.menu.e.isConnected) leave(was.menu.e, was.menu.r, one(".app"), shut(was.menu.e));
}

/** A notice comes from the edge of the window that it stands at, and goes back there. */
function notice(was: Seen): void {
  const now = part(".notice");
  const edge = (r: Spot): Keyframe => ({ transform: r.top < innerHeight / 2 ? "translateY(calc(-100% - 16px))" : "translateY(calc(100% + 24px))", opacity: 0 });
  if (now && now.e !== was.notice?.e) glide(now.e, edge(now.r), SHOWN);
  if (!now && was.notice) leave(was.notice.e, was.notice.r, one(".notices"), edge(was.notice.r));
}

/** The band opens and closes at the top, and pushes all below it. */
function band(was: Seen): void {
  const now = part(".band");
  const app = one(".app");
  if (!app || !moves()) return;
  const high = (h: number): Keyframe => ({ height: `${h}px`, minHeight: 0, overflow: "clip", ...(!h && { paddingTop: 0, paddingBottom: 0 }) });
  const from = was.band?.r.height ?? 0;
  if (now) {
    const { paddingTop, paddingBottom } = getComputedStyle(now.e);
    if (Math.abs(now.r.height - from) > 1) glide(now.e, high(from), { ...high(now.r.height), paddingTop, paddingBottom });
  } else if (was.band) {
    const { paddingTop } = getComputedStyle(app);
    leave(was.band.e, was.band.r, app, high(0), TIME.move, high(from));
    glide(app, { paddingTop: `calc(${paddingTop} + ${from}px)` }, { paddingTop });
  }
}

// The main button took other words under the finger.
let new0: { e: Element; at: number } | null = null;

/** True for the second press of a double press on a button that has other words since the first one. */
export const early = (e: MouseEvent): boolean => e.detail > 1 && !!new0 && new0.e === e.currentTarget && performance.now() - new0.at < 400;
