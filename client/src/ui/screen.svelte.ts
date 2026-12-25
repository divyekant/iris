// The phone layout is for a window of 880px or less. The CSS uses the same width in its media queries.
export const PHONE = "(max-width: 880px)";
/** With more width than this, what stands around a page has a column of its own. */
export const WIDE = "(width > 1240px)";

export const screen = $state({
  /** True while the window shows one part at a time: the list, or the open page as a sheet. */
  small: false,
  wide: false,
  /** The height of what the person sees: the window without the keyboard of a phone. */
  high: typeof innerHeight === "undefined" ? 800 : innerHeight,
});

/** Follow the width of the window. */
export function fit(match: (query: string) => Pick<MediaQueryList, "matches" | "addEventListener"> = (q) => matchMedia(q)): void {
  for (const [name, query] of [["small", match(PHONE)], ["wide", match(WIDE)]] as const) {
    screen[name] = query.matches;
    query.addEventListener("change", (e) => (screen[name] = e.matches));
  }
  // The keyboard of a phone lies over the page and does not make it smaller. The bar at the bottom goes up by its height.
  const view = typeof visualViewport === "undefined" ? null : visualViewport;
  const keys = () => {
    if (!view) return;
    screen.high = Math.round(view.height);
    document.documentElement.style.setProperty("--keys", `${Math.max(0, Math.round(innerHeight - view.height - view.offsetTop))}px`);
  };
  keys();
  view?.addEventListener("resize", keys);
  view?.addEventListener("scroll", keys);
}
