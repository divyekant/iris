// Which component draws which list and which page. A view adds its lines here.
import type { Component } from "svelte";
import Settings from "./places/Settings.svelte";
import Mode from "./places/settings/Mode.svelte";
import Zone from "./places/settings/Zone.svelte";

/** The lists: "find" is the main list of Find, and "find/todo" is its list "To do". */
export const LISTS: Record<string, Component> = {
  settings: Settings,
};

/** The pages: the first pattern that fits the page word of the address wins. A component gets that word as `id`, if it asks for it. */
export const PAGES: [RegExp, Component<{ id: string }> | Component][] = [
  [/^mode$/, Mode],
  [/^zone$/, Zone],
];
