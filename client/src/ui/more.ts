/** How many more rows one press on "Show more" gives. */
export const STEP = 50;

/**
 * After "Show more", the keyboard goes on at the row `first` of `list`: the first new one. `from` had the keyboard at the
 * press. When the person went on to another place in the meantime, nothing moves. The button can go away with no new row,
 * because a list can get shorter: then the keyboard goes on at the last row, and at the page when no row is left.
 */
export function reach(list: Element | null | undefined, first: number, from: Element | null): void {
  const at = document.activeElement;
  if (at !== from && at !== document.body) return;
  const rows = [...(list?.querySelectorAll("button") ?? [])];
  const to = rows[first] ?? (at === document.body ? (rows.at(-1) ?? document.querySelector<HTMLElement>(".pane article")) : undefined);
  to?.focus({ preventScroll: true });
}
