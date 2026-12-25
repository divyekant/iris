// What a view gives to the shared parts. A view describes its page as data, and the desktop and
// the phone each draw it in their own way.
import type { Snippet } from "svelte";
import type { IconName } from "../icons";
import type { Reply } from "../reply.svelte.ts";

/** The mark in front of a row: the letters of a sender, or an icon. */
export type FaceLook = {
  text?: string;
  icon?: IconName;
  /** A square is a thing or a company. A circle is a person. */
  square?: boolean;
  /** `new`: a person that you do not know. `fix`: trouble that you can solve. */
  tone?: "new" | "fix";
};

/** The word at the end of a row. Yellow (`late`) is only for late or trouble, and `soon` is for today. */
export type ChipLook = { text: string; tone?: "plain" | "soon" | "late" | "bad" };

/** One step that the person can do. */
export type Step = {
  /** The words say what the press does. */
  label: string;
  act: () => void;
  /** The step is a page outside Iris: the browser opens it, and `act` does nothing. */
  href?: string;
  /** `go`: the next step, at most one on a page. `danger`: a step with no way back. */
  tone?: "go" | "danger";
  icon?: IconName;
  /** The step needs words or a choice first. It shows as an outline, and `act` says what is missing. */
  off?: boolean;
  /** The step needs no engine, such as "Copy". So it stays violet while Iris does not answer. */
  local?: boolean;
  /** The words while the step runs. A second press does nothing. */
  busy?: string;
};

/** What a push of a row does on the phone. A step can give a promise: the row stays away until it ends, and comes back when it is still in the list. */
export type Push = {
  /** To the right. Without it, the row says that it needs an answer. The row stays away until the promise ends. */
  done?: () => unknown;
  /** To the left: back tomorrow. */
  later?: () => unknown;
};

/** One line of a menu, with a few quiet words at its end. In More, `menu` is another menu that takes the place of this one. */
export type Item = { label: string; act?: () => void; menu?: Snippet<[close: () => void]>; note?: string; chip?: ChipLook };

/** The field for the words of the person. */
export type Words = {
  /** What the field asks for while it is empty, for example "Reply to Dana". */
  hint: string;
  /** The words. A view gives a getter and a setter, so that they stay when the page closes. */
  text: string;
  /** Sends the words. The label is "Send" for a mail. */
  send: Step;
  /** The words are one short text, such as a question: Enter sends them, and Shift with Enter starts a line. */
  enter?: boolean;
  /** What the field says after a press on Send with no words: "Write your reply first." */
  empty: string;
  /** What the words are: "Your reply to Dana". */
  title: string;
  /** Who wrote them, when it was not the person: "Iris wrote this for you". */
  by?: string;
  /** The way back to the words before. It stands beside `by`. */
  undo?: Step;
  /** The line above the words: who gets them, or the fields for people. */
  top?: string | Snippet;
  /** The button of the phone that opens the field, such as "Reply". With no button, a line that looks like the field opens it. */
  open?: { label: string; icon: IconName };
  /** What to check before Send, such as a day that Iris chose. */
  check?: string;
  /** Why the last step failed. */
  wrong?: string;
  /** A mail (`replyTo`): the field shows the people, the files and the help of Iris in place of `top` and `tools`. */
  reply?: Reply;
  /** Small buttons under the words, such as Attach, and the files. */
  tools?: Snippet;
};

/** The answers of one page. The desktop shows them under the page, the phone in its bar. */
export type Bar = {
  /** Brings the thing back on a day (`YYYY-MM-DD`). */
  later?: { act: (day: string) => void; due?: string };
  /** The seldom steps beside Later. */
  small?: Step[];
  words?: Words;
  /** Done, or No. It stands at the left of the main step. */
  no?: Step;
  /** The main step, at the right end. */
  main?: Step;
  /** The words that the main step acts on are long, such as a mail to approve: the phone brings the person to the end of them first, with a button that says this ("Read on"). They have the attribute `data-read="text"`. */
  read?: string;
  /** One line that says what the next press does. */
  tell?: string;
  /** A question of Iris before a step with no way back. It takes the place of the steps. */
  ask?: { title: string; text?: string; no: Step; yes: Step };
};
