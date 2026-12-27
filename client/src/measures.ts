// The measures of the manifesto, "How we measure Iris" (card R5-12). The engine
// computes them on this machine (GET /api/measures). Nothing leaves the machine.
// Each request of the web client while the person is active sends a day (header
// x-iris-day, in api.ts): the engine counts a day of use, and a mail view as an open. A poll
// of a tab that nobody uses sends no day, so it is not a day of use. The engine counts on the
// day of the owner, and gives that day as `today`. The date of the browser can be another one.
import { iris } from "./access.svelte.ts";

/** The time after the last input of the person in which a request counts as use. */
export const ACTIVE_MS = 5 * 60_000;
let input = -Infinity;

/** Note an input of the person: the load of the page, a key, a pointer, a focus or a visible tab. */
export function noteInput(now = Date.now()) {
  input = now;
}

/** True when the person gave an input in the last ACTIVE_MS. */
export function active(now = Date.now()): boolean {
  return now - input <= ACTIVE_MS;
}

if (typeof addEventListener === "function" && typeof document !== "undefined") {
  noteInput();
  for (const name of ["pointerdown", "keydown", "wheel", "touchstart", "focus"]) addEventListener(name, () => noteInput(), { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && noteInput());
}

export type Measures = {
  /** Today in the time zone of the owner. */
  today: string;
  days: { day: string; opens: number }[];
  /** `null` before the first brief. Each field is `null` when the store is older than the measure. */
  first_brief: { connect: string | null; brief: string | null; seconds: number | null } | null;
  /**
   * Each account. An account with no check has `checked: null` and `complete: false`.
   * `skipped`: the messages that changed during the check, so the check did not compare them.
   * `stopped`: an error stopped the check.
   */
  mirror: { account: string; checked: string | null; differences: number | null; complete: boolean; skipped: number | null; stopped: boolean }[];
  memory: { rss_kib: number | null; messages: number };
  approvals: { decided: number; approved: number };
  undo: { applied: number; undone: number };
  /**
   * `sent`: the sends that Iris checked for hostile mail at the send. A send from before that check (migration 59)
   * counts in neither field (issue 1059). `unreviewed_after_hostile`: sends that a rule approved, not a person,
   * after hostile mail in the thread.
   */
  sends: { sent: number; unreviewed_after_hostile: number };
};

/** met: meets its target. missed: misses it. flat: no fixed target. none: no data yet. */
type Tone = "met" | "missed" | "flat" | "none";
export type Row = { name: string; value: string; detail: string; tone: Tone };
type Bar = { day: string; opens: number | null };

/** The number of days that the page shows. */
const SPAN = 14;
const MAX_RSS_KIB = 50 * 1024;
const MAX_FIRST_BRIEF = 600;
const TARGET_MESSAGES = 100_000;

/** The date of the browser, YYYY-MM-DD, for the header. A view uses `today` of the measures. */
export function localDay(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** The last SPAN days, the oldest first. A day with no use has `opens: null`. */
export function bars(m: Measures): Bar[] {
  const opens = new Map(m.days.map((d) => [d.day, d.opens]));
  // A date has no zone, so UTC counts the days back: no change of the clock makes a day longer there.
  const last = Date.parse(m.today);
  return Array.from({ length: SPAN }, (_, i) => {
    const day = new Date(last - (SPAN - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return { day, opens: opens.get(day) ?? null };
  });
}

/** The days of the window since the first use: Iris cannot be used before its first day. */
export function since(m: Measures, shown: Bar[]): Bar[] {
  const first = m.days.reduce((a, d) => (d.day < a ? d.day : a), shown[shown.length - 1].day);
  return shown.filter((b) => b.day >= first);
}

const num = (n: number) => n.toLocaleString("en-US");
const percent = (part: number, all: number) => `${Math.round((part / all) * 100)}%`;
const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
/** "3 Nov". A date with no time is a local day. */
function shortDay(value: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(+value.slice(0, 4), +value.slice(5, 7) - 1, +value.slice(8)) : new Date(value);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** One row for each measure other than the opens, in the order of the manifesto. `day` writes a date. */
export function rows(m: Measures, day = shortDay): Row[] {
  const window = since(m, bars(m));
  const used = window.filter((b) => b.opens !== null).length;
  const brief = m.first_brief;
  // The target is met only when each account has a complete check with no difference.
  const checks = m.mirror.filter((c) => c.checked !== null) as (Measures["mirror"][number] & { checked: string })[];
  const unchecked = m.mirror.length - checks.length;
  const differences = checks.reduce((a, c) => a + (c.differences ?? 0), 0);
  const skipped = checks.reduce((a, c) => a + (c.skipped ?? 0), 0);
  const skippers = checks.filter((c) => c.skipped).length;
  // A check that is not complete for a cause that the API does not name counts as stopped.
  const stopped = checks.some((c) => c.stopped || c.differences === null || (!c.complete && !c.skipped));
  const oldest = checks.reduce((a, c) => (c.checked < a ? c.checked : a), checks[0]?.checked ?? "");
  const rss = m.memory.rss_kib;
  const { decided, approved } = m.approvals;
  const { applied, undone } = m.undo;
  const { sent, unreviewed_after_hostile: unreviewed } = m.sends;
  return [
    m.days.length === 0
      ? { name: "Days you used Iris", value: "Not yet", detail: "Target: each day.", tone: "none" }
      : {
          name: "Days you used Iris",
          value: `${num(used)} of ${num(window.length)}`,
          detail: `In the last ${plural(window.length, "day", "days")}. Target: each day.`,
          tone: used === window.length ? "met" : "missed",
        },
    brief?.seconds != null && brief.connect
      ? {
          name: "Time to the first brief",
          value: brief.seconds < 60 ? "Under 1 min" : `${num(Math.ceil(brief.seconds / 60))} min`,
          detail: `From the connect step on ${day(brief.connect)}. Target: 10 minutes or less.`,
          tone: brief.seconds <= MAX_FIRST_BRIEF ? "met" : "missed",
        }
      : brief
        ? { name: "Time to the first brief", value: "Not known", detail: "Your Iris data is older than this measure. Target: 10 minutes or less.", tone: "none" }
        : { name: "Time to the first brief", value: "Not yet", detail: "Iris measures it at the first brief. Target: 10 minutes or less.", tone: "none" },
    checks.length === 0
      ? { name: "Differences from Gmail", value: "Not yet", detail: `Run ${iris("mirror verify")} to compare the mirror with Gmail. Target: zero.`, tone: "none" }
      : {
          name: "Differences from Gmail",
          value: num(differences),
          detail: `${unchecked ? `${plural(unchecked, "account has", "accounts have")} no check yet. ` : ""}${stopped ? "A check stopped before its end. " : ""}${skipped ? `${skippers === 1 ? "A check" : `${skippers} checks`} skipped ${plural(skipped, "message", "messages")} that changed during the check. ` : ""}${checks.length === 1 ? "Last check" : `Last checks of ${checks.length} accounts, the oldest`} on ${day(oldest)}. Target: zero.`,
          tone: differences > 0 ? "missed" : stopped || skipped || unchecked ? "flat" : "met",
        },
    rss === null
      ? { name: "Memory of the engine", value: "Not known", detail: "The system did not give the memory of the engine. Target: 50 MB or less with 100,000 messages.", tone: "none" }
      : {
          name: "Memory of the engine",
          value: `${num(Math.round(rss / 1024))} MB`,
          detail: `With ${plural(m.memory.messages, "message", "messages")}. Target: 50 MB or less with 100,000.`,
          // The target is for 100,000 messages: under 50 MB with more meets it, over 50 MB with fewer misses it.
          tone: rss <= MAX_RSS_KIB ? (m.memory.messages >= TARGET_MESSAGES ? "met" : "flat") : m.memory.messages <= TARGET_MESSAGES ? "missed" : "flat",
        },
    decided === 0
      ? { name: "Changes you approved as proposed", value: "Not yet", detail: "You have no decision on a proposed change yet. Higher is better.", tone: "none" }
      : { name: "Changes you approved as proposed", value: `${num(approved)} of ${num(decided)}`, detail: `${percent(approved, decided)}. Higher is better.`, tone: "flat" },
    applied === 0
      ? { name: "Changes that you undid", value: "Not yet", detail: "Iris has applied no change yet. Lower is better.", tone: "none" }
      : { name: "Changes that you undid", value: `${num(undone)} of ${num(applied)}`, detail: `${percent(undone, applied)}. Lower is better.`, tone: "flat" },
    sent === 0
      ? { name: "Sends without review after hostile mail", value: "Not yet", detail: "No send that Iris checked for hostile mail yet. Target: zero.", tone: "none" }
      : { name: "Sends without review after hostile mail", value: num(unreviewed), detail: `Of ${plural(sent, "send", "sends")} that Iris checked for hostile mail. Target: zero.`, tone: unreviewed > 0 ? "missed" : "met" },
  ];
}

/** The opening sentence: the opens of today, then the measures that have a target. */
export function lead(m: Measures): { opens: number; text: string } {
  const opens = m.days.find((d) => d.day === m.today)?.opens ?? 0;
  const all = rows(m);
  const missed = all.filter((r) => r.tone === "missed");
  const targets = all.filter((r) => r.tone === "met" || r.tone === "missed").length;
  const text =
    targets === 0
      ? ""
      : missed.length === 0
        ? "Each measure with a target meets it."
        : missed.length === 1
          ? `One measure misses its target: ${missed[0].name}.`
          : `${num(missed.length)} measures miss their target.`;
  return { opens, text };
}

/** The opens of the days of use in the window, as "1.6 a day". */
export function average(m: Measures): { perDay: string; days: number } {
  const used = bars(m).filter((b) => b.opens !== null) as { day: string; opens: number }[];
  const sum = used.reduce((a, b) => a + b.opens, 0);
  return { perDay: used.length ? (sum / used.length).toLocaleString("en-US", { maximumFractionDigits: 1 }) : "0", days: used.length };
}
