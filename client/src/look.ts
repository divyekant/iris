// The look of the client. The new one (src/ui, docs/specs/2026-12-25-new-look.md) is the default.
// `?look=old` starts the old one (src/views) until card R6-47 deletes it.
export type Look = "old" | "new";

// A new key: "iris.look" holds the choices from the time when the old look was the default. So each person first gets the new look.
const KEY = "iris.look.2";

/** The look that the address asks for, or else the look that this browser used last. */
export function look(search: string, storage: () => Pick<Storage, "getItem" | "setItem">): Look {
  const asked = new URLSearchParams(search).get("look");
  try {
    // The read of the storage itself can fail, when the browser blocks it.
    const store = storage();
    if (asked === "new" || asked === "old") store.setItem(KEY, asked);
    else return store.getItem(KEY) === "old" ? "old" : "new";
  } catch {
    // The address still decides for this page load.
  }
  return asked === "old" ? "old" : "new";
}
