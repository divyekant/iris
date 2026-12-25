// The phone layout is for a window of 880px or less. The CSS uses the same width in its media queries.
export const PHONE = "(max-width: 880px)";
/** With more width than this, what stands around a page has a column of its own. */
export const WIDE = "(width > 1240px)";

export const screen = $state({
  /** True while the window shows one part at a time: the list, or the open page as a sheet. */
  small: false,
  wide: false,
});

/** Follow the width of the window. */
export function fit(match: (query: string) => Pick<MediaQueryList, "matches" | "addEventListener"> = (q) => matchMedia(q)): void {
  for (const [name, query] of [["small", match(PHONE)], ["wide", match(WIDE)]] as const) {
    screen[name] = query.matches;
    query.addEventListener("change", (e) => (screen[name] = e.matches));
  }
}
