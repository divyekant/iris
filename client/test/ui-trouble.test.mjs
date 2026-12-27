// The words of the band (client/src/ui/trouble.ts): one band for each state, and never a calm word too early.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { load } from "./mount.mjs";

const { parts, trouble } = await load("/src/ui/trouble.ts");
const { folder } = await load("/src/access.svelte.ts");
const { signIn } = await load("/src/format.ts");
const { SIGN_IN, SIGN_IN_FAILED, SIGN_IN_RETRY, UNREACHABLE } = await load("/src/api.ts");
const NOW = new Date("2026-11-16T10:05:00Z");
const calm = { stopped: false, since: null, live: 0, busy: false, known: true, busyAction: "" };
const say = ({ problem = "", wanted = "", lost = false, mails = 0, ...stop }) => trouble({ problem, wanted, lost, mails, stop: { ...calm, ...stop } }, NOW);
const all = (t) => (t ? `${t.title} ${t.text}` : "");

test("each state has its words and its way out", () => {
  const stopped = { stopped: true, since: "2026-11-16T10:02:00Z" };
  for (const [state, title, fixes] of [
    [{}, undefined, undefined],
    [stopped, /^Iris is stopped since \d+:02 [AP]M\.$/, ["resume"]],
    [{ ...stopped, since: "2026-11-15T10:02:00Z" }, /^Iris is stopped since yesterday, \d+:02 [AP]M\.$/, ["resume"]],
    [{ ...stopped, live: 2 }, /^The stop is not complete\.$/, ["stop", "resume"]],
    [{ ...stopped, busy: true }, /^The stop is not complete\.$/, ["stop", "resume"]],
    [{ known: false, busyAction: "stop", wanted: "stop" }, /^Iris stops now\.$/, []],
    [{ known: false, wanted: "stop" }, /^Iris did not confirm the stop\.$/, ["stop"]],
    [{ known: false, wanted: "stop", problem: UNREACHABLE }, /^Iris did not confirm the stop\.$/, ["stop"]],
    [{ known: false, wanted: "resume" }, /^Iris did not confirm that it runs again\.$/, ["stop", "resume"]],
    [{ ...stopped, known: false, wanted: "resume" }, /^Iris did not confirm that it runs again\.$/, ["stop", "resume"]],
    [{ ...stopped, known: false, wanted: "resume", problem: UNREACHABLE }, /^Iris did not confirm that it runs again\.$/, ["stop", "resume"]],
    [{ ...stopped, known: false, busyAction: "resume", wanted: "resume" }, /^Iris starts again now\.$/, ["stop"]],
    // With no sign-in, each new Stop gets the same refusal, so the way out is the sign-in.
    [{ known: false, wanted: "stop", problem: SIGN_IN }, /^Iris did not confirm the stop\.$/, ["copy"]],
    [{ ...stopped, known: false, wanted: "resume", problem: SIGN_IN }, /^Iris did not confirm that it runs again\.$/, ["copy"]],
    [{ known: false, wanted: "stop", problem: SIGN_IN_RETRY }, /^Iris did not confirm the stop\.$/, ["reload"]],
    [{ known: false }, undefined, undefined],
    [{ ...stopped, known: false }, /^Iris does not know if it is stopped\.$/, ["stop", "check"]],
    [{ known: false, lost: true }, /^Iris does not know if it is stopped\.$/, ["stop", "check"]],
    [{ known: false, lost: true, problem: UNREACHABLE }, /^Iris does not answer\.$/, ["copy"]],
    [{ ...stopped, problem: UNREACHABLE }, /^Iris does not answer\.$/, ["copy"]],
  ]) {
    const t = say(state);
    if (!title) assert.equal(t, null, JSON.stringify(state));
    else assert.match(t.title, title), assert.deepEqual(t.fixes, fixes, JSON.stringify(state));
  }
});

test("the band says that nothing runs only for a complete stop that a read showed", () => {
  // Property: each state of the engine and of the request, together.
  const each = (options) => Object.entries(options).reduce((all, [name, values]) => all.flatMap((a) => values.map((v) => ({ ...a, [name]: v }))), [{}]);
  for (const s of each({ stopped: [true, false], live: [0, 1], busy: [false, true], known: [true, false], busyAction: ["", "stop", "resume"], wanted: ["", "stop", "resume"], lost: [false, true], problem: ["", UNREACHABLE, SIGN_IN, SIGN_IN_FAILED, SIGN_IN_RETRY, "Something new."], mails: [undefined, 0, 1, 3] })) {
    if (s.known && (s.busyAction || s.wanted)) continue;
    const t = say(s);
    if (/No job runs|After Resume/.test(all(t) + (t?.short ?? ""))) assert.ok(s.known && s.stopped && !s.live && !s.busy && !s.problem, JSON.stringify(s));
    // A step with no answer is never silent, whatever else is wrong.
    if (!s.known && s.wanted === "stop") assert.match(t.title, /confirm the stop|stops now|starts again now/);
    if (!s.known && s.wanted === "resume") assert.match(t.title, /confirm that it runs|stops now|starts again now/);
    if (s.problem) assert.ok(t);
    // Without a sign-in nothing else works: the words and the button of the sign-in are there, whatever else is open.
    if (s.problem && s.problem !== UNREACHABLE && !s.busyAction) assert.ok(all(t).trim().endsWith(all(say({ problem: s.problem })).trim()) && String(t.fixes) === String(say({ problem: s.problem }).fixes) && !t.short, JSON.stringify(s));
    // A stop is always possible: each band about work that can run has it, but not while a Stop is on its way.
    if (t && !s.problem && s.busyAction !== "stop" && !(s.known && s.stopped && !s.live && !s.busy)) assert.ok(t.fixes.includes("stop"), JSON.stringify(s));
  }
});

test("the count of the mails is in the words", () => {
  const stopped = { stopped: true, since: "2026-11-16T10:02:00Z" };
  assert.match(all(say({ ...stopped, mails: 1 })), /After Resume, 1 mail leaves in one minute\.$/);
  assert.match(all(say({ ...stopped, mails: 3 })), /After Resume, 3 mails leave in one minute\.$/);
  assert.doesNotMatch(all(say(stopped)), /After Resume/);
  assert.match(all(say({ known: false, wanted: "stop", mails: 3 })), /3 mails can leave/);
  assert.match(all(say({ known: false, wanted: "stop", mails: undefined })), /a mail can leave/);
});

test("each reason of the API has a sentence and a command that exists", () => {
  for (const [problem, command] of [[UNREACHABLE, "iris service install"], [SIGN_IN, "iris open"], [SIGN_IN_FAILED, "iris open"], [SIGN_IN_RETRY, undefined]]) {
    const t = say({ problem });
    assert.notEqual(t.title, problem);
    // A page can show these words with no band, so they have no command: it would not have the folder.
    assert.doesNotMatch(problem, /\biris [a-z]/);
    assert.equal(parts(t.text)[1], command);
  }
  // The person can stop the work also while the engine does not answer.
  assert.equal(parts(say({ problem: UNREACHABLE }).text)[3], "iris stop");
  // Another data folder is in each command, also in the short words of the phone.
  folder("--data '/srv/my mail'");
  const commands = (t) => [t.text, t.short ?? t.text].map((words) => parts(words).filter((_, i) => i % 2));
  for (const [state, ...want] of [[{ problem: UNREACHABLE }, "service install", "stop"], [{ problem: SIGN_IN }, "open"], [{ problem: SIGN_IN_FAILED }, "open"]])
    assert.deepEqual(commands(say(state)), Array(2).fill(want.map((words) => `iris --data '/srv/my mail' ${words}`)));
  for (const wanted of ["stop", "resume"]) assert.ok(parts(say({ known: false, wanted, problem: UNREACHABLE }).text).includes(`iris --data '/srv/my mail' ${wanted}`));
  assert.equal(signIn({ provider: "imap", address: "-a@x.example" }).command, "iris --data '/srv/my mail' account add-imap -- -a@x.example");
  // A folder can have each character.
  folder("--data '/srv/a`b'");
  assert.equal(parts(say({ problem: UNREACHABLE }).text)[1], "iris --data '/srv/a`b' service install");
  folder("");
  // A new reason still shows.
  assert.equal(say({ problem: "Something new." }).title, "Something new.");
});

test("a fault of the page itself has words for the person, and not for a programmer", async () => {
  const { own } = await load("src/api.ts");
  assert.equal(own(new Error("The mail changed.")), "The mail changed.");
  for (const run of [() => undefined.map, () => JSON.parse("{"), () => nothing]) {
    let fault;
    try {
      run();
    } catch (e) {
      fault = e;
    }
    assert.equal(own(fault), "Iris got an answer that this page cannot read.");
  }
});

// Invariant: each command that a page shows goes through `iris(...)`, so it has the folder of this engine (issue 1273).
test("no page has a command of Iris as plain words", () => {
  const src = new URL("../src/", import.meta.url);
  const verbs = "account|sending|mirror|service|open|stop|resume|serve|model|job|policy|backup|undo|review|status";
  const plain = [];
  for (const file of readdirSync(src, { recursive: true }).filter((f) => /\.(ts|svelte)$/.test(f))) {
    const code = readFileSync(new URL(file, src), "utf8").replace(/<!--[^]*?-->|\/\*[^]*?\*\/|^\s*\/\/.*$/gm, "");
    // The start of a string or of a `Command`, or "run iris ..." in a sentence.
    for (const [found] of code.matchAll(new RegExp(`(["'\`]|[Rr]un |with )iris (${verbs})\\b.{0,20}`, "g"))) plain.push(`${file}: ${found}`);
  }
  assert.deepEqual(plain, []);
});
