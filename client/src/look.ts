// The look of the client until card R6-44: the old one (src/views) is the default, and
// `?look=new` starts the new one (src/ui, docs/specs/2026-12-25-new-look.md).
export type Look = "old" | "new";

const KEY = "iris.look";

/** The look that the address asks for, or else the look that this browser used last. */
export function look(search: string, storage: () => Pick<Storage, "getItem" | "setItem">): Look {
  const asked = new URLSearchParams(search).get("look");
  try {
    // The read of the storage itself can fail, when the browser blocks it.
    const store = storage();
    if (asked === "new" || asked === "old") store.setItem(KEY, asked);
    else return store.getItem(KEY) === "new" ? "new" : "old";
  } catch {
    // The address still decides for this page load.
  }
  return asked === "new" ? "new" : "old";
}
