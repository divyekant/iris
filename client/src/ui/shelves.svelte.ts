// How far the person opened each list of Find. It stays while the page of Iris is open.
/** The rows of each shelf. The engine is asked for this many. */
export const rows: Record<string, Record<string, number>> = {};
/** The shelf of a list that gets more rows now. The other rows stay as they are. It is here because the list outlives its component. */
export const grows: Record<string, string> = {};
/** The quiet groups that the person opened. */
export const opened: Record<string, boolean> = $state({});
