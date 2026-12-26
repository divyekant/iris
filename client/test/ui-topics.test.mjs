// The topics in the new look (src/ui/places/Topics.svelte, TopicPage.svelte), on the fixtures dev server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, misfits, PHONE, serve } from "./ui-page.mjs";

const { start: opens, at } = await serve("ui-topics");
/** Open an address of the topics. The clock of the page stands still until `runFor`, so nobody waits 5 seconds. */
async function start(options, page = "", before) {
  const tab = await opens(options);
  await tab.clock.install();
  if (before) {
    // The brief reads the topics too, so a page that is open can have the answer of the engine already.
    await before(tab);
    await tab.reload();
  }
  await tab.evaluate((to) => (location.hash = to), `#/find/topics${page && `/${page}`}`);
  await tab.clock.runFor(500);
  await (page ? tab.locator("main h1") : tab.locator(".row").first()).waitFor();
  return tab;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
/** A button that is off still says why, but Playwright does not press it. */
const off = (page, name) => button(page, name).click({ force: true });
const status = (page, text) => page.getByRole("status").filter({ hasText: text });
const json = (body, code = 200) => ({ status: code, contentType: "application/json", body: JSON.stringify(body) });
const rows = (page) => page.locator(".row").evaluateAll((all) => all.map((r) => r.innerText.split("\n")));
const HOLD = 5100;
const posts = (page) => {
  const sent = [];
  page.on("request", (r) => r.method() === "POST" && sent.push([new URL(r.url()).pathname.replace("/api/", ""), r.postDataJSON()]));
  return sent;
};

test("the list has the topic that Iris suggests as a question, and a topic opens its items", async () => {
  const page = await start(DESKTOP);
  assert.deepEqual(await rows(page), [["Make “Office lease” a topic?", "Two items that can belong together"], ["Tokyo trip", "Four items. Iris has one more item for it"], ["Kitchen remodel", "One item"]]);
  assert.match(page.url(), /find\/topics$/, "No topic opens that nobody chose.");
  await page.locator(".row").nth(1).click();
  await page.getByRole("heading", { name: "Tokyo trip" }).waitFor();
  assert.deepEqual(await page.locator("article h2").allInnerTexts(), ["Iris suggests", "To do", "Conversations", "Receipts and files", "Alerts"]);
  await page.getByRole("button", { name: /^Flight to Tokyo/ }).click();
  await page.waitForFunction(() => /\/r-\d+$/.test(location.hash));
  // The row stays lit while the person is on a page that they opened from the topic, and not after another row.
  const lit = () => page.locator(".row[aria-current]").evaluateAll((all) => all.map((r) => r.innerText.split("\n")[0]));
  assert.deepEqual(await lit(), ["Tokyo trip"]);
  await page.locator(".row").nth(2).click();
  await page.getByRole("heading", { name: "Kitchen remodel" }).waitFor();
  assert.deepEqual(await lit(), ["Kitchen remodel"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an edit changes the name and takes items out in one request, and Cancel changes nothing", async () => {
  const page = await start(PHONE, "g-4");
  const sent = posts(page);
  await button(page, "More").click();
  await page.getByRole("button", { name: /^Edit/ }).click();
  const name = page.getByRole("textbox", { name: "Name" });
  await name.fill("Japan");
  await button(page, "Cancel").click();
  await page.getByRole("heading", { name: "Tokyo trip" }).waitFor();

  await button(page, "More").click();
  await page.getByRole("button", { name: /^Edit/ }).click();
  assert.equal(await name.inputValue(), "Tokyo trip");
  await name.fill(" ");
  await off(page, "Save");
  await page.getByRole("alert").getByText("A topic needs a name.").waitFor();
  await name.fill(" Japan ");
  await page.getByRole("button", { name: /^Remove Login code/ }).click();
  await page.getByText("Leaves this topic when you save").waitFor();
  assert.deepEqual(await misfits(page), []);
  await button(page, "Save").click();
  await page.getByRole("heading", { name: "Japan" }).waitFor();
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0][0], sent[0][1].title, sent[0][1].remove.length], ["matters/g-4/edit", "Japan", 1]);
  assert.equal(await page.getByRole("heading", { name: "Alerts" }).count(), 0);
  // Undo takes back the name and brings the item back.
  await status(page, "You changed this topic").getByRole("button", { name: "Undo" }).click();
  await page.getByRole("heading", { name: "Tokyo trip" }).waitFor();
  await page.getByRole("heading", { name: "Alerts" }).waitFor();
  assert.deepEqual(sent[1], ["matters/g-4/edit", { title: "Tokyo trip", add: sent[0][1].remove }]);

  // The answer gets lost after the engine saved. The topic shows the change, so it counts, with Undo.
  // One route for the whole test: a route that goes away can take the next one with it for a moment.
  let how = async (r) => (await r.fetch(), r.abort());
  await page.route("**/api/matters/g-4/edit", (r) => how(r));
  await button(page, "More").click();
  await page.getByRole("button", { name: /^Edit/ }).click();
  await name.fill("Japan");
  await button(page, "Save").click();
  await page.getByRole("heading", { name: "Japan" }).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  // Undo that fails says why, and waits for one more press.
  const undo = status(page, "You changed this topic").getByRole("button", { name: "Undo" });
  how = (r) => r.fulfill(json({ error: "The disk is full." }, 500));
  await undo.click();
  await status(page, "The disk is full.").getByRole("button", { name: "Undo" }).waitFor();
  how = (r) => r.continue();
  // Another window gives a new name before the Undo: that one stays, and nothing goes out.
  await page.evaluate(() => fetch("/api/matters/g-4/edit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Japan 2027" }) }));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.clock.runFor(61_000);
  await page.getByRole("heading", { name: "Japan 2027" }).waitFor();
  const before = sent.length;
  await undo.click();
  await undo.waitFor({ state: "detached" });
  assert.equal(sent.length, before);

  // The item that went out is not there any more. The engine refuses the Undo: the card says why and has no Undo now.
  await button(page, "More").click();
  await page.getByRole("button", { name: /^Edit/ }).click();
  await page.getByRole("button", { name: /^Remove Flight/ }).click();
  await button(page, "Save").click();
  await undo.waitFor();
  let answer;
  how = (r) => void (answer = r);
  await undo.click();
  const card = status(page, "You changed this topic");
  await card.getByRole("button", { name: "One moment" }).waitFor();
  while (!answer) await page.evaluate(() => 0);
  await answer.fulfill(json({ error: "An item to add is not live now." }, 409));
  await card.getByText("An item to add is not live now.").waitFor();
  assert.equal(await card.getByRole("button").count(), 0);
  await button(page, "Topics").click();
  await page.locator(".row", { hasText: "Japan" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an edit cannot take out each item", async () => {
  const page = await start(DESKTOP, "g-9");
  const sent = posts(page);
  await button(page, "More").click();
  await page.getByRole("button", { name: /^Edit/ }).click();
  await page.getByRole("button", { name: /^Remove/ }).click();
  await off(page, "Save");
  await page.getByText("A topic keeps one item or more. To take away all of them, delete the topic.").waitFor();
  assert.deepEqual(sent, []);
  await page.close();
});

test("an item that Iris suggests goes in after 5 seconds, and not after Undo", async () => {
  const page = await start(DESKTOP, "g-4");
  const sent = posts(page);
  const add = page.getByRole("button", { name: /^Add it\b.*Pay/ });
  await add.click();
  await status(page, "You added this").getByRole("button", { name: "Undo" }).click();
  await add.waitFor();
  await page.clock.runFor(HOLD);
  assert.deepEqual(sent, []);
  await add.click();
  await status(page, "You added this").waitFor();
  await page.clock.runFor(HOLD);
  await page.locator("article").getByRole("button", { name: /^Pay/ }).waitFor();
  assert.deepEqual(sent.map(([url]) => url), ["matters/g-4/edit"]);
  // The answer keeps its place, with no way back, until the person comes again.
  await status(page, "You added this").waitFor();
  assert.equal(await button(page, "Undo").count(), 0);
  await page.locator(".row", { hasText: "Kitchen remodel" }).click();
  await page.getByRole("heading", { name: "Kitchen remodel" }).waitFor();
  await page.locator(".row").nth(1).click();
  await page.locator("article").getByRole("button", { name: /^Pay/ }).waitFor();
  assert.equal(await page.locator("article").getByRole("heading", { name: "Iris suggests" }).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a delete asks first, goes on when the person leaves, and its row keeps its place", async () => {
  const page = await start(DESKTOP, "g-9");
  const sent = posts(page);
  await button(page, "More").click();
  await page.getByRole("button", { name: /^Delete/ }).click();
  await page.getByRole("group", { name: "Delete this topic?" }).waitFor();
  await button(page, "Keep it").click();
  await button(page, "More").click();
  await page.getByRole("button", { name: /^Delete/ }).click();
  await button(page, "Delete it").click();
  await status(page, "You deleted this topic").getByRole("button", { name: "Undo" }).waitFor();
  await page.locator(".row", { hasText: "Japan" }).click();
  await page.getByRole("heading", { name: "Japan" }).waitFor();
  await page.clock.runFor(HOLD);
  const row = page.locator(".row", { hasText: "Kitchen remodel" });
  await row.getByText("You deleted it").waitFor();
  assert.deepEqual(sent.map(([url]) => url), ["matters/g-9/delete"]);
  await row.click();
  await status(page, "You deleted this topic").waitFor();
  assert.equal(await button(page, "Undo").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("in the brief, the row says the answer and keeps its place, Undo brings the question back, and Next goes on", async () => {
  const page = await opens(DESKTOP);
  await page.getByRole("button", { name: /^Iris suggests/ }).click();
  const row = page.locator(".row", { hasText: "Office lease" });
  await row.click();
  await button(page, "Make this topic").click();
  await row.getByText("You made this topic").waitFor();
  // After an answer, "Next" is calm on each page.
  await button(page, "Next").waitFor();
  assert.equal(await page.locator("main .btn.go").count(), 0);
  await status(page, "You made this topic").getByRole("button", { name: "Undo" }).click();
  await row.getByText("seem to belong together").waitFor();
  await button(page, "No").click();
  await row.getByText("You said no").waitFor();
  await button(page, "Undo").click();
  await row.getByText("seem to belong together").waitFor();
  await button(page, "No").click();
  await button(page, "Next").click();
  await page.waitForFunction(() => !location.hash.endsWith("/g-5"));
  await page.goto("about:blank");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a suggested topic takes the name and the items of the person, and its row keeps its place", async () => {
  const page = await start(DESKTOP, "g-5");
  const sent = posts(page);
  const first = page.getByRole("checkbox").first();
  await first.click();
  await page.getByRole("checkbox").nth(1).click();
  await off(page, "Make this topic");
  await page.getByText("Keep one item or more, or press No.").waitFor();
  await page.getByRole("checkbox").nth(1).click();
  await page.getByRole("textbox", { name: "Name" }).fill("The office");
  await button(page, "Make it with 1").click();
  await status(page, "You made this topic").getByRole("button", { name: "Undo" }).click();
  // Undo brings back what the person wrote.
  assert.equal(await page.getByRole("textbox", { name: "Name" }).inputValue(), "The office");
  assert.equal(await first.isChecked(), false);
  await button(page, "Make it with 1").click();
  await page.clock.runFor(HOLD);
  await status(page, "You made this topic").getByRole("button", { name: "Open this topic" }).waitFor();
  assert.equal(await button(page, "Undo").count(), 0);
  assert.deepEqual([sent.length, sent[0][0], sent[0][1].title, sent[0][1].items.length], [1, "matters/g-5/confirm", "The office", 1]);
  await page.locator(".row", { hasText: "You made this topic" }).filter({ hasText: "The office" }).waitFor();
  assert.equal((await rows(page))[0][0], "The office");
  await button(page, "Open this topic").click();
  await page.getByText("Your topic. One item since").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

const proposal = { matter: { id: "g-77", title: "A lease", status: "proposed", items: ["c-1"], counts: { commitment: 0, conversation: 0, record: 1 }, created: "2026-11-10T09:00:00Z", updated: "2026-11-10T09:00:00Z" }, items: { commitment: [], conversation: [], record: [{ id: "r-1", form: "record", type: "receipt", status: "active", title: "Deposit", sources: [], created: "2026-11-10T09:00:00Z" }] } };

test("No waits for Undo too, and an answer that the engine refuses says why", async () => {
  let code = 500;
  const page = await start(PHONE, "g-77", async (p) => {
    await p.route("**/api/matters/g-77", (r) => r.fulfill(json(proposal)));
    await p.route("**/api/matters/g-77/decline", (r) => (code ? r.fulfill(json({ error: "The disk is full." }, code)) : r.fulfill(json({ ...proposal, matter: { ...proposal.matter, status: "declined" } }))));
  });
  assert.deepEqual(await misfits(page), []);
  await button(page, "No").click();
  await status(page, "You said no").waitFor();
  await page.clock.runFor(HOLD);
  await page.getByRole("alert").getByText("The disk is full.").waitFor();
  code = 0;
  await button(page, "No").click();
  await page.clock.runFor(HOLD);
  await page.waitForFunction(() => !document.querySelector("article .result button"));
  await status(page, "You said no").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an answer that fails after the person left comes as a notice", async () => {
  const page = await start(DESKTOP, "g-77", async (p) => {
    await p.route("**/api/matters/g-77", (r) => r.fulfill(json(proposal)));
    await p.route("**/api/matters/g-77/confirm", (r) => r.fulfill(json({ error: "This topic changed." }, 409)));
  });
  await button(page, "Make this topic").click();
  await status(page, "You made this topic").waitFor();
  await page.locator(".row", { hasText: "Japan" }).click();
  await page.clock.runFor(HOLD);
  await page.getByText("This topic changed.").waitFor();
  await page.close();
});

test("an answer that comes after the answer of another tab says so, and No keeps its words on the list", async () => {
  const lease = { ...proposal.matter, title: "Lease" };
  const page = await start(DESKTOP, "g-77", async (p) => {
    await p.route("**/api/matters", (r) => r.fulfill(json({ proposed: [], confirmed: [], [lease.status]: [lease] })));
    await p.route("**/api/matters/g-77", (r) => r.fulfill(json({ ...proposal, matter: lease })));
    await p.route("**/api/matters/g-77/confirm", (r) => ((lease.status = "confirmed"), r.fulfill(json({ error: "The matter is decided." }, 409))));
    await p.route("**/api/matters/g-77/decline", (r) => ((lease.status = "declined"), r.fulfill(json({ ...proposal, matter: lease }))));
  });
  await button(page, "Make this topic").click();
  await status(page, "You made this topic").waitFor();
  await page.clock.runFor(HOLD);
  await page.getByText("Your topic. One item since").waitFor();
  await page.locator(".notice", { hasText: "The matter is decided." }).waitFor();
  // The same topic as a suggestion again, for a No that goes in.
  lease.status = "proposed";
  await page.evaluate(() => (location.hash = "#/brief"));
  await page.reload();
  await page.evaluate(() => (location.hash = "#/find/topics/g-77"));
  await button(page, "No").click();
  await page.clock.runFor(HOLD);
  await page.locator(".row", { hasText: "Lease" }).getByText("You said no", { exact: true }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an answer that ends on another page changes its row at once, and No to an item stays", async () => {
  const item = { ...proposal.items.record[0], id: "r-2", title: "Key deposit" };
  const lease = { ...proposal.matter, title: "Lease" };
  const now = { ...proposal, matter: lease };
  const page = await start(DESKTOP, "g-77", async (p) => {
    await p.route("**/api/matters", (r) => r.fulfill(json({ proposed: [], confirmed: [], [lease.status]: [lease] })));
    await p.route("**/api/matters/g-77", (r) => r.fulfill(json(now)));
    await p.route("**/api/matters/g-77/confirm", (r) => ((lease.status = "confirmed"), (now.additions = [item]), r.fulfill(json(now))));
    await p.route("**/api/matters/g-77/edit", (r) => ((now.additions = []), r.fulfill(json(now))));
  });
  await button(page, "Make this topic").click();
  await page.evaluate(() => (location.hash = "#/find/topics/r-1"));
  await page.locator("main h1", { hasNotText: "Lease" }).waitFor();
  // Less than the minute of the next read of the list. The list reads again only when the step ended: before that, the page shows the answer.
  const ended = page.waitForResponse("**/api/matters");
  await page.clock.runFor(HOLD);
  await ended;
  await page.locator(".row", { hasText: "You made this topic" }).waitFor();
  await page.evaluate(() => (location.hash = "#/find/topics/g-77"));
  await page.getByText("Your topic. One item since").waitFor();
  await page.locator("article section").getByRole("button", { name: /^No/ }).click();
  await page.clock.runFor(HOLD);
  await page.waitForFunction(() => !document.querySelector("article .result button"));
  await status(page, "You said no").getByText("Key deposit").waitFor();
  await page.close();
});

/** A topic of the person, that only this page has. */
const garden = (more) => ({ ...proposal, matter: { ...proposal.matter, id: "g-78", title: "Garden", status: "confirmed" }, ...more });

test("the brief asks about a topic as long as one suggestion for it waits", async () => {
  const page = await opens(DESKTOP);
  await page.clock.install();
  const [key, plan] = ["Key deposit", "Garden plan"].map((title, i) => ({ ...proposal.items.record[0], id: `r-${i + 2}`, title }));
  const now = garden({ additions: [key, plan] });
  let code = 500;
  await page.route("**/api/matters", (r) => r.fulfill(json({ proposed: [], confirmed: [{ ...now.matter, ...(now.additions.length && { additions: now.additions.map((i) => i.id) }) }] })));
  await page.route("**/api/matters/g-78", (r) => r.fulfill(json(now)));
  await page.route("**/api/matters/g-78/edit", (r) => {
    const { add, remove } = r.request().postDataJSON();
    if (add && code) return r.fulfill(json({ error: "The disk is full." }, code));
    now.additions = now.additions.filter((i) => ![...(add ?? []), ...(remove ?? [])].includes(i.id));
    return r.fulfill(json(now));
  });
  await page.evaluate(() => (location.hash = "#/find/topics"));
  await page.locator(".row", { hasText: "Garden" }).waitFor();
  await page.evaluate(() => (location.hash = "#/brief"));
  await page.getByRole("button", { name: /^Iris suggests/ }).click();
  const row = page.locator(".row", { hasText: "Garden" });
  await row.click();
  const waits = await row.innerText();
  const add = page.getByRole("button", { name: /^Add it\b.*Garden plan/ });
  await page.getByRole("button", { name: /^No\b.*Key deposit/ }).click();
  await add.click();
  await status(page, "You added this").waitFor();
  assert.equal(await row.innerText(), waits, "Nothing went out yet.");
  await status(page, "You added this").getByRole("button", { name: "Undo" }).click();
  await add.click();
  await page.clock.runFor(HOLD);
  await page.getByText("The disk is full.").first().waitFor();
  assert.ok(!/You (added|said)/.test(await row.innerText()), "One suggestion still waits.");
  code = 0;
  await add.click();
  await page.clock.runFor(HOLD);
  await row.getByText("You added it").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a name and a choice that the person began stay when they look at a mail or at another topic", async () => {
  const page = await start(DESKTOP, "g-77", async (p) => {
    await p.route("**/api/matters/g-77", (r) => r.fulfill(json(proposal)));
    await p.route("**/api/matters/g-78", (r) => r.fulfill(json(garden())));
  });
  const go = (to) => page.evaluate((id) => (location.hash = `#/find/topics/${id}`), to);
  const name = page.getByRole("textbox", { name: "Name" });
  const box = page.getByRole("checkbox").first();
  await name.fill("The office");
  await box.click();
  await go("g-78");
  // An edit of a topic too, until Cancel.
  await page.getByRole("heading", { name: "Garden" }).waitFor();
  const edit = async () => (await button(page, "More").click(), page.getByRole("button", { name: /^Edit/ }).click());
  await edit();
  await name.fill("The yard");
  await go("g-77");
  await box.waitFor();
  assert.deepEqual([await name.inputValue(), await box.isChecked()], ["The office", false]);
  await go("g-78");
  await page.getByRole("heading", { name: "Edit this topic" }).waitFor();
  assert.equal(await name.inputValue(), "The yard");
  await button(page, "Cancel").click();
  await page.getByRole("heading", { name: "Garden" }).waitFor();
  await edit();
  assert.equal(await name.inputValue(), "Garden");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("while a slow Save runs, nothing changes the edit, and a failure gives it back", async () => {
  const now = garden();
  let answer, title;
  const page = await start(DESKTOP, "g-78", async (p) => {
    await p.route("**/api/matters/g-78", (r) => r.fulfill(json(now)));
    await p.route("**/api/matters/g-78/edit", (r) => held(new Promise((go) => ((title = r.request().postDataJSON().title), (answer = (body, code) => go(r.fulfill(json(body, code))))))));
  });
  const name = page.getByRole("textbox", { name: "Name" });
  const save = async () => {
    answer = undefined;
    await button(page, "Save").click();
    await button(page, "One moment").waitFor();
    while (!answer) await page.evaluate(() => 0);
  };
  await button(page, "More").click();
  await page.getByRole("button", { name: /^Edit/ }).click();
  await name.fill("Yard");
  await save();
  const still = async () => assert.deepEqual([await name.isDisabled(), await button(page, "Remove Deposit").isDisabled(), await button(page, "Cancel").count()], [true, true, 0]);
  await still();
  // The page closes and opens again: the edit still runs.
  await page.evaluate(() => (location.hash = "#/find/topics/g-404"));
  await page.getByRole("heading", { name: "Iris does not have this topic." }).waitFor();
  await page.evaluate(() => (location.hash = "#/find/topics/g-78"));
  await name.waitFor();
  await still();
  await page.evaluate(() => (location.hash = "#/find/topics/g-404"));
  answer({ error: "The disk is full." }, 500);
  await page.locator(".notice", { hasText: "The disk is full." }).getByRole("button", { name: "Close" }).click();
  await page.evaluate(() => (location.hash = "#/find/topics/g-78"));
  await button(page, "Cancel").waitFor();
  assert.equal(await name.inputValue(), "Yard");
  await page.getByRole("alert").getByText("The disk is full.").waitFor();
  // The page that opened during the edit says why it failed, too.
  await name.fill("The yard");
  await save();
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.evaluate(() => (location.hash = "#/find/topics/g-404"));
  await page.getByRole("heading", { name: "Iris does not have this topic." }).waitFor();
  await page.evaluate(() => (location.hash = "#/find/topics/g-78"));
  await name.waitFor();
  answer({ error: "The disk is slow." }, 500);
  await page.getByRole("alert").getByText("The disk is slow.").waitFor();
  // The engine refuses a tab, so a pasted one goes out as a space.
  await name.fill("The\tyard");
  await save();
  assert.equal(title, "The yard");
  // The person leaves before the engine has it. The Undo waits for them, one time.
  const visit = async (id, title) => {
    await page.evaluate((to) => (location.hash = `#/find/topics/${to}`), id);
    await page.getByRole("heading", { name: title }).waitFor();
  };
  const card = status(page, "You changed this topic");
  await visit("g-404", "Iris does not have this topic.");
  now.matter = { ...now.matter, title: "The yard" };
  const [done] = await Promise.all([page.waitForResponse("**/api/matters/g-78/edit"), answer(now)]);
  await done.finished();
  await visit("g-78", "The yard");
  await card.getByRole("button", { name: "Undo" }).waitFor();
  await visit("g-404", "Iris does not have this topic.");
  await visit("g-78", "The yard");
  assert.equal(await card.count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a name that another tab gives while an edit is open stays, unless the person wrote one here", async () => {
  const [deposit] = proposal.items.record;
  const now = garden({ items: { ...proposal.items, record: [deposit, { ...deposit, id: "r-2", title: "Garden plan" }] } });
  const edits = [];
  const page = await start(DESKTOP, "g-78", async (p) => {
    await p.route("**/api/matters/g-78", (r) => r.fulfill(json(now)));
    await p.route("**/api/matters/g-78/edit", (r) => (edits.push(r.request().postDataJSON()), r.fulfill(json(now))));
  });
  const name = page.getByRole("textbox", { name: "Name" });
  const edit = async () => (await button(page, "More").click(), page.getByRole("button", { name: /^Edit/ }).click());
  /** Another tab gives the topic this name, and this page reads it. */
  const other = async (title) => {
    now.matter = { ...now.matter, title };
    await page.evaluate(() => (location.hash = "#/find/topics/g-404"));
    await page.getByRole("heading", { name: "Iris does not have this topic." }).waitFor();
    const read = page.waitForResponse("**/api/matters/g-78");
    await page.evaluate(() => (location.hash = "#/find/topics/g-78"));
    await (await read).finished();
    await name.waitFor();
  };
  await edit();
  // A name that the person wrote and took back is no change.
  await name.fill("Yard");
  await name.fill("Garden");
  await other("Orchard");
  await page.waitForFunction(() => document.querySelector("fieldset input").value === "Orchard");
  assert.equal(await button(page, "Save").getAttribute("aria-disabled"), "true");
  await button(page, "Remove Deposit").click();
  await button(page, "Save").click();
  await page.getByRole("heading", { name: "Orchard" }).waitFor();
  assert.deepEqual([edits.length, "title" in edits[0]], [1, false]);
  await edit();
  await name.fill("Yard");
  await other("Meadow");
  assert.equal(await name.inputValue(), "Yard");
  await button(page, "Save").click();
  await page.getByRole("heading", { name: "Meadow" }).waitFor();
  assert.deepEqual(edits[1], { title: "Yard" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the list shows a decision at once, as the page does, and Undo or a failure takes it back", async () => {
  const mine = garden({ additions: ["Key deposit", "Garden plan"].map((title, i) => ({ ...proposal.items.record[0], id: `r-${i + 2}`, title })) });
  const page = await start(DESKTOP, "g-77", async (p) => {
    await p.route("**/api/matters", (r) => r.fulfill(json({ proposed: [proposal.matter], confirmed: [{ ...mine.matter, additions: ["r-2", "r-3"] }] })));
    await p.route("**/api/matters/g-77", (r) => r.fulfill(json(proposal)));
    await p.route("**/api/matters/g-78", (r) => r.fulfill(json(mine)));
    await p.route("**/api/matters/*/*", (r) => r.fulfill(json({ error: "The disk is full." }, 500)));
  });
  const row = (i) => page.locator(".row").nth(i);
  const says = (i, text) => row(i).getByText(text).waitFor();
  const article = page.locator("article");
  await says(0, "that can belong together");
  const before = await row(0).innerText();
  /** Press it, see the row, take it back, press it again and let it fail. */
  const both = async (press, i, words, was) => {
    await press();
    await says(i, words);
    await article.getByRole("button", { name: "Undo", exact: true }).click();
    await says(i, was);
    await press();
    await says(i, words);
    await page.clock.runFor(HOLD);
    await article.getByRole("alert").getByText("The disk is full.").first().waitFor();
    await says(i, was);
  };
  await page.getByRole("textbox", { name: "Name" }).fill("The office");
  await both(() => button(page, "Make this topic").click(), 0, "You made this topic", "that can belong together");
  await button(page, "Make this topic").click();
  await says(0, "The office");
  await article.getByRole("button", { name: "Undo", exact: true }).click();
  await both(() => button(page, "No").click(), 0, "You said no", "that can belong together");
  assert.equal(await row(0).innerText(), before);
  await row(1).click();
  await page.getByRole("heading", { name: "Garden" }).waitFor();
  await both(() => article.getByRole("button", { name: /^Add it\b.*Key/ }).click(), 1, "Iris has one more item for it", "Iris has two more items for it");
  await both(async () => (await button(page, "More").click(), await page.getByRole("button", { name: /^Delete/ }).click(), await button(page, "Delete it").click()), 1, "You deleted it", "Iris has two more items for it");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("no topic, and no answer of the engine, have their own words", async () => {
  const none = await start(PHONE, "g-404");
  await none.getByRole("heading", { name: "Iris does not have this topic." }).waitFor();
  await none.close();
  const empty = await at(PHONE, { matters: { proposed: [], confirmed: [] } }, "#/find/topics");
  await empty.getByText("You have no topics yet.").waitFor();
  // The words have the edge of the title.
  const edge = (e) => e.boundingBox().then((b) => b.x);
  assert.equal(await edge(empty.getByText("You have no topics yet.")), await edge(empty.getByRole("heading", { name: "Topics" })));
  await empty.close();
  const broken = await at(PHONE, { matters: 500 }, "#/find/topics");
  await broken.getByText("Iris cannot show your topics now. The store is busy.").waitFor();
  delete broken.answers.matters;
  await button(broken, "Try again").click();
  await broken.locator(".row").first().waitFor();
  await broken.close();
});

test("a long part shows 12 items, then all, on a small phone too", async () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ ...proposal.items.record[0], id: `r-${i + 1}`, title: `Receipt ${i + 1}` }));
  const page = await start({ ...PHONE, viewport: { width: 320, height: 300 } }, "g-78", (p) => p.route("**/api/matters/g-78", (r) => r.fulfill(json({ matter: { ...proposal.matter, id: "g-78", status: "confirmed" }, items: { commitment: [], conversation: [], record: many } }))));
  assert.equal(await page.getByRole("button", { name: /^Receipt \d/ }).count(), 12);
  await button(page, "Show 3 more").press("Enter");
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /^\s*Receipt 13/);
  assert.equal(await page.getByRole("button", { name: /^Receipt \d/ }).count(), 15);
  assert.deepEqual(await misfits(page), []);
  await page.close();
});

test("a topic that goes with its mails does not say that the person deleted it", async () => {
  const page = await start(DESKTOP);
  await page.route("**/api/matters", async (r) => {
    const list = await (await r.fetch()).json();
    return r.fulfill(json({ ...list, confirmed: list.confirmed.filter((m) => m.id !== "g-4") }));
  });
  await page.clock.runFor(61_000);
  await page.locator(".row").getByText("You deleted it, or its mails changed").waitFor();
  await page.close();
});

test("a deleted topic that the engine keeps does not say that the person refused it", async () => {
  const page = await start(DESKTOP, "g-4");
  await button(page, "More").click();
  await page.getByRole("button", { name: /^Delete/ }).click();
  await button(page, "Delete it").click();
  await page.clock.runFor(HOLD);
  await page.locator(".row", { hasText: "You deleted it" }).waitFor();
  await page.reload();
  await page.getByText("Not one of your topics. You said no to it, or you deleted it").waitFor();
  assert.equal(await button(page, "More").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});
