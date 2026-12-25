// Each time and each day on the screen is in the zone of the owner (`access.zone`), which comes with the
// status. Before the status is there, a time of the browser can be wrong. The frame waits for it, and this
// is the one gate for each list and each page.
import { access } from "../access.svelte.ts";
import type { Live } from "./load.svelte.ts";
import { patient } from "./sources";

let over = $state(false);

/** False while a time or a day on the screen can be wrong. */
export const zoned = (): boolean => over || access.zone !== undefined;

/** True when `status` had its time: it is ready, or it did not come in 5 seconds. */
export const waited = (): boolean => over;

/** The frame calls it one time. A `status` that fails, or that does not come in 5 seconds, holds nothing back. */
export function waitForZone(status: Live<unknown>): void {
  $effect(() => void (status.ready && (over = true)));
  $effect(() => void patient(new Promise(() => {})).then(() => (over = true)));
}
