// Which component draws which list and which page. A view adds its lines here.
import type { Component } from "svelte";
import Activity from "./places/Activity.svelte";
import ActivityDecided from "./places/ActivityDecided.svelte";
import ActivityHistory from "./places/ActivityHistory.svelte";
import ActivityJobs from "./places/ActivityJobs.svelte";
import ActivityOutbox from "./places/ActivityOutbox.svelte";
import Find from "./places/Find.svelte";
import Held from "./places/Held.svelte";
import Seek from "./places/Seek.svelte";
import Shelves from "./places/Shelves.svelte";
import TopicPage from "./places/TopicPage.svelte";
import Topics from "./places/Topics.svelte";
import RecordPage from "./places/RecordPage.svelte";
import Records from "./places/Records.svelte";
import TypePage from "./places/TypePage.svelte";
import MailPage from "./places/MailPage.svelte";
import Brief from "./places/Brief.svelte";
import Ask from "./places/Ask.svelte";
import Bundle from "./places/Bundle.svelte";
import Change from "./places/Change.svelte";
import Job from "./places/Job.svelte";
import JobEdit from "./places/JobEdit.svelte";
import JobMail from "./places/JobMail.svelte";
import JobStart from "./places/JobStart.svelte";
import Check from "./places/Check.svelte";
import Did from "./places/Did.svelte";
import Outgoing from "./places/Outgoing.svelte";
import Slow from "./places/Slow.svelte";
import Watch from "./places/Watch.svelte";
import Write from "./places/Write.svelte";
import Handled from "./places/Handled.svelte";
import Hidden from "./places/Hidden.svelte";
import Ignored from "./places/Ignored.svelte";
import NoticePage from "./places/NoticePage.svelte";
import Person from "./places/Person.svelte";
import Read from "./places/Read.svelte";
import Signal from "./places/Signal.svelte";
import Settings from "./places/Settings.svelte";
import Mode from "./places/settings/Mode.svelte";
import Model from "./places/settings/Model.svelte";
import EditRule from "./places/settings/EditRule.svelte";
import Rule from "./places/settings/Rule.svelte";
import Rules from "./places/settings/Rules.svelte";
import Suggested from "./places/settings/Suggested.svelte";
import Zone from "./places/settings/Zone.svelte";
import Account from "./places/settings/Account.svelte";
import Accounts from "./places/settings/Accounts.svelte";
import AddAccount from "./places/settings/AddAccount.svelte";
import Measures from "./places/settings/Measures.svelte";
import Todo from "./places/Todo.svelte";

/** The lists: "find" is the main list of Find, and "find/todo" is its list "To do". */
export const LISTS: Record<string, Component | undefined> = {
  brief: Brief,
  find: Find,
  "find/todo": Shelves,
  "find/conversations": Shelves,
  "find/alerts": Shelves,
  "find/reading": Shelves,
  activity: Activity,
  "activity/jobs": ActivityJobs,
  "activity/outbox": ActivityOutbox,
  "activity/decided": ActivityDecided,
  "activity/history": ActivityHistory,
  "find/topics": Topics,
  "find/records": Records,
  settings: Settings,
};

/** What stands on the bar of the phone while a list shows, such as the field of Find. */
export const FEET: Record<string, Component | undefined> = {
  find: Seek,
};

/** The pages: the first pattern that fits the page word of the address wins. A component gets that word as `id`, if it asks for it. */
export const PAGES: [RegExp, Component<{ id: string }> | Component][] = [
  [/^held$/, Held],
  [/^g-/, TopicPage],
  [/^type\//, TypePage],
  [/^r-/, RecordPage],
  [/^m-/, MailPage],
  [/^ask$/, Ask],
  [/^cs-/, Change],
  [/^j-/, Job],
  [/^edit\/j-/, JobEdit],
  [/^reads\/j-/, JobMail],
  [/^(?:job\/new|give\/)/, JobStart],
  [/^l-/, Did],
  [/^slow$/, Slow],
  [/^w-/, Watch],
  [/^write/, Write as Component<{ id: string }>],
  [/^d-/, Outgoing as Component<{ id: string }>],
  [/^check$/, Check],
  [/^handled$/, Handled],
  [/^hidden$/, Hidden],
  [/^bundle\//, Bundle],
  [/^[cv]-/, Todo],
  [/^f-/, Read],
  [/^n-/, NoticePage],
  [/^p-/, Person],
  [/^s-/, Signal],
  [/^mode$/, Mode],
  [/^rules$/, Rules],
  [/^rule\/\d+$/, Rule],
  [/^rule\/(?:new|\d+\/edit)$/, EditRule],
  [/^suggested\/\d+$/, Suggested],
  [/^zone$/, Zone],
  [/^ignored$/, Ignored],
  [/^accounts$/, Accounts],
  [/^account\/new$/, AddAccount],
  [/^account\/\d+$/, Account],
  [/^model$/, Model],
  [/^measures$/, Measures],
];
