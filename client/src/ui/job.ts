// The words of a job (`j-`): what it does now, what it asks, and what happened. Pure functions, so the tests need
// no page. Words of an agent and of a mail are data: the page shows them as text.
import { iris } from "../access.svelte.ts";
import type { JobChangeset, JobDetail, JobEvent, JobWait, ModelSetting } from "../api";
import { daysFrom } from "../format";
import { asks } from "./brief";
import type { Passed } from "./parts/Steps.svelte";
import type { ChipLook } from "./parts/types";
import { ago, clockTime, dueChip } from "./say";

const NAMES: Record<string, string> = { iris: "Iris", "claude-code": "Claude Code", codex: "Codex" };
/** The name of a program that works on a job. The page never names a model. */
export const named = (agent: string | undefined): string => (agent ? (NAMES[agent] ?? agent) : "The agent");

/** Who works on the job, or worked on it last. */
export const doer = (d: JobDetail): string => named(d.session?.agent);
/** Who took this step. For a step of nobody, it is the agent of the step before it: that one goes on. */
function worker(d: JobDetail, e: JobEvent): string {
  const step = d.job.events.slice(0, d.job.events.indexOf(e) + 1).filter((s) => s.by === "agent").at(-1);
  // An old step can have no known agent. Then it is "The agent", and not the one that works now.
  return named(step && d.agents ? d.agents.find((a) => a.at === step.at)?.agent : d.session?.agent);
}

const last = (d: JobDetail): JobEvent => d.job.events[d.job.events.length - 1];
/** The question that waits for the person, or that they answered a moment ago. */
export const question = (d: JobDetail): JobEvent | undefined => (last(d)?.answer !== undefined ? d.job.events.at(-2) : d.job.state === "needs_you" ? last(d) : undefined);
export const asker = (d: JobDetail, q: JobEvent): string => (q.by === "engine" ? "Iris" : worker(d, q));

/**
 * What the job does. `soon`: Iris starts the agent again in a moment. `tries`: that did not work yet, and Iris tries it
 * again. `starts`: the agent has its session, and does not run yet. `new`: nobody worked on it yet.
 * `stopped`: nobody works on it, and nobody will without the person.
 */
export type Phase = "asks" | "starts" | "works" | "soon" | "tries" | "waits" | "ends" | "stopped" | "new" | "done";
// The engine starts the agent in some seconds. After a failure it tries again, first after a minute and later each hour (`retry_wait`).
// So after this time the person must know that the agent did not start.
const START = 120_000;
export function phase({ job, session: s }: JobDetail, now = Date.now()): Phase {
  if (job.state === "needs_you") return "asks";
  if (job.state === "waiting") return "waits";
  if (job.state === "done") return "done";
  if (!s) return "new";
  if (!s.end) return s.state === "starting" ? "starts" : "works";
  // After the end of a wait or an answer, the engine starts the same agent again (`woken` of iris-job). After a "Go on" of the person it starts none.
  const e = job.events[job.events.length - 1];
  if (s.end === "job_state" && (e.by === "engine" || e.answer !== undefined)) {
    if (now - Date.parse(e.at) < START) return "soon";
    // For a comment on a request, the engine tries one time.
    if (e.why !== "comment") return "tries";
  }
  return s.state === "ending" ? "ends" : "stopped";
}

/** The engine starts the agent again after an answer. Without a session, or after one that ended by itself, the person starts it. */
export const resumes = ({ session: s }: JobDetail): boolean => !!s && (!s.end || s.end === "job_state");

/** "Friday, 9:00 AM", as a chip says the day. Midnight is the start of a day and needs no time. */
export function when(value: string, now = new Date()): string {
  const days = daysFrom(value, now);
  const day = days < 0 || days > 6 ? ago(value, now) : (dueChip({ at: value }, now)?.text ?? "");
  const time = clockTime(value);
  const name = days === 0 ? "today" : days === 1 ? "tomorrow" : day;
  return time === "12:00 AM" ? name : `${name}, ${time}`;
}

function why(d: JobDetail): string {
  const s = d.session!;
  const who = doer(d);
  switch (s.end) {
    case "exit": return s.exit ? `${who} stopped with an error.` : `${who} stopped before the job was done.`;
    case "helper_failed": return `${who} stopped with an error.`;
    case "stop": return `${who} was stopped.`;
    case "revoke": return `${who} stopped, because you changed the mail that it can read.`;
    case "time_limit": return `${who} stopped, because it worked for too long.`;
    case "engine": return `${who} stopped, because Iris restarted.`;
    case "launch_failed": return `${who} did not start.`;
    default: return last(d).by === "person" && last(d).answer === undefined ? "You ended the wait." : `${who} did not start again.`;
  }
}

/** The state of the job in one or two sentences. Empty for a question, because the question is the page. */
export function says(d: JobDetail, now = new Date(), halt = false): string {
  const who = doer(d);
  switch (phase(d, now.getTime())) {
    case "asks": return "";
    case "starts": return `${who} starts now.`;
    case "works": return `${who} works on it now.`;
    case "tries": return halt ? `Iris is stopped. ${who} goes on after you press Resume.` : `${who} did not start yet. Iris tries it again.`;
    case "soon": return halt ? `Iris is stopped. ${who} goes on after you press Resume.` : `${who} goes on with it now.`;
    case "ends": return `${who} stops now.`;
    case "new": return "Nobody works on this job yet.";
    case "stopped": return `${why(d)} Nobody works on this job now.`;
    case "done": return d.job.end === "complete" ? "This job is done." : "";
    case "waits": {
      const { thread, until } = d.job.wait!;
      const mail = thread ? d.threads[thread] : undefined;
      if (!thread) return `It waits until ${when(until, now)}.`;
      if (mail && !mail.gone && mail.subject === null) return `It waits for a reply until ${when(until, now)}.`;
      return mail && !mail.gone ? `It waits for a reply in “${mail.subject || "(no subject)"}”, until ${when(until, now)}.` : `It waits for a reply until ${when(until, now)}. The mail is not in your mailbox any more.`;
    }
  }
}

/** The name of a mail that the job reads. The engine gives none if the job cannot read the mail now, because it can be dangerous, or if Iris dropped the thing. */
export const refName = (r: { label: string | null }): string => (r.label === null ? "Mail that Iris does not name" : r.label || "(no subject)");

/** How much of it the job reads: the engine counts only the mails that it can read now. */
export const refMails = (r: { messages: number }): string => (r.messages ? `${r.messages.toLocaleString("en-US")} ${r.messages === 1 ? "mail" : "mails"}` : "No mail that it can read");

/** The mail of a wait, or "". Without a name, the job can read none of the conversation, so the page opens none. */
function mailOf(d: JobDetail, wait: JobWait | undefined): string {
  const mail = wait?.thread ? d.threads[wait.thread] : undefined;
  return mail && !mail.gone && mail.subject !== null ? mail.id : "";
}
/** The mail to read while the job waits for a reply. */
export const reply = (d: JobDetail): string => mailOf(d, d.job.wait);

// A title is short. A question with no short sentence that asks stands under the goal.
const TITLE = 140;
/** The title of the page, and the rest of the question under it. */
export function heading(d: JobDetail): { title: string; rest: string } {
  const q = question(d)?.question?.trim();
  if (!q) return { title: d.job.goal, rest: "" };
  const title = asks(q);
  // The sentence of Iris at the due date is the same for each job, so the goal says which job it is.
  if (question(d)?.by === "engine" || [...title].length > TITLE) return { title: d.job.goal, rest: q };
  return { title, rest: q === title ? "" : q.replace(title, "").trim() };
}

/** Who this is from. `does`: what the person does with the job now, before the engine has it. */
export function line(d: JobDetail, does?: string): string {
  const over = d.job.state === "done" ? d.job.end : does;
  const end = over === "cancel" ? ", ended" : over === "complete" ? ", done" : "";
  const q = question(d);
  if (q && !end) return d.job.state === "needs_you" && does !== "answer" ? `${asker(d, q)} asks about a job` : `${asker(d, q)} asked you`;
  return d.session ? `A job for ${doer(d)}${end}` : `A job${end}`;
}

export function chip(d: JobDetail, now = new Date()): ChipLook | undefined {
  const at = phase(d, now.getTime());
  if (at === "done" || (question(d) && at !== "asks")) return undefined;
  return at === "stopped" ? { text: "Stopped", tone: "late" } : at === "tries" ? { text: "Not started", tone: "late" } : dueChip({ at: d.job.due }, now);
}

const count = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "change" : "changes"}`;
/** How a request of the job stands. The person can answer it while `waits` is above 0. */
export const waits = (c: JobChangeset): number => (c.state === "open" ? (c.actions.proposed ?? 0) + (c.actions.in_review ?? 0) : 0);
type Few = { it: string; they: string; is: (one: string, many: string) => string };
// A rule can also decide a change, so the words do not say who did.
const FATE: [state: string, say: (few: Few) => string][] = [
  ["applied", ({ it }) => `Iris did ${it}.`],
  ["approved", ({ it }) => `Iris does ${it} next.`],
  ["held", ({ it }) => `Iris holds ${it}.`],
  ["denied", ({ they, is }) => `${they} ${is("was", "were")} not allowed.`],
  ["undone", ({ it }) => `Iris took ${it} back.`],
  ["failed", ({ they }) => `${they} did not work.`],
  ["expired", ({ they }) => `${they} got no answer in time.`],
  ["cancelled", ({ they, is }) => `${they} ${is("was", "were")} taken back.`],
];
function fate(c: JobChangeset): string {
  const { replaced: _, ...actions } = c.actions;
  const all = Object.values(actions).reduce((a, b) => a + b, 0);
  const few = (n: number): Few => {
    const is = (one: string, many: string) => (n === 1 ? one : many);
    // One state for all of them needs no number.
    const some = `${n.toLocaleString("en-US")} of them`;
    return n === all ? { it: is("it", "them"), they: is("It", "They"), is } : { it: some, they: some, is };
  };
  const left = waits(c);
  const wait = left ? [`${few(left).they} ${few(left).is("waits", "wait")} for your answer.`] : [];
  return [...wait, ...FATE.flatMap(([state, say]) => (actions[state] ? say(few(actions[state])) : []))].join(" ");
}

type Dated = Passed & { from: number };
function change(d: JobDetail, c: JobChangeset, open: (page: string) => void, now: Date): Dated {
  // The engine names the agent of this version. When it does not know, this is "The agent", and not the one that works now.
  const who = named(c.agent ?? undefined);
  const { replaced: _, ...actions } = c.actions;
  const n = Object.values(actions).reduce((a, b) => a + b, 0);
  // The newest version of a draft is not a request yet, so it has no number.
  const text = c.state === "draft" ? `${who} writes a new version of its request.` : `${who} asked for ${count(n)}. ${fate(c)}`;
  return { from: Date.parse(c.at), at: ago(c.at, now), text, quote: c.why ?? undefined, act: { label: waits(c) ? "Answer it" : "Look at it", act: () => open(c.id) } };
}

function event(d: JobDetail, i: number, open: (page: string) => void, now: Date): Dated {
  const e = d.job.events[i];
  const who = worker(d, e);
  const step = (text: string, quote?: string): Dated => ({ from: Date.parse(e.at), at: ago(e.at, now), text, quote });
  const shown = question(d);
  // The goal is the title of the page, except when the page asks.
  if (!i) return step("You started the job.", heading(d).title === d.job.goal ? undefined : d.job.goal);
  switch (e.state) {
    case "waiting": {
      const mail = mailOf(d, e.wait);
      return { ...step(e.wait?.thread ? `${who} waits for a reply.` : `${who} waits until ${when(e.wait!.until, now)}.`, e.why), ...(mail && { act: { label: "Read the mail", act: () => open(mail) } }) };
    }
    case "needs_you": return step(e.by === "engine" ? "The due date passed, so Iris asked you." : `${who} asked you.`, e === shown ? undefined : e.question);
    case "working":
      if (e.answer !== undefined) return step("You answered.", e === last(d) ? undefined : e.answer);
      if (e.by === "person") return step("You ended the wait.", e.why);
      return step(`${{ reply: "A reply came", time: "The wait was over", comment: "You asked for another version" }[e.why ?? ""] ?? "Iris ended the wait"}, so ${who} goes on.`);
    case "done":
      if (e.by === "agent") return step(`${who} ended the job.`, e.why);
      return step(e.end === "cancel" ? "You ended the job." : "You marked the job as done.", e.why);
  }
}

/** What happened, in order: the moves of the job, and what it asked to change. `open` opens the page of a request or of a mail. */
export function passed(d: JobDetail, open: (page: string) => void, now = new Date()): Passed[] {
  const all = [...d.job.events.map((_, i) => event(d, i, open, now)), ...d.changesets.map((c) => change(d, c, open, now))];
  // The sort keeps the order of two steps of the same time: the move first.
  const out: Dated[] = all.sort((a, b) => a.from - b.from);
  const s = d.session;
  if (phase(d, now.getTime()) === "stopped" && s?.ended && s.end !== "job_state") out.push({ from: 0, at: ago(s.ended, now), text: why(d) });
  return out;
}

/** An amount as it is, with two digits or more: "2.00", "0.014". The engine gives it as text with each digit. A rounded limit could promise less than the job can cost. */
export const dollars = (usd: string): string => Number(usd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false });
/** "0.04 of 0.50 USD", for a job that Iris worked on. The cost has whole cents, and never looks smaller than it is. */
export function spent({ cost }: JobDetail): string {
  if (!cost?.sessions) return "";
  const [sure, unknown] = [Number(cost.cost_usd), Number(cost.unknown_usd)];
  const cents = (usd: number) => (Math.ceil(usd * 100 - 1e-6) / 100).toFixed(2);
  // A call with no answer can cost nothing or its most, and the limit counts its most.
  const used = unknown > 0 ? (sure < 0.01 ? `Up to ${cents(sure + unknown)}` : `${cents(sure)} to ${cents(sure + unknown)}`) : sure > 0 && sure < 0.01 ? "Less than 0.01" : cents(sure);
  return `${used} of ${dollars(cost.limit_usd)} USD`;
}

/** Can Iris do a job itself? It needs a key for the server of its AI. */
export const able = (m: ModelSetting | undefined): boolean => m?.model?.provider === "anthropic" && m.model.has_key;
/** Why Iris cannot do a job itself, or "". */
export const lacks = (m: ModelSetting | undefined): string => {
  if (able(m)) return "";
  if (!m) return "Iris could not read its settings, so it cannot do a job now.";
  return `${m.model?.provider === "local" ? "A local AI cannot do a job yet. " : ""}Iris needs an API key of Anthropic to do a job.`;
};
/** The most that the AI costs when Iris does this job, with what it cost so far. */
export const limit = (d: JobDetail, m: ModelSetting): string => d.cost?.limit_usd ?? m.jobs.limit_usd;
/**
 * The programs that can go on with this job: the last one, or before the first start the one that the person chose. If this
 * browser does not know which one, or if Iris was the last one, it is each program that Iris knows. So the page never picks one
 * for the person.
 */
export const programs = (d: JobDetail, chosen = ""): string[] => {
  const one = d.session ? d.session.agent : chosen;
  return one && one !== "iris" ? [one] : ["claude-code", "codex"];
};
/** The command that starts `program` on this job, for the Terminal of the computer that runs Iris. */
export const command = (d: JobDetail, program: string): string => iris(`job run --agent ${program} ${d.job.id}`);
