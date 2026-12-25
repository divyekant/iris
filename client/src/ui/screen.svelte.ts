// The phone layout is for a window of 880px or less. The CSS uses the same width in its media queries.
export const PHONE = "(max-width: 880px)";

export const screen = $state({
  /** True while the window shows one part at a time: the list, or the open page as a sheet. */
  small: false,
});

/** Follow the width of the window. */
export function fit(match: (query: string) => Pick<MediaQueryList, "matches" | "addEventListener"> = (q) => matchMedia(q)): void {
  const query = match(PHONE);
  screen.small = query.matches;
  query.addEventListener("change", (e) => (screen.small = e.matches));
}
