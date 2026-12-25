// The search of Find. The list follows each letter: one request at a time, and always the words of
// now. The words stay when the person opens another place, and a page load forgets them.
import { get, own, type Matter } from "../api";
import { isQuestion, topics, wanted, type Hits } from "./find";
import { change } from "./motion";
import { nav, pick } from "./nav.svelte.ts";
import { screen } from "./screen.svelte.ts";
import { begin, told } from "./talk";
import { watching } from "./watch.svelte.ts";

/** How many mails the list shows first, and how many the engine gives at most. */
const FIRST = 12;
export const MOST = 200;
/** ms: after this pause, Iris says that nothing was found. Before it, the person still types. */
const PAUSE = 600;

/** `error`: why there is no answer, in words for the person, or null. It is empty when the frame says it. */
type Answer = Required<Hits> & { q: string; limit: number; error: string | null; status: number };
const nothing = (q: string, limit = 0): Answer => ({ q, limit, messages: [], hostile: [], watch: null, error: null, status: 0 });

class Seek {
  text = $state("");
  question = $derived(isQuestion(this.text));
  #q = $derived(wanted(this.text));
  /** The topics of the person. The list of Find gives them. */
  matters = $state.raw<Matter[]>([]);
  topics = $derived(topics(this.matters, this.#q));
  /** The mails that the list can show. "Show more" makes it larger. */
  rows = $state(FIRST);
  /** The person made a pause. */
  #calm = $state(true);
  #last = $state.raw(nothing(""));
  /** The last answer with mails. It stays while the person types on, so the list does not go away and come back. */
  #full = $state.raw(nothing(""));
  #timer: ReturnType<typeof setTimeout> | undefined;
  #run: Promise<void> | null = null;

  /** The answer is there for the words of now. */
  #met = $derived(this.#last.q === this.#q);
  /** The newest mail for the words of now. The list can still show older mails. */
  first = $derived(this.#met ? this.#last.messages[0]?.id : undefined);
  /** The person waits for what Iris says now, and Iris knows it. */
  done = $derived(this.#calm && this.#met);
  #shown = $derived(this.#last.messages.length || this.done ? this.#last : this.#full);
  hits = $derived(this.#shown.messages.slice(0, this.rows));
  hostile = $derived(new Set(this.#shown.hostile));
  /** There are more mails than the list shows. */
  more = $derived(this.#shown.messages.length > this.rows || (this.#shown.limit <= this.rows && this.#shown.limit < MOST && this.#shown.messages.length >= this.#shown.limit));
  /** The engine has more mails than it gives. */
  full = $derived(!this.more && this.#shown.messages.length >= MOST);
  failed = $derived(this.#last.error !== null);
  /** Why there is no answer. `half`: the words are not complete, such as "from:" with no name. */
  trouble = $derived(this.done && this.#last.error !== null ? { half: this.#last.status === 400, why: this.#last.error } : null);

  /** The person typed. */
  type(text: string): void {
    this.text = text;
    this.rows = FIRST;
    this.#calm = !text.trim();
    if (this.#calm) this.#last = this.#full = nothing(this.#q);
    clearTimeout(this.#timer);
    if (!this.#calm) this.#timer = setTimeout(() => change(() => (this.#calm = true)), PAUSE);
    void this.read();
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
          next = { ...next, ...(await get<Hits>(`search?q=${encodeURIComponent(q)}&open=true&limit=${limit}`)) };
          if (next.watch) watching.gave[q.trim()] = next.watch;
        } catch (e) {
          next = { ...next, error: own(e), status: (e as { status?: number }).status ?? 0 };
        }
      }
      // An answer for older words shows too: the list follows the hand of the person.
      if (this.text.trim()) change(() => ((this.#last = next), next.messages.length && (this.#full = next)));
      else return;
    }
  }

  /** Show the next mails. */
  grow(): Promise<void> {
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
  const first = seek.first ?? seek.topics[0]?.id;
  if (first) pick(first);
  else askIris();
}
