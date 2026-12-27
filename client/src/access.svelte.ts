// The one access state of the client. Each call of the API sets it
// (src/api.ts): the first load of a view and each poll alike. App.svelte shows
// it above every view, so no view handles sign-in or account state alone.
// The folder of the engine stays in this browser too. A page that cannot ask the engine, such as one with no sign-in or one
// that loads while Iris does not answer, needs it for its command.
const DATA = "iris.data";
function kept(): string {
  try {
    return localStorage.getItem(DATA) ?? "";
  } catch {
    return "";
  }
}

export const access = $state({
  /** Why the API cannot answer now, or "". */
  problem: "",
  /** The accounts that need sign-in (spec 1 section 4.7), from the last status answer. */
  locked: [] as { address: string; provider: string }[],
  /** True when the last status answer had no account: the views then link to setup. */
  none: false,
  /** The short name of each account by its `a-` ID, from the last status answer. Empty with one account. */
  accounts: {} as Record<string, string>,
  /** The time zone of the owner (an IANA name) from the last status answer. Null: the engine has none, so the zone of the browser. Undefined: no status answer yet. */
  zone: undefined as string | null | undefined,
  /** True when Iris only looks (observe mode), from the last status answer: it makes no change, and it sends no mail. */
  looks: false,
  /** The part of a command that names the data folder of this engine (`--data /srv/iris`), or "" for the usual folder. */
  data: kept(),
});

/** The data folder, as the status gives it. */
export function folder(data: string): void {
  if (data === access.data) return;
  access.data = data;
  try {
    data ? localStorage.setItem(DATA, data) : localStorage.removeItem(DATA);
  } catch {
    // With no storage, the page knows it until it closes.
  }
}
/** A command of Iris for the Terminal, for the data folder of this engine: `iris open`. The folder comes first, because "--" can end the options. */
export const iris = (words: string): string => ["iris", access.data, words].filter(Boolean).join(" ");

/**
 * The line "Account" beside a page of Iris: which mailbox has the thing. With one account, no page needs it.
 * `removed` is the address of an account that the person removed. The history keeps what Iris changed in it.
 */
export function accountFact(id?: string | null, removed?: string | null): { name: string; value: string }[] {
  const value = removed ? `${removed} (removed)` : id && access.accounts[id];
  return value ? [{ name: "Account", value }] : [];
}
