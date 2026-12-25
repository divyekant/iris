// Which component draws which list. A view adds its line here.
import type { Component } from "svelte";

/** The lists: "find" is the main list of Find, and "find/todo" is its list "To do". */
export const LISTS: Record<string, Component> = {};
