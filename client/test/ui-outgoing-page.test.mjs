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
