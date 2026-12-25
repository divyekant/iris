// A page with the reply part (dev/PartsReply.svelte) in headless Chromium, on the phone and the desktop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { start: open } = await serve("ui-reply");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const focus = (page) => page.evaluate(() => document.activeElement?.getAttribute("name") || document.activeElement?.textContent?.trim() || document.activeElement?.tagName);
async function start(options, hash = "#/brief/c-841") {
  const page = await open(options, hash, "dev/parts.html");
  await page.getByText("so the board sees the trend").last().waitFor();
  return page;
}
/** Open the field. On the phone, a button opens it. */
const field = async (page, small) => (small ? button(page, "Reply").click() : page.getByRole("textbox", { name: "Reply to Priya Raman" }).click());
const SMALL = { ...PHONE, viewport: { width: 320, height: 480 } };

for (const [name, options] of [["desktop", DESKTOP], ["phone", PHONE], ["small phone", SMALL]]) {
  const small = options !== DESKTOP;
  test(`${name}: the words and the people`, async () => {
    const page = await start(options);
    await field(page, small);
    await page.keyboard.type("Hi Priya, yes.");
    await button(page, "Add people").click();
    assert.equal(await focus(page), "cc", "The keyboard goes on in the line that opened.");
    await page.keyboard.insertText("sam@northwind.example, a-very-long-name-of-a-person.and-more@a-long-name.of-a-company.example, dana@ ");
    assert.equal(await page.locator("[name=cc]").inputValue(), "");
    assert.deepEqual(await misfits(page), []);
    // Send waits, and a press goes to the line that stops it.
    await button(page, "Send").click({ force: true });
    await page.getByRole("alert").filter({ hasText: "“dana@” is not a complete address." }).waitFor();
    await page.waitForFunction(() => document.activeElement?.name === "cc");
    await button(page, "Remove dana@").click();
    assert.notEqual(await focus(page), "BODY");
    await button(page, "Write it for me").click();
    await page.getByText("Iris wrote this for you").waitFor();
    assert.deepEqual(await misfits(page), []);
    await button(page, "Undo").click();
    assert.equal(await page.getByRole("textbox", { name: "Reply to Priya Raman" }).inputValue(), "Hi Priya, yes.");
    assert.notEqual(await focus(page), "BODY");
    assert.deepEqual(await misfits(page), []);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test("a new load of the page keeps the words, the people and the files", async () => {
  const page = await start(DESKTOP);
  await field(page, false);
  await page.keyboard.type("Hi Priya");
  await button(page, "Reply to all").click();
  await page.locator("input[type=file]").setInputFiles({ name: "q3.csv", mimeType: "text/csv", buffer: Buffer.from("1,2,3") });
  await page.getByText("q3.csv").waitFor();
  await page.reload();
  await page.getByText("q3.csv").waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Reply to Priya Raman" }).inputValue(), "Hi Priya");
  await page.getByText("sam@northwind.example").waitFor();
  await button(page, "Remove q3.csv").click();
  assert.equal(await page.getByText("q3.csv").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the old look and the new look keep one mail at one place", async () => {
  const page = await open(DESKTOP, "#/write/t-8841", "?look=old");
  await page.locator("textarea").fill("Words of the old look");
  await page.goto(new URL("/dev/parts.html#/brief/c-841", page.url()).href);
  const words = page.getByRole("textbox", { name: "Reply to Priya Raman" });
  await words.waitFor();
  assert.equal(await words.inputValue(), "Words of the old look");
  await words.fill("Words of the new look");
  await page.goto(new URL("/?look=old#/write/t-8841", page.url()).href);
  await page.locator("textarea").waitFor();
  assert.equal(await page.locator("textarea").inputValue(), "Words of the new look");
  await page.close();
});
