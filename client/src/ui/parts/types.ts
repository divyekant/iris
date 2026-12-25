// What a view gives to the shared parts.
import type { IconName } from "../icons";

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
  /** `go`: the next step, at most one on a page. `danger`: a step with no way back. */
  tone?: "go" | "danger";
  icon?: IconName;
  /** The step needs words or a choice first. It shows as an outline, and `act` says what is missing. */
  off?: boolean;
  /** The words while the step runs. A second press does nothing. */
  busy?: string;
};
