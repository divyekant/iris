// The lists of Activity in headless Chromium (card R6-39), with a fixed clock on the fixtures dev server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base } = await serve("ui-activity-page");
const NOW = new Date("2026-11-17T10:00:00Z");
const send = (n, more = {}) => ({ draft: `d-${n}`, state: "held", approved: NOW.toISOString(), leaves: "2026-11-17T10:00:42Z", flags: [], readable: true, to: ["sam@ortiz.example"], cc: [], subject: `Mail ${n}`, ...more });
const box = (...sends) => ({ sending: { on: true, since: null }, count: sends.length, sends, next: null });
/** No job. */
const NONE = { jobs: [], next: null };
const step = (n, more = {}) => ({
  id: `l-${n}`, verb: "archive", args: {}, state: "applied", at: "2026-11-17T09:00:00Z", error: null, messages: 1, changed: 1, items: 0, title: null, changeset: "cs-1",
  author: { kind: "person", name: null, job: null, goal: null }, decided_by: "person", rule: null, policy: null, reason: null, why: null, can_undo: true, undo_open: false, undone_by: null, undo_of: null, skipped: 0, tried: 0, retry: false, ...more,
});

// Iris follows the rules, so a mail leaves by itself.
const STATUS = { ...(await (await fetch(`${base}api/status`)).json()), mode: "apply" };

/** Open `hash`. `answers` is what the engine says for a path, and a test can change it. A function gets the address. */
async function start(options, hash, answers = {}) {
  const page = await browser.newPage(options);
  page.errors = [];
  page.asked = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.clock.install({ time: NOW });
  answers.status ??= STATUS;
  answers.outbox ??= box(send(14), send(15, { leaves: "2026-11-17T10:00:55Z" }));
  answers["outbox/ended"] ??= { mails: [], next: null };
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/", "");
    page.asked.push(path + url.search);
    const answer = answers[path];
    const body = typeof answer === "function" ? answer(url.searchParams) : answer;
    if (body === undefined) return route.continue();
    return body.error ? route.fulfill({ status: 500, json: body }) : route.fulfill({ json: body });
  });
  await page.goto(`${base}${hash}`);
  await page.locator(".list h1").waitFor();
  // Each list has its first answer, so what comes now is new.
  await page.waitForLoadState("networkidle");
  return page;
}
const title = (page, name) => page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const rows = (page) => page.locator(".list .slide").evaluateAll((all) => all.map((r) => r.dataset.k.slice(2)));
const row = (page, id) => page.locator(`.list [data-k="r:${id}"] .row`);
const groups = (page) => page.locator(".list h2").allInnerTexts();
/** The lists read the engine by the clock. */
const later = (page, ms) => page.clock.runFor(ms);

test("Activity shows what waits, what leaves, the jobs and what happened, and each row opens its page", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const page = await start(options, "#/activity");
    await title(page, "Four jobs wait for you. Two mails leave soon.");
    assert.deepEqual(await groups(page), ["Waits for you", "Outbox", "Jobs", "What you decided", "What happened", "Yesterday", "Sun, Nov 15", "Sat, Nov 14", "Fri, Nov 13"]);
    assert.deepEqual((await rows(page)).slice(0, 9), ["j-16", "j-14", "cs-77", "cs-79", "d-14", "d-15", "j-15", "j-12", "l-31"]);
    // The clock of the page also runs while the test reads.
    const left = async () => Number(/0:(\d\d)/.exec(await row(page, "d-14").innerText())[1]);
    const was = await left();
    await later(page, 10_000);
    const now = await left();
    assert.ok(was <= 42 && was > 32 && now <= was - 10 && now > was - 16, `${was}, then ${now}`);
    assert.deepEqual(await misfits(page), []);
    await row(page, "l-31").click();
    await page.waitForFunction(() => location.hash === "#/activity/l-31");
    if (options === PHONE) await page.goBack();
    await button(page, "New job").click();
    await page.waitForFunction(() => location.hash === "#/activity/job/new");
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("the title of a group opens its full list, and the way back leads to Activity", async () => {
  const page = await start(DESKTOP, "#/activity");
  for (const [name, hash, has] of [["Outbox", "outbox", ["d-14", "d-15"]], ["Jobs", "jobs", ["j-16", "j-14", "cs-77", "cs-79", "j-15", "j-12", "j-9"]], ["What happened", "history", ["l-31", "l-30"]]]) {
    await button(page.locator(".list"), name).click();
    await title(page, name);
    assert.equal(await page.evaluate(() => location.hash), `#/activity/${hash}`);
    // The ended jobs come with their own answer.
    await row(page, has.at(-1)).waitFor();
    assert.deepEqual((await rows(page)).slice(0, has.length), has);
    assert.deepEqual(await misfits(page), []);
    await button(page.locator(".list"), "Activity").click();
    await title(page, /wait for you/);
  }
  await page.close();
});

test("a new thing waits for a press, and a row that is gone keeps its place", async () => {
  const answers = { ledger: { entries: [step(1)], next: null } };
  const page = await start(PHONE, "#/activity", answers);
  await row(page, "l-1").waitFor();
  const before = await rows(page);
  answers.ledger = { entries: [step(3), step(2), step(1, { state: "undone", can_undo: false })], next: null };
  answers.outbox = box(send(15));
  await later(page, 11_000);
  await button(page, "2 new things came in. Show them").waitFor();
  assert.deepEqual(await rows(page), before);
  // The words of a row change in its place.
  assert.match(await row(page, "l-1").innerText(), /Undone/);
  assert.match(await row(page, "d-14").innerText(), /It does not wait any more/);
  await title(page, "Four jobs wait for you. One mail leaves soon.");
  await button(page, "2 new things came in. Show them").click();
  await row(page, "l-3").waitFor();
  assert.deepEqual((await rows(page)).filter((id) => /^[dl]-/.test(id)), ["d-15", "l-3", "l-2", "l-1"]);
  assert.equal(await page.getByText("came in").count(), 0);
  await page.close();
});

test("the history comes in parts, only after a press, and new steps leave the older ones in place", async () => {
  let newest = 120;
  const at = (n) => new Date(NOW.getTime() - (121 - n) * 3_600_000).toISOString();
  const answers = {
    "brief/hidden": { count: 0, items: [], next: null },
    jobs: NONE,
    ledger: (q) => {
      const from = Math.min(newest, Number(q.get("after") ?? 1000) - 1);
      const entries = Array.from({ length: Math.min(Number(q.get("limit")), from) }, (_, i) => step(from - i, { at: at(from - i) }));
      const last = from - entries.length + 1;
      return { entries, next: last > 1 ? String(last) : null };
    },
  };
  const page = await start(DESKTOP, "#/activity/history", answers);
  await row(page, "l-120").waitFor();
  assert.equal((await rows(page)).length, 50);
  await later(page, 11_000);
  assert.equal((await rows(page)).length, 50);
  await button(page, "Show older").click();
  await row(page, "l-21").waitFor();
  assert.equal((await rows(page)).length, 100);
  newest = 122;
  await later(page, 11_000);
  await button(page, "2 new things came in. Show them").waitFor();
  assert.equal((await rows(page)).at(-1), "l-21");
  assert.doesNotMatch(await row(page, "l-21").innerText(), /any more/);
  await button(page, "Show older").click();
  await row(page, "l-1").waitFor();
  assert.equal(await button(page, "Show older").count(), 0);
  // One name for each day.
  const names = await groups(page);
  assert.deepEqual(names.slice(0, 3), ["Today", "Yesterday", "Sun, Nov 15"]);
  assert.equal(new Set(names).size, names.length);
  await page.close();
});

test("a job that ended is in What happened, both lists come with one press, and a row opens the job", async () => {
  const hours = (n) => new Date(NOW.getTime() - n * 3_600_000).toISOString();
  // A job ended each hour, and Iris changed something each second hour.
  const ends = Array.from({ length: 80 }, (_, n) => ({ id: `j-${200 + n}`, goal: `Goal ${n}`, created: hours(200), updated: hours(n + 0.5), state: "done", end: "complete" }));
  const part = (all, id) => (q) => {
    const from = q.get("after") ? all.findIndex((t) => t.id === q.get("after")) + 1 : 0;
    const some = all.slice(from, from + Number(q.get("limit")));
    return { [id]: some, next: from + some.length < all.length ? some.at(-1).id : null };
  };
  const list = part(ends, "jobs");
  const page = await start(PHONE, "#/activity/history", {
    "brief/hidden": { count: 0, items: [], next: null },
    jobs: (q) => (q.get("state") === "done" ? list(q) : { jobs: [], next: null }),
    ledger: part(Array.from({ length: 60 }, (_, n) => step(60 - n, { at: hours(2 * n) })), "entries"),
  });
  await row(page, "j-200").waitFor();
  // 50 jobs of 50 hours, and the 25 changes of these hours. The older changes wait, because older jobs are not there yet.
  assert.deepEqual((await rows(page)).slice(0, 4), ["l-60", "j-200", "j-201", "l-59"]);
  assert.equal((await rows(page)).length, 75);
  assert.match(await row(page, "j-200").innerText(), /Goal 0\s+Job done, 9:30 AM/);
  assert.deepEqual(await misfits(page), []);
  await button(page, "Show older").click();
  await row(page, "l-1").waitFor();
  assert.equal((await rows(page)).length, 140);
  assert.equal(await button(page, "Show older").count(), 0);
  await row(page, "j-200").click();
  await page.waitForFunction(() => location.hash.endsWith("/j-200"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Activity shows 12 steps and 12 rows of a group, and a button to the rest", async () => {
  const jobs = Array.from({ length: 14 }, (_, n) => ({ id: `j-${n + 1}`, goal: `Goal ${n}`, created: "2026-11-16T09:00:00Z", updated: "2026-11-16T09:00:00Z", state: "needs_you", question: "Go on?" }));
  const page = await start(DESKTOP, "#/activity", {
    changesets: { changesets: [] },
    jobs: (q) => ({ jobs: q.get("state") === "open" ? jobs : [], next: null }),
    ledger: { entries: Array.from({ length: 20 }, (_, n) => step(20 - n)), next: null },
  });
  await title(page, "Fourteen jobs wait for you. Two mails leave soon.");
  await row(page, "l-20").waitFor();
  const got = await rows(page);
  assert.deepEqual([got.filter((id) => /^j-/.test(id)).length, got.filter((id) => /^l-/.test(id)).length], [12, 12]);
  await page.getByText("No job runs now.").waitFor();
  await button(page, "Show all in Jobs").click();
  await title(page, "Jobs");
  await row(page, "j-14").waitFor();
  await page.close();
});

test("a part that Iris cannot read says so, the others stay, and Try again reads it", async () => {
  const answers = { jobs: { error: "The store is locked." } };
  const page = await start(PHONE, "#/activity", answers);
  await page.getByRole("alert").filter({ hasText: "Iris could not read your jobs. The store is locked." }).waitFor();
  await row(page, "d-14").waitFor();
  await title(page, "Activity");
  delete answers.jobs;
  await button(page, "Try again").click();
  await page.getByRole("alert").waitFor({ state: "detached" });
  await button(page, "5 new things came in. Show them").click();
  await row(page, "j-14").waitFor();
  await title(page, "Four jobs wait for you. Two mails leave soon.");
  await page.close();
});

test("the hidden things have their row also when Iris cannot read what happened", async () => {
  const answers = { ledger: { error: "The store is locked." }, "brief/hidden": { count: 3, items: [], next: null } };
  const page = await start(PHONE, "#/activity", answers);
  await page.getByRole("alert").filter({ hasText: "Iris could not read what happened. The store is locked." }).waitFor();
  await row(page, "hidden").getByText("3 things hidden from your brief").waitFor();
  assert.equal(await page.getByText("Nothing yet today.").count(), 0);
  answers["brief/hidden"] = { count: 0, items: [], next: null };
  await page.close();
  // With nothing hidden, the group stays away: Iris does not know what happened.
  const none = await start(PHONE, "#/activity", { ...answers, jobs: NONE });
  await none.getByRole("alert").waitFor();
  assert.equal((await groups(none)).includes("What happened"), false);
  await none.close();
  // A job that ended is there, and the list does not say that today has nothing: it does not know.
  const some = await start(PHONE, "#/activity", answers);
  await row(some, "j-9").getByText("Job done").waitFor();
  assert.equal(await some.getByText("Nothing yet today.").count(), 0);
  await some.close();
});

test("with nothing to show, Activity says what stands here", async () => {
  const none = { jobs: { jobs: [], next: null }, ledger: { entries: [], next: null }, changesets: { changesets: [] }, outbox: box(), "brief/hidden": { count: 0, items: [], next: null } };
  const page = await start(PHONE, "#/activity", none);
  await title(page, "Nothing runs now.");
  // The way to your decisions is always there.
  assert.deepEqual(await groups(page), ["What you decided"]);
  await button(page, "New job").click();
  await page.waitForFunction(() => location.hash === "#/activity/job/new");
  await page.goto(`${base}#/activity/history`);
  await page.getByText("Iris did not change anything yet, and no job ended.").waitFor();
  await page.goto(`${base}#/activity/outbox`);
  await page.getByText("No mail waits to leave.").waitFor();
  await page.close();
});

test("New job is there on the phone and the desktop, with nothing to show and with jobs that Iris cannot read", async () => {
  const none = { jobs: { jobs: [], next: null }, ledger: { entries: [], next: null }, changesets: { changesets: [] }, outbox: box(), "brief/hidden": { count: 0, items: [], next: null } };
  for (const size of [PHONE, DESKTOP])
    for (const answers of [none, { ...none, jobs: { error: "The store is locked." } }]) {
      const page = await start(size, "#/activity", answers);
      await button(page, "New job").click();
      await page.waitForFunction(() => location.hash === "#/activity/job/new");
      await page.close();
    }
});

test("with sending off, the Outbox gives the command, and no mail counts down", async () => {
  const page = await start(PHONE, "#/activity/outbox", { outbox: { ...box(send(14)), sending: { on: false, since: null } } });
  await page.getByText("iris sending on").waitFor();
  assert.deepEqual(await groups(page), ["Waits, because sending is off"]);
  assert.doesNotMatch(await row(page, "d-14").innerText(), /\d:\d\d/);
  await page.close();
});

test("Iris only looks, or you stopped it: no mail counts down, and each reason comes and goes while you look", async () => {
  const LOOKS = "Waits until you choose “Follow my rules”";
  const chips = (page) => page.locator(".list .row").filter({ hasText: /\d:\d\d|Leaves now/ }).count();
  const status = { ...STATUS, mode: "observe" };
  const answers = { status, stop: { stopped: false, since: null, live: 0, busy: false }, outbox: box(send(14), send(15)) };
  const page = await start(DESKTOP, "#/activity/outbox", answers);
  assert.deepEqual([await groups(page), await chips(page)], [[LOOKS], 0]);
  /** The titles change without a press: the person does not see that a mail leaves when none does. */
  const comes = async (name, count) => {
    for (let i = 0; i < 20 && ((await groups(page))[0] !== name || (await chips(page)) !== count); i++) (await later(page, 2000), await new Promise((r) => setTimeout(r, 25)));
    assert.deepEqual([await groups(page), await chips(page), await page.getByRole("button", { name: /Show them/ }).count()], [[name], count, 0]);
  };
  answers.status = STATUS;
  await comes("Leaves soon", 2);
  answers.stop = { stopped: true, since: NOW.toISOString(), live: 0, busy: false };
  await comes("Waits until you press Resume", 0);
  // Resume gives each mail a new minute. The Outbox does not answer now, so no old time shows, also when its minute is over.
  await page.route("**/api/resume", (route) => {
    answers.stop = { stopped: false, since: null, live: 0, busy: false };
    answers.outbox = { error: "The engine is busy." };
    return route.fulfill({ json: { ...answers.stop, resumed: true } });
  });
  await button(page, "Resume").click();
  await comes("Leaves soon", 0);
  await later(page, 60_000);
  await comes("Leaves soon", 0);
  assert.match(await row(page, "d-14").innerText(), /Soon$/);
  const next = new Date((await page.evaluate(() => Date.now())) + 59_000).toISOString();
  answers.outbox = box(send(14, { leaves: next }), send(15, { leaves: next }));
  await comes("Leaves soon", 2);
  assert.match(await row(page, "d-14").innerText(), /0:5\d/);
  assert.deepEqual(page.errors, []);
  await page.close();
  // The first page of Activity says it in its title, and one time above the rows. The strip of the phone has one word for it.
  const first = await start(PHONE, "#/activity", { ...answers, status });
  await title(first, /No mail leaves now\.$/);
  assert.equal(await first.locator(".list").getByText(LOOKS, { exact: true }).count(), 1);
  assert.equal(await first.locator('.list [data-k^="r:d-"]').filter({ hasText: /\d:\d\d/ }).count(), 0);
  await first.evaluate(() => (location.hash = "#/activity/outbox/d-14"));
  await first.locator(".strip .spot p").getByText("Waits,").waitFor();
  assert.equal((await first.locator(".strip .spot p").innerText()).replace(/\s+/g, " "), "Waits, 1 of 2");
  await first.close();
});

test("the first page of Activity says that sending is off, also when another reason stands above the mails", async () => {
  const STOP = { stopped: true, since: NOW.toISOString(), live: 0, busy: false };
  const only = { address: "you@example.com", state: "read_only" };
  const says = [
    // What else keeps the mails, the sends, and how many times the page says that sending is off.
    [{ status: { ...STATUS, mode: "observe" } }, [send(14)], 1],
    [{ stop: STOP }, [send(14), send(15)], 1],
    [{}, [send(14, { account: only })], 1],
    [{}, [send(14, { account: only }), send(15)], 1],
    [{}, [send(14), send(15)], 0],
  ];
  for (const on of [false, true])
    for (const [halt, sends, count] of says) {
      const page = await start(PHONE, "#/activity", { ...halt, outbox: { ...box(...sends), sending: { on, since: null } } });
      await row(page, "d-14").waitFor();
      assert.equal(await page.locator(".list").getByText("Sending is off, so no mail leaves.", { exact: true }).count(), on ? 0 : count, JSON.stringify([on, halt, sends.length]));
      await page.close();
    }
  // Another window stops the mails. Their rows stay, and no words above them speak of mails that wait.
  const answers = { stop: STOP, outbox: { ...box(send(14), send(15)), sending: { on: false, since: null } } };
  const page = await start(PHONE, "#/activity", answers);
  const off = page.locator(".list").getByText("Sending is off, so no mail leaves.", { exact: true });
  await off.waitFor();
  for (const [left, count] of [[[send(15)], 1], [[], 0]]) {
    answers.outbox = { ...answers.outbox, count: left.length, sends: left };
    await later(page, 31_000);
    assert.match(await row(page, "d-14").innerText(), /It does not wait any more/);
    assert.equal(await off.count(), count);
  }
  await page.close();
});

test("long words and a small phone: nothing is cut or too wide", async () => {
  const long = "Donaudampfschifffahrtsgesellschaftskapitän".repeat(4);
  const small = { ...PHONE, viewport: { width: 320, height: 568 } };
  const answers = {
    outbox: { ...box(send(14, { subject: long, to: [`${long}@example.com`] })), sending: { on: false, since: null } },
    ledger: { entries: [step(2, { verb: "label", args: { label: long } }), step(1, { decided_by: "rule", rule: 1, reason: `Rule 1 (${long}) allows archive.`, state: "failed", error: long, unknown: 1 })], next: null },
    jobs: { jobs: [{ id: "j-1", goal: long, question: long, due: "2026-11-01T09:00:00Z", created: "2026-11-01T09:00:00Z", updated: "2026-11-01T09:00:00Z", state: "needs_you" }], next: null },
  };
  for (const hash of ["", "/jobs", "/outbox", "/history"]) {
    const page = await start(small, `#/activity${hash}`, answers);
    await page.locator(".list .slide").first().waitFor();
    assert.deepEqual(await misfits(page), [], hash);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("each job that goes on is in the list, and a job that ended says so also when its row is far down in the ended ones", async () => {
  const one = (n, more = {}) => ({ id: `j-${n}`, goal: `Goal ${n}`, created: "2026-11-16T09:00:00Z", updated: "2026-11-16T09:00:00Z", state: "working", ...more });
  // 260 jobs with no agent, and one that works behind them.
  let open = [...Array.from({ length: 260 }, (_, n) => one(300 - n)), one(7)];
  const page = await start(DESKTOP, "#/activity/jobs", {
    changesets: { changesets: [] },
    jobs: (q) => {
      const all = q.get("state") === "open" ? open : Array.from({ length: 80 }, (_, n) => one(900 - n, { state: "done", end: "complete" }));
      const from = q.get("after") ? all.findIndex((j) => j.id === q.get("after")) + 1 : 0;
      const jobs = all.slice(from, from + Number(q.get("limit")));
      return { jobs, next: from + jobs.length < all.length ? jobs.at(-1).id : null, sessions: Object.fromEntries(jobs.filter((j) => j.state === "working").map((j) => [j.id, j.id === "j-7" ? { id: "se-1", agent: "iris", state: "running" } : null])) };
    },
  });
  await row(page, "j-7").waitFor();
  assert.match(await row(page, "j-7").innerText(), /Iris works on it/);
  open = open.slice(0, -1);
  await later(page, 11_000);
  await row(page, "j-7").getByText("This job ended").waitFor();
  // A group shows 50 rows before a press: 50 of the 260, the one that works, and 50 of those that ended.
  assert.equal((await rows(page)).length, 101);
  assert.equal(await button(page, "Show more").count(), 2);
  await button(page, "Show more").first().click();
  assert.equal((await rows(page)).length, 151);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a long Outbox comes in parts, and with sending on the mail that leaves is the first row", async () => {
  const all = Array.from({ length: 260 }, (_, n) => send(n + 1, n < 259 ? { bcc_check: "gmail", leaves: null } : {}));
  let on = false;
  const outbox = (q) => {
    const from = q.get("after") ? all.findIndex((s) => s.draft === q.get("after")) + 1 : 0;
    const sends = all.slice(from, from + Number(q.get("limit") ?? 200));
    return { sending: { on, since: null }, count: all.length, sends, next: from + sends.length < all.length ? sends.at(-1).draft : null };
  };
  const page = await start(PHONE, "#/activity/outbox", { outbox });
  await row(page, "d-1").waitFor();
  const asked = () => page.asked.filter((path) => path.startsWith("outbox?"));
  await later(page, 6000);
  assert.deepEqual([...new Set(asked())], ["outbox?limit=50"]);
  assert.equal((await rows(page)).length, 50);
  await button(page, "Show more").click();
  await row(page, "d-100").waitFor();
  assert.equal((await rows(page)).length, 100);
  await page.close();
  on = true;
  const next = await start(PHONE, "#/activity/outbox", { outbox });
  await row(next, "d-1").waitFor();
  assert.equal((await rows(next))[0], "d-260");
  assert.equal((await rows(next)).length, 51);
  await next.close();
});

const past = (n, more = {}) => ({ draft: `d-${n}`, at: new Date(NOW.getTime() - n * 60_000).toISOString(), readable: true, to: ["sam@ortiz.example"], cc: [], bcc: [], subject: `Mail ${n}`, ...more });
/** The answer of `outbox/ended`: the mails after the cursor, as the engine gives them. */
const over = (lists) => (q) => {
  const all = lists[q.get("state")];
  const from = q.get("after") ? all.findIndex((m) => m.draft === q.get("after")) + 1 : 0;
  const mails = all.slice(from, from + Number(q.get("limit") ?? 200));
  return { mails, next: from + mails.length < all.length ? mails.at(-1).draft : null };
};

test("below the mails that wait, the Outbox has the ones that stopped and the ones that left, a few at a time", async () => {
  const lists = { stopped: [past(1, { reason: "Cancelled in the outbox." }), past(2, { reason: "Gmail refused the mail." })], sent: Array.from({ length: 30 }, (_, n) => past(n + 20)) };
  const answers = { outbox: box(send(14)), "outbox/ended": over(lists) };
  for (const size of [PHONE, DESKTOP]) {
    const page = await start(size, "#/activity/outbox", answers);
    await row(page, "d-20").waitFor();
    assert.deepEqual([await groups(page), (await rows(page)).length], [["Leaves soon", "Stopped", "Sent"], 15]);
    assert.match(await row(page, "d-1").innerText(), /You stopped it, .*To sam@ortiz\.example/s);
    assert.match(await row(page, "d-2").innerText(), /It did not leave, .*Gmail refused the mail\. To sam@ortiz\.example/s);
    assert.deepEqual(await misfits(page), []);
    await button(page, "Show more").click();
    await row(page, "d-43").waitFor();
    assert.equal((await rows(page)).length, 27);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  // With nothing that waits, the page says so above the two groups, and a reason that holds each mail has no row.
  const page = await start(DESKTOP, "#/activity/outbox", { ...answers, outbox: box(), status: { ...STATUS, mode: "observe" } });
  await page.getByText("No mail waits to leave.").waitFor();
  assert.deepEqual(await groups(page), ["Stopped", "Sent"]);
  await page.close();
  // One list that Iris cannot read hides no other one.
  const bad = await start(DESKTOP, "#/activity/outbox", { outbox: box(send(14)), "outbox/ended": { error: "The store is locked." } });
  await bad.getByText(/Iris could not read the mails that stopped and the mails that left/).waitFor();
  assert.deepEqual(await rows(bad), ["d-14"]);
  await bad.close();
});

test("a mail that leaves while you look keeps its place and says it, and a press brings it to its group", async () => {
  const lists = { stopped: [], sent: [past(3)] };
  const answers = { outbox: box(send(14), send(15)), "outbox/ended": over(lists) };
  const page = await start(DESKTOP, "#/activity/outbox", answers);
  await row(page, "d-3").waitFor();
  answers.outbox = box(send(15));
  lists.sent = [past(14, { at: "2026-11-17T10:00:03Z" }), ...lists.sent];
  await later(page, 5000);
  await button(page, "1 thing changed. Show it").waitFor();
  assert.match(await row(page, "d-14").innerText(), /Sent, /);
  assert.deepEqual([await groups(page), await rows(page)], [["Leaves soon", "Sent"], ["d-14", "d-15", "d-3"]]);
  await button(page, "1 thing changed. Show it").click();
  await page.waitForFunction(() => document.querySelectorAll(".list h2")[1]?.closest("section").querySelectorAll(".slide").length === 2);
  assert.deepEqual(await rows(page), ["d-15", "d-14", "d-3"]);
  // While Iris is stopped, that reason is the title of the mails that wait, and not of the ones that left.
  answers.stop = { stopped: true, since: NOW.toISOString(), live: 0, busy: false };
  for (let i = 0; i < 20 && (await groups(page))[0] !== "Waits until you press Resume"; i++) (await later(page, 2000), await new Promise((r) => setTimeout(r, 25)));
  assert.deepEqual([await groups(page), await rows(page)], [["Waits until you press Resume", "Sent"], ["d-15", "d-14", "d-3"]]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a list with no row says that something new came in, and never that there is nothing", async () => {
  const one = { id: "j-1", goal: "Goal", created: "2026-11-16T09:00:00Z", updated: "2026-11-16T09:00:00Z", state: "working" };
  const cases = [
    ["", { jobs: (q) => ({ jobs: q.get("state") === "open" ? [one] : [], next: null }) }, "j-1"],
    ["/jobs", { jobs: (q) => ({ jobs: q.get("state") === "open" ? [one] : [], next: null }) }, "j-1"],
    ["/outbox", { outbox: box(send(14)) }, "d-14"],
    ["/history", { ledger: { entries: [step(3)], next: null } }, "l-3"],
  ];
  for (const [hash, news, id] of cases) {
    const answers = { jobs: { jobs: [], next: null }, ledger: { entries: [], next: null }, changesets: { changesets: [] }, outbox: box(), "brief/hidden": { count: 0, items: [], next: null } };
    const page = await start(PHONE, `#/activity${hash}`, answers);
    const nothing = page.locator(".list").getByText(/Nothing runs now|A job is a goal|No mail waits|did not change anything|No job runs|Nothing yet/);
    await nothing.first().waitFor();
    Object.assign(answers, news);
    await later(page, 11_000);
    await button(page, "1 new thing came in. Show it").waitFor();
    if (!hash) await title(page, "Something new came in.");
    assert.equal(await nothing.count(), 0, hash);
    await button(page, "1 new thing came in. Show it").click();
    await row(page, id).waitFor();
    await page.close();
  }
});

test("after 5 minutes away, the rows move one time, when each list answered", async () => {
  const answers = { ledger: { entries: [step(1)], next: null }, "brief/hidden": { count: 0, items: [], next: null }, changesets: { changesets: [] }, jobs: { jobs: [], next: null } };
  const page = await start(DESKTOP, "#/activity", answers);
  await row(page, "l-1").waitFor();
  const see = (state) => page.evaluate((s) => (Object.defineProperty(document, "visibilityState", { value: s, configurable: true }), document.dispatchEvent(new Event("visibilitychange"))), state);
  await see("hidden");
  await page.clock.fastForward(6 * 60_000);
  const was = await rows(page);
  // The Outbox and the history have new things. The history answers first, and the Outbox waits.
  answers.ledger = { entries: [step(2), step(1)], next: null };
  let free;
  const wait = held(new Promise((go) => (free = go)));
  await page.route("**/api/outbox**", async (route) => (await wait, route.fulfill({ json: box(send(16), send(14), send(15)) })));
  const read = page.waitForResponse("**/api/ledger?**");
  await see("visible");
  await (await read).finished();
  await later(page, 1000);
  assert.deepEqual(await rows(page), was);
  assert.equal(await page.getByRole("button", { name: /came in/ }).count(), 0);
  free();
  await row(page, "l-2").waitFor();
  await row(page, "d-16").waitFor();
  assert.equal(await page.getByRole("button", { name: /came in/ }).count(), 0);
  // A list that never answers holds the others back for 5 seconds only.
  await see("hidden");
  await page.clock.fastForward(6 * 60_000);
  answers.ledger = { entries: [step(3), step(2), step(1)], next: null };
  await page.route("**/api/outbox**", () => {});
  const last = page.waitForResponse("**/api/ledger?**");
  await see("visible");
  await (await last).finished();
  await later(page, 6000);
  await row(page, "l-3").waitFor();
  await page.close();
});

test("the reason changes while the Outbox is on its way, at the first look and after 5 minutes away: its mails come with no press", async () => {
  const LOOKS = "Waits until you choose “Follow my rules”";
  const answers = {};
  const page = await start(DESKTOP, "#/settings", answers);
  const see = (state) => page.evaluate((s) => (Object.defineProperty(document, "visibilityState", { value: s, configurable: true }), document.dispatchEvent(new Event("visibilitychange"))), state);
  /** From now on, each answer of the Outbox waits for the function that this gives. */
  const late = async (sends) => {
    let free;
    const wait = held(new Promise((go) => (free = go)));
    await page.route("**/api/outbox**", async (route) => (await wait, route.fulfill({ json: box(...sends) })));
    return free;
  };
  /** Iris only looks from now on (`observe`), or it follows the rules again. The page reads it at the next `beat`. */
  const goes = async (mode, beat = () => later(page, 5000)) => {
    answers.status = { ...STATUS, mode };
    const read = page.waitForResponse("**/api/status");
    await beat();
    await (await read).finished();
    await later(page, 100);
  };
  const come = async (name, ids) => {
    await page.getByRole("heading", { name }).waitFor();
    await row(page, ids.at(-1)).waitFor();
    assert.deepEqual([await groups(page), await rows(page), await page.getByRole("button", { name: /Show (it|them)/ }).count()], [[name], ids, 0]);
  };
  let free = await late([send(14), send(15)]);
  await page.evaluate(() => (location.hash = "#/activity/outbox"));
  await title(page, "Outbox");
  await goes("observe");
  assert.deepEqual(await rows(page), []);
  free();
  await come(LOOKS, ["d-14", "d-15"]);
  await goes("apply");
  await come("Leaves soon", ["d-14", "d-15"]);
  await see("hidden");
  await page.clock.fastForward(6 * 60_000);
  free = await late([send(14), send(15), send(16)]);
  // The page reads at once when the person comes back. After 5 seconds it would not wait for the Outbox any more.
  await goes("observe", () => see("visible"));
  await come(LOOKS, ["d-14", "d-15"]);
  free();
  await come(LOOKS, ["d-14", "d-15", "d-16"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the reason changes while a new mail waits for a press: the titles are right at once, and the new mail still waits", async () => {
  const answers = { outbox: box(send(14), send(15), send(17)) };
  const page = await start(DESKTOP, "#/activity/outbox", answers);
  await row(page, "d-17").waitFor();
  answers.outbox = box(send(14), send(15), send(16));
  await later(page, 5000);
  await button(page, "1 new thing came in. Show it").waitFor();
  answers.status = { ...STATUS, mode: "observe" };
  await later(page, 5000);
  await page.getByRole("heading", { name: "Waits until you choose “Follow my rules”" }).waitFor();
  assert.deepEqual([await groups(page), await rows(page)], [["Waits until you choose “Follow my rules”"], ["d-14", "d-15", "d-17"]]);
  assert.match(await row(page, "d-17").innerText(), /It does not wait any more/);
  await button(page, "1 new thing came in. Show it").click();
  await row(page, "d-16").waitFor();
  assert.deepEqual(await rows(page), ["d-14", "d-15", "d-16"]);
  // Also when each mail that stands there is gone, no title says that a mail leaves soon.
  answers.outbox = box(send(18));
  await later(page, 5000);
  await button(page, "1 new thing came in. Show it").waitFor();
  assert.deepEqual([await groups(page), await rows(page)], [["Waits until you choose “Follow my rules”"], ["d-14", "d-15", "d-16"]]);
  answers.status = STATUS;
  await later(page, 5000);
  await page.getByRole("heading", { name: "Leaves soon" }).waitFor();
  answers.status = { ...STATUS, mode: "observe" };
  await later(page, 5000);
  await page.getByRole("heading", { name: "Waits until you choose “Follow my rules”" }).waitFor();
  assert.deepEqual([await groups(page), await rows(page)], [["Waits until you choose “Follow my rules”"], ["d-14", "d-15", "d-16"]]);
  await button(page, "1 new thing came in. Show it").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the reason above the mails is the one of the mails that stand there, not of a new one that waits for a press", async () => {
  const BCC = "Waits, because Iris did not check yet that Gmail hides Bcc";
  const answers = { outbox: box(send(14), send(15)) };
  const page = await start(DESKTOP, "#/activity", answers);
  await row(page, "d-14").waitFor();
  answers.outbox = box(send(16, { bcc_check: "gmail" }));
  await later(page, 5000);
  await button(page, "1 new thing came in. Show it").waitFor();
  assert.match(await row(page, "d-14").innerText(), /It does not wait any more/);
  assert.equal(await page.locator(".list").getByText(BCC).count(), 0);
  await button(page, "1 new thing came in. Show it").click();
  await row(page, "d-16").waitFor();
  assert.equal(await page.locator(".list").getByText(BCC, { exact: true }).count(), 1);
  assert.doesNotMatch(await row(page, "d-16").innerText(), /Waits/);
  // Two mails with different reasons have no words above them, so each one says its own.
  answers.outbox = box(send(16, { bcc_check: "gmail" }), send(17));
  await later(page, 5000);
  await button(page, "1 new thing came in. Show it").click();
  await row(page, "d-17").waitFor();
  assert.equal(await page.locator(".list").getByText(BCC, { exact: true }).count(), 0);
  assert.match(await row(page, "d-16").innerText(), new RegExp(BCC));
  // In the full list, a mail that stands below another title says its reason itself.
  answers.outbox = box(send(16), send(17));
  await later(page, 5000);
  await page.evaluate(() => (location.hash = "#/activity/outbox"));
  await row(page, "d-17").waitFor();
  answers.outbox = box(send(16, { bcc_check: "gmail" }), send(17));
  await later(page, 5000);
  await button(page, "1 thing changed. Show it").waitFor();
  assert.deepEqual([await groups(page), await rows(page)], [["Leaves soon"], ["d-16", "d-17"]]);
  assert.match(await row(page, "d-16").innerText(), new RegExp(BCC));
  await button(page, "1 thing changed. Show it").click();
  await page.getByRole("heading", { name: BCC }).waitFor();
  assert.doesNotMatch(await row(page, "d-16").innerText(), /Waits/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a job or a request of the list that Iris does not have any more: Next goes to the one after it", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const page = await start(options, "#/activity/jobs");
    await page.route(/api\/(jobs\/j-14|changesets\/cs-77)$/, (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
    const ids = await rows(page);
    for (const [id, words] of [["j-14", "Iris does not have this job."], ["cs-77", "Iris does not have this request."]]) {
      await row(page, id).click();
      await page.locator(".pane").getByText(words).waitFor();
      await button(page, "Next").click();
      await page.waitForFunction((to) => location.hash.endsWith(`/${to}`), ids[ids.indexOf(id) + 1]);
      if (options === PHONE) await page.evaluate(() => (location.hash = "#/activity/jobs"));
      await row(page, "cs-77").waitFor();
    }
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("at midnight of the owner each day has its new title, and nothing else moved before", async () => {
  const page = await start(DESKTOP, "#/activity/history", { ledger: { entries: [step(3, { at: "2026-11-17T09:00:00Z" }), step(2, { at: "2026-11-16T09:00:00Z" })], next: null }, jobs: NONE, "brief/hidden": { count: 0, items: [], next: null } });
  await row(page, "l-3").waitFor();
  assert.deepEqual(await groups(page), ["Today", "Yesterday"]);
  const zone = await page.evaluate(async () => (await (await fetch("/api/status")).json()).zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const left = 24 * 60 - new Date(NOW.toLocaleString("en-US", { timeZone: zone })).getHours() * 60 - NOW.getMinutes();
  await page.clock.fastForward((left - 2) * 60_000);
  assert.deepEqual(await groups(page), ["Today", "Yesterday"]);
  await later(page, 4 * 60_000);
  await page.getByRole("heading", { name: "Mon, Nov 16" }).waitFor();
  assert.deepEqual(await groups(page), ["Yesterday", "Mon, Nov 16"]);
  await page.close();
});

test("a job that goes to another group keeps its place, and the button brings it to its group of now", async () => {
  const job = { id: "j-1", goal: "Goal", created: "2026-11-16T09:00:00Z", updated: "2026-11-16T09:00:00Z", state: "needs_you", question: "Go on?" };
  let now = job;
  const more = [];
  const sessions = { "j-1": { id: "se-1", agent: "iris", state: "running" } };
  const page = await start(DESKTOP, "#/activity/jobs", { changesets: { changesets: [] }, jobs: (q) => ({ jobs: q.get("state") === "open" ? [now, ...more] : [], next: null, sessions }) });
  await row(page, "j-1").getByText("Go on?").waitFor();
  now = { ...job, state: "working", question: undefined };
  await later(page, 11_000);
  await row(page, "j-1").getByText("Iris works on it").waitFor();
  assert.deepEqual(await groups(page), ["Waits for you"]);
  await button(page, "1 thing changed. Show it").waitFor();
  more.push({ ...now, id: "j-2" });
  await later(page, 11_000);
  await button(page, "2 things changed. Show them").click();
  await page.getByRole("heading", { name: "Works now" }).waitFor();
  assert.deepEqual(await groups(page), ["Works now"]);
  assert.equal(await page.getByRole("button", { name: /changed/ }).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on each phone the way back keeps its name as long as there is room, and a group name with no room is not there", async () => {
  const day = (n) => step(n, { at: `2026-11-16T0${n}:00:00Z` });
  const page = await start(PHONE, "#/activity/history", { ledger: { entries: [day(3), day(2), day(1)], next: null }, "brief/hidden": { count: 0, items: [], next: null } });
  await row(page, "l-2").click();
  await page.locator(".strip .spot").waitFor();
  assert.equal(await page.locator(".strip .back").innerText(), "What happened");
  /** The line above the page with this name, and with a "More" of this width, or none. */
  const line = (name, more) => page.locator(".strip").evaluate((strip, [name, more]) => {
    strip.querySelector(".more")?.remove();
    if (more) strip.insertAdjacentHTML("beforeend", `<div class="${strip.className.replace("strip", "more")}"><button style="width: ${more}px; height: 44px"></button></div>`);
    const back = strip.querySelector(".back span");
    back.textContent = name;
    const box = strip.querySelector(".spot p").getBoundingClientRect();
    const shows = (node) => {
      const words = document.createRange();
      words.selectNodeContents(node);
      const at = words.getBoundingClientRect();
      return at.top >= box.top - 1 && at.bottom <= box.bottom + 1 && at.left >= box.left - 1 && at.right <= box.right + 1;
    };
    const number = [...strip.querySelector(".spot p").childNodes].at(-1);
    const all = [...strip.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
    return {
      full: back.scrollWidth <= back.clientWidth,
      room: innerWidth - 12 - 152 - more - (back.scrollWidth + all[0].width - back.clientWidth),
      group: shows(strip.querySelector(".name")),
      number: shows(number) && number.textContent.trim(),
      small: all.filter((b) => b.width < 43.9 || b.height < 43.9).length,
      over: all.some((b, n) => b.right > innerWidth || (n && b.left < all[n - 1].right - 0.5)),
    };
  }, [name, more]);
  for (const width of [320, 360, 390, 430])
    for (const name of ["Jobs", "Receipts and files", "Re: The contract for the new office, and the keys"])
      for (const more of [0, 88]) {
        await page.setViewportSize({ width, height: 700 });
        const { full, room, group, ...rest } = await line(name, more);
        const at = `${width} ${name} ${more}`;
        assert.deepEqual(rest, { number: "2 of 3", small: 0, over: false }, at);
        assert.equal(full, room >= 0, `${at}: the name is cut only when nothing else can give room (${room})`);
        if (name === "Jobs" && width >= 390 && !more) assert.ok(group, `${at}: the group name has room`);
        if (!full) assert.ok(!group, `${at}: the group name goes away first`);
      }
  await page.close();
  for (const width of [320, 390]) {
    const real = await start({ ...PHONE, viewport: { width, height: 700 } }, "#/activity/history", { ledger: { entries: [day(3), day(2), day(1)], next: null }, "brief/hidden": { count: 0, items: [], next: null } });
    await row(real, "l-2").click();
    await real.locator(".strip .spot").waitFor();
    assert.deepEqual([await misfits(real), real.errors], [[], []]);
    await real.close();
  }
});
