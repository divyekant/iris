// The login code that the person copied last. The row and the page of the code both say it, whichever one had the press.
import { copyText } from "../format";
import { change } from "./motion";
import { tell } from "./notice.svelte.ts";

let last = $state({ code: "", fresh: false });
let timer: ReturnType<typeof setTimeout> | undefined;

/** "now": the person copied this code in the last 2 seconds. "before": earlier. */
export const copied = (code: string): "now" | "before" | "" => (!code || code !== last.code ? "" : last.fresh ? "now" : "before");

export async function copy(code: string): Promise<void> {
  // The browser can refuse it. Then the code stands there as text, to select.
  if (!(await copyText(code))) return void tell({ text: "Your browser did not copy the code", about: code, bad: true });
  clearTimeout(timer);
  change(() => (last = { code, fresh: true }));
  timer = setTimeout(() => change(() => (last.fresh = false)), 2000);
}

/** The code as a person reads it: "482 913". */
export const digits = (code: string): string => (/^\d{6}$/.test(code) ? `${code.slice(0, 3)} ${code.slice(3)}` : code);
