// One mail of the Outbox (client/src/ui/places/Outgoing.svelte) in headless Chromium, on the phone and the desktop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { start } = await serve("ui-outgoing");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const SMALL = { ...PHONE, viewport: { width: 320, height: 480 } };

for (const [name, options, draft] of [["desktop", DESKTOP, "d-15"], ["phone", PHONE, "d-14"], ["small phone", SMALL, "d-16"]]) {
  test(`${name}: stop a mail, send it again after a warning, and edit it`, async () => {
    const page = await start(options, `#/activity/${draft}`, undefined, "apply");
    await page.getByText("This mail leaves soon").waitFor();
    assert.deepEqual(await misfits(page), []);
    // The words of the mail stand apart from the line about it, as in each other mail.
    const [line, words] = await Promise.all(["small", "p"].map((part) => page.locator(`.mine > ${part}`).first().boundingBox()));
    assert.equal(Math.round(words.y - line.y - line.height), 8);
    await button(page, "Stop it").click();
    await page.getByText("Stopped. It does not leave.").waitFor();
    assert.deepEqual(await misfits(page), []);
    await button(page, "Send").click();
    const check = page.getByText(/^You never wrote to .* press Send again\.$/);
    await check.waitFor();
    const bar = await page.locator(options === DESKTOP ? ".answers" : ".dock").boundingBox();
    await page.waitForFunction(([y, el]) => [...document.querySelectorAll(el)].some((e) => e.getBoundingClientRect().bottom <= y + 1), [bar.y, ".box.look"]);
    // On each screen, one press leads to the field.
    await button(page, "Edit").click();
    await page.getByRole("textbox", { name: draft === "d-14" ? /^Reply to/ : "Subject" }).waitFor();
    assert.deepEqual(await misfits(page), []);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

for (const [name, options] of [["desktop", DESKTOP], ["small phone", SMALL]]) {
  test(`${name}: a draft that another window sends keeps the words here, and leads to its mail`, async () => {
    const page = await start(options, "#/activity", undefined, "apply");
    let gone = false;
    await page.route("**/api/drafts/d-16", async (route) => {
      const draft = await (await fetch(route.request().url())).json();
      const send = { state: "waiting", draft: "d-16", sending: true, leaves_at: new Date(Date.now() + 60_000).toISOString() };
      await route.fulfill({ json: { ...draft, ...(gone ? { change: null, send } : { change: "update", send: null }) } });
    });
    await page.evaluate(() => (location.hash = "#/activity/d-16"));
    await button(page, "Edit").click();
    const words = page.locator("textarea[name=body]");
    await words.fill("My own words");
    // Another window sends the draft now.
    gone = true;
    await page.route("**/api/write", (route) => route.fulfill({ status: 409, json: { error: "This draft changed.", stale: true } }));
    await button(page, "Send").click();
    await page.getByText("This draft is on its way, from another place. Your words here did not leave.").first().waitFor();
    assert.equal(await words.count(), 0);
    assert.ok(await page.getByText("My own words").isVisible());
    assert.equal(await button(page, "Send").count(), 0);
    assert.deepEqual(await misfits(page), []);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/shut-${name.replace(" ", "-")}.png` });
    await button(page, "See the mail").click();
    await page.getByText("This mail leaves soon").first().waitFor();
    // The 409 is a line of the browser, not an error of the page.
    assert.deepEqual(page.errors.filter((e) => !/409/.test(e)), []);
    await page.close();
  });
}
