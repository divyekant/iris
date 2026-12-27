// The settings of Iris: the words of each row, and the pages "What Iris may do" and "Time zone".
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { atPress, DESKTOP, held, misfits, PHONE } from "./ui-page.mjs";
import { policy, row, settings } from "./ui-settings.mjs";
import * as fixtures from "../dev/fixtures.ts";

const words = await load("/src/ui/settings.ts");
const start = await settings("ui-settings");
const RUNS = { stopped: false, known: true, seen: true, live: 0, busy: false };

test("the row of the rules says how many there are, or what needs you", () => {
  assert.deepEqual(words.rulesRow(policy()), { sub: "8 rules" });
  assert.deepEqual(words.rulesRow(policy({ rules: fixtures.policy.rules.slice(0, 1) })), { sub: "1 rule" });
  assert.deepEqual(words.rulesRow(policy({ rules: [] })), { sub: "None yet" });
  const error = { line: 3, message: "unknown verb" };
  for (const [more, sub] of [
    [{ file: fixtures.policy.file }, "Changed outside Iris"],
    [{ file: { state: "invalid", error } }, "The file has an error"],
    [{ file: { state: "missing" } }, "The file is missing"],
    // Iris cannot use its own rules: this comes before the state of the file.
    [{ error, file: { state: "missing" } }, "Iris cannot use them"],
  ])
    assert.deepEqual(words.rulesRow(policy(more)), { sub, needs: true });
  // The first start: nobody made a file yet, so nothing is wrong.
  assert.equal(words.block(policy({ version: null, file: { state: "missing" }, rules: [] })), "");
});

test("the title and the first row never say more than Iris does", () => {
  const says = (more, stop = RUNS) => [words.headline(policy(more), stop), words.modeRow(policy(more), stop).sub];
  assert.deepEqual(says({}), ["Iris follows your rules, and asks where they do not decide.", "It follows your rules"]);
  assert.deepEqual(says({ mode: "observe" }), ["Iris only looks. It\u00a0changes\u00a0nothing.", "It only looks"]);
  // One rule allows and one forbids: Iris asks about neither of the two.
  assert.deepEqual(says({ rules: [{ ...fixtures.policy.rules[0], effect: "allow" }, { ...fixtures.policy.rules[0], id: 90, effect: "deny" }] })[0], "Iris follows your rules, and asks where they do not decide.");
  // Rules that only hide or forbid let Iris do nothing by itself.
  const quiet = fixtures.policy.rules.filter((r) => r.effect !== "allow");
  assert.ok(quiet.length);
  // Iris does not ask about what a rule forbids, so no text says that it asks each time.
  for (const rules of [[], quiet, [{ ...quiet[0], effect: "deny" }]]) assert.deepEqual(says({ rules }), ["Iris changes nothing without your yes.", "Only what you say yes to"]);
  assert.deepEqual(says({ error: { line: 1, message: "no" } }), ["Settings", "Nothing, until you correct your rules"]);
  assert.deepEqual(says({}, { ...RUNS, stopped: true }), ["Settings", "Nothing, until you press Resume"]);
  // A job or a change that still runs after a Stop: "nothing" is not true yet.
  for (const more of [{ live: 1 }, { busy: true }])
    assert.deepEqual(words.modeRow(policy(), { ...RUNS, stopped: true, ...more }), { sub: "The stop is not complete" });
  // Before the first answer, nobody knows if Iris is stopped.
  assert.deepEqual(says({}, { ...RUNS, seen: false }), ["Settings", "\u00a0"]);
  assert.deepEqual(says({}, { ...RUNS, known: false }), ["Settings", "Iris does not know if it is stopped"]);
  assert.equal(words.headline(undefined, RUNS), "Settings");
  // While a Stop or a Resume waits for its answer, the engine can have done it already.
  assert.deepEqual(says({}, { ...RUNS, known: false, busyAction: "stop" }), ["Settings", "Iris stops now"]);
  assert.deepEqual(says({}, { ...RUNS, stopped: true, known: false, busyAction: "resume" }), ["Settings", "Iris goes on now"]);
});

test("the row of the model says what stops it, and never more money than there is", () => {
  const said = (more) => words.modelRow({ ...fixtures.model, model: more && { ...fixtures.model.model, ...more } });
  assert.deepEqual(said(null), { sub: "Not set yet", needs: true });
  assert.deepEqual(said({}), { sub: "2.86 USD left" });
  assert.deepEqual(said({ budget_left: "2.999999" }), { sub: "2.99 USD left" });
  assert.deepEqual(said({ budget_left: "1234.5" }), { sub: "1,234.50 USD left" });
  assert.deepEqual(said({ budget_left: "0.29" }), { sub: "0.29 USD left" });
  assert.deepEqual(said({ budget_left: "0.004" }), { sub: "Less than 0.01 USD left" });
  assert.deepEqual(said({ budget_left: null }), { sub: "Approve how much Iris may spend", needs: true });
  for (const budget_left of ["0", "-0.02"]) assert.deepEqual(said({ budget_left }), { sub: "The money is used up", needs: true });
  assert.deepEqual(said({ retry_at: "2026-11-17T10:20:00Z" }), { sub: "It does not answer now" });
  // A model of your own has no price, so it needs no amount.
  assert.deepEqual(said({ provider: "local", price_in: null, price_out: null, budget_left: null }), { sub: "Your own server" });
});

test("the row of an account is yellow only when you must act", () => {
  const [account] = fixtures.status.accounts;
  const said = (more) => words.accountRow({ ...account, ...more });
  assert.deepEqual(said({}), { sub: "Up to date" });
  assert.deepEqual(said({ state: "read_only" }), { sub: "Iris can only read it" });
  assert.deepEqual(said({ state: "removing" }), { sub: "Iris removes it now" });
  assert.deepEqual(said({ mirror_ready_at: null }), { sub: "Iris copies it now" });
  // `iris mirror resync` copies all of it again.
  assert.deepEqual(said({ sync: { kind: "resync", step: 1 } }), { sub: "Iris copies it again now" });
  assert.deepEqual(said({ state: "needs_sign_in" }), { sub: "No new mail until you sign in", needs: true });
  const run = (result, kind = "incremental") => said({ last_sync: { ...account.last_sync, kind, result } });
  // The count of the engine says it, and not the last run (issue 1350).
  assert.deepEqual(said({ messages: { ...account.messages, missing: 2 } }), { sub: "Some mail is missing" });
  assert.deepEqual(said({ messages: { ...account.messages, missing: 2 }, sync: { kind: "resync", step: 1 } }), { sub: "Iris copies it again now" });
  assert.deepEqual(run("ok: history 9120, fetched 3, gone 0, failed 1"), { sub: "Up to date" });
  // The engine syncs again by itself. A check runs only when the person starts one.
  assert.deepEqual(run("3 differences, then error: no disk", "verify"), { sub: "The last check of the copy failed" });
  assert.deepEqual(run("1 differences, 0 skipped\nmessage 18: bad content file, fetched again", "verify"), { sub: "Up to date" });
  const failed = { sub: "The last copy failed. Iris tries again" };
  for (const last of [{ result: "error: 503" }, { result: "3 differences, 0 skipped, then error: 503" }, { result: "stopped: the process ended" }, { ended: null, result: null, after_failure: true }])
    assert.deepEqual(said({ last_sync: { ...account.last_sync, ...last } }), failed);
});

test("the list shows each setting as it is now, and a part with no answer says so", async () => {
  const page = await start(DESKTOP, "#/settings", { model: [500, { error: "The store is busy." }], policy: { ...policy(), file: fixtures.policy.file } });
  // The first setting opens by itself, and adds no step to the history.
  await page.getByRole("heading", { name: "What Iris may do" }).waitFor();
  assert.equal(new URL(page.url()).hash, "#/settings/mode");
  await row(page, /^Your rules Changed outside Iris Needs you$/).waitFor();
  await row(page, /^What reads your mail Iris could not read this$/).waitFor();
  await row(page, /^you@northwind\.example Up to date$/).waitFor();
  await row(page, /^Time zone Europe\/London$/).click();
  await page.getByRole("heading", { name: "Time zone" }).waitFor();
  assert.equal(await row(page, /^Time zone/).getAttribute("aria-current"), "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the last of two quick presses counts, also when the answer to the first one got lost", async () => {
  let now = policy({ version: 3, mode: "observe" });
  const page = await start(DESKTOP, "#/settings/mode", {
    policy: () => now,
    "POST policy/mode": async ({ version, mode }) => {
      await new Promise((done) => setTimeout(done, 60));
      if (version !== now.version) return [409, { error: "The policy changed." }];
      now = { ...now, mode, version: version + 1 };
      return mode === "apply" ? "lost" : now;
    },
  });
  const pane = page.getByRole("radiogroup", { name: "What Iris may do" });
  await pane.getByText("Follow my rules").click();
  await pane.getByText("Only look").click();
  while (page.sent.length < 2) await page.waitForTimeout(20);
  await row(page, /^What Iris may do It only looks$/).waitFor();
  assert.deepEqual(page.sent, [["policy/mode", { version: 3, mode: "apply" }], ["policy/mode", { version: 4, mode: "observe" }]]);
  assert.equal(now.mode, "observe");
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.close();
});

test("a press on a mode changes it at once, and of quick presses the last one counts", async () => {
  let now = policy({ version: 3 });
  const page = await start(DESKTOP, "#/settings/mode", {
    policy: () => now,
    "POST policy/mode": async ({ version, mode }) => {
      await new Promise((done) => setTimeout(done, 60));
      if (version !== now.version) return [409, { error: "The policy changed." }];
      return (now = { ...now, mode, version: version + 1 });
    },
  });
  const pane = page.getByRole("radiogroup", { name: "What Iris may do" });
  await pane.getByText("Only look").click();
  await pane.getByText("Follow my rules").click();
  assert.equal(await pane.getByRole("radio", { checked: true }).getAttribute("value"), "apply");
  await pane.getByText("Only look").click();
  while (page.sent.length < 3) await page.waitForTimeout(20);
  await row(page, /^What Iris may do It only looks$/).waitFor();
  await page.waitForFunction(() => document.querySelector(".list h1").textContent.replace(/\s+/g, " ") === "Iris only looks. It changes nothing.");
  assert.deepEqual(page.sent, [["policy/mode", { version: 3, mode: "observe" }], ["policy/mode", { version: 4, mode: "apply" }], ["policy/mode", { version: 5, mode: "observe" }]]);
  assert.equal(await pane.getByRole("radio", { checked: true }).getAttribute("value"), "observe");
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.close();
});

test("a mode that the engine refuses goes back, and the page says why", async () => {
  const page = await start(DESKTOP, "#/settings/mode", { "POST policy/mode": [409, { error: "The policy file changed." }] });
  const pane = page.getByRole("radiogroup", { name: "What Iris may do" });
  await pane.getByText("Only look").click();
  await page.getByRole("alert").filter({ hasText: "The policy file changed." }).waitFor();
  assert.equal(await pane.getByRole("radio", { checked: true }).getAttribute("value"), "apply");
  await page.close();
});

test("while the rules need you, the mode sends nothing and shows the way to the rules", async () => {
  const page = await start(PHONE, "#/settings/mode", { policy: { ...policy(), file: fixtures.policy.file } });
  const pane = page.getByRole("radiogroup", { name: "What Iris may do" });
  await page.getByText("Your rules changed outside Iris", { exact: true }).waitFor();
  await pane.getByText("Only look").tap();
  await page.getByRole("alert").filter({ hasText: "Your rules come first." }).waitFor();
  assert.equal(await pane.getByRole("radio", { checked: true }).getAttribute("value"), "apply");
  assert.deepEqual(page.sent, []);
  await page.getByRole("button", { name: "Look at your rules" }).tap();
  assert.equal(new URL(page.url()).hash, "#/settings/rules");
  await page.close();
});

test("one button stops Iris, and the same place resumes it", async () => {
  let stopped = false;
  let live = 2;
  const state = () => ({ stopped, since: stopped ? "2026-11-17T10:00:00Z" : null, live: stopped ? live : 0, busy: stopped && live > 0 });
  const page = await start(DESKTOP, "#/settings/mode", {
    stop: state,
    "POST stop": () => ((stopped = true), state()),
    "POST resume": () => ((stopped = false), { ...state(), resumed: true }),
  });
  const button = (name) => page.locator(".pane").getByRole("button", { name, exact: true });
  await button("Stop Iris").focus();
  await page.keyboard.press("Enter");
  await button("Resume").waitFor();
  await page.getByText("The stop is not complete. 2 jobs still run. A change of your mailbox still runs. Press “Stop again” in a moment.").waitFor();
  await row(page, /^What Iris may do The stop is not complete$/).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Resume", "The keyboard stays on the button.");
  await page.keyboard.press("Enter");
  await button("Stop Iris").waitFor();
  // Stop again: now each job ended.
  await page.keyboard.press("Enter");
  await button("Stop again").waitFor();
  live = 0;
  await button("Stop again").click();
  await row(page, /^What Iris may do Nothing, until you press Resume$/).waitFor();
  assert.equal(await button("Stop again").count(), 0);
  assert.deepEqual(page.sent.map(([path]) => path), ["stop", "resume", "stop", "stop"]);
  await page.close();
});

test("when Iris does not know if it is stopped, the page says so and looks again", async () => {
  let answer = [500, { error: "The store is busy." }];
  const page = await start(DESKTOP, "#/settings/mode", { stop: () => answer, "POST stop": "lost" });
  const button = (name) => page.locator(".pane").getByRole("button", { name, exact: true });
  await row(page, /^What Iris may do Iris does not know if it is stopped$/).waitFor();
  await button("Stop Iris").click();
  await page.getByRole("status").filter({ hasText: "Iris did not answer the Stop. Try again" }).waitFor();
  // The Stop came through, although its answer was lost.
  await atPress(page, () => (answer = { stopped: true, since: "2026-11-17T10:00:00Z", live: 0, busy: false }));
  await button("Check again").focus();
  await page.keyboard.press("Enter");
  await button("Resume").waitFor();
  await page.waitForFunction(() => document.activeElement.textContent === "Resume");
  assert.equal(await button("Check again").count(), 0);
  await page.close();
});

test("with no answer of the engine, the list does not say that Iris does nothing", async () => {
  // Iris can still work: only this browser cannot ask it.
  for (const lost of ["lost", [401, { error: "Sign in." }]]) {
    const page = await start(DESKTOP, "#/settings/mode", { policy: lost, status: lost, stop: lost, model: lost, measures: lost });
    await row(page, /^What Iris may do Not known, until Iris answers$/).waitFor();
    await page.close();
  }
});

test("a new time zone counts at once, and a lost answer is not called saved", async () => {
  let now = { time_zone: "Europe/London", time_zone_set: false };
  let bad = false;
  let answer = ({ zone }) => (now = { time_zone: zone ?? "Europe/London", time_zone_set: !!zone });
  const page = await start(DESKTOP, "#/settings/zone", { status: () => (bad ? [500, { error: "The store is busy." }] : { ...fixtures.status, ...now }), "POST zone": (body) => answer(body) });
  const zone = page.getByRole("combobox", { name: "Your time zone" });
  assert.equal(await zone.evaluate((e) => e.selectedOptions[0].textContent), "Automatic (Europe/London)");
  await zone.selectOption("America/Los_Angeles");
  await page.getByText("Saved. It counts from now on.").waitFor();
  await row(page, /^Time zone America\/Los Angeles$/).waitFor();
  // The save worked, and each read after it fails: the new zone stays.
  bad = true;
  await zone.selectOption("Europe/Paris");
  while (page.sent.length < 2) await page.waitForTimeout(20);
  await page.getByText("Saved. It counts from now on.").waitFor();
  assert.equal(await zone.inputValue(), "Europe/Paris");
  await row(page, /^Time zone Europe\/Paris$/).waitFor();
  bad = false;
  answer = () => "lost";
  await zone.selectOption("Asia/Tokyo");
  await page.getByRole("alert").filter({ hasText: "Iris does not know if it saved the time zone." }).waitFor();
  assert.equal(await zone.inputValue(), "Europe/Paris");
  assert.equal(await page.getByText("Saved. It counts").count(), 0);
  assert.deepEqual(page.sent, [["zone", { zone: "America/Los_Angeles" }], ["zone", { zone: "Europe/Paris" }], ["zone", { zone: "Asia/Tokyo" }]]);
  await page.close();
});

test("a setting that Iris could not read says so, and Try again reads it", async () => {
  let bad = true;
  const page = await start(DESKTOP, "#/settings/zone", { status: () => (bad ? [500, { error: "The store is busy." }] : fixtures.status) });
  const box = page.locator(".pane").getByRole("alert");
  await box.filter({ hasText: "Iris could not read your time zone" }).waitFor();
  // The page also reads the status by its clock. Only a read after the press can be good, or the button goes away before the press.
  await page.exposeFunction("pressed", () => (bad = false));
  await page.evaluate(() => addEventListener("click", () => window.pressed(), { capture: true, once: true }));
  await box.getByRole("button", { name: "Try again" }).click();
  await page.getByRole("combobox", { name: "Your time zone" }).waitFor();
  await page.close();
});

test("the settings fit a small phone", async () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }])
    for (const hash of ["", "/mode", "/zone"]) {
      const page = await start({ ...PHONE, viewport }, `#/settings${hash}`, { status: { ...fixtures.status, accounts: [{ ...fixtures.status.accounts[0], address: "a-very-long-name-of-a-person@a-very-long-name-of-a-company.example", state: "needs_sign_in" }] } });
      await page.locator(hash ? ".pane h1" : ".list h1").waitFor();
      assert.deepEqual(await misfits(page), [], `${viewport.width} ${hash}`);
      await page.close();
    }
});

test("the words about the “Never” rules stand only beside the mode that uses the rules", async () => {
  const page = await start(DESKTOP, "#/settings/mode", { policy: policy({ mode: "observe" }) });
  const never = page.locator(".pane").getByText("and none that they forbid");
  await never.waitFor();
  assert.equal(await never.count(), 1);
  assert.match(await never.innerText(), /Iris makes the changes that your rules allow/);
  await page.close();
});

test("no word says that Iris follows the rules before the first answer about Stop", async () => {
  for (const answer of [{ stopped: true, since: "2026-11-16T08:00:00Z", live: 0, busy: false }, [500, { error: "The store is busy." }]]) {
    let give;
    const page = await start(DESKTOP, "#/settings/mode", { stop: () => held(new Promise((done) => (give = () => done(answer)))) });
    await row(page, /^Your rules 8 rules$/).waitFor();
    assert.equal(await page.locator(".list h1").textContent(), "Settings");
    assert.equal(await page.locator(".list").getByText("It follows your rules").count(), 0);
    give();
    await row(page, Array.isArray(answer) ? /^What Iris may do Iris does not know if it is stopped$/ : /^What Iris may do Nothing, until you press Resume$/).waitFor();
    await page.close();
  }
});

test("after a failed read, the list and the page say that they can be old", async () => {
  let bad = false;
  const answer = (good) => () => (bad ? [500, { error: "The store is busy." }] : good);
  const page = await start(DESKTOP, "#/settings/mode", { policy: answer(policy({ mode: "observe" })), status: answer({ ...fixtures.status, time_zone: null, time_zone_set: false }) });
  await row(page, /^What Iris may do It only looks$/).waitFor();
  // The engine has no name for the zone of its machine, and this browser can be on another one.
  await row(page, /^Time zone The one of the machine that runs Iris$/).waitFor();
  bad = true;
  await row(page, /^Time zone/).click();
  await page.getByText("This page can be old").waitFor();
  await page.getByText("Iris could not read your time zone again. The store is busy.").waitFor();
  await row(page, /^Time zone Last known: The one of the machine that runs Iris$/).waitFor();
  await row(page, /^What Iris may do/).click();
  await page.getByText("Iris could not read what it may do again. The store is busy.").waitFor();
  await row(page, /^What Iris may do Last known: It only looks$/).waitFor();
  assert.equal(await page.locator(".list h1").textContent(), "Settings");
  bad = false;
  await page.locator(".pane").getByRole("button", { name: "Try again" }).click();
  await page.getByText("This page can be old").waitFor({ state: "detached" });
  await row(page, /^What Iris may do It only looks$/).waitFor();
  await page.close();
});

test("a change whose answer got lost is saved when the next read shows it", async () => {
  let zone = "Europe/London";
  let mode = "observe";
  for (const [hash, press, end] of [
    ["zone", (page) => page.getByRole("combobox", { name: "Your time zone" }).selectOption("Asia/Tokyo"), (page) => page.getByText("Saved. It counts from now on.").waitFor()],
    ["mode", (page) => page.locator(".pane").getByText("Follow my rules", { exact: true }).click(), (page) => row(page, /^What Iris may do It follows your rules$/).waitFor()],
  ]) {
    const page = await start(DESKTOP, `#/settings/${hash}`, {
      status: () => ({ ...fixtures.status, time_zone: zone, time_zone_set: true }),
      policy: () => policy({ mode }),
      "POST zone": (body) => ((zone = body.zone), "lost"),
      "POST policy/mode": (body) => ((mode = body.mode), "lost"),
    });
    await press(page);
    await end(page);
    assert.equal(await page.locator(".pane").getByRole("alert").count(), 0, hash);
    await page.close();
  }
});

test("a list of accounts that Iris could not read is not an empty list", async () => {
  let good = false;
  const page = await start(DESKTOP, "#/settings/mode", { status: () => (good ? fixtures.status : [500, { error: "The store is busy." }]) });
  await row(page, /^Your accounts Iris could not read this$/).waitFor();
  good = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await row(page, /^you@example\.com/).waitFor();
  assert.equal(await row(page, /^Your accounts/).count(), 0);
  await page.close();
});
