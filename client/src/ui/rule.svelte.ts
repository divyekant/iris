// The rules that the person writes in this window. What they typed stays while the window is open, so a look at another page loses nothing.
import type { Rule } from "../api";
import type { Form } from "./rule-form";

/** `base`: the rule that the form started from. Without it, the rule is new. `busy`: the engine writes it now. */
export type Draft = { form: Form; base?: Rule; busy: boolean };
export const drafts: Record<string, Draft> = $state({});

/** The rule that the person wrote a moment ago, for its page. `lost`: the answer did not come, but Iris has the rule. */
export const written: Record<number, { rule: Rule; added: boolean; lost: boolean }> = $state({});
