// The helper of the browser tests (ui-page.mjs): it waits for each answer that is on its way, and for no answer that a test holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, serve } from "./ui-page.mjs";

const { start } = await serve("ui-page");
/** The page asks for its status. `window.got` says if the answer came. */
const ask = (page) => page.evaluate(() => ((window.got = false), void fetch("/api/status").then(() => (window.got = true))));
const got = (page) => page.evaluate(() => window.got);

test("still waits for an answer that a handler changes, and also when the page loads again", async () => {
  const page = await start(DESKTOP, "#/settings");
  await page.route("**/api/status", async (route) => {
    const answer = await route.fetch();
    return route.fulfill({ json: { ...(await answer.json()), mode: "apply" } });
  });
  for (let i = 0; i < 3; i++) {
    await ask(page);
    await page.still();
    assert.equal(await got(page), true);
    // The page ends the request of before. The helper does not wait for it.
    await ask(page);
    await page.reload();
  }
  await page.close();
});

test("still waits for a handler that needs time before and after it asks the engine", async () => {
  const page = await start(DESKTOP, "#/settings");
  const time = () => new Promise((done) => setTimeout(done, 300));
  await page.route("**/api/status", async (route) => {
    await time();
    const answer = await route.fetch();
    await time();
    return route.fulfill({ response: answer });
  });
  await ask(page);
  await page.still();
  assert.equal(await got(page), true);
  await page.close();
});

test("still does not wait for a route that a test keeps, and it waits again when the test gives it to the engine", async () => {
  const page = await start(DESKTOP, "#/settings");
  let kept;
  await page.route("**/api/status", (route) => void (kept = route));
  await ask(page);
  await page.still();
  assert.equal(await got(page), false);
  void kept.continue();
  await page.still();
  assert.equal(await got(page), true);
  await page.close();
});

test("still does not wait for an answer that a test holds, and it waits again when the test gives it", async () => {
  const page = await start(DESKTOP, "#/settings");
  let free;
  const wait = held(new Promise((done) => (free = done)));
  await page.route("**/api/status", async (route) => (await wait, route.continue()));
  await ask(page);
  await page.still();
  assert.equal(await got(page), false);
  free();
  await page.still();
  assert.equal(await got(page), true);
  await page.close();
});
