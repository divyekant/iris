// One thing and the topic that holds it, for the page of the thing. The engine says if the thing can join a topic.
import { get, own, post, type Item, type Matter, type MatterView } from "../api";
import { hold, unhold } from "./hold.svelte.ts";
import { live, type Live } from "./load.svelte.ts";
import { open } from "./nav.svelte.ts";
import { tell } from "./notice.svelte.ts";
import type { Fact } from "./parts/Facts.svelte";
import { refresh, source } from "./sources";
import { failed } from "./topic";

export type Joining = {
  /** The thing is in no topic, and the engine says that it can join one. */
  readonly can: boolean;
  /** The topics of the person. */
  readonly topics: Matter[];
  /** Why the topics are not there. */
  readonly error: string;
  /** The way to the topic that holds the thing, for `Facts`. */
  readonly facts: Fact[];
  add(topic: Matter): void;
  /** Make a new topic with this name, and put the thing in it. It waits 5 seconds for Undo. */
  make(name: string): void;
};

/** One change of the topic of the thing. */
type Step = {
  /** It gives the topic of the engine after the change. */
  work: () => Promise<MatterView>;
  /** The thing of now says that the engine did it. An answer can get lost. */
  did: () => boolean | Promise<boolean>;
  /** `sure`: the engine answered this request. Without that, another tab can have made the same change, and then Undo would take that one back. */
  done: (sure: boolean) => void;
  /** It completes "Iris does not know if it ...". */
  what: string;
};

/** The new topic that waits for a thing, by the ID of the thing. It goes on when the page of the thing closes. */
const making: Record<string, string> = $state({});
/** The things whose topic the engine gets now. This and `unsure` hold for each page of the thing, also for one that opens later. */
const busy: Record<string, boolean> = $state({});
/** The things for which nobody knows if the last change arrived, each with its way to look again. A second change before that could come on top of the first. */
const unsure: Record<string, (quiet?: boolean) => void> = $state({});
let presses = 0;
const MINUTE = 60_000;
const AGAIN = 10_000;

/** Call it while the page of the item `id` starts. */
export function joining(id: string): Joining {
  const item = live<Item>(`items/${id}`, MINUTE);
  // Another tab can take the thing out of a topic. A read that failed goes again soon, because nothing on the page says so.
  const free: Live<{ joinable: boolean }> = live(`items/${id}/joinable`, () => (free.data ? MINUTE : AGAIN));
  const list = source("matters");
  const topics = $derived(list.data?.confirmed ?? []);
  /** No change of the topic of this thing waits, runs or has an open end. */
  const rests = () => !busy[id] && !making[id] && !unsure[id];
  // Nothing on the page says that the end is open, when the person closed the notice. So the page looks too.
  $effect(() => {
    const look = unsure[id];
    if (!look) return;
    const clock = setInterval(() => look(true), AGAIN);
    return () => clearInterval(clock);
  });

  async function run(step: Step) {
    if (busy[id] || unsure[id]) return;
    busy[id] = true;
    let error: unknown;
    let since = item.since;
    try {
      // The answer says if the topic has the thing now. A read after it can fail, and then the page would show the old topic.
      await item.write(async () => {
        since = item.since;
        const { matter } = await step.work();
        return { ...(item.data as Item), matter: matter.items.includes(id) ? matter.id : null };
      });
    } catch (e) {
      error = e;
    }
    await end(step, item.since !== since, error);
  }
  /** Say how the step ended. While nobody knows it, no change goes out. `fresh`: the thing here is from after the change. A `quiet` look says nothing when the end is still open. */
  async function end(step: Step, fresh: boolean, error?: unknown, quiet = false, close = () => {}) {
    // A 4xx is an answer of the engine: it did nothing. Another tab can have done the same, and then this one has no Undo.
    // After a 5xx nobody knows: the engine can have the change, and fail at its answer.
    const { status = 0 } = (error ?? {}) as { status?: number };
    const refused = status >= 400 && status < 500;
    let did: boolean | undefined = !error;
    // The answer got lost. `write` reads the thing after a failure. When that read fails too, the end stays open.
    if (error && !refused)
      try {
        did = fresh ? await step.did() : undefined;
      } catch {
        did = undefined;
      }
    const about = item.data?.title;
    // Undo can come before the last two answers.
    delete busy[id];
    delete unsure[id];
    void free.again();
    void refresh();
    if (did === undefined) {
      const shut = quiet ? close : tell({ text: `Iris does not know if it ${step.what}.`, about, bad: true, step: { label: "Look again", act: () => unsure[id]?.() } });
      unsure[id] = async (quiet) => {
        if (busy[id]) return;
        busy[id] = true;
        const { since } = item;
        await item.again();
        await end(step, item.since !== since, error, quiet, shut);
      };
      return;
    }
    close();
    if (did) return step.done(!error);
    tell({ text: status ? failed(error, step.what) : "Iris did not save this.", about, bad: true, step: { label: "Try again", act: () => void run(step) } });
  }

  const inside = (topic: string) => item.data?.matter === topic;
  const added = (name: string, back?: () => void) => tell({ text: `Added to “${name}”`, about: item.data?.title, undo: back });

  return {
    get can() {
      return rests() && !!item.data && !item.data.matter && !!free.data?.joinable;
    },
    get topics() {
      return topics;
    },
    get error() {
      return list.data ? "" : list.error || (list.ready ? own(undefined) : "");
    },
    get facts() {
      const topic = item.data?.matter;
      if (making[id] && !topic) return [{ name: "Topic", value: making[id] }];
      return topic ? [{ name: "Topic", value: topics.find((m) => m.id === topic)?.title ?? "Your topic", act: () => open(topic) }] : [];
    },
    add(topic) {
      if (!rests()) return;
      // Undo changes only this topic. The thing can be in another one by now.
      const out = { work: () => post<MatterView>(`matters/${topic.id}/edit`, { remove: [id] }), did: () => !inside(topic.id), done: () => tell({ text: `Taken out of “${topic.title}”`, about: item.data?.title }), what: "took it out" };
      void run({ work: () => post<MatterView>(`matters/${topic.id}/edit`, { add: [id] }), did: () => inside(topic.id), done: (sure) => added(topic.title, sure ? () => void run(out) : undefined), what: "added it" });
    },
    make(name) {
      if (!rests()) return;
      // A topic that went out cannot go away with Undo: another tab can use it by then. So it waits, and Undo sends nothing.
      const key = `make/${id}/${++presses}`;
      making[id] = name;
      const close = added(name, () => (unhold(key), delete making[id]));
      const step: Step = {
        work: () => post<MatterView>("matters", { title: name, items: [id] }),
        did: async () => !!item.data?.matter && (await get<MatterView>(`matters/${item.data.matter}`)).matter.title === name,
        // The notice of the press goes away with its Undo. This one says that the engine has the topic.
        done: () => void added(name),
        what: "made this topic",
      };
      const send = () => (close(), run(step).finally(() => delete making[id]));
      void hold(key, send, () => "");
    },
  };
}
