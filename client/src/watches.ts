// Watches (card R5-07): a search text that gives one notice when a new mail matches.
import { get, post, type Summary } from "./api";

export type Watch = {
  id: string;
  text: string;
  created: string;
  state: "waits" | "arrived";
  arrived: string | null;
  /** The first new mail that matched. Null while the watch waits, and after the mail is gone. */
  message: Summary | null;
  /** The day until which you set it aside. */
  away?: string;
};

/** The watches, newest first. An engine from before R5-07 has no route (404): no watches. */
export async function loadWatches(): Promise<Watch[]> {
  try {
    return await get<Watch[]>("watches");
  } catch (e) {
    if ((e as { status?: number }).status === 404) return [];
    throw e;
  }
}

export const addWatch = (text: string) => post<Watch>("watches", { text });
export const removeWatch = (id: string) => post<{ removed: string }>(`watches/${encodeURIComponent(id)}/remove`, {});
/** Take the removal back. The same call again changes nothing. */
export const restoreWatch = (id: string) => post<{ restored: string }>(`watches/${encodeURIComponent(id)}/restore`, {});
