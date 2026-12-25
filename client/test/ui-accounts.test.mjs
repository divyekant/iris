// The accounts in the new look: how the copy goes, the commands of a sign-in, and the removal of an account.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, misfits, PHONE } from "./ui-page.mjs";
import { row, settings } from "./ui-settings.mjs";
import * as fixtures from "../dev/fixtures.ts";

const words = await load("/src/ui/accounts.ts");
const start = await settings("ui-accounts");
const [mine, work] = fixtures.status.accounts;
const status = (...accounts) => ({ ...fixtures.status, accounts });
const pane = (page, name) => page.locator(".pane").getByRole("button", { name, exact: true });
const typed = (value, more) => words.WAYS.find((w) => w.value === value).command(more ?? {});

test("an account says how its copy goes, and never that it is up to date when it is not", () => {
  const says = (more) => words.lead({ ...mine, ...more });
  assert.equal(says({}), "Up to date. Iris looks for new mail each minute.");
  assert.equal(says({ sync: { kind: "full", step: 1 } }), "Iris copies this mailbox again now, to find each change.");
  assert.equal(says({ mirror_ready_at: null }), "Iris copies this mailbox now. Your brief has the mail that it copied so far.");
  const failed = { last_sync: { ...mine.last_sync, result: "error: 503" } };
  assert.equal(says(failed), "The last copy failed. Iris tries again each minute.");
  assert.equal(says({ ...failed, mirror_ready_at: null }), "The first copy failed. Iris tries again each minute.");
  assert.equal(says({ ...failed, sync: { kind: "full", step: 1 } }), "The last copy failed. Iris tries again each minute.");
  assert.equal(words.host({ provider: "imap", address: "me@post.example" }), "post.example");
  assert.equal(words.line(mine, "work"), "Gmail account, “work” in your brief");
  assert.equal(words.line({ ...mine, provider: "imap" }), "Mail account");
});

test("the command that connects a mailbox is safe for a shell", () => {
  assert.equal(typed("gmail"), "iris account add client.json");
  // What is missing stays in view.
  assert.equal(typed("outlook"), "iris account add-outlook <client ID>");
  assert.equal(typed("imap"), "iris account add-imap --host <server> <address>");
  assert.equal(typed("outlook", { id: " 12-ab " }), "iris account add-outlook 12-ab");
  assert.equal(typed("imap", { address: "me@post.example", server: "imap.post.example" }), "iris account add-imap --host imap.post.example me@post.example");
  assert.equal(typed("imap", { address: "-me@post.example", server: "a b" }), "iris account add-imap --host 'a b' -- -me@post.example");
  for (const bad of ["$(id)", "a;id", "a`id`", "a\nid", "a'b"]) {
    const command = typed("outlook", { id: bad });
    assert.equal(command, `iris account add-outlook '${bad.replaceAll("'", "'\\''")}'`);
  }
});

test("a stopped sign-in shows the command, and the page goes on by itself", async () => {
  let now = status({ ...mine, state: "needs_sign_in" }, work);
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", { status: () => now });
  await page.getByText("Google stopped the sign-in").waitFor();
  assert.equal(await page.locator(".pane code").textContent(), "iris account add client.json");
  await row(page, /^you@example\.com No new mail until you sign in Needs you$/).waitFor();
  now = status(mine, work);
  await page.clock.fastForward(10_000);
  await page.getByText("Up to date. Iris looks for new mail each minute.").waitFor();
  assert.equal(await page.getByText("Google stopped the sign-in").count(), 0);
  now = status({ ...mine, state: "read_only" }, work);
  await page.clock.fastForward(10_000);
  await page.getByText("iris account add client.json --write").waitFor();
  // It can be your choice, so it is not yellow.
  assert.equal(await page.locator(".pane .box.look").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with more than one account, no count of mails stands beside an account", async () => {
  for (const [accounts, count] of [[[mine], 1], [[mine, work], 0]]) {
    const page = await start(DESKTOP, "#/settings/account/1", { status: status(...accounts) });
    await page.getByText("Last copy", { exact: true }).waitFor();
    assert.equal(await page.getByText("Mails on this machine").count(), count);
    await page.close();
  }
});

async function remove(page, address = "you@example.com") {
  await pane(page, "More").click();
  await page.locator(".pane").getByRole("button", { name: /^Remove this account/ }).click();
  await page.getByText(`Remove ${address}?`).waitFor();
  await pane(page, "Remove it").click();
}

test("a removal waits 5 seconds for Undo, and only the status says that the mail is gone", async () => {
  let now = status(mine, work);
  let answer;
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", {
    status: () => now,
    "POST accounts/1/remove": () => new Promise((done) => (answer = () => done(now))),
  });
  await remove(page);
  await pane(page, "Undo").click();
  await page.clock.fastForward(6000);
  await pane(page, "More").waitFor();
  assert.deepEqual(page.sent, []);
  await remove(page);
  await page.clock.fastForward(5000);
  await page.getByText("Iris deletes the mail of this account from this machine now.").waitFor();
  assert.deepEqual(page.sent, [["accounts/1/remove", { address: "you@example.com" }]]);
  // The delete takes a long time. The other parts of the page go on to read the status.
  now = status({ ...mine, state: "removing" }, work);
  await page.clock.fastForward(30_000);
  await row(page, /^you@example\.com Iris removes it now$/).waitFor();
  assert.equal(await page.getByText("You removed this account").count(), 0);
  now = status(work);
  answer();
  await page.getByText("You removed this account").waitFor();
  assert.equal(await row(page, /^you@example\.com/).count(), 0);
  assert.equal(await pane(page, "More").count(), 0);
  // The engine gives the number to a new account. The page shows it, and you can remove it too.
  now = status({ ...mine, address: "new@example.com" }, work);
  await page.clock.fastForward(30_000);
  await page.getByRole("heading", { level: 1, name: "new@example.com" }).waitFor();
  assert.equal(await page.getByText("You removed this account").count(), 0);
  await remove(page, "new@example.com");
  await page.clock.fastForward(5000);
  await page.getByText("Iris deletes the mail of this account from this machine now.").waitFor();
  assert.deepEqual(page.sent.at(-1), ["accounts/1/remove", { address: "new@example.com" }]);
  assert.equal(page.sent.length, 2);
  await page.close();
});

test("a refused removal gives the reason, and a lost answer is not called removed", async () => {
  const why = "A job with mail of this account runs now. Stop the job, then try again.";
  let now = status(mine, work);
  let answer = [409, { error: why }];
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", { status: () => now, "POST accounts/1/remove": () => answer });
  await remove(page);
  await page.clock.fastForward(5000);
  await page.getByRole("alert").filter({ hasText: why }).waitFor();
  answer = "lost";
  await remove(page);
  await page.clock.fastForward(5000);
  await page.getByRole("alert").filter({ hasText: "Iris does not know if it removed this account." }).waitFor();
  // The removal came through: the next status ends the doubt.
  now = status(work);
  await page.clock.fastForward(10_000);
  await page.getByText("You removed this account").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.close();
});

test("an account that is not there has a way to the others", async () => {
  const page = await start(DESKTOP, "#/settings/account/9");
  await page.getByRole("heading", { name: "This account is not here any more" }).waitFor();
  await pane(page, "Look at your accounts").click();
  await page.locator(".pane").getByRole("button", { name: /^you@northwind\.example/ }).click();
  await page.locator(".pane").getByRole("heading", { name: "you@northwind.example" }).waitFor();
  await page.close();
});

test("the page to add an account fills the command, and says when the account is there", async () => {
  let now = status(mine);
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/new", { status: () => now });
  await page.getByText("Get the file").first().waitFor();
  // Each way out has a name of its own, and opens beside Iris.
  const links = await page.locator(".pane a").evaluateAll((all) => all.map((a) => [a.textContent, a.target]));
  assert.equal(new Set(links.map(([name]) => name)).size, 6);
  assert.ok(links.every(([, target]) => target === "_blank"));
  await page.getByText("Other", { exact: true }).click();
  await page.getByLabel("Mail address").fill("me@post.example");
  await page.getByLabel("IMAP server").fill("imap.post.example");
  await page.getByText("iris account add-imap --host imap.post.example me@post.example").waitFor();
  assert.equal(await page.locator(".pane .result").count(), 0);
  now = status(mine, { ...work, id: 3, address: "me@post.example", provider: "imap", mirror_ready_at: null });
  await page.clock.fastForward(5000);
  await page.getByText("me@post.example is connected").waitFor();
  assert.deepEqual(page.sent, [], "What you type stays on the page.");
  await pane(page, "Look at the account").click();
  await page.getByText("Iris copies this mailbox now.").waitFor();
  await page.close();
});

test("the pages of the accounts fit a small phone", async () => {
  const address = "a-very-long-name-of-a-person@a-very-long-name-of-a-company.example";
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }])
    for (const hash of ["accounts", "account/1", "account/new"]) {
      const page = await start({ ...PHONE, viewport }, `#/settings/${hash}`, { status: status({ ...mine, provider: "imap", address, state: "needs_sign_in" }) });
      await page.locator(".pane h1, .pane .box").first().waitFor();
      if (hash === "account/new") await page.getByText("Outlook", { exact: true }).tap();
      assert.deepEqual(await misfits(page), [], `${viewport.width} ${hash}`);
      await page.close();
    }
});
