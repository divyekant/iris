// Where this browser is in the first start. It stays after a page load.
import type { At, Kept } from "./first";

const KEY = "iris.first";
const WORDS: readonly string[] = ["begun", "read", "done"];
function stored(): Kept {
  try {
    const word = localStorage.getItem(KEY) ?? "";
    return WORDS.includes(word) ? (word as Kept) : "";
  } catch {
    return "";
  }
}

/** `again`: the step before the one of now, when the person went back to it. A page load forgets it. */
export const first: { kept: Kept; again: At | "" } = $state({ kept: stored(), again: "" });

export function keep(kept: Kept): void {
  if (first.kept === kept) return;
  first.kept = kept;
  try {
    localStorage.setItem(KEY, kept);
  } catch {
    // The browser blocks the storage. The first start still goes on until the page closes.
  }
}
