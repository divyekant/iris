// Which component draws which list and which page. A view adds its lines here.
import type { Component } from "svelte";
import Settings from "./places/Settings.svelte";
import Account from "./places/settings/Account.svelte";
import Accounts from "./places/settings/Accounts.svelte";
import AddAccount from "./places/settings/AddAccount.svelte";
import Measures from "./places/settings/Measures.svelte";
import Mode from "./places/settings/Mode.svelte";
import Model from "./places/settings/Model.svelte";
import Rule from "./places/settings/Rule.svelte";
import Rules from "./places/settings/Rules.svelte";
import Suggested from "./places/settings/Suggested.svelte";
import Zone from "./places/settings/Zone.svelte";

/** The lists: "find" is the main list of Find, and "find/todo" is its list "To do". */
export const LISTS: Record<string, Component> = {
  settings: Settings,
};

/** The pages: the first pattern that fits the page word of the address wins. A component gets that word as `id`, if it asks for it. */
export const PAGES: [RegExp, Component<{ id: string }> | Component][] = [
  [/^mode$/, Mode],
  [/^rules$/, Rules],
  [/^rule\/\d+$/, Rule],
  [/^suggested\/\d+$/, Suggested],
  [/^accounts$/, Accounts],
  [/^account\/new$/, AddAccount],
  [/^account\/\d+$/, Account],
  [/^zone$/, Zone],
  [/^model$/, Model],
  [/^measures$/, Measures],
];
