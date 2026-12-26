// The helper of the browser tests (ui-page.mjs): it waits for each answer that is on its way, and for no answer that a test holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, serve } from "./ui-page.mjs";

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

test("still does not wait for an answer that a test holds, and it waits again when the test gives it", async () => {
  const page = await start(DESKTOP, "#/settings");
  let free;
  const wait = new Promise((done) => (free = done));
  await page.route("**/api/status", async (route) => (await wait, route.continue()));
  await ask(page);
  await page.still();
  assert.equal(await got(page), false);
  free();
  // The handler goes on after this line.
  await wait;
  await page.still();
  assert.equal(await got(page), true);
  await page.close();
});
