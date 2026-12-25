// Edit a job and choose its mail (client/src/ui/places/JobEdit.svelte, JobMail.svelte) in headless Chromium, with the
// small engine of ui-job-engine.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { until } from "./ui-change-engine.mjs";
import { engine, GOAL, job, MAIL, session } from "./ui-job-engine.mjs";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base } = await serve("ui-job-edit");

/** Go to the edit from the job, as the person does. */
async function edit(page) {
  await button(page, "More").first().click();
  await page.locator(".menu").getByRole("button", { name: /Edit the job/ }).click();
  await page.getByRole("heading", { level: 1, name: "Edit this job" }).waitFor();
}
async function start(options, rules, mail = false) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(5000);
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  const at = await engine(page, rules);
  await page.goto(base + "?look=new#/brief/j-150");
  await page.locator("main h1").waitFor();
  await edit(page);
  if (mail) {
    await page.locator("main .btn, main button").getByText(/Add more mail|Choose the mail/).click();
    await page.getByRole("heading", { level: 1, name: /Which mail can/ }).waitFor();
  }
  return { page, at };
}
const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });
const says = (page, text) => page.locator("main").getByText(text).first().waitFor();
async function end(page) {
  assert.deepEqual(page.errors, []);
  await page.close();
}

test("save sends only what changed, less rights and less mail first, and goes back to the job", async () => {
  const { page, at } = await start(DESKTOP, { doc: job("working", { session: session({ agent: "iris", state: "running", end: null, ended: null }), agents: [] }) });
  at.policy.rules.push({ id: 12, effect: "allow", verbs: ["trash"], when: { author: "agent" }, job: "j-150", name: "x" }, { id: 13, effect: "allow", verbs: ["archive"], when: { author: "agent", label: "News" }, job: "j-150", name: "y" });
  await page.reload();
  await page.getByRole("switch", { name: /Move mail to the trash/, checked: true }).click();
  await page.getByRole("switch", { name: /Tidy the mail/, checked: false }).click();
  // A rule that the person wrote has no switch, because no switch can write it again.
  await says(page, "Your own rules also allow this");
  assert.equal(await page.getByRole("switch").count(), 4);
  await page.getByLabel("Goal").fill("Get the contract signed.");
  await page.getByLabel("The AI costs you at most").fill("1,50");
  await page.getByRole("checkbox", { name: /Renewal for 2027/ }).click();
  await says(page, "You take this away when you save");
  assert.equal(await page.getByText("does not read").count(), 0, "Another line can have the same mail.");
  assert.equal(at.calls.length, 0, "Nothing goes out before Save.");
  await says(page, "Iris stops when you take mail away.");
  // The person can add the conversation again, so there is no question. But Iris stops, so there is Undo first.
  await button(page, "Save").click();
  await says(page, "Iris saves this in 5 seconds.");
  await button(page, "Undo").click();
  await page.waitForTimeout(5500);
  assert.deepEqual([at.calls.length, at.doc.scope.length, at.doc.session.end], [0, 1, null]);
  await button(page, "Save").click();
  await page.getByText("Saved", { exact: true }).waitFor({ timeout: 8000 });
  await page.getByRole("heading", { level: 1, name: "Get the contract signed." }).waitFor();
  assert.deepEqual(at.calls.map(([path]) => path), ["scope/remove", "policy/remove", "edit", "limit", "policy/grant"]);
  assert.deepEqual(at.calls[2][1], { goal: "Get the contract signed.", due: at.doc.job.due });
  assert.deepEqual(at.calls[3][1], { limit_usd: "1.50" });
  assert.deepEqual(at.policy.rules.map((r) => r.verbs[0]), ["archive", "archive"]);
  await end(page);
});

test("no change, no save. A wrong field says what is wrong, and Cancel changes nothing", async () => {
  const { page, at } = await start(DESKTOP, { doc: job("working", { session: session({ agent: "iris" }), agents: [] }) });
  await button(page, "Save").click({ force: true });
  await page.getByLabel("Goal").fill("  ");
  await says(page, "Write what should get done.");
  await page.getByLabel("The AI costs you at most").fill("200");
  await says(page, "Write an amount from 0.01 to 100 USD.");
  await button(page, "Save").click({ force: true });
  await button(page, "Cancel").click();
  await page.getByRole("heading", { level: 1, name: GOAL }).waitFor();
  assert.equal(at.calls.length, 0);
  // The form starts again from the job.
  await edit(page);
  assert.equal(await page.getByLabel("Goal").inputValue(), GOAL);
  await end(page);
});

test("words that the engine refuses stop the save before the first call, so no mail goes away without the rest", async () => {
  const { page, at } = await start(DESKTOP, { doc: job("working", { session: session({ agent: "iris" }), agents: [] }) });
  await page.getByRole("checkbox", { name: /Renewal for 2027/ }).click();
  await page.getByLabel("Goal").fill("Sign\0 it.");
  await says(page, "Your words have a hidden character that Iris cannot save.");
  await button(page, "Save").click({ force: true });
  await page.getByLabel("Goal").fill("");
  await page.getByLabel("Goal").fill("Sign it.");
  assert.equal(at.calls.length, 0);
  await end(page);
});

test("a save that fails in the middle keeps the rest, and the next save sends only that", async () => {
  let bad = 500;
  const { page, at } = await start(DESKTOP, { fail: ({ path }) => (path === "policy/grant" ? bad : 0) });
  await page.getByLabel("Goal").fill("Sign it.");
  await page.getByRole("switch", { name: /Write reply drafts/ }).click();
  await button(page, "Save").click();
  await says(page, "Iris did not save all of it");
  assert.deepEqual(at.calls.map(([path]) => path), ["edit"]);
  // The goal is saved, so the page names only the rest.
  assert.match(await page.getByRole("alert").innerText(), /Not saved: “Write reply drafts[^”]*”\. Fault of the test\./);
  assert.equal(await page.getByRole("switch", { name: /Write reply drafts/ }).getAttribute("aria-checked"), "true");
  bad = "lost";
  await button(page, "Save").click();
  // The answer got lost, and the read after it shows that the engine has the rule.
  await page.getByText("Saved").waitFor();
  assert.deepEqual(at.calls.map(([path]) => path), ["edit", "policy/grant"]);
  assert.deepEqual(at.calls[1][1], { version: 7, job: "j-150", verbs: ["draft"] });
  await end(page);
});

test("a save that fails names each part that is not saved, and no part that is", async () => {
  const bad = { limit: 500 };
  const { page, at } = await start(DESKTOP, { fail: ({ path }) => bad[path.split("/").at(-1)] ?? 0 });
  await page.getByLabel("Goal").fill("Sign it.");
  await page.getByLabel("The AI costs you at most, in USD").fill("2");
  await page.getByRole("switch", { name: /Write reply drafts/ }).click();
  await button(page, "Save").click();
  const box = page.getByRole("alert");
  await box.waitFor();
  assert.match(await box.innerText(), /Not saved: the most that the AI costs you and “Write reply drafts[^”]*”\. Fault of the test\./);
  assert.equal(at.doc.job.goal, "Sign it.");
  await page.getByLabel("Due").fill("2027-01-15");
  delete bad.limit;
  bad.edit = 500;
  await button(page, "Save").click();
  await box.waitFor();
  assert.match(await box.innerText(), /Not saved: the due date, the most that the AI costs you and “/);
  await end(page);
});

test("the date: a day is its end, and an empty field is no date", async () => {
  const { page, at } = await start(DESKTOP);
  await page.getByLabel("Due").fill("");
  await button(page, "Save").click();
  await until(() => at.calls.length);
  assert.deepEqual(at.calls[0][1], { goal: GOAL, due: null });
  await page.getByRole("heading", { level: 1, name: "Do you want one year or two?" }).waitFor();
  await edit(page);
  await page.getByLabel("Due").fill("2027-01-15");
  await button(page, "Save").click();
  await until(() => at.calls.length > 1);
  assert.match(at.calls[1][1].due, /^2027-01-15T23:59:59\.999/);
  await end(page);
});

test("choose the mail: the job gets exactly the mails that the person saw", async () => {
  const { page, at } = await start(DESKTOP, {}, true);
  await says(page, "These are your newest mails.");
  // The page belongs to the job, so its row in the list stays marked.
  assert.equal(await page.locator('.list [data-k="r:j-150"] [aria-current="true"]').count(), 1);
  await page.getByLabel("Search your mail").fill("bank");
  await page.getByRole("checkbox", { name: /Our new bank details/ }).click();
  // The job cannot read one of them, so its sender has no name here.
  await says(page, "Brightline and paul@brightline.example, 2 mails, Nov 2 to Nov 3. The job cannot read 1 of them now.");
  // Another search keeps the tick.
  await page.getByLabel("Search your mail").fill("quote");
  await page.getByRole("checkbox", { name: /Quote for the new site/ }).click();
  // A mail came in after the person looked: the engine refuses, and the page shows the conversation again.
  at.mail.push({ ...at.mail[2], id: "m-52", date: "2026-10-14T10:00:00Z" });
  await button(page, "Add 2").click();
  await says(page, "This conversation changed. Look at it again.");
  assert.deepEqual(at.calls.map(([, body]) => body), [{ thread: "t-40", messages: ["m-41", "m-42"] }, { thread: "t-50", messages: ["m-51"] }]);
  await button(page, "Add this mail").click();
  await page.getByText("The job can read it now").waitFor();
  assert.deepEqual(at.calls.at(-1)[1], { thread: "t-50", messages: ["m-51", "m-52"] });
  // Back in the edit, the job has them.
  await page.getByRole("heading", { level: 1, name: "Edit this job" }).waitFor();
  await says(page, "Our new bank details");
  await end(page);
});

test("an inbox with no other mail says so, and names no mail that is not there", async () => {
  const { page } = await start(DESKTOP, { mail: [] }, true);
  await says(page, "Your inbox has no other mail now. Search for an older one.");
  assert.equal(await page.getByText("These are your newest mails.").count(), 0);
  await end(page);
  // The job has the newest 50 mails, and an older one comes with "Show more".
  const mail = Array.from({ length: 51 }, (_, i) => ({ ...MAIL[2], id: `m-${900 - i}`, thread: i < 50 ? "t-3000" : "t-50", date: new Date(Date.UTC(2026, 9, 12) - i * 3_600_000).toISOString() }));
  const scope = [{ id: "t-3000", kind: "thread", label: "Renewal for 2027", messages: 6, newest: "m-900" }];
  const full = await start(DESKTOP, { mail, doc: job("working", { scope }) }, true);
  await says(full.page, "The job reads your newest mails already.");
  await button(full.page, "Show more").click();
  await full.page.getByRole("checkbox", { name: /Quote for the new site/ }).waitFor();
  await says(full.page, "These are your newest mails.");
  await end(full.page);
});

test("a new mail of a conversation that the job has stands in the list, and one press gives it to the job", async () => {
  const { page, at } = await start(DESKTOP, { mail: [{ ...MAIL[2], id: "m-3001", thread: "t-3000", subject: "Re: Renewal for 2027" }] }, true);
  await says(page, "These are your newest mails.");
  await says(page, "It has this conversation already");
  await page.getByRole("checkbox", { name: /Renewal for 2027/ }).click();
  await button(page, "Add this mail").click();
  await page.getByText("The job can read it now").waitFor();
  assert.deepEqual(at.calls.at(-1)[1], { thread: "t-3000", messages: ["m-3001"] });
  // Now the job reads all of it, so it is no news.
  await page.locator("main .btn, main button").getByText(/Add more mail|Choose the mail/).click();
  await says(page, "Your inbox has no other mail now. Search for an older one.");
  await end(page);
});

test("one search for each change of the words, and a late answer about a conversation changes nothing", async () => {
  const { page, at } = await start(DESKTOP, {}, true);
  let searches = 0;
  const waiting = [];
  // The newest mails come first, with their own search.
  await says(page, "These are your newest mails.");
  await page.route("**/api/search?**", (route) => (searches++, route.fallback()));
  await page.route("**/api/jobs/j-150/scope/t-50", (route) => void waiting.push(route));
  await page.getByLabel("Search your mail").fill("quote");
  const tick = page.getByRole("checkbox", { name: /Quote for the new site/ });
  await tick.waitFor();
  for (let i = 0; i < 3; i++) await tick.click();
  await until(() => waiting.length === 2);
  const { hidden: _, ...old } = at.mail[2];
  await waiting[1].fulfill({ json: { messages: [old, { ...old, id: "m-52" }].map((m) => ({ ...m, readable: true })) } });
  await says(page, /2 mails/);
  await waiting[0].fulfill({ json: { messages: [{ ...old, readable: true }] } });
  await page.waitForTimeout(1000);
  await says(page, /2 mails/);
  assert.equal(searches, 1);
  await end(page);
});

test("a conversation with one mail that the job cannot read: the page says so after the add too", async () => {
  const { page } = await start(DESKTOP, {}, true);
  await page.getByRole("checkbox", { name: /Our new bank details/ }).click();
  await button(page, "Add this mail").click();
  await page.getByText("The job has this mail").waitFor();
  await page.getByText("It cannot read all of it yet.").waitFor();
  await end(page);
});

test("while the search for new words runs, nobody can tick a mail of the words before it", async () => {
  const { page } = await start(DESKTOP, {}, true);
  let late;
  await page.getByLabel("Search your mail").fill("bank");
  const row = (name) => page.getByRole("checkbox", { name });
  await row(/Our new bank details/).waitFor();
  await page.route("**/api/search?q=quote**", (route) => void (late = route));
  await page.getByLabel("Search your mail").fill("quote");
  await row(/Our new bank details/).click({ force: true });
  await until(() => late);
  await row(/Our new bank details/).click({ force: true });
  assert.equal(await row(/Our new bank details/).getAttribute("aria-checked"), "false");
  await late.fallback();
  await row(/Quote for the new site/).click();
  await says(page, /1 mail/);
  await end(page);
});

test("a thing that the engine cannot give back: one question, then 5 seconds with Undo, also from another page", async () => {
  const { page, at } = await start(DESKTOP, { doc: job("working", { session: session({ agent: "iris" }), agents: [], scope: [{ id: "c-311", kind: "item", label: "Review contract section 4", messages: 3, newest: "m-3" }, { id: "t-3000", kind: "thread", label: "Renewal for 2027", messages: 6, newest: "m-3000" }] }) });
  await page.getByLabel("Goal").fill("Sign it.");
  await page.getByRole("checkbox", { name: /Review contract/ }).click();
  await button(page, "Save").click();
  await page.getByText("Take “Review contract section 4” away for good?").waitFor();
  await button(page, "Keep it").click();
  await button(page, "Save").click();
  await button(page, "Take it away").click();
  await says(page, "Iris saves this in 5 seconds.");
  assert.equal(await page.getByLabel("Goal").isEditable(), false);
  await button(page, "Undo").click();
  await button(page, "Save").waitFor();
  await page.waitForTimeout(5500);
  assert.deepEqual([at.calls.length, await page.getByLabel("Goal").inputValue()], [0, "Sign it."]);
  // The hold goes on when the person looks at another page.
  await button(page, "Save").click();
  await button(page, "Take it away").click();
  await page.evaluate(() => (location.hash = "#/brief/m-55210"));
  await page.getByText("Saved", { exact: true }).waitFor({ timeout: 8000 });
  assert.deepEqual(at.calls.map(([path]) => path), ["scope/remove", "edit"]);
  assert.match(await page.evaluate(() => location.hash), /m-55210$/);
  await end(page);
});

test("a job that a program did: the person can set what Iris costs at most, before they give it to Iris", async () => {
  const { page, at } = await start(DESKTOP);
  await says(page, "Only if Iris does it");
  await page.getByLabel(/costs you at most/).fill("3");
  await button(page, "Save").click();
  await page.getByText("Saved").waitFor();
  assert.deepEqual(at.calls, [["limit", { limit_usd: "3" }]]);
  await end(page);
});

test("a tick stays while the person reads the mail, and an edit stays while they choose mail", async () => {
  const { page } = await start(PHONE);
  await page.getByLabel("Goal").fill("Sign it.");
  await button(page, "Add more mail").click();
  await page.getByRole("checkbox", { name: /Your test results/ }).click();
  await says(page, "Harbor Clinic, 1 mail, Oct 1");
  await page.locator("main .mails .line").first().click();
  await page.waitForURL(/m-61/);
  await page.goBack();
  await page.getByRole("checkbox", { name: /Your test results/, checked: true }).waitFor();
  await button(page, "Add this mail").click();
  await page.getByRole("heading", { level: 1, name: "Edit this job" }).waitFor();
  assert.equal(await page.getByLabel("Goal").inputValue(), "Sign it.");
  await page.getByRole("checkbox", { name: /Your test results/, checked: true }).waitFor();
  await end(page);
});

test("while Iris only looks, the page says that the job still asks", async () => {
  const { page, at } = await start(DESKTOP);
  assert.equal(await page.getByText("Iris only looks now").count(), 0);
  at.policy.mode = "observe";
  await page.reload();
  await says(page, "Iris only looks now, so it still asks you for each step.");
  await end(page);
});

test("the job gets a mail that it cannot read yet, and an ended job cannot change", async () => {
  const { page, at } = await start(DESKTOP, {}, true);
  at.mail[3].hidden = true;
  await page.getByRole("checkbox", { name: /Your test results/ }).click();
  await says(page, "desk@clinic.example, 1 mail, Oct 1. The job cannot read it now.");
  // The mark of a dangerous mail can come after the search. Then the subject of the search goes away too.
  await page.getByRole("checkbox", { name: /^Mail that the job cannot read now/, checked: true }).waitFor();
  await page.locator("main").getByText("Your test results").waitFor({ state: "detached" });
  await button(page, "Add this mail").click();
  await page.getByText("It cannot read all of it yet.").waitFor();
  assert.equal(at.calls.length, 1);
  await end(page);
  const other = await browser.newPage(DESKTOP);
  await engine(other, { doc: job("done") });
  await other.goto(base + "?look=new#/brief/edit/j-150");
  await other.getByText("This job ended, so you cannot edit it.").waitFor();
  assert.equal(await button(other, "Save").count(), 0);
  await other.close();
});

test("both pages fit on a small phone, also with long words", async () => {
  const long = "Unbreakable".repeat(12);
  for (const where of [false, true]) {
    const { page, at } = await start({ ...PHONE, viewport: { width: 320, height: 568 } }, { doc: job("working", { goal: long, session: session({ agent: "iris" }), agents: [], scope: [{ id: "t-1", kind: "thread", label: long, messages: 1, newest: null }] }) }, where);
    at.mail[0].subject = at.mail[1].subject = long;
    assert.deepEqual(await misfits(page), []);
    await end(page);
  }
});

test("the person goes to another page while the edit or the mail saves: all of it goes out, and the page stays", async () => {
  const { page, at } = await start(DESKTOP, { doc: job("working", { session: session({ agent: "iris" }), agents: [] }), slow: 300 });
  await page.getByLabel("Goal").fill("Sign it.");
  await page.getByLabel(/costs you at most/).fill("2");
  await button(page, "Save").click();
  await page.evaluate(() => (location.hash = "#/brief/m-55210"));
  await page.getByText("Saved", { exact: true }).waitFor();
  assert.deepEqual(at.calls.map(([path]) => path), ["edit", "limit"]);
  assert.match(await page.evaluate(() => location.hash), /m-55210$/);
  await page.evaluate(() => (location.hash = "#/brief/reads/j-150"));
  await page.getByRole("checkbox", { name: /Your test results/ }).click();
  await button(page, "Add this mail").click();
  await page.evaluate(() => (location.hash = "#/brief/m-55210"));
  await page.getByText("The job can read it now").waitFor();
  assert.match(await page.evaluate(() => location.hash), /m-55210$/);
  await end(page);
});

test("a tick shows each mail of the conversation, because the job gets each of them", async () => {
  const { page, at } = await start(DESKTOP, {}, true);
  at.mail[1].subject = "Another subject";
  await page.getByRole("checkbox", { name: /Our new bank details/ }).click();
  const mails = page.locator("main .mails .line");
  await page.waitForFunction(() => document.querySelectorAll("main .mails .line").length === 2);
  const text = (await mails.allInnerTexts()).join(" | ");
  assert.match(text, /Brightline.*Our new bank details/s);
  // The job cannot read the second one, so its name and its subject say nothing.
  assert.match(text, /paul@brightline.example.*The job cannot read this mail now/s);
  assert.doesNotMatch(text, /Another subject/);
  await end(page);
});

test("the search finds a word that is not complete, and never quotes a dangerous mail", async () => {
  const { page, at } = await start(DESKTOP, {}, true);
  at.mail.push({ id: "m-71", thread: "t-70", date: "2026-11-04T10:00:00Z", from: { name: "Your Bank", address: "help@bank-login.example" }, subject: "Quote your password", labels: ["INBOX"], hidden: true, hostile: true });
  await page.getByLabel("Search your mail").fill("quo");
  await page.getByRole("checkbox", { name: /Quote for the new site/ }).waitFor();
  const bad = page.getByRole("checkbox", { name: /A dangerous mail/ });
  await bad.waitFor();
  await says(page, "help@bank-login.example, Nov 4. The job cannot read it now.");
  await bad.click();
  await page.waitForFunction(() => document.querySelectorAll("main .mails .line").length === 1);
  assert.doesNotMatch(await page.locator("main").innerText(), /Your Bank|password/);
  // A space says that the word is complete, and no mail has the word "quo".
  await page.getByLabel("Search your mail").fill("quo ");
  await says(page, "No mail has these words.");
  await page.getByLabel("Search your mail").fill("quote ");
  await page.getByRole("checkbox", { name: /Quote for the new site/ }).waitFor();
  // One dangerous mail in a conversation: a good mail gives its name.
  await page.getByLabel("Search your mail").fill("bank det");
  await says(page, /Our new bank details/);
  assert.equal(await page.locator("main").getByText("Re: Our new bank details").count(), 0);
  await end(page);
});

test("the sender chooses the date of a mail, so the pages say when it came", async () => {
  const { page, at } = await start(DESKTOP, {}, true);
  // The dangerous mail says that it is from next year. It came on November 3.
  Object.assign(at.mail[1], { date: "2027-08-09T10:00:00Z", received: "2026-11-03T10:00:00Z" });
  Object.assign(at.mail[3], { date: "2027-08-09T10:00:00Z", received: null });
  await page.getByLabel("Search your mail").fill("clinic");
  await page.getByRole("checkbox", { name: /Our new bank details/ }).waitFor({ state: "detached" });
  await page.getByLabel("Search your mail").fill("");
  await says(page, "paul@brightline.example and Brightline, Nov 2 to Nov 3. The job cannot read 1 of them now.");
  // Nobody knows when this one came, so it has no date.
  await says(page, /^Harbor Clinic$/);
  await page.getByRole("checkbox", { name: /Our new bank details/ }).click();
  await page.waitForFunction(() => document.querySelectorAll("main .mails .line").length === 2);
  assert.match((await page.locator("main .mails .line").allInnerTexts())[1], /Nov 3/);
  assert.doesNotMatch(await page.locator("main").innerText(), /2027|Aug 9/);
  await end(page);
});

test("what your rules allow each job is there, and only the rules change it", async () => {
  const page = await browser.newPage(DESKTOP);
  page.setDefaultTimeout(5000);
  const at = await engine(page, {});
  at.policy.rules = [{ id: 3, effect: "allow", verbs: ["archive"], when: { author: "agent", label: "News" }, name: "News" }];
  await page.goto(base + "?look=new#/brief/j-150");
  await page.getByText("What your own rules allow", { exact: true }).waitFor();
  await edit(page);
  await says(page, "Your own rules also allow this");
  await says(page, "Archive. Label News");
  await button(page, "Change your rules").click();
  await page.waitForFunction(() => location.hash.startsWith("#/settings/rules"));
  await page.close();
});

test("while the edit or the mail saves, nobody can change it, also on a page that opens again", async () => {
  const { page, at } = await start(DESKTOP, { doc: job("working", { session: session({ agent: "iris" }), agents: [] }), slow: 700 });
  const again = async (hash) => {
    await page.evaluate(() => (location.hash = "#/brief/m-55210"));
    await page.waitForFunction(() => !document.querySelector("main input, main textarea"));
    await page.evaluate((to) => (location.hash = to), hash);
  };
  await page.getByLabel("Goal").fill("Sign it.");
  await page.getByLabel(/costs you at most/).fill("2");
  await button(page, "Save").click();
  for (const open of [() => {}, () => again("#/brief/edit/j-150")]) {
    await open();
    assert.equal(await page.getByLabel("Goal").isEditable(), false);
    const mail = page.getByRole("checkbox").first();
    await mail.click({ force: true });
    assert.equal(await mail.getAttribute("aria-checked"), "true");
    await button(page, "Cancel").click({ force: true });
    assert.match(await page.evaluate(() => location.hash), /edit\/j-150$/);
  }
  await page.getByText("Saved", { exact: true }).waitFor();
  assert.deepEqual(at.calls.map(([path]) => path), ["edit", "limit"]);
  assert.equal(at.calls[0][1].goal, "Sign it.");
  await page.evaluate(() => (location.hash = "#/brief/reads/j-150"));
  const tick = page.getByRole("checkbox", { name: /Your test results/ });
  await tick.click();
  await button(page, "Add this mail").click();
  await tick.click({ force: true });
  assert.equal(await tick.getAttribute("aria-checked"), "true");
  // The end of the add empties the field, so nobody can type words that would get lost.
  assert.equal(await page.getByLabel("Search your mail").isEditable(), false);
  await page.getByText("The job can read it now").waitFor();
  await end(page);
});

test("a tick that the job cannot get does not go away in silence: nothing goes out until the person takes it away", async () => {
  const { page, at } = await start(DESKTOP, { fail: ({ path }) => (path.endsWith("scope/t-80") ? 404 : 0) }, true);
  at.mail.push({ id: "m-81", thread: "t-80", date: "2026-11-04T10:00:00Z", from: { name: "Sam Lee", address: "sam@x.example" }, subject: "Hidden one", labels: ["INBOX"], hidden: true });
  const [good, bad] = [/Your test results/, /Hidden one/].map((name) => page.getByRole("checkbox", { name }));
  await good.click();
  await page.getByLabel("Search your mail").fill("Hidden");
  await bad.click();
  await page.getByText("The job cannot get one of these. Take that one away.").waitFor();
  await button(page, "Add 2").click({ force: true });
  assert.deepEqual(at.calls, []);
  await bad.click();
  await button(page, "Add this mail").click();
  await page.getByText("The job can read it now").waitFor();
  assert.equal(at.calls.length, 1);
  await end(page);
});

test("the job gets the mail, but the answer does not come or is a 500: the tick stays, and a second try ends it", async () => {
  for (const way of ["lost", "late"]) {
    let bad = way;
    const { page, at } = await start(DESKTOP, { fail: ({ path, sends }) => (sends && path.startsWith("jobs/j-150/") ? bad : 0) }, true);
    await page.getByRole("checkbox", { name: /Your test results/ }).click();
    await button(page, "Add this mail").click();
    // Another page can add the same conversation with other mails, so its name in the job proves nothing.
    await says(page, "That did not work");
    await page.getByRole("checkbox", { name: /Your test results/, checked: true }).waitFor();
    bad = 0;
    await button(page, "Add this mail").click();
    await page.getByText("The job can read it now").waitFor();
    assert.deepEqual(at.calls[0], at.calls[1]);
    await end(page);
  }
});

test("a search that fails shows no mail of the words before it, and keeps the ticks", async () => {
  let down = false;
  const { page } = await start(DESKTOP, { fail: ({ path }) => (down && path.startsWith("search") ? 500 : 0) }, true);
  await page.getByRole("checkbox", { name: /Your test results/ }).click();
  const all = await page.getByRole("checkbox").count();
  assert.ok(all > 1);
  down = true;
  await page.getByLabel("Search your mail").fill("dentist");
  await says(page, "That did not work");
  assert.equal(await page.getByRole("checkbox").count(), 1);
  await page.getByRole("checkbox", { name: /Your test results/, checked: true }).waitFor();
  await end(page);
});
