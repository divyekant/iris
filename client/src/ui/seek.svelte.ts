// The search of Find. The list follows each letter: one request at a time, and always the words of
// now. The words stay when the person opens another place, and a page load forgets them.
import { get, own, type Matter } from "../api";
import { beside, FIRST, isQuestion, joined, kept, MOST, steady, topics, wanted, type Hits } from "./find";
import type { Thing } from "./brief";
import { change } from "./motion";
import { nav, pick } from "./nav.svelte.ts";
import { screen } from "./screen.svelte.ts";
import { begin, told } from "./talk";
import { watching } from "./watch.svelte.ts";

/** ms: after this pause, Iris says that nothing was found. Before it, the person still types. */
const PAUSE = 600;

/** `error`: why there is no answer, in words for the person, or null. It is empty when the frame says it. */
type Answer = Hits & { q: string; limit: number; error: string | null; status: number };
const nothing = (q: string, limit = 0): Answer => ({ q, limit, messages: [], error: null, status: 0 });

const any = (a: Hits) => a.messages.length + (a.things?.items.length ?? 0) + (a.jobs?.jobs.length ?? 0) > 0;

class Seek {
  text = $state("");
  question = $derived(isQuestion(this.text));
  #q = $derived(wanted(this.text));
  /** The topics of the person. The list of Find gives them. */
  matters = $state.raw<Matter[]>([]);
  topics = $derived(topics(this.matters, this.#q));
  /** The mails that the list can show, and `beside` of them topics, jobs and things. "Show more" makes it larger. */
  rows = $state(FIRST);
  /** The person made a pause. */
  #calm = $state(true);
  #last = $state.raw(nothing(""));
  /** The last answer that found something. It stays while the person types on, so the list does not go away and come back. */
  #full = $state.raw(nothing(""));
  #timer: ReturnType<typeof setTimeout> | undefined;
  #run: Promise<void> | null = null;

  /** The answer is there for the words of now. */
  #met = $derived(this.#last.q === this.#q);
  /** The rows of the list at the last press on "Show more", from its top. They keep their places (`steady`). */
  stood = $state.raw<string[]>([]);
  /** The first row of the list for the words of now: the newest mail, a topic, a job or a thing. The list can still show older rows. */
  first = $derived.by(() => {
    if (!this.#met) return undefined;
    const all = [...this.#last.messages, ...this.others(this.#last)].map((t) => t.id);
    return this.stood.find((id) => all.includes(id)) ?? all[0];
  });
  /** The person waits for what Iris says now, and Iris knows it. */
  done = $derived(this.#calm && this.#met);
  shown = $derived(any(this.#last) || this.done ? this.#last : this.#full);
  hits = $derived(this.shown.messages.slice(0, this.rows));
  /** What stands beside the mails: the topics, then the jobs and the things. */
  others = (hits: Hits, now?: Date): Thing[] => steady([...this.topics, ...kept(hits, now)], this.stood);
  /** There are more topics, jobs or things than the list shows. */
  #over = $derived(!!this.shown.things?.next || !!this.shown.jobs?.next || this.others(this.shown).length > beside(this.rows));
  /** There are more mails, topics, jobs or things than the list shows, and "Show more" brings them. */
  more = $derived(
    this.shown.messages.length > this.rows ||
      (this.shown.limit <= this.rows && this.shown.limit < MOST && this.shown.messages.length >= this.shown.limit) ||
      (this.rows < MOST && this.#over),
  );
  /** The list is at its end and leaves something out: what it says of that. It can leave out mails, the others, or both. */
  full = $derived.by(() => {
    if (this.more) return "";
    if (this.shown.messages.length < MOST) return this.#over ? "There are more. Add a word to find them." : "";
    return `This list shows ${MOST} mails at most${this.#over ? ", and there are more topics, jobs or things. Add a word to find them." : ". Add a word to find another one."}`;
  });
  failed = $derived(this.#last.error !== null);
  /** Why there is no answer. `half`: the words are not complete, such as "from:" with no name. */
  trouble = $derived(this.done && this.#last.error !== null ? { half: this.#last.status === 400, why: this.#last.error } : null);

  /** The person typed. */
  type(text: string): void {
    this.text = text;
    this.rows = FIRST;
    this.stood = [];
    this.#calm = !text.trim();
    if (this.#calm) this.#last = this.#full = nothing(this.#q);
    clearTimeout(this.#timer);
    if (!this.#calm) this.#timer = setTimeout(() => change(() => (this.#calm = true)), PAUSE);
    void this.read();
  }

  /** The list opens. What came since then can stand at its top. */
  open(): Promise<void> {
    this.stood = [];
    return this.read(true);
  }

  /** Bring the answer for the words of now. It ends when the answer is there. */
  read(again = false): Promise<void> {
    if (again) this.#last = { ...this.#last, limit: -1 };
    return (this.#run ??= this.#follow().finally(() => (this.#run = null)));
  }

  async #follow(): Promise<void> {
    for (;;) {
      const q = this.#q;
      // One more than the list shows, so the list knows that there is more.
      const limit = Math.min(MOST, this.rows + 1);
      if (this.#last.q === q && this.#last.limit >= limit) return;
      let next = nothing(q, limit);
      if (q.trim()) {
        try {
          next = { ...next, ...(await get<Hits>(`search?q=${encodeURIComponent(q)}&open=true&limit=${limit}&things=${beside(this.rows)}`)) };
          if (next.watch) watching.gave[q.trim()] = next.watch;
        } catch (e) {
          next = { ...next, error: own(e), status: (e as { status?: number }).status ?? 0 };
        }
        // After "Show more", what the person sees stays, also when the request fails.
        if (this.stood.length && this.#last.q === q) next = { ...next, ...joined(next, this.#last, this.stood, limit) };
      }
      // An answer for older words shows too: the list follows the hand of the person.
      if (this.text.trim()) change(() => ((this.#last = next), any(next) && (this.#full = next)));
      else return;
    }
  }

  /** Show the next mails, things and jobs, below the rows that the list has now. */
  grow(rows: string[]): Promise<void> {
    this.stood = rows;
    this.rows = Math.min(MOST, this.rows * 4);
    return this.read();
  }
}
export const seek = new Seek();

/** Ask Iris the words of the field. A new question from Find starts a new talk. */
export function askIris(): void {
  const question = seek.text.trim();
  if (!question) return;
  if (!told(question)) begin(question);
  pick("ask");
}

/** Enter: a question gets its answer. Other words open the first thing that they find, and when they find nothing, Iris tries to answer.
 * On the phone, Enter of a search closes the keyboard and does nothing more: the list has the room to show what it found. */
export async function enter(): Promise<void> {
  const { text } = seek;
  if (!text.trim()) return;
  if (seek.question) return askIris();
  if (screen.small) return;
  await seek.read();
  // The person typed on, went away, or the search did not work.
  if (text !== seek.text || nav.place !== "find" || nav.list || seek.failed) return;
  if (seek.first) pick(seek.first);
  else askIris();
}
