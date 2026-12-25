// What stands in a page of the new look: the mails of a conversation and the parts of a form.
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

test("a form says what is missing at its field, and a screen reader gets each name", async () => {
  const page = await start(DESKTOP, "#/brief/j-1");
  const goal = page.getByRole("textbox", { name: "What should get done?" });
  await button(page, "Start the job").click();
  await page.getByRole("alert").filter({ hasText: "Write what should get done." }).waitFor();
  assert.equal(await goal.getAttribute("aria-invalid"), "true");
  assert.equal(await goal.evaluate((e) => document.getElementById(e.getAttribute("aria-describedby")).textContent), "Write what should get done.");
  // The field grows with the words.
  const tall = () => goal.evaluate((e) => e.getBoundingClientRect().height);
  const one = await tall();
  await goal.fill("One line\n".repeat(8));
  assert.ok((await tall()) > one + 80);
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.getByRole("textbox", { name: "Spending limit in dollars" }).fill("2.50");
  await page.getByRole("combobox", { name: "Account" }).selectOption("home");
  assert.equal(await page.getByLabel("Key of Anthropic").getAttribute("type"), "password");
  await page.close();
});

test("a choice moves with the arrow keys, and a switch and a tick say if they are on", async () => {
  const page = await start(DESKTOP, "#/brief/j-1");
  const who = page.getByRole("radiogroup", { name: "Who does the work" });
  const seen = (text) => page.getByText(text, { exact: true }).evaluate((e) => e.getBoundingClientRect().height > 8);
  assert.deepEqual([await seen("Who does the work"), await seen("How often"), await seen("What you start")], [true, true, false], "The name of a choice stands above it, if its tiles do not say it all.");
  await who.getByRole("radio", { name: /^Iris/ }).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await who.getByRole("radio", { name: /^Claude Code/ }).isChecked(), true);
  assert.equal(await who.locator("i svg").count(), 1, "Only the chosen one has the check mark.");
  const often = page.getByRole("radiogroup", { name: "How often" });
  for (const name of ["Each day", "Each week", "Never"]) {
    await often.getByText(name).click();
    assert.equal(await often.getByRole("radio", { checked: true }).getAttribute("value"), { "Each day": "b", "Each week": "c", Never: "a" }[name]);
  }
  for (const [role, name] of [["switch", /^Tell me the news/], ["checkbox", /^Office lease/]]) {
    const one = page.getByRole(role, { name });
    assert.equal(await one.getAttribute("aria-checked"), "false");
    await one.press("Space");
    assert.equal(await one.getAttribute("aria-checked"), "true");
  }
  assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuenow"), "33");
  assert.ok(await seen("Iris copied 12,480 of 38,204 mails."), "The line never stands without words.");
  await page.close();
});

test("a command copies all of its text, and says when the browser did not copy it", async () => {
  const page = await start(DESKTOP, "#/brief/j-1");
  const copy = (works) => page.evaluate((works) => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { if (!works) throw new Error("no"); window.copied = text; } } }), works);
  await page.evaluate(() => (document.execCommand = () => false));
  await copy(false);
  await page.getByRole("button", { name: /^Copy/ }).click();
  await page.getByRole("alert").filter({ hasText: "did not copy" }).waitFor();
  await copy(true);
  await page.getByRole("button", { name: /^Copy/ }).click();
  await page.getByRole("button", { name: /^Copied/ }).waitFor();
  assert.equal(await page.evaluate(() => window.copied), await page.locator("main code").last().textContent());
  await page.close();
});
