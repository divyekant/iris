// The things that more than one view shows. Each name has one way to read it (read.ts), so all views share one
// answer and one queue (load.svelte.ts).
import { again, last, live, type Live } from "./load.svelte.ts";
import { READ } from "./read";

const MINUTE = 60_000;
export type Source = keyof typeof READ;
type Answer<K extends Source> = Awaited<ReturnType<(typeof READ)[K]>>;

/** Read one of them for a component, now and each minute. While `every` gives nothing, the component reads nothing. */
export const source = <K extends Source>(name: K, every: number | (() => number | undefined) = MINUTE): Live<Answer<K>> => live<Answer<K>>(name, every, READ[name] as () => Promise<Answer<K>>);

const ALL = Object.keys(READ) as Source[];
/** Read all of them again that a view showed before, for example after an answer of the person. */
export const refresh = (): Promise<unknown> => again(...ALL);
/** The end of `work`, or 5 seconds. So a source that never answers stops nothing. */
export const patient = <T>(work: Promise<T>): Promise<T | undefined> => Promise.race([work, new Promise<undefined>((late) => setTimeout(late, 5000))]);
/** The last answers. One that no view showed is not there. With `before`: only the answers from before this `moment`. */
export const known = (before?: number): { [K in Source]?: Answer<K> } => Object.fromEntries(ALL.map((name) => [name, last(name, before)]));
