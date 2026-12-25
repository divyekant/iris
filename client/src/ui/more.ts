/** How many more rows one press on "Show more" gives. */
export const STEP = 50;
const FAR = 200;
/**
 * How many rows a list still needs: `first` of them, or after a press on "Show more" (`old`: the IDs that it had),
 * `STEP` rows below the last old one. Things that came in the meantime stand above the old ones, so they do not count.
 * When no old one shows up in `FAR` more rows, they are gone, and the list has enough.
 */
export function missing(rows: readonly { id: string }[], first: number, old: ReadonlySet<string> = new Set()): number {
  if (!old.size) return Math.max(0, first - rows.length);
  const last = rows.map((row) => old.has(row.id)).lastIndexOf(true);
  if (last < 0) return Math.max(0, Math.min(old.size + STEP, old.size + STEP + FAR - rows.length));
  return Math.max(0, last + 1 + STEP - rows.length);
}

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
