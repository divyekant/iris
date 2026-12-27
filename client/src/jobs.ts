// Words for the jobs of the agents (card R4-09): the state of a job and each
// step of its timeline, as plain sentences. Pure functions, so the tests need
// no DOM. Text from an agent or from mail is data: the view shows it as text.
import { get, post, type Job, type JobDetail, type JobPage, type JobSession } from "./api";

const ENDED: Record<NonNullable<JobSession["end"]>, string> = {
  exit: "ended",
  stop: "was stopped",
  revoke: "ended because its access was taken back",
  job_state: "ended when the job changed state",
  time_limit: "ended at its time limit",
  engine: "ended when the engine stopped",
  launch_failed: "did not start",
  helper_failed: "failed in its sandbox helper",
};

/**
 * The state of a working job on its page (issue 742), from its newest session.
 * `said` replaces the words of `now`. `ended` tells how the last session ended. `run` is the command that starts a
 * new session, with the agent of the last session (claude-code when the job had none). An ending session is still
 * live, and the engine refuses a new one, so it gives no `run`.
 * A job that does not work, or whose session starts or runs, gives null: `now` is true for it.
 */
export function agent(d: Pick<JobDetail, "job" | "session">): { said: string; ended?: string; run?: string } | null {
  const s = d.session;
  if (d.job.state !== "working" || s?.state === "starting" || s?.state === "running") return null;
  const said = "No agent works on it now.";
  if (s?.state === "ending") return { said, ended: `The last session (${s.id}, ${s.agent}) stops now. When it has stopped, you can start an agent again.` };
  const run = `iris job run --agent ${s?.agent ?? "claude-code"} ${d.job.id}`;
  if (!s || !s.end) return { said, run };
  const code = s.end === "exit" && s.exit !== null && s.exit !== 0 ? ` with exit code ${s.exit}` : "";
  return { said, ended: `The last session (${s.id}, ${s.agent}) ${ENDED[s.end]}${code}.`, run };
}

/**
 * The words of a working job of a list when no agent works on it (issue 791), from the session that the page gives.
 * Null when an agent works on it, when the job does not work, or when the engine gave no session for it.
 */
export function idle(page: Pick<JobPage, "sessions">, job: Job): { said: string; ended?: string } | null {
  const sessions = page.sessions;
  if (!sessions || !Object.hasOwn(sessions, job.id)) return null;
  const a = agent({ job: { ...job, events: [] }, session: sessions[job.id] });
  return a && { said: a.said, ended: a.ended };
}

/** A thing of a list, with the day until which the person set it aside. */
export type Aside = { away?: string };
/** The things of a list, each with its day of `away`. An older engine gives no `away`. */
export const aside = <T extends { id: string }>(things: T[], away: Record<string, string> = {}): (T & Aside)[] =>
  things.map((thing) => (Object.hasOwn(away, thing.id) ? { ...thing, away: away[thing.id] } : thing));

/** A working job that no agent works on now, with the words of `idle`. `session`: the last one of the job. */
export type Idle = { job: Job & Aside; said: string; ended?: string; session?: string };

/** The working jobs that no agent works on now (issue 791), for the brief: each page of working jobs. */
export async function loadIdle(): Promise<Idle[]> {
  const out: Idle[] = [];
  let next: string | null = null;
  do {
    const page: JobPage = await get<JobPage>(`jobs?state=working&limit=200${next ? `&after=${encodeURIComponent(next)}` : ""}`);
    for (const job of aside(page.jobs, page.away)) {
      const i = job.state === "working" ? idle(page, job) : null;
      if (i) out.push({ job, ...i, session: page.sessions?.[job.id]?.id });
    }
    next = page.next;
  } while (next);
  return out;
}

/** Change the goal and the due date of an open job (decision D25). The answer is the job page again. */
export async function editJob(id: string, goal: string, due: string | null): Promise<JobDetail> {
  await post<Job>(`jobs/${encodeURIComponent(id)}/edit`, { goal, due });
  return loadJob(id);
}

/**
 * A job document from the engine. A response with no job (a body that the client
 * cannot read, for example a stream that stopped) is an error with no status, as a
 * lost answer: a write before it can have committed.
 */
async function detailOf(answer: Promise<JobDetail | null>): Promise<JobDetail> {
  const d = await answer;
  if (!d || typeof d.job?.id !== "string") throw new Error("The engine gave no job.");
  return d;
}

/** End the job `id` (issue 322): `complete` (done) or `cancel`. The answer is the job, as `loadJob` gives it. */
export function endJob(id: string, end: "complete" | "cancel"): Promise<JobDetail> {
  return detailOf(post<JobDetail>(`jobs/${encodeURIComponent(id)}/finish`, { end }));
}

/** Iris works on the job from now on. `usd` is the most that the page said, so it is the limit also when the usual limit changed since then. */
export const startIris = (id: string, usd: string, unstarted?: true): Promise<JobDetail | null> => post(`jobs/${id}/run`, { agent: "iris", limit_usd: usd, unstarted });

/** End the wait of job `id` early (issue 959), for the job that the person saw: `events` is the number of its events then. The answer is the job, as `loadJob` gives it. */
export function wakeJob(id: string, events: number): Promise<JobDetail> {
  return detailOf(post<JobDetail>(`jobs/${encodeURIComponent(id)}/wake`, { events }));
}

/** The job page of `id`, read again: for example after a change whose answer did not come. */
function loadJob(id: string): Promise<JobDetail> {
  return detailOf(get<JobDetail>(`jobs/${encodeURIComponent(id)}`));
}

/** True when two due dates name the same instant, or both are empty. */
export function sameDue(a: string | null | undefined, b: string | null | undefined): boolean {
  return a && b ? Date.parse(a) === Date.parse(b) : !a && !b;
}

/** Add a thread to the scope of a job. `messages` are the IDs of the preview that the person saw: a change gives 409. */
export function addThread(id: string, thread: string, messages: string[]): Promise<JobDetail> {
  return post<JobDetail>(`jobs/${encodeURIComponent(id)}/scope`, { thread, messages });
}

/** Take a thread or an item out of the scope of a job. The engine ends the open session of the job. */
export function removeRef(id: string, ref: string): Promise<JobDetail> {
  return post<JobDetail>(`jobs/${encodeURIComponent(id)}/scope/remove`, { ref });
}

/** The jobs whose agent asks you a question now (card R5-05), the newest question first (`updated` of the job, not its ID). */
export async function loadQuestions(): Promise<(Job & Aside)[]> {
  // The API pages by job ID, so the newest question can be on any page: read each page.
  let jobs: (Job & Aside)[] = [];
  let next: string | null = null;
  do {
    const page: JobPage = await get<JobPage>(`jobs?state=needs_you&limit=200${next ? `&after=${encodeURIComponent(next)}` : ""}`);
    jobs = jobs.concat(aside(page.jobs, page.away));
    next = page.next;
  } while (next);
  return jobs.filter((j) => j.state === "needs_you" && j.question).sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
}

/** Your answer to the question of a job (card R5-05). The engine starts a new session of the job with it. */
export function answerJob(job: Pick<Job, "id" | "question" | "updated">, answer: string): Promise<JobDetail> {
  // The question and the time that the person saw: the engine refuses (409) an answer to an older question.
  return detailOf(post<JobDetail>(`jobs/${encodeURIComponent(job.id)}/answer`, { answer, question: job.question, updated: job.updated }));
}
