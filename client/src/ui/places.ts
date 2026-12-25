// Which component draws which list and which page. A view adds its lines here.
import type { Component } from "svelte";
import Activity from "./places/Activity.svelte";
import ActivityHistory from "./places/ActivityHistory.svelte";
import ActivityJobs from "./places/ActivityJobs.svelte";
import ActivityOutbox from "./places/ActivityOutbox.svelte";
import Ask from "./places/Ask.svelte";
import Brief from "./places/Brief.svelte";
import Change from "./places/Change.svelte";
import Did from "./places/Did.svelte";
import Find from "./places/Find.svelte";
import Seek from "./places/Seek.svelte";
import Watch from "./places/Watch.svelte";
import Write from "./places/Write.svelte";

/** The lists: "find" is the main list of Find, and "find/todo" is its list "To do". */
export const LISTS: Record<string, Component | undefined> = {
  brief: Brief,
  find: Find,
  activity: Activity,
  "activity/jobs": ActivityJobs,
  "activity/outbox": ActivityOutbox,
  "activity/history": ActivityHistory,
};

/** What stands on the bar of the phone while a list shows, such as the field of Find. */
export const FEET: Record<string, Component | undefined> = {
  find: Seek,
};

/** The pages: the first pattern that fits the page word of the address wins. A component gets that word as `id`, if it asks for it. */
export const PAGES: [RegExp, Component<{ id: string }> | Component][] = [
  [/^ask$/, Ask],
  [/^cs-/, Change],
  [/^l-/, Did],
  [/^w-/, Watch],
  [/^write/, Write as Component<{ id: string }>],
];
