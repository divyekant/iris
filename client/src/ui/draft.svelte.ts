// What the person changed on a topic and did not send: its name, and the things that they left out. As the words of
// `words.svelte.ts`, it stays when its page closes, and a page load forgets it.
import type { Step } from "./parts/types";

type Draft = { name?: string; out: string[]; sent?: boolean; why?: string };
const kept: Record<string, Draft> = $state({});
/**
 * Takes back the last edit that the engine has. Its card stands on the page of the topic until the person leaves it.
 * An edit that ends after the person left keeps its card for the next visit: else nobody could take it back.
 */
export const backs: Record<string, { undo?: Step; why?: string }> = $state({});

/** The draft `key`. While the person has no other name for it, it has the name of now (`title`): another tab can change that one. */
export function draft(key: string, title: () => string) {
  const now = (): Draft => kept[key] ?? { out: [] };
  /** While the engine gets it, the draft is what went out: nothing changes it. */
  const set = (next: Partial<Draft>) => void (kept[key]?.sent || (kept[key] = { ...now(), ...next }));
  return {
    /** The person began it. */
    get on() {
      return !!kept[key];
    },
    get name() {
      return now().name ?? title();
    },
    set name(name: string) {
      set({ name: name === title() ? undefined : name });
    },
    /** The IDs of the things that the person left out. */
    get out() {
      return now().out;
    },
    /** Leave the thing `id` out, or take it back in. */
    turn(id: string) {
      const { out } = now();
      set({ out: out.includes(id) ? out.filter((one) => one !== id) : [...out, id] });
    },
    begin: () => set({}),
    /** The person does not want it, or the engine has it. */
    drop: () => void delete kept[key],
    /** The engine gets it now. This holds also when the page closes and opens again. */
    get sent() {
      return !!kept[key]?.sent;
    },
    /** Why the last `send` failed, also for a page that opened after it. */
    get why() {
      return kept[key]?.why ?? "";
    },
    /** Give the draft to `work`. It goes away when the engine has it, and is there to change again after a failure. `words` gives the reason of a failure. */
    async send(work: () => Promise<unknown>, words: (error: unknown) => string) {
      if (kept[key]?.sent) return;
      kept[key] = { ...now(), sent: true, why: "" };
      try {
        await work();
      } catch (e) {
        kept[key] = { ...now(), sent: false, why: words(e) };
        throw e;
      }
    },
  };
}
