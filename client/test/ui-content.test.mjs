// What stands in a page of the new look: the mails of a conversation.
// Headless Chromium, on the page dev/parts.html of the dev server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, PHONE, serve } from "./ui-page.mjs";

const { start: open } = await serve("ui-content");
async function start(options, hash) {
  const page = await open(options, hash, "dev/parts.html");
  await page.locator("main article").first().waitFor();
  return page;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });

test("a conversation shows its newest mail, and an older one opens in its place with the keyboard", async () => {
  const page = await start(DESKTOP, "#/brief/m-1");
  const mails = page.locator("[data-mail]");
  // The main mail and the newest one are open. Of five older mails, the last two are lines.
  assert.deepEqual(await mails.evaluateAll((all) => all.map((m) => [m.dataset.mail, !!m.querySelector("article")])), [["m-3", false], ["m-4", false], ["m-5", true], ["m-6", true]]);
  // The mails that Iris does not have here are named from the start.
  await page.getByText("2 older mails are not shown here.").waitFor();
  await button(page, "Show 3 older mails").focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-mail") === "m-0");
  assert.equal(await mails.count(), 7);
  // A closed line of a dangerous mail does not show the name that the mail gives itself.
  assert.match(await mails.first().innerText(), /^H\s+help@examp1e-bank\.test\s+Sign in/);
  assert.equal(await mails.first().getByText("Example Bank").count(), 0);
  await page.getByText("2 older mails are not shown here.").waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.getByText("Section 4 has the notice period.").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-mail")), "m-1");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a mail marks the sentence that matters, and a mail that lies has no link", async () => {
  const page = await start(PHONE, "#/brief/m-1");
  assert.deepEqual(await page.locator("mark").allTextContents(), ["Can you review section 4 before Friday?"]);
  assert.deepEqual(
    await page.locator("[data-mail] a").evaluateAll((all) => all.map((a) => [a.href, a.target, a.rel])),
    [["https://files.example.com/northwind/contract-draft-v3", "_blank", "noreferrer"], ["https://sign.example.com/c/4471", "_blank", "noreferrer"]],
  );
  // A finger has no hover: the real site of a link stands in the text.
  assert.match(await page.locator("[data-mail=m-5]").innerText(), /in the shared folder\s+files\.example\.com/);
  const bad = page.locator("[data-mail=m-6]");
  assert.equal(await bad.locator("a, button").count(), 0);
  assert.match(await bad.innerText(), /^S\s+security@examp1e-bank\.test[^]*Calls itself “Example Bank”/);
  assert.match(await bad.innerText(), /Sign in now \(this link goes to examp1e-bank\.test\) to open it again/);
  await page.close();
});
