// The page of a job (client/src/ui/places/Job.svelte) in headless Chromium, with the small engine of ui-job-engine.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { until } from "./ui-change-engine.mjs";
import { engine, GOAL, job, QUESTION, session } from "./ui-job-engine.mjs";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base } = await serve("ui-job-page");
const HOUR = 3_600_000;

async function start(options, rules, to = "brief/j-150") {
  const page = await browser.newPage(options);
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  // The test moves the clock: the 5 seconds of Undo and the reads of the page.
  await page.clock.install();
  const at = await engine(page, rules);
  await page.goto(`${base}#/${to}`);
  await page.locator("main h1").waitFor();
  return { page, at, sent: (end) => at.calls.filter(([path]) => path === end).map(([, body]) => body) };
}
const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });
const card = (page) => page.locator(".result");
const says = (page, text) => page.locator("main").getByText(text).first().waitFor();
const field = (page) => page.locator("main textarea, .dock textarea, textarea").first();
const row = (page) => page.locator(".list [data-k='r:j-150']");
/** The page reads again and again, so the time goes on in small steps until it says this. */
async function comes(page, text) {
  const it = page.locator("main").getByText(text).first();
  for (let i = 0; i < 40 && !(await it.isVisible()); i++) (await page.clock.runFor(500), await new Promise((r) => setTimeout(r, 25)));
  await it.waitFor();
}
async function more(page, name) {
  await button(page, "More").first().click();
  await page.locator(".menu").getByRole("button", { name }).click();
}
async function end(page) {
  assert.deepEqual(page.errors, []);
  await page.close();
}

test("an option is the answer: it goes out after 5 seconds, with the question that the person saw", async () => {
  const doc = job();
  const { page, at, sent } = await start(DESKTOP, { doc });
  await says(page, "Do you want one year or two?");
  await button(page, "Two years").click();
  await says(page, "You answered");
  await row(page).getByText("You answered").waitFor();
  await page.clock.runFor(4000);
  assert.equal(at.calls.length, 0);
  await button(page, "Undo").click();
  await row(page).getByText(GOAL).waitFor();
  await page.clock.runFor(10_000);
  assert.equal(at.calls.length, 0, "Undo keeps the answer here.");
  await button(page, "One year").click();
  await page.clock.runFor(5500);
  await until(() => sent("answer").length);
  assert.deepEqual(sent("answer"), [{ answer: "One year", question: QUESTION, updated: doc.job.updated }]);
  await comes(page, "Claude Code goes on with it now.");
  assert.equal(await card(page).getByRole("button").count(), 0, "The engine has no way back.");
  at.start();
  await comes(page, "Claude Code works on it now.");
  await end(page);
});

test("own words: they come back when they do not go out, and a new question is not answered with them", async () => {
  const { page, at, sent } = await start(DESKTOP);
  await field(page).fill("Two years, but only with a way out after one.");
  // The agent asks another question while the person writes.
  at.move({ state: "needs_you", by: "agent", question: "Is the budget of 48,000 USD right?" });
  await comes(page, "The question changed");
  await says(page, "Is the budget of 48,000 USD right?");
  assert.equal(await field(page).inputValue(), "Two years, but only with a way out after one.");
  // The words are for the old question, so they go out only after the person said that they fit the new one.
  await button(page, "Answer").click({ force: true });
  await page.clock.runFor(6000);
  assert.equal(sent("answer").length, 0);
  await button(page, "Keep my words").click();
  await button(page, "Answer").click();
  // The job goes on without the person, so the engine refuses the answer.
  at.move({ state: "working", by: "engine" });
  await page.clock.runFor(5500);
  await until(() => sent("answer").length);
  await comes(page, "The job does not ask this any more.");
  assert.equal(at.doc.job.events.some((e) => e.answer), false);
  await end(page);
});

test("an answer that got lost: the page reads the job again, and says it only when the engine does not have it", async () => {
  const { page, at, sent } = await start(DESKTOP, { fail: ({ sends }) => (sends ? "lost" : 0) });
  await button(page, "One year").click();
  await page.clock.runFor(5500);
  await until(() => sent("answer").length);
  await comes(page, "goes on with it now.");
  assert.equal(await page.getByText("That did not work").count(), 0);
  assert.equal(at.doc.job.events.at(-1).answer, "One year");
  await end(page);
  const other = await start(DESKTOP, { fail: ({ sends }) => (sends ? "down" : 0) });
  await field(other.page).fill("One year.");
  await button(other.page, "Answer").click();
  await comes(other.page, "That did not work");
  assert.equal(await field(other.page).inputValue(), "One year.", "The words are not lost.");
  await end(other.page);
});

test("the due date passed: go on, or end the job after a question", async () => {
  const { page, at, sent } = await start(DESKTOP, { doc: job("needs_you", { by: "engine", due: new Date(Date.now() - HOUR).toISOString(), question: "The due date passed. Answer to go on, or end the job." }) });
  await says(page, GOAL);
  await says(page, "Iris asks about a job");
  await button(page, "End the job").click();
  await says(page, "End this job?");
  await button(page, "Keep it").click();
  await button(page, "End the job").click();
  await button(page, "End it").click();
  await says(page, "You ended this job");
  await page.clock.runFor(4000);
  assert.equal(at.calls.length, 0);
  await page.clock.runFor(1500);
  await until(() => sent("finish").length);
  assert.deepEqual(sent("finish"), [{ end: "cancel" }]);
  await comes(page, "The job stopped, and Iris deletes its copy of the mail.");
  assert.equal(await button(page, "More").count(), 0, "Nothing is left to do with it.");
  await end(page);
});

test("a job that got what the person wanted: they mark it as done", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const { page, at, sent } = await start(options, { doc: job("working", { session: session({ end: "exit", exit: 1 }) }) });
    await more(page, /^Mark as done/);
    await page.getByText("Mark this job as done?").waitFor();
    await button(page, "It is done").click();
    await says(page, "You marked this job as done");
    await page.clock.runFor(4000);
    assert.equal(at.calls.length, 0, "Undo is there for 5 seconds.");
    await page.clock.runFor(1500);
    await until(() => sent("finish").length);
    assert.deepEqual(sent("finish"), [{ end: "complete" }]);
    await end(page);
  }
});

test("a job that waits: the way to its mail, and to go on without the reply", async () => {
  // The program of the person does not start by itself.
  const mine = await start(DESKTOP, { doc: job("waiting") });
  await says(mine.page, /It waits for a reply in “Renewal for 2027”/);
  await button(mine.page, "Go on without the reply").click();
  await card(mine.page).getByText("Then you choose who goes on with the job.").waitFor();
  await button(mine.page, "Undo").click();
  await button(mine.page, "Go on without the reply").waitFor();
  await mine.page.clock.runFor(6000);
  assert.equal(mine.sent("wake").length, 0, "Undo keeps the wait.");
  await button(mine.page, "Go on without the reply").click();
  await mine.page.clock.runFor(5100);
  await until(() => mine.sent("wake").length);
  assert.deepEqual(mine.sent("wake"), [{ events: 4 }]);
  await comes(mine.page, "You ended the wait. Nobody works on this job now.");
  assert.equal(mine.sent("run").length, 0);
  await end(mine.page);
  // The page starts nobody by itself, also not Iris on its own job. The next step is one press away, with its price.
  const own = await start(PHONE, { doc: job("waiting", { session: session({ agent: "iris" }), agents: [] }) });
  await own.page.getByText("This ends the wait. Then you choose who goes on with the job.").waitFor();
  await button(own.page, "Go on without the reply").click();
  await comes(own.page, "You ended the wait. Nobody works on this job now.");
  await own.page.getByText("If Iris does it, the AI costs you at most 0.50 USD.").waitFor();
  assert.equal(own.sent("run").length, 0);
  await button(own.page, "Let Iris do it").click();
  await comes(own.page, "Iris works on it now.");
  await button(own.page, /^Renewal for 2027/).click();
  await own.page.waitForURL(/m-3000/);
  await end(own.page);
});

test("nobody worked on the job and Iris has no key: after the answer, the page still says how to start it", async () => {
  const { page, at } = await start(DESKTOP, { doc: job("needs_you", { session: null, agents: [] }), model: null });
  await button(page, "One year").click();
  await says(page, "You answered");
  assert.equal(await page.getByText("Start it by command").count(), 0, "The answer can still come back.");
  await page.clock.runFor(5500);
  await until(() => at.calls.length);
  // This browser does not know which program the person chose, so there is a command for each one.
  await comes(page, "iris job run --agent claude-code j-150");
  await comes(page, "iris job run --agent codex j-150");
  await says(page, "Iris needs an API key of Anthropic to do a job.");
  assert.equal(await page.getByRole("button", { name: "Copy the command for Codex" }).count(), 1);
  assert.deepEqual(await misfits(page), []);
  await says(page, "You answered");
  await end(page);
});

test("a job that stopped: Iris can do it with a key, a program can do it by command", async () => {
  const doc = () => job("working", { session: session({ end: "exit", exit: 1 }) });
  const { page, sent } = await start(DESKTOP, { doc: doc() });
  await says(page, "Claude Code stopped with an error. Nobody works on this job now.");
  await says(page, "Stopped");
  assert.equal(await page.getByText("If Iris does it, the AI costs you at most 0.50 USD.").count(), 1);
  await more(page, "Run it by command");
  await says(page, "iris job run --agent claude-code j-150");
  await button(page, "Let Iris do it").click();
  await comes(page, "Iris works on it now.");
  // The price that the page said is the limit, also when the usual limit changed since then.
  assert.deepEqual([sent("limit"), sent("run")], [[], [{ agent: "iris", limit_usd: "0.500000" }]]);
  await end(page);
  const none = await start(DESKTOP, { doc: doc(), model: null });
  await comes(none.page, "iris job run --agent claude-code j-150");
  assert.equal(await button(none.page, "Let Iris do it").count(), 0, "Iris has no key.");
  await button(none.page, "Add a key in Settings").click();
  await none.page.waitForURL(/#\/settings\/model/);
  await end(none.page);
  const halt = await start(DESKTOP, { doc: doc(), stopped: true });
  await comes(halt.page, "Iris is stopped, so no job can start.");
  assert.equal(await button(halt.page, "Let Iris do it").count(), 0);
  await end(halt.page);
});

test("a start that the engine refuses gives its reason and the way to try again", async () => {
  const { page } = await start(DESKTOP, { doc: job("working", { session: session({ end: "exit", exit: 1 }) }), fail: ({ path }) => (path.endsWith("/run") ? 409 : 0) });
  await button(page, "Let Iris do it").click();
  await comes(page, "Fault of the test.");
  await button(page, "Let Iris do it").waitFor();
  await end(page);
});

test("a finished job shows what happened and asks nothing. A job that is gone says so", async () => {
  const { page } = await start(DESKTOP, { doc: job("done", { why: "Dana signed the contract for two years.", scope: [] }) });
  await says(page, "This job is done.");
  await says(page, "Dana signed the contract for two years.");
  assert.equal(await page.locator("main textarea").count(), 0);
  await end(page);
  // Its edit and the choice of its mail say the same.
  for (const to of ["brief/j-150", "activity/jobs/edit/j-150", "activity/jobs/reads/j-150"]) {
    const gone = await start(DESKTOP, { doc: null }, to);
    await says(gone.page, "Iris does not have this job.");
    await says(gone.page, "It is not here any more, or its address is wrong.");
    assert.equal(await gone.page.getByText(/not found/i).count(), 0);
    await end(gone.page);
  }
});

test("no answer from the engine: the page keeps the job, and takes no decision", async () => {
  let down = false;
  const { page, at } = await start(DESKTOP, { fail: ({ path }) => (down && path === "jobs/j-150" ? "down" : 0) });
  down = true;
  await comes(page, /Iris does not answer, so you cannot decide now/);
  assert.equal(await button(page, "Two years").count(), 0);
  down = false;
  await button(page, "Try again").click();
  await button(page, "Two years").waitFor();
  assert.equal(at.calls.length, 0);
  await end(page);
});

test("words of an agent are text, and each state fits a small phone", async () => {
  const long = "Unbreakable".repeat(12);
  for (const doc of [job("needs_you", { question: `<img src=x onerror=alert(1)> ${long}?`, options: ["W".repeat(24), "M".repeat(24)] }), job("waiting", { goal: long }), job("working", { session: null, agents: [], goal: `${long} <b>x</b>` })]) {
    const { page } = await start({ ...PHONE, viewport: { width: 320, height: 568 } }, { doc, model: null });
    assert.equal(await page.locator("main img[src=x], main h1 b").count(), 0);
    assert.deepEqual(await misfits(page), []);
    await end(page);
  }
});

test("a question that changes in the 5 seconds: the words come back, and ask before they answer the new one", async () => {
  const { page, at, sent } = await start(DESKTOP);
  await field(page).fill("Two years.");
  await button(page, "Answer").click();
  at.move({ state: "needs_you", by: "agent", question: "Is the budget of 48,000 USD right?" });
  await page.clock.runFor(5500);
  await until(() => sent("answer").length);
  await comes(page, "The job does not ask this any more.");
  await comes(page, "The question changed");
  assert.equal(await field(page).inputValue(), "Two years.");
  await button(page, "Answer").click({ force: true });
  await page.clock.runFor(6000);
  assert.equal(sent("answer").length, 1);
  await end(page);
});

test("a start whose answer nobody can read: the page reads the job, and stays", async () => {
  const { page } = await start(DESKTOP, { doc: job("working", { session: null, agents: [] }), fail: ({ path }) => (path.endsWith("/run") ? "cut" : 0) });
  await button(page, "Let Iris do it").click();
  await comes(page, "Iris works on it now.");
  await end(page);
});

test("a job opens its edit", async () => {
  const { page } = await start(DESKTOP);
  await more(page, /Edit the job/);
  await page.waitForFunction(() => location.hash.endsWith("/edit/j-150"));
  await end(page);
});

test("a start that the engine refuses says why, and the next press tries it again", async () => {
  let refuses = true;
  const { page } = await start(DESKTOP, { doc: job("working", { session: session({ end: "exit", exit: 1 }) }), fail: ({ path }) => (refuses && path.endsWith("/run") ? 409 : 0) });
  await button(page, "Let Iris do it").click();
  await comes(page, "Fault of the test.");
  refuses = false;
  await button(page, "Let Iris do it").click();
  await comes(page, "Iris works on it now.");
  assert.equal(await page.getByText("Fault of the test.").count(), 0);
  await end(page);
});

test("Iris starts after 5 seconds, also when the person leaves the page, and not after Undo", async () => {
  const { page, sent } = await start(DESKTOP, { doc: job("working", { session: session({ end: "exit", exit: 1 }) }) });
  await button(page, "Let Iris do it").click();
  await card(page).getByText("Iris starts in 5 seconds.").waitFor();
  await button(page, "Undo").click();
  await page.clock.runFor(6000);
  assert.equal(sent("run").length, 0);
  await button(page, "Let Iris do it").click();
  await card(page).waitFor();
  await page.evaluate(() => (location.hash = "#/settings"));
  await page.clock.runFor(6000);
  await until(() => sent("run").length);
  assert.deepEqual(sent("run"), [{ agent: "iris", limit_usd: "0.500000" }]);
  await end(page);
});

test("a start whose answer nobody can read, and no read after it: the page says no start", async () => {
  let down = false;
  const { page } = await start(DESKTOP, {
    doc: job("working", { session: session({ end: "exit", exit: 1 }) }),
    fail: ({ path, sends }) => (path.endsWith("/run") ? ((down = true), "cut") : down && !sends && path === "jobs/j-150" ? 500 : 0),
  });
  await button(page, "Let Iris do it").click();
  await comes(page, "That did not work");
  assert.equal(await page.getByText("Iris works on it now.").count(), 0);
  down = false;
  await comes(page, "Iris works on it now.");
  assert.equal(await page.getByText("That did not work").count(), 0);
  await end(page);
});

test("a lost answer of the engine to a step that it did: the page goes on as if the answer came", async () => {
  // The end of a wait, and then the start of Iris. Each of the two answers gets lost.
  for (const way of ["lost", "late", "cut"]) {
    const { page, sent } = await start(DESKTOP, { doc: job("waiting", { session: session({ agent: "iris" }), agents: [] }), fail: ({ sends }) => (sends ? way : 0) });
    await button(page, "Go on without the reply").click();
    await comes(page, "You ended the wait. Nobody works on this job now.");
    await button(page, "Let Iris do it").click();
    await comes(page, "Iris works on it now.");
    assert.deepEqual([sent("wake").length, sent("run").length], [1, 1]);
    assert.equal(await page.getByText(/did not/).count(), 0);
    await end(page);
  }
  // Own words: they are with the job, so the field for the next question is empty.
  for (const way of ["lost", "late"]) {
    const { page, at, sent } = await start(DESKTOP, { fail: ({ sends }) => (sends ? way : 0) });
    await field(page).fill("Two years.");
    await button(page, "Answer").click();
    await page.clock.runFor(5500);
    await until(() => sent("answer").length);
    await comes(page, "goes on with it now.");
    at.move({ state: "needs_you", by: "agent", question: "Which day fits you?" });
    await comes(page, "Which day fits you?");
    assert.equal(await field(page).inputValue(), "");
    await end(page);
  }
});

test("a step with no answer, and another tab did something else: the page does not say that its step worked", async () => {
  const other = {
    // The other tab says that the job is done, and this one wants to end it.
    finish: (at) => at.move({ state: "done", by: "person", end: "complete" }),
    // The other tab started Iris at another price.
    run: (at) => (at.start("iris"), (at.doc = { ...at.doc, cost: { ...at.doc.cost, limit_usd: "9" } })),
  };
  for (const [path, act] of Object.entries(other)) {
    const { page, at } = await start(DESKTOP, { doc: job("working", { session: session({ end: "exit", exit: 1 }) }), fail: (call) => (call.path.endsWith(`/${path}`) ? (act(call.at), "down") : 0) });
    if (path === "run") await button(page, "Let Iris do it").click();
    else {
      await more(page, /End the job/);
      await button(page, "End it").click();
    }
    await comes(page, "That did not work");
    assert.equal(at.calls.length, 0);
    await end(page);
  }
});

test("a thing that Iris dropped opens the mail that the job reads, and a mail that is gone opens nothing", async () => {
  const scope = [{ id: "c-7", kind: "item", label: "Sign the contract", messages: 2, newest: "m-3000" }, { id: "c-8", kind: "item", label: null, messages: 1, newest: "m-3000" }, { id: "c-9", kind: "item", label: null, messages: 0, newest: null }, { id: "t-3000", kind: "thread", label: "Renewal", messages: 6, newest: "m-3001" }];
  const { page } = await start(DESKTOP, { doc: job("needs_you", { scope }) });
  const rows = page.locator("section").filter({ hasText: "Mail that it reads" });
  await rows.waitFor();
  assert.equal(await rows.getByRole("button").count(), 3, "Nothing opens for the last one.");
  await rows.getByText("Mail that Iris does not name").last().waitFor();
  await rows.getByText("No mail that it can read").waitFor();
  // The thing, its mail, and the newest mail of a conversation.
  for (const [n, to] of ["c-7", "m-3000", "m-3001"].entries()) {
    await rows.getByRole("button").nth(n).click();
    await page.waitForFunction((to) => location.hash.endsWith(`/${to}`), to);
    await page.goBack();
    await rows.waitFor();
  }
  await end(page);
});

test("a new question comes before the lists read again: its row waits for the person", async () => {
  const { page, at } = await start(DESKTOP, { doc: job(), fail: ({ path, at }) => void (path === "jobs" && at.next?.()) });
  await button(page, "One year").click();
  // The agent asks again at once, so no list ever shows the job without a question.
  at.next = () => at.calls.length && ((at.next = undefined), at.move({ state: "needs_you", by: "agent", question: "Which start date?" }));
  await page.clock.runFor(5500);
  await until(() => at.calls.length && !at.next);
  await says(page, "Which start date?");
  await row(page).getByText("Which start date?").waitFor();
  assert.equal(await row(page).getByText("You answered").count(), 0);
  await end(page);
});

test("a link to the job opens before the lists come: a new question after the answer still waits in the brief", async () => {
  let late = true;
  const { page, at } = await start(DESKTOP, { doc: job(), fail: ({ path }) => (path === "jobs" && late ? 503 : 0) });
  await button(page, "One year").click();
  await page.clock.runFor(5500);
  await until(() => at.calls.length);
  at.move({ state: "needs_you", by: "agent", question: "Which start date?" });
  await comes(page, "Which start date?");
  late = false;
  await page.clock.runFor(61_000);
  await row(page).getByText("Which start date?").waitFor();
  assert.equal(await row(page).getByText("You answered").count(), 0);
  await end(page);
});

test("the notice of the old question stays in a list that does not load: a new question waits in the brief all the same", async () => {
  const { page, at } = await start(DESKTOP, { doc: job() });
  let down = false;
  const notice = { id: "n-9", rule: null, rule_name: null, title: "Iris", text: QUESTION, created: "2026-11-16T14:12:00Z", message: null, job: "j-150" };
  await page.route("**/api/notices?**", (route) => (down ? route.fulfill({ status: 503, json: { error: "Fault of the test." } }) : route.fulfill({ json: { count: 1, notices: [notice], next: null } })));
  await page.reload();
  await row(page).waitFor();
  await button(page, "One year").click();
  down = true;
  await page.clock.runFor(5500);
  await until(() => at.calls.length);
  await comes(page, "goes on with it now.");
  at.move({ state: "needs_you", by: "agent", question: "Which start date?" });
  await page.evaluate(() => (location.hash = "#/brief"));
  await page.clock.runFor(61_000);
  await row(page).getByText("Which start date?").waitFor();
  assert.equal(await row(page).getByText("You answered").count(), 0);
  await end(page);
});

test("the list of the questions does not load after the answer: the notice of a new question wakes the row", async () => {
  let down = false;
  const { page, at } = await start(DESKTOP, { doc: job(), fail: ({ path, sends }) => (down && !sends && path === "jobs" ? 503 : 0) });
  let notices = [];
  await page.route("**/api/notices?**", (route) => route.fulfill({ json: { count: notices.length, notices, next: null } }));
  await page.reload();
  await row(page).waitFor();
  down = true;
  await button(page, "One year").click();
  await page.clock.runFor(5500);
  await until(() => at.calls.length);
  await row(page).getByText("You answered").waitFor();
  notices = [{ id: "n-9", rule: null, rule_name: null, title: "Iris", text: "Which start date?", created: "2026-11-16T14:12:00Z", message: null, job: "j-150" }];
  at.move({ state: "needs_you", by: "agent", question: "Which start date?" });
  await comes(page, "Which start date?");
  await page.clock.runFor(61_000);
  await row(page).getByText("You answered").waitFor({ state: "detached" });
  await row(page).waitFor();
  await end(page);
});

test("the agent does not start after the answer: the page says so when the time is over, with no change of the job", async () => {
  const answered = job("needs_you");
  answered.job = { ...answered.job, state: "working", question: null, events: [...answered.job.events, { at: new Date().toISOString(), state: "working", by: "person", answer: "One year" }] };
  const { page } = await start(DESKTOP, { doc: answered });
  await says(page, "Claude Code goes on with it now.");
  await page.clock.runFor(125_000);
  await says(page, "Claude Code did not start yet. Iris tries it again.");
  await end(page);
});

test("the words at the field say who goes on after the answer", async () => {
  const due = { by: "engine", question: "The due date passed. Answer to go on, or end the job." };
  for (const [rest, words] of [
    [{}, "Claude Code goes on with your answer. It asks you before it sends a mail."],
    [{ ...due, session: null, agents: [] }, "After your answer, you start the job."],
    // A program that ended by itself does not start again.
    [{ ...due, session: session({ end: "exit", exit: 0 }) }, "After your answer, you start the job."],
  ]) {
    const { page } = await start(DESKTOP, { doc: job("needs_you", rest) });
    await page.getByText(words).waitFor();
    assert.equal(await page.getByText("again before it sends").count(), 0);
    await end(page);
  }
});
