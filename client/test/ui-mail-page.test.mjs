// The page of one mail in the new look (src/ui/places/MailPage.svelte), on the fixtures dev server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { start: opens } = await serve("ui-mail-page");
async function start(options, id, before) {
  const page = await opens(options);
  // The answers that a test changes must be there before the page opens.
  await before?.(page);
  await page.evaluate((to) => (location.hash = to), `#/find/${id}`);
  await page.locator("main h1").and(page.locator(":not(:text('This part'))")).waitFor();
  return page;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
const main = (page) => page.locator("main");
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
/** Iris reads the mail again after a step. The person looks at it after that. */
const look = async (page) => {
  await page.getByText("Iris reads this mail again now.").waitFor();
  await button(page, "Look again").click();
};
const at = (page) => page.evaluate(() => document.activeElement?.className);

test("a mail shows its words, who has it and what Iris found in it, and Reply opens the reply", async () => {
  const page = await start(DESKTOP, "m-9107");
  await page.getByRole("heading", { name: "Contract draft v3" }).waitFor();
  await main(page).getByText("Can you review section 4 by Tuesday?").waitFor();
  assert.match(await main(page).innerText(), /A mail to you[^]*dana@northwind\.example/);
  // An item that is not there any more has no row.
  assert.deepEqual(await page.locator("aside section button").evaluateAll((all) => all.map((b) => b.innerText.split("\n"))), [["Review contract section 4", "To do"], ["Receipt: Example Books, 24.50 EUR", "Receipt"]]);
  // A long list of people shows its start, and all of it after a press.
  assert.equal(await page.getByText("person40@northwind.example").count(), 0);
  await button(page, "Show each address").click();
  await page.getByText("person40@northwind.example").waitFor();
  assert.equal(await button(page, "Show each address").count(), 0);
  await button(page, "Reply").click();
  await page.waitForFunction(() => location.hash === "#/find/write/t-9107");
  await page.goBack();
  await page.locator("aside section button").first().click();
  await page.waitForFunction(() => location.hash === "#/find/c-311");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the words that a thing comes from have the mark, and a quote of another mail or of a dangerous one has none", async () => {
  const quotes = (id) => [{ message: id, quote: "Can you review section 4 by Tuesday?" }, { message: "m-1", quote: "The rest is the same." }, { message: id }].map((source) => ({ thread: "t-1", role: "origin", ...source }));
  const marks = async (hold) => {
    const page = await start(DESKTOP, "m-9107", async (p) => {
      await p.route("**/api/items/c-311", async (r) => r.fulfill(json({ ...(await (await r.fetch()).json()), sources: quotes("m-9107") })));
      if (hold) await p.route("**/api/messages/m-9107", async (r) => r.fulfill(json({ ...(await (await r.fetch()).json()), hostile: ["link"], holds: ["link"] })));
    });
    await main(page).getByText("Can you review section 4 by Tuesday?").waitFor();
    await page.locator("aside section button").first().waitFor();
    const all = await page.locator("[data-mail] mark").allInnerTexts();
    await page.close();
    return all;
  };
  assert.deepEqual([await marks(false), await marks(true)], [["Can you review section 4 by Tuesday?"], []]);
});

test("a dangerous mail says why, and lets the person in only after its words", async () => {
  const page = await start(PHONE, "m-9101");
  const alarm = page.locator(".box.bad");
  assert.match(await alarm.innerText(), /^Do not trust this mail\nIts address can be false: examp1e-bank\.example did not confirm this mail\. A link in it can lie/);
  const mail = page.locator("[data-mail]");
  assert.equal(await mail.locator("a, button").count(), 0);
  assert.match(await mail.innerText(), /help@examp1e-bank\.example[^]*Calls itself “Example Bank”[^]*this link goes to unlock\.examp1e-bank\.example/);
  assert.equal(await button(page, "Reply").count(), 0, "Nobody replies to a dangerous mail by accident.");
  // The step stands below the reason and the mail.
  const y = async (part) => (await part.boundingBox()).y;
  assert.ok((await y(alarm)) < (await y(mail)) && (await y(mail)) < (await y(button(page, "Let it in"))));

  await button(page, "Let it in").click();
  const done = page.getByRole("status").filter({ hasText: "You let this mail in" });
  await done.waitFor();
  assert.equal(await at(page).then((c) => c.split(" ")[0]), "end", "The keyboard goes on at the result.");
  assert.equal(await alarm.count(), 0);
  assert.match(await page.locator(".box.look").innerText(), /^Be careful with this mail\nYou let it in\. Its address can be false/);
  assert.deepEqual(await mail.locator("a").evaluateAll((all) => all.map((a) => a.href)), ["https://unlock.examp1e-bank.example/a"]);
  await button(page, "Reply").waitFor();
  await done.getByRole("button", { name: "Undo" }).click();
  await alarm.waitFor();
  // The engine takes no release while it reads the mail again.
  assert.equal(await button(page, "Let it in").count(), 0);
  await look(page);
  await button(page, "Let it in").waitFor();
  assert.equal(await done.count(), 0);

  // Later, the way back is under More.
  await button(page, "Let it in").click();
  await done.waitFor();
  await page.reload();
  await page.locator(".box.look").waitFor();
  assert.equal(await done.count(), 0);
  await button(page, "More").click();
  await page.getByRole("button", { name: "Keep this mail out again" }).click();
  await alarm.waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a sender that looks like a known one says the letter, and trust has a way back", async () => {
  const page = await start(DESKTOP, "m-9102");
  await page.getByText("You know northwind.example. This mail comes from northwlnd.example, with “l” in place of “i”.").waitFor();
  // The sender wrote a day of 2031. The page shows the day when the mail came.
  assert.match((await page.locator("[data-mail] time").getAttribute("datetime")) ?? "", /^2026-11-16T/);
  await button(page, "Trust this sender").click();
  await page.getByRole("status").filter({ hasText: "You trust billing@northwlnd.example" }).waitFor();
  assert.match(await page.locator("aside").innerText(), /Sender\s+You trust this address/);
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await button(page, "Trust this sender").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a mail with no date of its provider shows no date, because the sender chose the other one", async () => {
  for (const change of [{}, { hostile: ["dmarc"], released: ["dmarc"], holds: [] }]) {
    const page = await start(DESKTOP, "m-9102", (p) => p.route("**/api/messages/m-9102", async (r) => r.fulfill(json({ ...(await (await r.fetch()).json()), received: null, ...change }))));
    await page.locator("[data-mail]").getByText("Please use the new bank details").waitFor();
    assert.equal(await page.locator("[data-mail] time").count(), 0);
    assert.ok(!(await page.locator("main").innerText()).includes("2031"));
    await page.close();
  }
});

test("the brief reads again after a step, because the things of the mail come or go", async () => {
  const page = await opens(DESKTOP);
  await page.locator(".row").first().waitFor();
  await page.evaluate(() => (location.hash = "#/find/m-9101"));
  await button(page, "Let it in").waitFor();
  for (const step of ["Let it in", "Undo"]) {
    const read = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/brief");
    await button(page, step).click();
    await read;
  }
  await look(page);
  await button(page, "Let it in").waitFor();
  await page.close();
});

test("spam and a mail that left the mailbox have no step that cannot work", async () => {
  const spam = await start(DESKTOP, "m-9106");
  await spam.getByText("move it out of spam in your mailbox").waitFor();
  assert.equal(await button(spam, "Let it in").count(), 0);
  // The person can still say that its link is honest. The mail stays out, and the words say so.
  await button(spam, "They are honest").click();
  await spam.getByRole("status").filter({ hasText: "You said that it is honest" }).getByText("Iris still keeps this mail out for its other reasons.").waitFor();
  assert.equal(await spam.locator(".box.bad").innerText(), "Do not trust this mail\nYour mail provider says that it is spam. Do not open its links, and do not do what it asks.");
  assert.deepEqual([await spam.locator("[data-mail] a").count(), await button(spam, "Reply").count()], [0, 0]);
  await spam.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await look(spam);
  await button(spam, "They are honest").waitFor();
  await spam.close();

  const gone = await start(DESKTOP, "m-9103");
  await gone.getByText("This mail left your mailbox more than 30 days ago, so Iris removed its text.").waitFor();
  assert.deepEqual([await button(gone, "Reply").count(), await button(gone, "More").count()], [0, 0]);
  await gone.close();
});

test("a mail whose links Iris did not check yet has no link and no reply", async () => {
  const page = await start(DESKTOP, "m-9109");
  assert.match(await page.locator(".box.look").innerText(), /^Iris checks this mail\nIris did not check its links yet\. They stay closed until Iris knows that they are safe\.$/);
  assert.deepEqual([await page.locator("[data-mail] a").count(), await button(page, "Reply").count()], [0, 0]);
  // The check can end in two ways. Here it finds a link that lies.
  let end = { hostile: ["link"], holds: ["link"] };
  await page.route("**/api/messages/m-9109", async (r) => r.fulfill(json({ ...(await (await r.fetch()).json()), ...end })));
  await button(page, "Look again").click();
  await page.getByText("Do not trust this mail").waitFor();
  assert.deepEqual([await page.locator("[data-mail] a").count(), await button(page, "Reply").count()], [0, 0]);
  // And here it finds nothing.
  end = { holds: ["check"] };
  await page.evaluate(() => (location.hash = "#/find/m-9105"));
  await page.getByRole("heading", { name: "Re: Contract draft v3" }).waitFor();
  await page.evaluate(() => (location.hash = "#/find/m-9109"));
  await button(page, "Look again").waitFor();
  end = { holds: [] };
  await button(page, "Look again").click();
  await button(page, "Reply").waitFor();
  assert.equal(await page.locator("[data-mail] a").count(), 1);
  assert.equal(await at(page).then((c) => c.split(" ")[0]), "end", "The keyboard goes on where the button was.");
  await page.close();
});

test("a look-alike sender with a bad link has both steps, and each one takes its own reason away", async () => {
  const page = await start(PHONE, "m-9110");
  await page.getByText("You cannot let this mail in, because its words are a reason.").waitFor();
  await button(page, "Trust this sender").click();
  await page.getByRole("status").filter({ hasText: "You trust pay@northwlnd.example" }).getByText("Iris still keeps this mail out for its other reasons.").waitFor();
  assert.equal(await page.getByText("You know northwind.example.").count(), 0);
  await button(page, "They are honest").click();
  await page.getByRole("status").filter({ hasText: "You said that it is honest" }).waitFor();
  assert.equal(await page.locator(".way button").count(), 0);
  // Both ways back are there at one time: the last one on the page, the other one under More. A refusal of that one is not about the card.
  const last = page.getByRole("status").filter({ hasText: "You said that it is honest" }).getByRole("button", { name: "Undo" });
  const other = async () => (await button(page, "More").click(), page.getByRole("button", { name: "Stop trusting this sender" }).click());
  await page.route("**/api/senders/*/reopen", (r) => r.fulfill(json({ error: "This sender changed." }, 409)));
  await other();
  await page.getByRole("alert").getByText("This sender changed.").waitFor();
  await last.waitFor();
  await page.unroute("**/api/senders/*/reopen");
  await other();
  await button(page, "Trust this sender").waitFor();
  await last.click();
  await look(page);
  await button(page, "They are honest").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an undo that the engine refuses says why and loses its button", async () => {
  const page = await start(DESKTOP, "m-9101");
  await button(page, "Let it in").click();
  const done = page.getByRole("status").filter({ hasText: "You let this mail in" });
  await done.getByRole("button", { name: "Undo" }).waitFor();
  // No answer is not a refusal: the undo stays.
  await page.route("**/api/messages/m-9101/unrelease", (r) => r.fulfill(json({ error: "The disk is full." }, 500)));
  await done.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("alert").getByText("The disk is full.").waitFor();
  assert.equal(await done.getByRole("button", { name: "Undo" }).count(), 1);
  // New content ended the release.
  await page.unroute("**/api/messages/m-9101/unrelease");
  await page.route("**/api/messages/m-9101/unrelease", (r) => r.fulfill(json({ error: "You did not release this mail." }, 409)));
  await done.getByRole("button", { name: "Undo" }).click();
  await done.getByText("You did not release this mail.").waitFor();
  assert.deepEqual([await done.getByRole("button").count(), await page.getByRole("alert").count()], [0, 0]);
  await page.unroute("**/api/messages/m-9101/unrelease");
  await button(page, "More").click();
  await page.getByRole("button", { name: "Keep this mail out again" }).click();
  await look(page);
  await button(page, "Let it in").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a step that fails says so and changes nothing, now or later", async () => {
  const page = await start(DESKTOP, "m-9101", (p) => p.route("**/api/messages/m-9101/release", (r) => r.fulfill(json({ error: "Iris reads this mail again now. Try again in a moment." }, 409))));
  await button(page, "Let it in").click();
  await page.getByRole("alert").filter({ hasText: "Iris reads this mail again now. Try again in a moment." }).waitFor();
  assert.equal(await page.locator(".box.bad").count(), 1);
  assert.equal(await page.getByRole("status").filter({ hasText: "You let" }).count(), 0);

  // The person went on to another page before the answer came.
  await page.unroute("**/api/messages/m-9101/release");
  let answer;
  await page.route("**/api/messages/m-9101/release", (r) => void (answer = () => r.fulfill(json({ error: "The disk is full." }, 500))));
  await button(page, "Let it in").click();
  await button(page, "One moment").waitFor();
  await page.evaluate(() => (location.hash = "#/find/m-9107"));
  await page.getByRole("heading", { name: "Contract draft v3" }).waitFor();
  await answer();
  await page.getByText("The disk is full.").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a press before the last answer came sends one request", async () => {
  let sent = 0;
  const page = await start(DESKTOP, "m-9101", (p) => p.route("**/api/messages/m-9101/release", async (r) => (sent++, await new Promise((ok) => setTimeout(ok, 300)), r.continue())));
  await button(page, "Let it in").dblclick();
  await page.getByRole("status").filter({ hasText: "You let this mail in" }).waitFor();
  assert.equal(sent, 1);
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await look(page);
  await button(page, "Let it in").waitFor();
  await page.close();
});

test("a mail that does not open says why, and a second try opens it", async () => {
  const none = await start(PHONE, "m-404");
  await none.getByRole("heading", { name: "Iris does not have this mail." }).waitFor();
  await none.close();

  let broken = true;
  const page = await start(PHONE, "m-9107", (p) => p.route("**/api/messages/m-9107", (r) => (broken ? r.fulfill(json({ error: "The disk is full." }, 500)) : r.continue())));
  await page.getByRole("heading", { name: "Iris cannot show this mail now." }).waitFor();
  await page.getByText("The disk is full.").waitFor();
  broken = false;
  await button(page, "Try again").click();
  await page.getByRole("heading", { name: "Contract draft v3" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an item that does not answer hides nothing", async () => {
  const page = await start(DESKTOP, "m-9107", (p) => p.route("**/api/items/c-311", (r) => r.fulfill(json({ error: "The disk is full." }, 500))));
  await page.locator("aside section").getByRole("button", { name: "Something to do" }).waitFor();
  await page.locator("aside section").getByRole("button", { name: "Receipt: Example Books" }).waitFor();
  await page.close();
});

for (const [name, viewport] of [["a small phone", { width: 320, height: 300 }], ["a phone", PHONE.viewport]])
  test(`each kind of mail fits on ${name}`, async () => {
    const page = await opens({ ...PHONE, viewport });
    for (const id of ["m-9101", "m-9102", "m-9103", "m-9104", "m-9105", "m-9106", "m-9107", "m-9108", "m-9109", "m-9110"]) {
      await page.evaluate((to) => (location.hash = to), `#/find/${id}`);
      await page.locator(`[data-mail=${id}]`).waitFor();
      assert.deepEqual(await misfits(page), [], id);
    }
    await page.close();
  });
