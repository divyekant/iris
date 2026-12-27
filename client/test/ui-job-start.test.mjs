// Start a job and give a thing to Iris (client/src/ui/places/JobStart.svelte) in headless Chromium, with the small engine
// of ui-job-engine.mjs. The thing and its mails are those of the fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { until } from "./ui-change-engine.mjs";
import { engine } from "./ui-job-engine.mjs";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base } = await serve("ui-job-start");
// A Monday, one day before the date of c-311.
const NOW = new Date("2026-11-16T09:05:00Z");

async function start(options, rules, where = "job/new", now = NOW) {
  const page = await browser.newPage({ ...options, timezoneId: "UTC" });
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.clock.install({ time: now });
  const at = await engine(page, { doc: null, ...rules });
  await page.goto(`${base}#/brief/${where}`);
  await page.getByRole("heading", { level: 1, name: "New job" }).waitFor();
  return { page, at, paths: () => at.calls.map(([path]) => path) };
}
const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });
const says = (page, text) => page.locator("main").getByText(text).first().waitFor();
const goal = (page) => page.getByLabel("What should get done?");
const works = (page, name) => page.getByRole("heading", { level: 1, name }).waitFor();
async function end(page) {
  assert.deepEqual(page.errors, []);
  await page.close();
}

test("a new job: the person sees it at once, and Iris works on it", async () => {
  const { page, at, paths } = await start(DESKTOP);
  await button(page, "Start the job").click({ force: true });
  assert.deepEqual(paths(), [], "A job needs a goal.");
  await says(page, "It starts at once. The AI costs you at most 0.50 USD.");
  await goal(page).fill("Book a dentist on Friday, in the morning.");
  // The day in the words is no date until the person says so.
  await says(page, "“Friday” in your words sets no date.");
  await says(page, "No date");
  await button(page, "Due on Friday, November 20").click();
  assert.equal(await page.getByLabel("Due").inputValue(), "2026-11-20");
  assert.equal(await page.getByText("No date", { exact: true }).count(), 0);
  await button(page, "Start the job").click();
  await works(page, "Book a dentist on Friday, in the morning.");
  await says(page, "Iris works on it now.");
  assert.deepEqual(paths(), ["jobs", "run"]);
  assert.match(at.calls[0][1].request, /^[0-9a-f-]{36}$/);
  assert.match(at.calls[0][1].due, /^2026-11-20T23:59:59\.999/);
  await end(page);
});

test("another limit goes to the job before Iris starts, and a start that fails still shows the job", async () => {
  const { page, at, paths } = await start(DESKTOP, { fail: ({ path }) => (path.endsWith("/run") ? 409 : 0) });
  await goal(page).fill("Book a dentist.");
  await button(page, /^Edit/).click();
  await page.getByLabel("The AI costs you at most").fill("0");
  await says(page, "Write an amount from 0.01 to 100 USD.");
  await page.getByLabel("The AI costs you at most").fill("2");
  await button(page, "Start the job").click();
  await works(page, "Book a dentist.");
  assert.deepEqual(paths(), ["jobs", "limit"]);
  assert.deepEqual(at.calls[1][1], { limit_usd: "2", unstarted: true });
  await page.getByText("The job is here, but it did not start").waitFor();
  await says(page, "Nobody works on this job yet.");
  await says(page, "If Iris does it, the AI costs you at most 2.00 USD.");
  await end(page);
});

test("the engine refuses the start: the form keeps each choice, and the next try starts the same job", async () => {
  let bad = true;
  const { page, at, paths } = await start(DESKTOP, { fail: ({ path }) => (bad && path.endsWith("/run") ? 409 : 0) });
  await goal(page).fill("Book a dentist on Friday.");
  await button(page, "Due on Friday, November 20").click();
  await button(page, /^Edit/).click();
  await page.getByLabel("The AI costs you at most").fill("2");
  await button(page, "Start the job").click();
  await page.getByText("What you chose is still in the form.").waitFor();
  await page.evaluate(() => (location.hash = "#/brief/job/new"));
  await works(page, "New job");
  const kept = async () => {
    assert.equal(await goal(page).inputValue(), "Book a dentist on Friday.");
    assert.equal(await page.getByLabel("Due").inputValue(), "2026-11-20");
    await says(page, "The AI costs you at most 2.00 USD.");
  };
  await kept();
  await page.reload();
  await works(page, "New job");
  await kept();
  bad = false;
  await button(page, "Start the job").click();
  await works(page, "Book a dentist on Friday.");
  await says(page, "Iris works on it now.");
  assert.deepEqual(paths(), ["jobs", "limit", "run"]);
  assert.equal(at.calls.at(-1)[1].limit_usd, "2");
  await page.evaluate(() => (location.hash = "#/brief/job/new"));
  await works(page, "New job");
  assert.equal(await goal(page).inputValue(), "");
  await end(page);
});

test("the person starts the job from its own page after a refused start: the form does not have it any more", async () => {
  const { session } = await import("./ui-job-engine.mjs");
  for (const [limit, left] of [["0.5", ""], ["3", "Book a dentist."]]) {
    const { page, at } = await start(DESKTOP, { fail: ({ path }) => (path.endsWith("/run") ? 409 : 0) });
    await goal(page).fill("Book a dentist.");
    await button(page, "Start the job").click();
    await page.getByText("What you chose is still in the form.").waitFor();
    at.doc = { ...at.doc, session: session({ agent: "iris", state: "running", end: null, ended: null }), cost: { ...at.doc.cost, limit_usd: limit } };
    // The form looks at its job when it opens again.
    const read = page.waitForResponse("**/api/jobs/j-150");
    await page.evaluate(() => (location.hash = "#/brief/job/new"));
    await works(page, "New job");
    await (await read).finished();
    await page.waitForFunction((text) => document.querySelector("textarea").value === text, left);
    await end(page);
  }
});

test("a program of the person: the next page has its command, and nothing starts", async () => {
  const { page, paths } = await start(DESKTOP, { model: null });
  await page.getByText("From Anthropic. You start it").click();
  await says(page, "You start Claude Code yourself, with a command.");
  await page.getByText("From OpenAI. You start it").click();
  await says(page, "Codex asks you before it sends a mail, and before each change that your rules do not allow.");
  await goal(page).fill("Book a dentist.");
  await button(page, "Make the job").click();
  await says(page, "iris job run --agent codex j-150");
  // The engine does not know the program before its first start, so the browser keeps it.
  await page.reload();
  await says(page, "iris job run --agent codex j-150");
  assert.deepEqual(paths(), ["jobs"]);
  await end(page);
});

test("no key: Iris stays the choice, the page says what a job needs, and no other agent gets the job", async () => {
  for (const model of [null, { provider: "anthropic", has_key: false }, { provider: "local", has_key: true }]) {
    const { page, at } = await start(model ? DESKTOP : PHONE, { model });
    await says(page, "Iris needs an API key");
    await goal(page).fill("Book a dentist.");
    await button(page, "Start the job").click({ force: true });
    assert.equal(at.calls.length, 0);
    assert.equal(await page.getByText("You start Claude Code yourself").count(), 0);
    assert.deepEqual(await misfits(page), []);
    await button(page, "Add a key in Settings").click();
    await page.waitForURL(/#\/settings\/model/);
    await end(page);
  }
});

test("a lost answer: the second try starts the job that is there, and makes no other one", async () => {
  let bad = "lost";
  const { page, at, paths } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" ? bad : 0) });
  await goal(page).fill("Book a dentist.");
  await button(page, "Start the job").click();
  await says(page, "Iris got no answer from its engine. Your words are still here.");
  assert.equal(await goal(page).inputValue(), "Book a dentist.");
  bad = 0;
  await button(page, "Start the job").click();
  await works(page, "Book a dentist.");
  assert.equal(at.calls[0][1].request, at.calls[1][1].request);
  // The start that the first answer stopped goes on.
  await until(() => paths().length > 2);
  assert.deepEqual(paths(), ["jobs", "jobs", "run"]);
  await end(page);
});

test("the words stay when the page closes, and Discard takes them away", async () => {
  const { page } = await start(PHONE);
  await goal(page).fill("Book a dentist.");
  await page.evaluate(() => (location.hash = "#/brief/j-14"));
  await page.evaluate(() => (location.hash = "#/brief/job/new"));
  await works(page, "New job");
  assert.equal(await goal(page).inputValue(), "Book a dentist.");
  await button(page, "Discard").click();
  assert.equal(await goal(page).inputValue(), "");
  await end(page);
});

test("a browser that keeps nothing: the next page still has the program of the person", async () => {
  const { page } = await start(DESKTOP, { model: null });
  await page.evaluate(() => {
    for (const name of ["getItem", "setItem", "removeItem"])
      Storage.prototype[name] = () => {
        throw new Error("No storage.");
      };
  });
  await page.getByText("From OpenAI. You start it").click();
  await goal(page).fill("Book a dentist.");
  await button(page, "Make the job").click();
  await says(page, "iris job run --agent codex j-150");
  await end(page);
});

test("a thing that closes while the form is open: the page says why, and nothing starts", async () => {
  let closed = false;
  const { page, at } = await start(DESKTOP, { fail: ({ path, sends }) => (closed && (path === "items/c-311/job" || (sends && path === "jobs")) ? 409 : 0) }, "give/c-311");
  await goal(page).fill("Send my comments.");
  closed = true;
  await button(page, "Start the job").click();
  await says(page, "The job did not start");
  await button(page, "Try again").click();
  await says(page, "You cannot start a job from this now");
  assert.equal(await button(page, "Start the job").count(), 0);
  assert.equal(at.calls.length, 0);
  closed = false;
  await button(page, "Try again").click();
  await button(page, "Start the job").waitFor();
  assert.equal(await goal(page).inputValue(), "Send my comments.");
  await end(page);
});

test("a thing that is late gives its date to the job until the person clears it", async () => {
  const { page, at } = await start(DESKTOP, {}, "give/c-311", new Date("2026-11-20T09:00:00Z"));
  assert.equal(await page.getByLabel("Due").inputValue(), "2026-11-17");
  await goal(page).fill("Send my comments.");
  await button(page, "Start the job").click();
  await until(() => at.calls.length > 1);
  assert.match(at.calls[0][1].due, /^2026-11-17T/);
  await end(page);
});

test("a thing that you give to Iris: the job reads exactly the mails of the page", async () => {
  const { page, at } = await start(DESKTOP, {}, "give/c-311");
  await says(page, "It reads these 3 mails, and no other mail");
  await says(page, "It cannot read 1 of them now.");
  // The date of the thing is the date of the job.
  assert.equal(await page.getByLabel("Due").inputValue(), "2026-11-17");
  await goal(page).fill("Send my comments.");
  await button(page, "Start the job").click();
  await until(() => at.calls.length > 1);
  assert.deepEqual([at.calls[0][1].item, at.calls[0][1].messages], ["c-311", ["m-55210", "m-55211", "m-55212"]]);
  await works(page, "Send my comments.");
  await end(page);
});

test("a thing that has a job opens it, and a thing that Iris does not have says so", async () => {
  const { page, at } = await start(DESKTOP, {}, "give/c-311");
  const { job } = await import("./ui-job-engine.mjs");
  at.doc = job("waiting");
  at.taken = "j-150";
  await goal(page).fill("Send my comments.");
  await button(page, "Start the job").click();
  await page.getByText("This job has it already").waitFor();
  await says(page, /It waits for a reply/);
  // That job does not have these words, so they are still here.
  await page.evaluate(() => (location.hash = "#/brief/give/c-311"));
  await works(page, "New job");
  assert.equal(await goal(page).inputValue(), "Send my comments.");
  await end(page);
  const other = await browser.newPage(DESKTOP);
  await engine(other, { fail: ({ path }) => (path.startsWith("items/c-9") ? 404 : 0) });
  await other.goto(`${base}#/brief/give/c-9`);
  await other.getByText("Iris does not have this any more.").waitFor();
  await other.close();
});

test("each form fits on a small phone", async () => {
  for (const where of ["job/new", "give/c-311"]) {
    const { page } = await start({ ...PHONE, viewport: { width: 320, height: 568 } }, {}, where);
    await goal(page).fill(`${"Unbreakable".repeat(12)} on Friday`);
    await button(page, /^Edit/).click();
    assert.deepEqual(await misfits(page), []);
    await end(page);
  }
});

test("the person goes to another page while the job starts: the new job does not take its place", async () => {
  const { page, at } = await start(DESKTOP, { slow: 400 });
  await goal(page).fill("Book a dentist.");
  await button(page, "Start the job").click();
  await page.evaluate(() => (location.hash = "#/brief/m-55210"));
  await page.getByText("Your new job is ready").waitFor();
  assert.deepEqual(at.calls.map(([path]) => path), ["jobs", "run"]);
  assert.match(await page.evaluate(() => location.hash), /m-55210$/);
  await button(page, "Open it").click();
  await works(page, "Book a dentist.");
  await end(page);
});

test("a lost answer, also with a reload: the same job gets its start with the limit of now, and other words change nothing in it", async () => {
  let lost = true;
  const { page, at, paths } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" && lost ? ((lost = false), "lost") : 0) });
  await goal(page).fill("Send my comments.");
  await button(page, "Start the job").click();
  await says(page, "The job did not start");
  await page.reload();
  await works(page, "New job");
  assert.equal(await goal(page).inputValue(), "Send my comments.");
  // Other words: the person sees the job that is there. The form does not change it, starts nobody and stays.
  await goal(page).fill("Send all my comments.");
  await button(page, "Start the job").click();
  await works(page, "Send my comments.");
  await page.getByText("This job is here already").waitFor();
  assert.deepEqual(paths(), ["jobs", "jobs"]);
  await page.evaluate((h) => (location.hash = h), "#/brief/job/new");
  await works(page, "New job");
  assert.equal(await goal(page).inputValue(), "Send all my comments.");
  await goal(page).fill("Send my comments.");
  await button(page, /^Edit/).click();
  await page.getByLabel(/costs you at most/).fill("2");
  // The words that made the job find it again.
  await button(page, "Start the job").click();
  await works(page, "Send my comments.");
  await says(page, "Iris works on it now.");
  assert.deepEqual(paths().slice(2), ["jobs", "run"]);
  assert.equal(new Set(at.calls.filter(([p]) => p === "jobs").map(([, b]) => b.request)).size, 1);
  assert.equal(at.calls.at(-1)[1].limit_usd, "2");
  // The next new job starts empty.
  await page.evaluate((h) => (location.hash = h), "#/brief/job/new");
  await works(page, "New job");
  assert.equal(await goal(page).inputValue(), "");
  await end(page);
});

test("from a thing, a lost answer: the second try finds the job of this form, and changes nothing for the agent that works on it", async () => {
  for (const [now, left] of [["Send my comments.", ""], ["Send all my comments.", "Send all my comments."]]) {
    let lost = true;
    const { page, at, paths } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" && lost ? ((lost = false), "lost") : 0) }, "give/c-311");
    await goal(page).fill("Send my comments.");
    await button(page, "Start the job").click();
    await says(page, "The job did not start");
    // Iris works on it. Then a form that says the same is done.
    at.doc = { ...at.doc, session: (await import("./ui-job-engine.mjs")).session({ agent: "iris", state: "running", end: null, ended: null }) };
    await goal(page).fill(now);
    await button(page, "Try again").click();
    await works(page, "Send my comments.");
    assert.equal(await page.getByText("This job started before").count(), left ? 1 : 0);
    assert.deepEqual(paths(), ["jobs", "jobs"]);
    await page.evaluate(() => (location.hash = "#/brief/give/c-311"));
    await works(page, "New job");
    assert.equal(await goal(page).inputValue(), left);
    await end(page);
  }
});

test("from a thing, a lost answer: the program that the person chose stays with the job", async () => {
  let lost = true;
  const { page, paths } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" && lost ? ((lost = false), "lost") : 0) }, "give/c-311");
  await goal(page).fill("Send my comments.");
  await button(page, /^Edit/).click();
  await page.getByText("From OpenAI. You start it").click();
  await button(page, "Make the job").click();
  await says(page, "The job did not start");
  await button(page, "Try again").click();
  await says(page, "iris job run --agent codex j-150");
  assert.deepEqual(paths(), ["jobs", "jobs"], "Nobody starts, and the job does not change.");
  // The engine says that the job is the one of this form, so the form is done.
  await page.evaluate(() => (location.hash = "#/brief/give/c-311"));
  await works(page, "New job");
  assert.equal(await goal(page).inputValue(), "");
  await end(page);
  // Another page made a job with the same words and the same day, and nobody started it. This form says nothing about its program.
  const { job } = await import("./ui-job-engine.mjs");
  const other = await start(DESKTOP, {}, "give/c-311");
  other.at.doc = job("working", { goal: "Send my comments.", due: "2026-11-17T23:59:59.999Z", session: null });
  other.at.taken = "j-150";
  await goal(other.page).fill("Send my comments.");
  await button(other.page, /^Edit/).click();
  await other.page.getByText("From OpenAI. You start it").click();
  await button(other.page, "Make the job").click();
  await other.page.getByText("This job has it already").waitFor();
  assert.equal(await other.page.getByText("--agent codex").count(), 0);
  assert.equal(await other.page.evaluate(() => localStorage.getItem("iris.job.programs")), null);
  await other.page.evaluate(() => (location.hash = "#/brief/give/c-311"));
  await works(other.page, "New job");
  assert.equal(await goal(other.page).inputValue(), "Send my comments.");
  await end(other.page);
});

test("after a lost answer, the person can end the start also when Iris cannot work any more", async () => {
  for (const where of ["job/new", "give/c-311"]) {
    let lost = true;
    const { page, at, paths } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" && lost ? ((lost = false), "lost") : sends && path.endsWith("/run") ? 409 : 0) }, where);
    await goal(page).fill("Send my comments.");
    await button(page, "Start the job").click();
    await says(page, "The job did not start");
    at.model = null;
    await page.reload();
    await works(page, "New job");
    await says(page, "Cannot do it now");
    await button(page, "Start the job").click();
    await works(page, "Send my comments.");
    await page.getByText("The job is here, but it did not start").waitFor();
    assert.equal(paths().filter((path) => path === "jobs").length, 2);
    assert.equal(at.calls.filter(([path]) => path === "jobs").every(([, body], _, [[, first]]) => body.request === first.request), true);
    await end(page);
  }
});

test("another page changes the words of the job after a lost answer: the same form makes no second job, and new words do", async () => {
  const { session } = await import("./ui-job-engine.mjs");
  let lost = true;
  const { page, at } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" && lost ? ((lost = false), "lost") : 0) });
  const requests = () => new Set(at.calls.filter(([path]) => path === "jobs").map(([, body]) => body.request)).size;
  await goal(page).fill("Book a dentist.");
  await button(page, "Start the job").click();
  await says(page, "The job did not start");
  at.doc = { ...at.doc, job: { ...at.doc.job, goal: "Book a vet." }, session: session({ agent: "iris", state: "running", end: null, ended: null }) };
  for (let i = 0; i < 3; i++) {
    await button(page, "Start the job").click();
    await works(page, "Book a vet.");
    assert.equal(requests(), 1, "The form still says what it sent.");
    await page.evaluate(() => (location.hash = "#/brief/job/new"));
    await works(page, "New job");
    assert.equal(await goal(page).inputValue(), "Book a dentist.");
    // A notice can cover the button.
    if (i === 1) await page.reload();
  }
  await goal(page).fill("Book a hotel.");
  await button(page, "Start the job").click();
  await until(() => requests() === 2);
  await end(page);
});

test("another tab starts the same job, and Iris is done before the start of this tab: nobody starts a second time", async () => {
  const { session } = await import("./ui-job-engine.mjs");
  const { page, at } = await start(DESKTOP, {
    fail: ({ path, body, at }) => {
      if (path.endsWith("/run")) at.doc = { ...at.doc, session: session({ id: "se-1", agent: "iris", end: "exit" }), cost: { ...at.doc.cost, limit_usd: body.limit_usd } };
      return 0;
    },
  });
  await goal(page).fill("Book a dentist.");
  await button(page, "Start the job").click();
  await works(page, "Book a dentist.");
  assert.equal(at.calls.filter(([path, body]) => path.endsWith("run") && body.unstarted).length, 1);
  assert.equal(at.doc.session.id, "se-1");
  assert.equal(await page.getByText("it did not start").count(), 0);
  await end(page);
});

test("a copy of the tab sends other words with the same request: it gets its own job, and the first one stays as it is", async () => {
  const { job } = await import("./ui-job-engine.mjs");
  const { page, at, paths } = await start(DESKTOP);
  await goal(page).fill("Book a dentist.");
  // The first tab made its job with the request that the copy has too.
  at.request = await (await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("iris.job.job/new"))?.request)).jsonValue();
  at.taken = "j-150";
  at.doc = job("working", { goal: "Book a vet.", session: null });
  await button(page, "Start the job").click();
  await works(page, "Book a dentist.");
  await says(page, "Iris works on it now.");
  // Two tries of the start, and one run. Nothing went to the first job.
  assert.deepEqual(paths(), ["jobs", "jobs", "run"]);
  assert.equal(new Set(at.calls.slice(0, 2).map(([, body]) => body.request)).size, 2);
  await end(page);
});

test("from a thing, a new mail comes after a lost answer: Iris never starts a job that reads other mails than the page shows", async () => {
  for (const made of [true, false]) {
    let tries = 0;
    const { page, at, paths } = await start(DESKTOP, {
      fail: ({ path, sends, body }) => {
        if (!sends || path !== "jobs") return 0;
        if (++tries === 1) return made ? "lost" : "down";
        // The real engine refuses other mails than the ones of now, if this request has no job.
        return !made && !body.messages.includes("m-99999") ? 409 : 0;
      },
    }, "give/c-311");
    await goal(page).fill("Send my comments.");
    await button(page, "Start the job").click();
    await says(page, "The job did not start");
    await page.route("**/api/items/c-311/job", async (route) => {
      const answer = await route.fetch();
      const json = await answer.json();
      await route.fulfill({ json: { ...json, messages: [...json.messages, { ...json.messages[0], id: "m-99999", subject: "One more point" }] } });
    });
    await page.reload();
    await works(page, "New job");
    await button(page, "Start the job").click();
    if (made) {
      await works(page, "Send my comments.");
      await page.getByText("It does not read the same mails. What you chose is still in the form").waitFor();
      assert.deepEqual(paths(), ["jobs", "jobs"], "Nobody starts.");
      assert.deepEqual(at.calls[1][1].messages, at.calls[0][1].messages);
    } else {
      await says(page, "Fault of the test.");
      assert.deepEqual(paths(), []);
      await button(page, "Start the job").click();
      await works(page, "Send my comments.");
      await says(page, "Iris works on it now.");
      assert.deepEqual(paths(), ["jobs", "run"]);
      assert.ok(at.calls[0][1].messages.includes("m-99999"));
    }
    await end(page);
  }
});

test("from a thing, the person starts the job from its own page after a refused start: the form stays only with a new mail", async () => {
  const { session } = await import("./ui-job-engine.mjs");
  for (const [fresh, again] of [[false, false], [true, false], [true, true]]) {
    const { page, at } = await start(DESKTOP, { fail: ({ path }) => (path.endsWith("/run") ? 409 : 0) }, "give/c-311");
    const form = async () => {
      await page.evaluate(() => (location.hash = "#/brief/give/c-311"));
      await works(page, "New job");
      await page.still();
    };
    await goal(page).fill("Send my comments.");
    await button(page, "Start the job").click();
    await page.getByText("What you chose is still in the form.").waitFor();
    if (fresh)
      await page.route("**/api/items/c-311/job", async (route) => {
        const answer = await route.fetch();
        const json = await answer.json();
        await route.fulfill({ json: { ...json, messages: [...json.messages, { ...json.messages[0], id: "m-99999", subject: "One more point" }] } });
      });
    if (again) {
      await form();
      await button(page, "Start the job").click();
      await page.getByText("It does not read the same mails.").waitFor();
    }
    at.doc = { ...at.doc, session: session({ agent: "iris", state: "running", end: null, ended: null }) };
    await form();
    await page.waitForFunction((text) => document.querySelector("textarea").value === text, fresh ? "Send my comments." : "");
    await page.clock.runFor(1000);
    assert.equal(await goal(page).inputValue(), fresh ? "Send my comments." : "");
    await end(page);
  }
});

test("a copy of the tab with the same thing: the job of the other tab can read other mails, so the copy starts nobody", async () => {
  const { job } = await import("./ui-job-engine.mjs");
  const { page, at, paths } = await start(DESKTOP, {}, "give/c-311");
  await goal(page).fill("Send my comments.");
  at.request = await (await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("iris.job.give/c-311"))?.request)).jsonValue();
  at.taken = "j-150";
  at.doc = job("working", { goal: "Send my comments.", session: null });
  await button(page, "Start the job").click();
  await works(page, "Send my comments.");
  await page.getByText("This job has it already").waitFor();
  assert.deepEqual(paths(), ["jobs"]);
  await end(page);
});

test("Iris asks or ends before the answer of the start comes: the start worked", async () => {
  const { session } = await import("./ui-job-engine.mjs");
  for (const [event, end_, title] of [
    [{ state: "needs_you", by: "agent", question: "Which dentist?" }, "job_state", "Which dentist?"],
    [{ state: "done", by: "agent", end: "complete" }, "job_state", "Book a dentist."],
    [null, "exit", "Book a dentist."],
    [null, "launch_failed", "Book a dentist."],
  ]) {
    const { page, at, paths } = await start(DESKTOP);
    at.fast = () => {
      if (event) at.move(event);
      at.doc = { ...at.doc, session: session({ agent: "iris", end: end_ }) };
    };
    await goal(page).fill("Book a dentist.");
    await button(page, "Start the job").click();
    await works(page, title);
    if (end_ === "launch_failed") await page.getByText("The job is here, but it did not start").waitFor();
    else assert.equal(await page.getByText("it did not start").count(), 0);
    assert.deepEqual(paths(), ["jobs", "run"]);
    await page.evaluate(() => (location.hash = "#/brief/job/new"));
    await works(page, "New job");
    // What could not start is not done. So the form stays, and says so again after a reload.
    assert.equal(await goal(page).inputValue(), end_ === "launch_failed" ? "Book a dentist." : "");
    if (end_ === "launch_failed") {
      await page.reload();
      await button(page, "Start the job").click();
      await works(page, title);
      await page.getByText("The job is here, but it did not start").waitFor();
      assert.deepEqual(paths(), ["jobs", "run"]);
    }
    await end(page);
  }
});

test("a job that has only a part of the form: nothing that the person chose gets lost", async () => {
  const { job, session } = await import("./ui-job-engine.mjs");
  // From a thing: another page made the job, with the same words and another date.
  const { page, at } = await start(DESKTOP, {}, "give/c-311");
  at.doc = job("working", { goal: "Send my comments.", session: null });
  at.taken = "j-150";
  await goal(page).fill("Send my comments.");
  await page.getByLabel("Due").fill("2026-11-30");
  await button(page, "Start the job").click();
  await page.getByText("This job has it already").waitFor();
  await page.evaluate(() => (location.hash = "#/brief/give/c-311"));
  await works(page, "New job");
  assert.deepEqual([await goal(page).inputValue(), await page.getByLabel("Due").inputValue()], ["Send my comments.", "2026-11-30"]);
  await end(page);
  // From a goal: the answer got lost, and somebody started the job. The new words can make another one.
  let lost = true;
  const other = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" && lost ? ((lost = false), "lost") : 0) });
  await goal(other.page).fill("Book a dentist.");
  await button(other.page, "Start the job").click();
  await says(other.page, "The job did not start");
  other.at.doc = { ...other.at.doc, session: session({ agent: "codex" }) };
  // Another agent, with the same words and the same limit, is not the start of this form.
  await button(other.page, "Start the job").click();
  await other.page.getByText("What you chose is still in the form").waitFor();
  // The same words are the same job, also after a reload. So a third try makes no second one.
  for (let i = 0; i < 2; i++) {
    await other.page.evaluate(() => (location.hash = "#/brief/job/new"));
    await works(other.page, "New job");
    assert.equal(await goal(other.page).inputValue(), "Book a dentist.");
    if (i) break;
    await other.page.reload();
    await button(other.page, "Start the job").click();
    await works(other.page, "Book a dentist.");
    await other.page.getByText("What you chose is still in the form").waitFor();
  }
  await goal(other.page).fill("Book a hotel.");
  other.at.taken = undefined;
  await button(other.page, "Start the job").click();
  await works(other.page, "Book a hotel.");
  const ids = other.at.calls.filter(([path]) => path === "jobs").map(([, body]) => body.request);
  assert.equal(new Set(ids.slice(0, -1)).size, 1);
  assert.notEqual(ids.at(-1), ids[0]);
  await end(other.page);
});

test("a lost answer, and the thing closes or goes: the page still finds the job, also after a reload", async () => {
  for (const status of [409, 404]) {
    let bad = "lost";
    let closed = false;
    const { page, at } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" ? bad : closed && path === (status === 404 ? "items/c-311" : "items/c-311/job") ? status : 0) }, "give/c-311");
    await goal(page).fill("Send my comments.");
    await button(page, "Start the job").click();
    await says(page, "The job did not start");
    [bad, closed] = [0, true];
    await page.reload();
    await page.locator("main h1").getByText(status === 404 ? "Iris does not have this any more." : "You cannot start a job from this now.").waitFor();
    await button(page, "Try again").click();
    await works(page, "Send my comments.");
    assert.deepEqual(at.calls[1][1].messages, ["m-55210", "m-55211", "m-55212"]);
    await end(page);
  }
});

test("a second try after a lost answer keeps the moment that the person saw, until they pick another day", async () => {
  for (const pick of [false, true]) {
    let bad = "down";
    let at = "2026-11-17T15:00:00Z";
    const { page, at: engine } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" ? bad : 0) }, "give/c-311");
    await page.route("**/api/items/c-311", async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), due: { at, strict: false } } }));
    await page.reload();
    await goal(page).fill("Send my comments.");
    await button(page, "Start the job").click();
    await says(page, "The job did not start");
    bad = 0;
    at = "2026-11-17T09:00:00Z";
    await page.reload();
    assert.equal(await page.getByLabel("Due").inputValue(), "2026-11-17");
    if (pick) await page.getByLabel("Due").fill("2026-11-18");
    await button(page, "Start the job").click();
    await until(() => engine.calls.length);
    assert.match(engine.calls[0][1].due, pick ? /^2026-11-18T23:59:59/ : /^2026-11-17T15:00:00/);
    await end(page);
  }
});

test("a second try after a lost answer keeps who does it and the limit, also when the usual ones change", async () => {
  for (const first of [true, false]) {
    let bad = "down";
    const { page, at } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" ? bad : 0) });
    const setting = at.model;
    await page.reload();
    await goal(page).fill("Book a dentist.");
    if (!first) {
      await button(page, /^Edit/).click();
      await page.getByText("From Anthropic. You start it").click();
    }
    await button(page, first ? "Start the job" : "Make the job").click();
    await says(page, "The job did not start");
    bad = 0;
    at.model = setting;
    if (first) await page.route("**/api/model", (route) => route.fulfill({ json: { model: setting, jobs: { model: "a-model", limit_usd: "9" } } }));
    await page.reload();
    await button(page, first ? "Start the job" : "Make the job").click();
    if (first) {
      await until(() => at.calls.length === 2);
      assert.equal(Number(at.calls[1][1].limit_usd), 0.5);
    } else {
      await says(page, "iris job run --agent claude-code j-150");
      assert.equal(at.calls.length, 1, "The job started nobody.");
    }
    await end(page);
  }
});

test("a lost answer finds its job when the thing closed and Iris cannot work now", async () => {
  let bad = "";
  const { page, at } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path === "jobs" ? bad : 0) }, "give/c-311");
  bad = "down";
  await goal(page).fill("Send my comments.");
  await button(page, "Start the job").click();
  await says(page, "The job did not start");
  bad = 0;
  at.model = null;
  const closed = { status: 409, json: { error: "This is done already." } };
  await page.route("**/api/items/c-311", (route) => route.fulfill(closed));
  await page.route("**/api/items/c-311/job", (route) => route.fulfill(closed));
  await page.reload();
  await says(page, "You cannot start a job from this now.");
  await button(page, "Try again").click();
  await until(() => at.calls.length);
  assert.equal(at.calls[0][0], "jobs");
  await page.waitForURL(/j-150/);
  await end(page);
});

test("the person chose Iris, and then Iris cannot do it: nobody else gets the job", async () => {
  const { page, at } = await start(DESKTOP);
  await goal(page).fill("Book a dentist.");
  await button(page, /^Edit/).click();
  await page.getByText("From OpenAI. You start it").click();
  await page.getByText("Starts at once", { exact: true }).click();
  at.model = null;
  await page.reload();
  await says(page, "Iris needs an API key");
  await button(page, "Start the job").click({ force: true });
  assert.equal(at.calls.length, 0);
  await page.getByText("From Anthropic. You start it").click();
  await button(page, "Make the job").click();
  await says(page, "iris job run --agent claude-code j-150");
  await end(page);
});

test("who does it is Iris until the person says another one, and the choice of the person stays with the words", async () => {
  const { page, at } = await start(DESKTOP, { model: null });
  const key = { provider: "anthropic", has_key: true };
  await goal(page).fill("Book a dentist.");
  await says(page, "Iris needs an API key");
  // The key comes: the same form can start.
  at.model = key;
  await page.reload();
  await says(page, "Iris does it");
  await button(page, /^Edit/).click();
  await page.getByText("From Anthropic. You start it").click();
  for (const model of [null, key]) {
    at.model = model;
    await page.reload();
    await says(page, "You start Claude Code yourself");
    await button(page, "Make the job").waitFor();
  }
  // A new form has the usual choice again.
  await button(page, "Discard").click();
  await says(page, "Iris does it");
  await end(page);
});

test("a form of an older Iris: Claude Code could be its own choice, so the person says it again. Codex stays", async () => {
  const { page, at } = await start(DESKTOP);
  const old = async (who) => {
    await page.evaluate((who) => sessionStorage.setItem("iris.job.job/new", JSON.stringify({ goal: "Book a dentist.", request: "r-1", who })), who);
    await page.reload();
  };
  await old("codex");
  await says(page, "You start Codex yourself, with a command.");
  await old("claude-code");
  await says(page, "Say who does this job.");
  assert.equal(await goal(page).inputValue(), "Book a dentist.");
  assert.equal(await page.getByText("yourself, with a command").count(), 0);
  await goal(page).fill("Book a dentist on time.");
  await button(page, "Make the job").click({ force: true });
  await page.reload();
  await says(page, "Say who does this job.");
  assert.equal(at.calls.length, 0);
  await page.getByText("Starts at once", { exact: true }).click();
  assert.equal(await page.getByText("Say who does this job.").count(), 0);
  await button(page, "Start the job").click();
  await says(page, "Iris works on it now.");
  await end(page);
});

test("from a thing, a start that did not end goes on with the same job", async () => {
  let bad = true;
  const { page, paths } = await start(DESKTOP, { fail: ({ path, sends }) => (bad && sends && path !== "jobs" ? 500 : 0) }, "give/c-311");
  await goal(page).fill("Send my comments.");
  await button(page, /^Edit/).click();
  await page.getByLabel("The AI costs you at most").fill("0.1");
  await button(page, "Start the job").click();
  await says(page, "Iris did not save what it costs you at most");
  bad = false;
  await page.reload();
  await button(page, "Start the job").click();
  await says(page, "Iris works on it now.");
  assert.deepEqual([paths().filter((p) => p === "jobs").length, paths().at(-1)], [1, "run"]);
  await end(page);
});

test("the page shows where the job comes from, and which conversation brings each mail", async () => {
  const { page } = await start(DESKTOP, {}, "give/c-311");
  const mail = (id, thread, subject, readable = true) => ({ id, thread, subject, readable, date: "2027-08-09T09:12:00Z", received: `2026-11-1${id === "m-55211" ? 2 : 3}T09:12:00Z`, from: { name: "Dana Whitfield", address: "dana@acme.example" } });
  let list = [mail("m-55210", "t-1", "Contract draft"), mail("m-55211", "t-1", "Re: Contract draft"), mail("m-55300", "t-2", "Notice period")];
  await page.route("**/api/items/c-311/job", (route) => route.fulfill({ json: { messages: list } }));
  await page.reload();
  await says(page, "Could you review section 4 by Tuesday?");
  assert.deepEqual(await page.locator("main h3").allTextContents(), ["Contract draft", "Notice period"]);
  // The sender chooses the date of a mail. So each line says when it came, and the first one of a conversation is first.
  const lines = await page.locator("main .line").allInnerTexts();
  assert.deepEqual(lines.map((text) => /Nov 1[23]/.exec(text)?.[0]).filter(Boolean), ["Nov 12", "Nov 13", "Nov 13"]);
  assert.doesNotMatch(lines.join(), /2027|Aug 9/);
  // Iris never quotes a mail that the job cannot read, because it can be dangerous.
  list = list.map((m) => ({ ...m, readable: false }));
  await page.reload();
  await says(page, "It cannot read 3 of them now.");
  assert.equal(await page.locator("main").getByText(/section 4 by Tuesday|Contract draft|Notice period/).count(), 0);
  await button(page, "“Review contract section 4”").click();
  await page.waitForFunction(() => location.hash.endsWith("/c-311"));
  await end(page);
});

test("while the job starts, nobody can change the form, also on a page that opened again. The next job starts empty", async () => {
  const { page, at } = await start(DESKTOP, { slow: 700 });
  await goal(page).fill("Book a dentist.");
  await button(page, /^Edit/).click();
  await button(page, "Start the job").click();
  assert.equal(await goal(page).isEditable(), false);
  assert.equal(await page.getByRole("radio", { name: /Codex/ }).isEnabled(), false);
  await page.evaluate(() => (location.hash = "#/brief/m-55210"));
  await page.waitForFunction(() => !document.querySelector("main textarea"));
  await page.evaluate(() => (location.hash = "#/brief/job/new"));
  await goal(page).waitFor();
  assert.deepEqual([await goal(page).inputValue(), await goal(page).isEditable(), await page.getByLabel("Due").isEditable()], ["Book a dentist.", false, false]);
  await page.getByText("Your new job is ready").waitFor();
  await until(async () => (await goal(page).inputValue()) === "");
  await button(page, "Close").click();
  await goal(page).fill("Find a hotel.");
  await button(page, "Start the job").click();
  await until(() => at.calls.filter(([path]) => path === "jobs").length === 2);
  assert.equal(new Set(at.calls.filter(([path]) => path === "jobs").map(([, body]) => body.request)).size, 2);
  await end(page);
});

test("the start fails and the limit does not get to the job: the form stays, and another try goes on with the same job", async () => {
  let bad = true;
  const { page, at, paths } = await start(DESKTOP, { fail: ({ path, sends }) => (bad && sends && path !== "jobs" ? 500 : 0) });
  await goal(page).fill("Book a dentist.");
  await button(page, /^Edit/).click();
  await page.getByLabel("The AI costs you at most").fill("0.1");
  await button(page, "Start the job").click();
  await says(page, "Iris did not save what it costs you at most");
  assert.equal(await page.getByLabel("The AI costs you at most").inputValue(), "0.1");
  bad = false;
  await button(page, "Start the job").click();
  await works(page, "Book a dentist.");
  assert.equal(at.doc.cost.limit_usd, "0.1");
  assert.equal(new Set(at.calls.filter(([path]) => path === "jobs").map(([, body]) => body.request)).size, 1);
  assert.deepEqual(paths().at(-1), "run");
  await end(page);
});

test("another page starts an agent while Iris is stopped: the limit of that page stays", async () => {
  const { page, at } = await start(DESKTOP, { stopped: true, fail: ({ path, at }) => {
    if (path.endsWith("/limit")) at.doc = { ...at.doc, session: { id: "se-1", agent: "codex", state: "running", end: null, exit: null, ended: null }, cost: { ...at.doc.cost, limit_usd: "7" } };
    return 0;
  } });
  await goal(page).fill("Book a dentist.");
  await button(page, "Make the job").click();
  await page.getByText("The job is here, but it did not start").waitFor();
  assert.equal(at.doc.cost.limit_usd, "7");
  await page.evaluate(() => (location.hash = "#/brief/job/new"));
  await works(page, "New job");
  assert.equal(await goal(page).inputValue(), "Book a dentist.");
  await end(page);
});

test("another agent has the job when the start fails: the page does not say that Iris started", async () => {
  for (const other of [{ agent: "codex", state: "running", end: null }, { agent: "iris", state: "running", end: null }, { agent: "iris", state: "ended", end: "exit" }]) {
    const { page, paths } = await start(DESKTOP, { fail: ({ path, at }) => (path.endsWith("/run") ? ((at.doc = { ...at.doc, session: { id: "se-1", exit: null, ended: null, ...other } }), 409) : 0) });
    await goal(page).fill("Book a dentist.");
    await button(page, /^Edit/).click();
    await page.getByLabel("The AI costs you at most").fill("2");
    await button(page, "Start the job").click();
    await works(page, "Book a dentist.");
    await page.getByText("The job is here, but it did not start").waitFor();
    // A start that the engine refused changes nothing for the agent that works now.
    assert.equal(paths().filter((path) => path === "limit").length, 0);
    await page.evaluate(() => (location.hash = "#/brief/job/new"));
    await works(page, "New job");
    assert.equal(await goal(page).inputValue(), "Book a dentist.");
    await says(page, "The AI costs you at most 2.00 USD.");
    // The same form is the same job, also when the start of that job failed.
    await button(page, "Start the job").click();
    await works(page, "Book a dentist.");
    assert.equal(paths().filter((path) => path === "jobs").length, 1);
    await end(page);
  }
});

test("an answer that nobody can read proves nothing: the page looks at the job", async () => {
  for (const did of [true, false]) {
    const { page, paths } = await start(DESKTOP, { fail: ({ path }) => (did && path.endsWith("/run") ? "cut" : 0) });
    if (!did) await page.route("**/api/jobs/j-150/run", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{" }));
    await goal(page).fill("Book a dentist.");
    await button(page, /^Edit/).click();
    await page.getByLabel("The AI costs you at most").fill("2");
    await button(page, "Start the job").click();
    await works(page, "Book a dentist.");
    if (did) await says(page, "Iris works on it now.");
    else await page.getByText("The job is here, but it did not start").waitFor();
    assert.deepEqual(paths(), ["jobs", did ? "run" : "limit"]);
    await end(page);
  }
});

test("Iris runs again since the page looked: the new job starts", async () => {
  const { page, at } = await start(DESKTOP, { stopped: true });
  await goal(page).fill("Book a dentist.");
  await button(page, "Make the job").waitFor();
  at.stopped = false;
  await button(page, "Make the job").click();
  await page.waitForURL(/j-150/);
  assert.deepEqual(at.calls.map((c) => c[0]), ["jobs", "run"]);
  await end(page);
});

test("nobody knows if Iris is still stopped: the engine decides if the new job starts", async () => {
  for (const stopped of [false, true]) {
    let bad = false;
    const { page, at, paths } = await start(DESKTOP, { stopped: true, fail: ({ path }) => (bad && path === "stop" ? 500 : 0) });
    await goal(page).fill("Book a dentist.");
    await button(page, "Make the job").waitFor();
    bad = true;
    at.stopped = stopped;
    await button(page, "Make the job").click();
    await works(page, "Book a dentist.");
    if (stopped) await page.getByText("The job is here, but it did not start").waitFor();
    else await says(page, "Iris works on it now.");
    assert.deepEqual(paths(), ["jobs", "run"]);
    await end(page);
  }
});

test("Iris was stopped, and another agent takes the job or somebody ends it before the limit: the form stays", async () => {
  for (const now of ["codex", "over"]) {
    const { page, paths } = await start(DESKTOP, {
      stopped: true,
      fail: ({ path, at }) => (path.endsWith("/limit") && (now === "over" ? at.move({ state: "waiting", by: "agent", wait: { thread: "t-3000", until: at.doc.job.updated } }) : at.start("codex")), 0),
    });
    await goal(page).fill("Book a dentist.");
    await button(page, "Make the job").click();
    await page.waitForURL(/j-150/);
    await page.getByText("The job is here, but it did not start").waitFor();
    assert.deepEqual(paths(), ["jobs", "limit"]);
    await page.evaluate(() => (location.hash = "#/brief/job/new"));
    await works(page, "New job");
    assert.equal(await goal(page).inputValue(), "Book a dentist.");
    await end(page);
  }
});

test("a reload shows the program that the person chose", async () => {
  const { page, at } = await start(DESKTOP);
  await goal(page).fill("Book a dentist.");
  await button(page, /^Edit/).click();
  await page.getByText("From OpenAI. You start it").click();
  await page.reload();
  await says(page, "You start Codex yourself, with a command.");
  assert.equal(await page.getByText("Iris does it").count(), 0);
  await button(page, "Make the job").click();
  await says(page, "iris job run --agent codex j-150");
  assert.equal(at.calls.length, 1);
  await end(page);
});

test("Iris is stopped: the new job keeps the limit of the person, and the edit page shows it", async () => {
  const { page, at, paths } = await start(DESKTOP, { stopped: true });
  await goal(page).fill("Book a dentist.");
  await button(page, /^Edit/).click();
  await page.getByLabel("The AI costs you at most").fill("2.5");
  await button(page, /^(Start|Make) the job$/).click();
  await works(page, "Book a dentist.");
  assert.deepEqual(paths(), ["jobs", "limit"]);
  await page.evaluate(() => (location.hash = "#/brief/edit/j-150"));
  assert.equal(await page.getByLabel("The AI costs you at most").inputValue(), "2.50");
  await page.getByLabel("The AI costs you at most").fill("3");
  await button(page, "Save").click();
  await page.getByText("Saved", { exact: true }).waitFor();
  assert.equal(at.doc.cost.limit_usd, "3");
  await end(page);
});
