// The first start (client/src/ui/places/Start.svelte) in a browser, with an engine that the test moves on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { atPress, DESKTOP, held, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base } = await serve("ui-start-page");
const READY = "2026-11-16T08:00:00Z";
const box = (more = {}) => ({ id: 1, address: "you@example.com", provider: "gmail", state: null, mirror_ready_at: null, sync: null, last_sync: null, ...more });
const MAILS = { total: 38204, fetched: 12480, understood: 0, gone: 0 };
const JOBS = { model: "claude-small", limit_usd: "0.5" };
const HOSTED = { provider: "anthropic", base_url: null, model: "claude-small", version: 1, has_key: true, price_in: "1.00", price_out: "5.00", budget_left: null, retry_at: null };

/** The engine of a new user. `say` is the status, and `model` the setting of the AI. */
async function start(options, engine = {}, { kept = "", hash = "", still = false } = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  page.sent = [];
  const it = (page.engine = { say: { accounts: [], messages: { total: 0, fetched: 0, understood: 0, gone: 0 }, model: false }, model: null, estimate: { messages: 412, recent: 412, cost: "1.80", code: "abc" }, ...engine });
  const post = (path, answer) =>
    page.route(`**/api/${path}`, async (route) => {
      page.sent.push([path, route.request().postDataJSON()]);
      await route.fulfill({ json: answer(route.request().postDataJSON()) });
    });
  await page.route("**/api/status", async (route) => (await it.late, it.broken ? route.fulfill({ status: 500, json: { error: "The store is busy." } }) : it.away ? route.abort() : route.fulfill({ json: { ...(await (await route.fetch()).json()), ...it.say } })));
  await page.route("**/api/model", async (route) => {
    if (route.request().method() === "POST") {
      page.sent.push(["model", route.request().postDataJSON()]);
      const { provider, model, base_url = null } = route.request().postDataJSON();
      it.model = provider === "local" ? { ...HOSTED, provider, model, base_url, has_key: false, price_in: null, price_out: null } : { ...HOSTED, model };
      it.say = { ...it.say, model: true };
    }
    await route.fulfill({ json: { model: it.model, jobs: JOBS, unchecked: null } });
  });
  await post("model/list", ({ provider }) => ({ models: provider === "local" ? [{ id: "small", name: "small", price_in: null, price_out: null }] : [{ id: "claude-small", name: "Claude Small", price_in: "1.00", price_out: "5.00" }] }));
  // A sign-in waits until the person comes back from Google.
  await post("sign-ins", () => ({ id: "s1", url: "https://provider.example/1", ends: READY }));
  await page.route("**/api/sign-ins/s1", (route) => route.fulfill({ json: { state: "waits", provider: "gmail", account: null, address: null, testing: false, why: null } }));
  await post("model/estimate", () => it.estimate);
  await post("model/budget", ({ budget }) => ({ model: (it.model = { ...it.model, budget_left: budget }), jobs: JOBS }));
  if (kept) await page.addInitScript((word) => localStorage.getItem("iris.first") ?? localStorage.setItem("iris.first", word), kept);
  // `still`: the time of the page stands, and only the test moves it on.
  if (still) await page.clock.install({ time: READY }), await page.clock.pauseAt(Date.parse(READY) + 1000);
  await page.goto(`${base}${hash}`);
  page.done = async () => (assert.deepEqual(page.errors, []), await page.unrouteAll({ behavior: "ignoreErrors" }), await context.close());
  return page;
}
const title = (page, name) => page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
const press = (page, name) => page.getByRole("button", { name, exact: true }).click();
const connected = { say: { accounts: [box()], messages: MAILS, model: false } };

for (const [name, size] of [["phone", PHONE], ["desktop", DESKTOP]])
  test(`${name}: from no mailbox to the brief, and a page load goes on at the same step`, async () => {
    const page = await start(size);
    await title(page, "Connect your mailbox.");
    // No places around it, and nothing to press but the steps.
    assert.equal(await page.getByRole("navigation").count(), 0);
    assert.equal(await page.locator(".dock").count(), 0);
    // The command in the terminal connects the mailbox, and the page goes on by itself.
    page.engine.say = connected.say;
    await title(page, "Iris copies your mail.");
    assert.match(await page.locator("main .lead").innerText(), /^12,480 of 38,204 mails from you@example\.com\.$/);
    await page.reload();
    await title(page, "Iris copies your mail.");
    await press(page, "Go on");
    await title(page, "Choose what reads your mail.");
    assert.equal(await page.locator(".stage [aria-current]").innerText(), "Read");
    assert.match(await page.locator(".stage").innerText(), /Copy\s+32%/);
    await page.reload();
    await title(page, "Choose what reads your mail.");
    await page.getByText("Anthropic", { exact: true }).click();
    await page.getByLabel("API key").fill("sk-test");
    await press(page, "Test and save");
    await title(page, "How much may Iris spend?");
    await page.getByText("Iris must read about 412 mails.").waitFor();
    assert.equal(await page.getByLabel("Iris may spend").inputValue(), "5.00 USD");
    await page.reload();
    await title(page, "How much may Iris spend?");
    // Back shows the AI that is saved, and the way on needs no second test.
    await press(page, "Back");
    await title(page, "Choose what reads your mail.");
    await press(page, "Go on");
    await title(page, "How much may Iris spend?");
    await press(page, "Approve");
    await title(page, "Your newest mail is here.");
    assert.deepEqual(page.sent.at(-1), ["model/budget", { code: "abc", budget: "5" }]);
    await press(page, "Open the brief");
    await page.getByRole("navigation", { name: "Places" }).waitFor();
    await page.getByRole("heading", { name: "Your first brief grows now." }).waitFor();
    await page.reload();
    await page.getByRole("navigation", { name: "Places" }).waitFor();
    assert.equal(await page.locator(".start").count(), 0);
    await page.done();
  });

test("an amount of 0 USD keeps the step of the money, and the last step promises no end of the reading", async () => {
  const page = await start(DESKTOP, { ...connected, model: HOSTED }, { kept: "read" });
  await title(page, "How much may Iris spend?");
  await page.getByLabel("Iris may spend").fill("0");
  await press(page, "Approve");
  await page.getByText("You approved 0 USD").waitFor();
  await title(page, "How much may Iris spend?");
  await page.getByLabel("Iris may spend").fill("5");
  await press(page, "Approve");
  await title(page, "Your newest mail is here.");
  // One mail of the copy is a draft. Iris never reads it, so no count goes to the end.
  page.engine.say = { ...connected.say, accounts: [box({ mirror_ready_at: READY })], messages: { total: 40, fetched: 40, understood: 39, gone: 0 } };
  await page.getByText("It read 39 mails so far.").waitFor();
  assert.equal(await page.locator("main").getByText(/reads it now|of 40/).count(), 0);
  await page.done();
});

test("a cost that takes long is asked for one time only, and a mailbox that goes away brings the first step", async () => {
  const page = await start(DESKTOP, { ...connected, model: HOSTED, estimate: { messages: 0, recent: 0, cost: "0", code: "abc" } }, { kept: "read" });
  await title(page, "How much may Iris spend?");
  const asked = () => page.sent.filter(([path]) => path === "model/estimate").length;
  while (!asked()) await page.waitForTimeout(20);
  const before = asked();
  // From now on, no answer comes. A new question every 5 seconds would be here two times more.
  await page.route("**/api/model/estimate", (route) => void page.sent.push(["model/estimate", route.request().postDataJSON()]));
  await page.waitForTimeout(12_000);
  assert.equal(asked() - before, 1);
  page.engine.say = { ...connected.say, accounts: [box({ state: "removing" })] };
  await title(page, "Connect your mailbox.");
  await page.done();
});

test("while Iris removes another mailbox, no count and no bar tells about the copy", async () => {
  const two = (more) => ({ ...connected.say, accounts: [box({ state: "removing", address: "old@example.com" }), box({ id: 2, ...more })] });
  const page = await start(DESKTOP, { say: two() }, { kept: "begun" });
  await title(page, "Iris copies your mail.");
  const said = () => page.locator("main").innerText();
  assert.match(await said(), /Iris removes another mailbox now\. After that, you see here how far the copy of you@example\.com is\./);
  assert.equal(await page.getByRole("progressbar").count(), 0);
  page.engine.say = two({ state: "needs_sign_in" });
  await title(page, "The copy stopped.");
  assert.doesNotMatch(await said(), /\d,\d|\d mails|%/);
  page.engine.say = two({ mirror_ready_at: READY });
  await title(page, "Your mail is here.");
  assert.match(await said(), /Iris copied the mail from you@example\.com\./);
  await page.done();
});

test("your own server costs nothing, so no page asks for money", async () => {
  const page = await start(DESKTOP, connected, { kept: "read" });
  await title(page, "Choose what reads your mail.");
  await page.getByText("My own server", { exact: true }).click();
  await page.getByLabel("Address of your AI server").fill("http://localhost:11434/v1");
  await press(page, "Test and save");
  await title(page, "Your newest mail is here.");
  assert.equal(page.sent.some(([path]) => path === "model/estimate"), false);
  await page.done();
});

test("a first start that opens during the copy stays when the copy completes", async () => {
  for (const load of [false, true]) {
    const page = await start(DESKTOP, connected);
    await title(page, "Iris copies your mail.");
    page.engine.say = { ...connected.say, accounts: [box({ mirror_ready_at: READY })], messages: { ...MAILS, fetched: MAILS.total } };
    if (load) await page.reload();
    await title(page, "Your mail is here.");
    await press(page, "Go on");
    await title(page, "Choose what reads your mail.");
    await page.done();
  }
});

test("the AI and the money can wait, and the brief opens", async () => {
  for (const model of [null, HOSTED]) {
    const page = await start(PHONE, { ...connected, model }, { kept: "read" });
    await title(page, model ? "How much may Iris spend?" : "Choose what reads your mail.");
    await press(page, "Do this later");
    await page.getByRole("navigation", { name: "Places" }).waitFor();
    assert.equal(page.sent.some(([path]) => path === "model" || path === "model/budget"), false);
    await page.done();
  }
});

test("a copy that stopped is yellow at its step, and the page goes on after the sign-in", async () => {
  const ended = { ...connected.say, accounts: [box({ state: "needs_sign_in" })] };
  const page = await start(DESKTOP, { say: ended }, { kept: "begun" });
  await title(page, "The copy stopped.");
  assert.match(await page.locator("main .lead").innerText(), /^Google stopped the sign-in of you@example\.com\. Iris copied 12,480 of 38,204 mails\.$/);
  // The sign-in is the next step, and its link has its address before the press.
  assert.equal(await page.getByRole("link", { name: "Sign in at Google" }).getAttribute("href"), "https://provider.example/1");
  assert.deepEqual([await page.locator(".stage li").nth(1).innerText().then((t) => t.replace(/\s+/g, " ").trim()), await page.locator(".eye .petal").count(), await page.locator(".btn.go").count()], ["Copy Stopped", 1, 1]);
  // The yellow petal stands where the copy stopped, also after its motion: at the end of the last part that is there, from the top.
  const turn = () => page.locator(".eye .petal").evaluate(async (e) => (await Promise.all(e.getAnimations().map((a) => a.finished)), ((m) => Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI))(e.getScreenCTM())));
  assert.equal(await turn(), Math.round((8 / 25) * 360 - 90));
  // The other steps do not wait for it, and they still say it.
  await press(page, "Go on");
  await title(page, "Choose what reads your mail.");
  await press(page, "Sign in again");
  await title(page, "The copy stopped.");
  page.engine.say = connected.say;
  await title(page, "Iris copies your mail.");
  assert.equal(await page.locator(".eye .petal").count(), 0);
  await page.done();
});

test("the cost says that more mail comes after the sign-in when the copy stopped, and not that it runs", async () => {
  const page = await start(DESKTOP, { say: { ...connected.say, accounts: [box({ state: "needs_sign_in" })] }, model: HOSTED }, { kept: "read" });
  await page.getByText("More mail comes after you sign in again.").waitFor();
  page.engine.say = connected.say;
  await page.getByText("The copy still runs, so more mail comes.").waitFor();
  assert.equal(await page.getByText("More mail comes after you sign in again.").count(), 0);
  await page.done();
});

test("one mailbox copies and one stopped: the page shows the copy, and the way to sign in at each step", async () => {
  const other = box({ id: 2, address: "work@example.com", state: "needs_sign_in" });
  for (const accounts of [[box(), other], [other, box()]]) {
    const page = await start(PHONE, { say: { ...connected.say, accounts } }, { kept: "begun" });
    await title(page, "Iris copies your mail.");
    await page.getByText("Google stopped the sign-in of work@example.com.").waitFor();
    await page.getByRole("link", { name: "Sign in at Google" }).waitFor();
    assert.deepEqual(page.sent, [["sign-ins", { account: 2 }]]);
    await press(page, "Go on");
    await title(page, "Choose what reads your mail.");
    await page.getByText("One copy stopped").waitFor();
    await press(page, "Sign in again");
    await title(page, "Iris copies your mail.");
    assert.deepEqual(await misfits(page), []);
    await page.done();
  }
});

test("the iris is complete only when the copy is complete", async () => {
  const page = await start(DESKTOP, { ...connected, model: { ...HOSTED, budget_left: "5" } }, { kept: "read" });
  await title(page, "Your newest mail is here.");
  const parts = () => page.locator(".start .eye g").count();
  assert.equal(await parts(), 8);
  page.engine.say = { ...connected.say, messages: { ...MAILS, fetched: 38204, understood: 38204 } };
  await title(page, "Your brief is ready.");
  // The count is there, but the engine did not say that the copy is complete.
  assert.equal(await parts(), 24);
  page.engine.say = { ...page.engine.say, accounts: [box({ mirror_ready_at: READY })] };
  await page.waitForFunction(() => document.querySelectorAll(".start .eye g").length === 25);
  await page.done();
});

test("while Iris does not answer, the step and the words stay", async () => {
  const page = await start(DESKTOP, connected, { kept: "read" });
  await title(page, "Choose what reads your mail.");
  await page.getByText("Anthropic", { exact: true }).click();
  await page.getByLabel("API key").fill("sk-test");
  page.engine.away = true;
  await page.getByText("Iris does not answer.").waitFor();
  assert.equal(await page.getByLabel("API key").inputValue(), "sk-test");
  assert.equal(await page.locator("main .btn.go:not(.off)").count(), 0);
  await page.done();
});

test("when a read fails after the first one, the step says that it can be old, and the words stay", async () => {
  for (const kept of ["begun", "read"]) {
    const page = await start(DESKTOP, connected, { kept });
    await title(page, kept === "read" ? "Choose what reads your mail." : "Iris copies your mail.");
    if (kept === "read") {
      await page.getByText("Anthropic", { exact: true }).click();
      await page.getByLabel("API key").fill("sk-test");
    }
    assert.equal(await page.getByText("This page can be old").count(), 0);
    page.engine.broken = true;
    await page.getByText("This page can be old").waitFor();
    await page.getByText("Iris could not read how far the copy is again. The store is busy.").waitFor();
    if (kept === "read") assert.equal(await page.getByLabel("API key").inputValue(), "sk-test");
    await atPress(page, () => (page.engine.broken = false));
    await press(page, "Try again");
    await page.getByText("This page can be old").waitFor({ state: "detached" });
    await page.done();
  }
});

test("an address of another place opens there, and the brief brings the first start", async () => {
  const page = await start(DESKTOP, {}, { hash: "#/settings/accounts" });
  await page.getByRole("navigation", { name: "Places" }).getByRole("button", { name: "Brief" }).click();
  await title(page, "Connect your mailbox.");
  await page.done();
});

test("a browser that has its brief never sees a step, also not for a moment", async () => {
  const page = await start(DESKTOP, { say: {} }, { hash: "#/brief/setup" });
  await page.getByRole("navigation", { name: "Places" }).waitFor();
  assert.equal(await page.locator(".start").count(), 0);
  assert.doesNotMatch(new URL(page.url()).hash, /setup/);
  await page.done();
});

test("a status that takes long gives way to the frame, and the first start goes on when it comes", async () => {
  for (const kept of ["", "begun", "read"]) {
    let come;
    const page = await start(DESKTOP, { ...connected, late: held(new Promise((done) => (come = done))) }, { kept, still: true });
    if (kept) await page.locator(".start").waitFor();
    await page.clock.fastForward(4000);
    assert.equal(await page.locator(".rail, .list").count(), 0);
    assert.equal(await page.locator(".start").count(), kept ? 1 : 0, "a new browser does not know yet if the first start is due");
    await page.clock.resume();
    await page.getByRole("navigation", { name: "Places" }).waitFor();
    assert.equal(await page.locator(".start").count(), 0);
    come();
    await title(page, kept === "read" ? "Choose what reads your mail." : "Iris copies your mail.");
    await page.done();
  }
});

test("a browser that blocks its storage can do each step", async () => {
  const page = await start(DESKTOP, connected);
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } }));
  await page.reload();
  await title(page, "Iris copies your mail.");
  await press(page, "Go on");
  await title(page, "Choose what reads your mail.");
  // No AI is set, so a page load starts at the copy.
  await page.reload();
  await title(page, "Iris copies your mail.");
  await press(page, "Go on");
  await title(page, "Choose what reads your mail.");
  // The engine has the AI, but no amount for it: the brief opens and asks for the money.
  page.engine.model = { ...HOSTED, budget_left: null };
  page.engine.say = { ...page.engine.say, model: true, waits_model: 3 };
  await page.reload();
  await page.getByRole("navigation", { name: "Places" }).waitFor();
  await page.getByText("Say how much Iris may spend").first().waitFor();
  assert.equal(await page.locator(".start").count(), 0);
  await page.done();
});

test("the keyboard goes on at the new step", async () => {
  const page = await start(DESKTOP, connected, { kept: "begun" });
  await title(page, "Iris copies your mail.");
  await page.getByRole("button", { name: "Go on" }).focus();
  await page.keyboard.press("Enter");
  await title(page, "Choose what reads your mail.");
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "ARTICLE");
  await page.done();
});

test("each step fits on each window", async () => {
  const steps = [
    ["Connect your mailbox.", {}, ""],
    ["Iris copies your mail.", connected, "begun"],
    ["The copy stopped.", { say: { ...connected.say, accounts: [box({ state: "needs_sign_in", address: `${"long.".repeat(12)}name@example.com` })] } }, "begun"],
    ["Choose what reads your mail.", connected, "read"],
    ["How much may Iris spend?", { ...connected, model: HOSTED }, "read"],
    ["Your newest mail is here.", { ...connected, model: { ...HOSTED, budget_left: "5" } }, "read"],
  ];
  for (const [name, engine, kept] of steps) {
    const page = await start(DESKTOP, engine, { kept });
    await title(page, name);
    for (const [width, height] of [[1440, 900], [881, 600], [880, 700], [390, 844], [320, 300]]) {
      await page.setViewportSize({ width, height });
      assert.deepEqual(await misfits(page), [], `${name} at ${width}`);
      const wide = await page.evaluate(() => [...document.querySelectorAll(".start, .start .scroll")].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.className));
      assert.deepEqual(wide, [], `${name} at ${width}`);
    }
    await page.done();
  }
});
