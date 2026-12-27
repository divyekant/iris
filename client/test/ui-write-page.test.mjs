// The page "Write" of Iris in headless Chromium, on the phone and the desktop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, misfits, PHONE, serve } from "./ui-page.mjs";

const { start } = await serve("ui-write");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const line = (page, name) => page.locator(`[name="${name}"]`);
const focus = (page) => page.evaluate(() => document.activeElement?.getAttribute("name") || document.activeElement?.textContent?.trim() || document.activeElement?.tagName);
const SMALL = { ...PHONE, viewport: { width: 320, height: 480 } };

for (const [name, options] of [["desktop", DESKTOP], ["phone", PHONE], ["small phone", SMALL]]) {
  const small = options !== DESKTOP;
  test(`${name}: a new mail, from the first letter to Stop it`, async () => {
    const page = await start(options, "#/brief/write", undefined, "apply");
    const mails = [];
    page.on("request", (r) => r.url().endsWith("/api/write") && mails.push(r.postDataJSON()));
    await button(page, "Attach").waitFor();
    // With a keyboard, the person writes at once. On the phone, no keyboard hides the page.
    if (small) assert.notEqual(await focus(page), "to");
    else await page.waitForFunction(() => document.activeElement?.name === "to");
    assert.deepEqual(await misfits(page), []);
    await button(page, "Cc or Bcc").click();
    await page.waitForFunction(() => document.activeElement?.name === "cc");
    // A press on a person of the list (a finger on the phone), and a key. The focus stays in the field.
    const person = (name) => page.getByRole("listbox").getByRole("option", { name });
    await line(page, "to").pressSequentially("da");
    await person("Daniel Acheampong-Worthington").waitFor();
    assert.deepEqual(await misfits(page), []);
    if (small) {
      const { x, y } = await person("Daniel Acheampong-Worthington").boundingBox();
      await page.touchscreen.tap(x + 24, y + 12);
    } else await person("Daniel Acheampong-Worthington").click();
    await button(page, "Remove daniel.acheampong-worthington@harbor-property-group.example").waitFor();
    await page.keyboard.type("dana w");
    await person("Dana Whitfield").waitFor();
    await page.keyboard.press("Tab");
    await button(page, "Remove dana@northwind.example").waitFor();
    assert.equal(await focus(page), "to");
    assert.equal(await page.locator("[role=group] .chip").count(), 2);
    for (const address of ["dana@northwind.example", "daniel.acheampong-worthington@harbor-property-group.example"]) await button(page, `Remove ${address}`).click();
    await line(page, "to").fill("sam@new.example, a-very-long-name-of-a-person.and-more@a-long-name.of-a-company.example, dana@ ");
    await line(page, "subject").fill("Offer for the spring order");
    await line(page, "body").fill("Hello,\n\n" + "The offer for the spring order is in the file. ".repeat(20));
    await page.locator("input[type=file]").setInputFiles({ name: "offer.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(2048) });
    await button(page, "Remove offer.pdf").waitFor();
    assert.deepEqual(await misfits(page), []);
    // Send goes to the line that stops it.
    await button(page, "Send").click({ force: true });
    await page.waitForFunction(() => document.activeElement?.name === "to");
    assert.equal(mails.length, 0);
    await button(page, "Remove dana@").click();
    await button(page, "Send").click();
    const check = page.getByText("You never wrote to sam@new.example and a-very-long-name-of-a-person.and-more@a-long-name.of-a-company.example. sam@new.example looks like sam@northwind.example. If this is right, press Send again.");
    await check.waitFor();
    const bar = async () => (await page.locator(small ? ".dock" : ".answers").boundingBox()).y;
    const { y, height } = await check.boundingBox();
    assert.ok(y > 0 && y + height <= (await bar()) + 1, "The warning is in view.");
    assert.deepEqual(await misfits(page), []);
    await button(page, "Send").click();
    await page.getByText(/^Leaves in 0:\d\d$/).waitFor();
    assert.deepEqual(await misfits(page), []);
    assert.notEqual(await focus(page), "BODY");
    await button(page, "Stop it").click();
    const stopped = page.getByText("Stopped. It does not leave.");
    await stopped.waitFor();
    const at = await stopped.boundingBox();
    assert.ok(at.y > 0 && at.y < options.viewport.height / 2, "The page says that it stopped.");
    assert.equal(await line(page, "subject").inputValue(), "Offer for the spring order");
    if (small) {
      // Each name has a row, the field has none of its own, and a press on a name goes to the field.
      const to = page.getByRole("group", { name: "To", exact: true });
      const names = await to.locator(".chip").count();
      assert.ok((await to.boundingBox()).height <= names * 44 + 1, "The line To has no empty row.");
      const first = await to.locator(".chip b").first().boundingBox();
      await page.touchscreen.tap(first.x + 8, first.y + 8);
      await page.waitForFunction(() => document.activeElement?.name === "to");
      assert.deepEqual(await misfits(page), []);
    }
    // Discard has a way back.
    await button(page, "Discard").click();
    assert.equal(await line(page, "body").inputValue(), "");
    assert.deepEqual(await misfits(page), []);
    await button(page, "Undo").click();
    assert.match(await line(page, "body").inputValue(), /^Hello,/);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

for (const [name, options] of [["desktop", DESKTOP], ["phone", PHONE]]) {
  test(`${name}: a reply from an account that cannot send says why, one time`, async () => {
    const page = await start(options, "#/brief/write/t-8841");
    await page.getByText("so the board sees the trend").last().waitFor();
    for (const [state, words] of [["read_only", /but it cannot send from it/], ["needs_sign_in", /until you sign in again/]]) {
      await page.route("**/api/status", async (route) => {
        const body = await (await route.fetch()).json();
        await route.fulfill({ json: { ...body, accounts: body.accounts.map((a) => ({ ...a, state })) } });
      });
      await page.reload();
      await page.getByText(words).waitFor();
      assert.equal(await page.getByText(words).count(), 1);
      assert.ok(!(await button(page, "Send").count()) && !(await button(page, "Reply").count()));
      assert.deepEqual(await misfits(page), []);
      await page.unroute("**/api/status");
    }
    await page.close();
  });
}

test("a mail that came late with an old date is open on the page of a reply too, and says why", async () => {
  const page = await start(DESKTOP, "#/settings");
  let danger = false;
  await page.route("**/api/threads/t-8841/reply*", async (route) => {
    const body = await (await route.fetch()).json();
    const mail = { ...body.conversation[0], hostile: false, you: false };
    const conversation = [{ ...mail, id: "m-300", text: "The late words", late: true, hostile: danger }, ...Array.from({ length: 9 }, (_, i) => ({ ...mail, id: `m-${200 + i}`, text: `Mail ${i + 1}` }))];
    await route.fulfill({ json: { ...body, conversation } });
  });
  const why = page.getByText("This mail came later than its date says.");
  await page.evaluate(() => (location.hash = "#/brief/write/t-8841"));
  await button(page, "Show 6 older mails").waitFor();
  await page.locator('[data-mail="m-300"]').getByText("The late words").waitFor();
  assert.equal(await why.count(), 1);
  // A dangerous mail does not open by itself.
  danger = true;
  await page.reload();
  await button(page, "Show 7 older mails").waitFor();
  assert.equal(await why.count(), 0);
  await page.close();
});

for (const [name, options] of [["desktop", DESKTOP], ["phone", PHONE], ["small phone", SMALL]]) {
  test(`${name}: Delete draft closes the page, and Undo brings the draft back`, async () => {
    const page = await start(options, "#/activity/outbox", undefined, "apply");
    const row = page.getByText("To lena@northwnd.example");
    await row.click();
    // The page of the mail in the Outbox is under the draft. Both close with the delete.
    await button(page, "Edit").first().click();
    await line(page, "body").waitFor();
    assert.deepEqual(await misfits(page), []);
    await button(page, "Delete draft").click();
    await page.getByText("The draft is in the trash of your mailbox").waitFor();
    await page.waitForFunction(() => location.hash === "#/activity/outbox");
    await row.waitFor({ state: "detached" });
    assert.deepEqual(await misfits(page), []);
    await button(page, "Undo").click();
    await page.getByText("The draft comes back").waitFor();
    await row.waitFor();
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test("the person can write while the draft goes to the trash, and these words stay", async () => {
  const page = await start(DESKTOP, "#/activity/outbox", undefined, "apply");
  await page.getByText("To lena@northwnd.example").click();
  await button(page, "Edit").first().click();
  await line(page, "body").waitFor();
  let answer;
  const waits = new Promise((done) => (answer = done));
  await page.route("**/api/drafts/*/delete", async (route) => (await held(waits), route.continue()));
  const asked = page.waitForRequest("**/api/drafts/*/delete");
  await button(page, "Delete draft").click();
  await asked;
  await line(page, "body").click();
  await page.keyboard.type("My own words. ");
  answer();
  await page.getByText("This draft is in the trash of your mailbox. Your words here did not leave.").waitFor();
  assert.equal(await page.getByText(/My own words\. /).count(), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});
