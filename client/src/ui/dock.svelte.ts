// What the bar at the bottom of the phone shows. The bar stands outside the page, so it keeps its
// place while a page crosses the screen. The open page takes the seat and gives its answers.
import type { Bar } from "./parts/types";

/** Two steps can act on words of the page: the main step on the `text` of the thing, and Send on the words of the person (`mine`). */
export type Words = "text" | "mine";
export type Seat = {
  readonly bar: Bar | undefined;
  /** What the button of a step says until the person saw the words that it acts on, for example "Read the draft". */
  unread: (words: Words) => string;
  /** Goes on to these words. */
  read: (words: Words, now?: boolean) => void;
};

class Dock {
  seat = $state.raw<Seat | null>(null);
  /** What the person opened in the bar: the field for their words, or the days of Later. It belongs to the page that has the seat. */
  open = $state<"" | "words" | "days">("");

  /** A page takes the seat. The result gives it back, but only while this page still has it. */
  take(seat: Seat): () => void {
    const set = (to: Seat | null) => ((this.seat = to), (this.open = ""));
    set(seat);
    return () => {
      if (this.seat === seat) set(null);
    };
  }

  /** Opens the field. The bar sets it, because the keyboard of a phone opens only when the field gets the focus in the press itself. */
  write: () => void = () => {};

  bar = $derived(this.seat?.bar);
  typed = $derived(!!this.bar?.words?.text.trim());
  /** `places` when no page is open, or when a page has nothing to answer. */
  mode: "places" | "steps" | "field" | "ask" = $derived.by(() => {
    const { ask, words, later, small, no, main } = this.bar ?? {};
    if (ask) return "ask";
    if (words) return this.open === "words" ? "field" : "steps";
    return later || small?.length || no || main ? "steps" : "places";
  });
  /** The words of the person have a line of their own above the answers: the way into the field, or the step that sends the words. */
  line = $derived(this.mode === "steps" && !!this.bar?.main && !!this.bar.words && (this.typed || !this.bar.words.open));
  /** The room that the bar takes from the end of a page, in px. */
  room = $derived(this.mode === "field" ? 320 : this.mode === "ask" ? 240 : 112 + (this.line ? 64 : 0) + (this.mode === "steps" && this.bar?.tell ? 32 : 0));
}
export const dock = new Dock();
