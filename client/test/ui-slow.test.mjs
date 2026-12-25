// The page "The AI does not answer" (client/src/ui/places/Slow.svelte) in a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base } = await serve("slow");
const NOW = "2026-11-16T09:05:00Z";
const LATER = "2026-11-16T09:20:00Z";

/** The page with an engine that says `at` in its status. `at.answers` are the answers to "Try now". */
async function start(options, at, hash = "#/brief/slow") {
  const page = await browser.newPage({ ...options, timezoneId: "Europe/London" });
  page.setDefaultTimeout(5000);
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.clock.install({ time: new Date(NOW) });
  page.at = at;
  page.tries = 0;
  await page.route("**/api/status", async (route) => (at.gone ? route.abort() : at.status ? route.fulfill({ status: at.status, json: { error: "The store is busy." } }) : route.fulfill({ json: { ...(await (await route.fetch()).json()), ...at.say } })));
  await page.route("**/api/model/try", async (route) => {
    page.tries++;
    if (at.lost) return route.abort();
    if (at.fail) return route.fulfill({ status: 500, json: { error: "The store is busy." } });
    at.say = { model_fails: true };
    at.status = at.then;
    return route.fulfill({ json: { ...(await (await route.fetch({ url: `${base}api/status`, method: "GET", postData: undefined })).json()), ...at.say } });
  });
  await page.goto(`${base}?look=new${hash}`);
  return page;
}
const heading = (page, name) => page.locator("main").getByRole("heading", { name, exact: true });
const hint = (page) => page.locator(".list").getByRole("button", { name: "The AI does not answer" });

test("the quiet line opens the page, and the page says when Iris tries again", async () => {
  const page = await start(PHONE, { say: { model_retry_at: LATER, model_fails: true } }, "#/brief");
  await hint(page).click();
  await heading(page, "The AI does not answer").waitFor();
  assert.match(await page.locator("main .lead").innerText(), /tries again by itself at 9:20 AM\. Until then, your brief shows/);
  // One step, and it is not violet: Iris does it by itself too.
  assert.deepEqual(await page.locator(".dock .btn").allInnerTexts(), ["Try now"]);
  assert.equal(await page.locator(".btn.go").count(), 0);
  assert.deepEqual(await misfits(page), []);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the quiet line does not wait for the brief", async () => {
  const page = await browser.newPage({ ...DESKTOP, timezoneId: "Europe/London" });
  page.setDefaultTimeout(5000);
  await page.route("**/api/**", (route) => (new URL(route.request().url()).pathname === "/api/status" ? route.fallback() : new Promise(() => {})));
  // Only the status answers, and it has no row of its own for the list.
  await page.route("**/api/status", async (route) => {
    const now = await (await route.fetch()).json();
    await route.fulfill({ json: { ...now, accounts: now.accounts.map((a) => ({ ...a, state: null })), waits_model: 0, model_fails: true } });
  });
  await page.goto(`${base}?look=new#/brief`);
  await hint(page).waitFor();
  await page.getByRole("heading", { name: "Your brief comes now." }).waitFor();
  await page.close();
});

test("Try now does not say that it works before the AI answered", async () => {
  const page = await start(DESKTOP, { say: { model_retry_at: LATER, model_fails: true } });
  await page.getByRole("button", { name: "Try now" }).click();
  await heading(page, "The AI did not answer the last time").waitFor();
  assert.deepEqual([page.tries, await page.getByRole("button", { name: "Try now" }).count(), await hint(page).count()], [1, 0, 1]);
  // The call fails again: a longer wait starts, and the step is there again.
  page.at.say = { model_retry_at: "2026-11-16T10:05:00Z", model_fails: true };
  await page.clock.runFor(3000);
  await heading(page, "The AI does not answer").waitFor();
  assert.match(await page.locator("main .lead").innerText(), /at 10:05 AM/);
  await page.getByRole("button", { name: "Try now" }).click();
  await heading(page, "The AI did not answer the last time").waitFor();
  page.at.say = { model_fails: false };
  await page.clock.runFor(3000);
  await heading(page, "Iris does not wait for the AI now").waitFor();
  await hint(page).waitFor({ state: "detached" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Try now worked, and each read after it fails: the page does not go back to the wait", async () => {
  const page = await start(DESKTOP, { say: { model_retry_at: LATER, model_fails: true }, then: 500 });
  await page.getByRole("button", { name: "Try now" }).click();
  await heading(page, "The AI did not answer the last time").waitFor();
  await page.clock.runFor(10_000);
  assert.equal(await page.getByRole("button", { name: "Try now" }).count(), 0);
  await page.close();
});

test("at the end of the wait the page goes on by itself", async () => {
  const page = await start(DESKTOP, { say: { model_retry_at: "2026-11-16T09:05:40Z", model_fails: true } });
  await heading(page, "The AI does not answer").waitFor();
  page.at.say = { model_fails: true, waits_model: 0 };
  await page.clock.runFor(41_000);
  await heading(page, "The AI did not answer the last time").waitFor();
  // Perhaps no mail is there for a call, and then no call runs. So the page does not say that one runs.
  assert.match(await page.locator("main .lead").innerText(), /with the next mail that it reads/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the next try needs money: the page says so, and does not say that Iris tries now", async () => {
  const page = await start(DESKTOP, { say: { model: true, model_fails: true, waits_model: 3 } });
  await heading(page, "Iris waits for your answer").waitFor();
  // The brief has the same thing as a row, because only the person can end this wait.
  await page.locator(".list").getByText("Say how much Iris may spend").waitFor();
  await page.locator("main").getByRole("button", { name: "Say how much Iris may spend" }).click();
  await page.waitForFunction(() => location.hash.endsWith("/model"));
  // The page there has a way to set the amount.
  await page.locator("main").getByText("iris understand --estimate", { exact: true }).waitFor();
  // A person copies each command as it is, so it has no sign that the shell reads in its own way.
  const commands = await page.locator("main .command code").allTextContents();
  assert.ok(commands.includes("iris model key"), "The way out when the provider refuses the key.");
  for (const c of commands) assert.match(c, /^iris [\w :/.-]+$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("mail that waits for money says so in each state, because no try of Iris ends that wait", async () => {
  for (const say of [{ model_retry_at: LATER, model_fails: true }, { model_fails: true }, {}]) {
    const page = await start(DESKTOP, { say: { model: true, waits_model: 2, ...say } });
    await page.locator("main").getByText("2 new mails wait for your answer.").waitFor();
    const lead = await page.locator("main .lead").innerText();
    assert.match(lead, /[Ss]ay how much Iris may spend/);
    assert.doesNotMatch(lead, /by itself|comes to your brief/);
    assert.equal(await page.getByText("It approves no money.").count(), say.model_retry_at ? 1 : 0);
    await page.locator("main").getByRole("button", { name: "Say how much Iris may spend" }).waitFor();
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("a try that failed says so and keeps the button, and a try with no answer says that Iris does not know", async () => {
  const page = await start(DESKTOP, { say: { model_retry_at: LATER, model_fails: true }, fail: true });
  await page.getByRole("button", { name: "Try now" }).click();
  await page.getByText("Iris could not try now. The store is busy.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Try now" }).count(), 1);
  // No answer: the engine can have ended the wait, so the page does not say that it did not work.
  page.at.lost = true;
  await page.getByRole("button", { name: "Try now" }).click();
  await page.getByText("Iris does not know if it ended the wait. Reload the page to see.").waitFor();
  assert.equal(await page.getByText("Iris could not try now").count(), 0);
  await page.close();
});

test("with no answer of the engine the page is not empty", async () => {
  for (const at of [{ status: 500 }, { gone: true }]) {
    const page = await start(DESKTOP, at);
    await heading(page, "Iris could not load this.").waitFor();
    // Iris answers again, and the page goes on by itself.
    Object.assign(at, { status: 0, gone: false, say: { model_retry_at: LATER, model_fails: true } });
    await page.clock.runFor(6000);
    await heading(page, "The AI does not answer").waitFor();
    await page.close();
  }
});
