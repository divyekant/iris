// The pages of a login code, of an alert (Signal.svelte) and of a notice (NoticePage.svelte) in a browser, on the fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, misfits, NEVER, PHONE, serve } from "./ui-page.mjs";

const { at } = await serve("notice");
const CODE = "#/brief/s-901";
const NOTICE = "#/brief/n-4";
/** The browser of the test gives no right to the clipboard. `page.copies` has what the page wrote there. */
async function clipboard(page) {
  await page.evaluate(() => {
    window.copies = [];
    navigator.clipboard.writeText = async (text) => void window.copies.push(text);
  });
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
/** The buttons of the answers, from left to right, and "go" for the violet one. */
const steps = (page) => page.locator(".answers .btn, .dock .btn").evaluateAll((all) => all.map((b) => [b.textContent.trim(), b.classList.contains("go") ? "go" : ""]));
const row = (page, id) => page.locator(`.list [data-k="r:${id}"]`);
const count = (page) => page.locator(".list .eye text").first().textContent();
const text = (page) => page.locator("article.page").innerText();
const writes = (page) => page.sent.map(([name]) => name);
const signal = (over) => (item) => ({ ...item, ...over });

for (const [name, size] of [["desktop", DESKTOP], ["phone", PHONE]]) {
  test(`${name}: a code is large, one press copies it, and the row says it too`, async () => {
    const page = await at(size, {}, CODE);
    await page.locator(".digits").waitFor();
    await clipboard(page);
    assert.equal(await page.locator(".digits").innerText(), "482 913");
    assert.match(await text(page), /It ends at 9:15\sAM\. Then it leaves your brief by itself\./);
    assert.deepEqual(await steps(page), [["Done", ""], ["Copy the code", "go"]]);
    await button(page, "Copy the code").last().click();
    await page.locator(".page, .dock").getByText("Copied", { exact: true }).first().waitFor();
    assert.deepEqual(await page.evaluate(() => window.copies), ["482913"]);
    assert.match(await row(page, "s-901").innerText(), /Copied/);
    await page.clock.runFor(2100);
    // The buttons keep their places, and Done is the next step.
    assert.deepEqual(await steps(page), [["Done", "go"], ["Copy it again", ""]]);
    assert.match(await row(page, "s-901").innerText(), /482 913/);
    assert.deepEqual([await misfits(page), page.errors], [[], []]);
    await page.close();
  });

  test(`${name}: Done on a code, then Undo`, async () => {
    const page = await at(size, {}, CODE);
    await button(page, "Done").click();
    await page.getByText("You marked this as done").waitFor();
    assert.equal(await page.locator(".digits").count(), 0);
    assert.deepEqual([(await steps(page)).map(([label]) => label), await count(page)], [["Next"], "18"]);
    assert.match(await row(page, "s-901").innerText(), /\nDone$/);
    assert.deepEqual(await misfits(page), []);
    await button(page, "Undo").click();
    await page.locator(".digits").waitFor();
    await page.waitForFunction(() => document.querySelector(".list .eye text")?.textContent === "19");
    const [[verb], [undo, body]] = page.sent;
    assert.deepEqual([verb, undo], ["items/s-901/dismiss", "items/s-901/undo"]);
    assert.match(body.entry, /^l-\d+$/);
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test(`${name}: a notice opens the page of its mail, then Done is the next step`, async () => {
    const page = await at(size, {}, NOTICE);
    await button(page, "Open the page").waitFor();
    assert.match(await text(page), /Harbor Clinic\. You asked for this notice/);
    assert.deepEqual(await steps(page), [["Done", ""], ["Open the page", "go"]]);
    await page.context().route("https://clinic.example/**", (route) => route.fulfill({ body: "The patient page" }));
    const [other] = await Promise.all([page.waitForEvent("popup"), button(page, "Open the page").click()]);
    assert.equal(other.url(), "https://clinic.example/results");
    await other.close();
    await button(page, "Open it again").waitFor();
    assert.deepEqual(await steps(page), [["Done", "go"], ["Open it again", ""]]);
    await button(page, "Done").click();
    await button(page, "Undo").click();
    await button(page, "Open it again").waitFor();
    assert.deepEqual(writes(page), ["notices/n-4/done", "notices/n-4/reopen"]);
    assert.deepEqual([await misfits(page), page.errors], [[], []]);
    await page.close();
  });
}

test("a code that ends while its page is open leaves the page", async () => {
  const page = await at(PHONE, {}, CODE);
  await page.locator(".digits").waitFor();
  await page.clock.runFor(11 * 60_000);
  await page.getByText("This code is over").waitFor();
  assert.equal(await page.locator(".digits").count(), 0);
  assert.equal(await page.getByRole("button", { name: /Copy|Done/ }).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an alert has Done as its next step, and never a big button for its link", async () => {
  const alert = signal({ kind: "security", code: undefined, expires: undefined, title: "New sign-in to your account" });
  const page = await at(DESKTOP, { "items/s-901": alert, "messages/m-55500": (m) => ({ ...m, text: "Somebody signed in.\n\n[Look at your account](https://bank.example/account)" }) }, CODE);
  await page.getByRole("heading", { name: "New sign-in to your account" }).waitFor();
  await page.getByRole("link", { name: "Look at your account" }).waitFor();
  assert.deepEqual(await steps(page), [["Done", "go"]]);
  assert.equal(await page.locator("article.page .door").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a notice gives a button only for the one page that its mail has", async () => {
  const LOOK = "[Look at it](https://clinic.example/a)";
  for (const [words, want] of [
    [`Your results are ready. ${LOOK} when you have time.`, true],
    [`${LOOK}\n\nThe same page again: https://clinic.example/a`, true],
    [`${LOOK}\n\nOr read [the rules](https://clinic.example/b) first.`, false],
    [`Read [the rules](https://clinic.example/b), or https://clinic.example/c.`, false],
    ["Call the front desk.", false],
  ]) {
    const page = await at(DESKTOP, { "messages/m-1": (m) => ({ ...m, text: words }) }, NOTICE);
    await page.locator("article.mail").waitFor();
    assert.deepEqual((await steps(page)).map(([label]) => label), want ? ["Done", "Open the page"] : ["Done"], words);
    await page.close();
  }
});

test("a notice of a mail that no model read says so, and no link of it opens", async () => {
  const over = { checked: false, title: "Mail not checked by the model", text: "Open Iris to see the sender and the subject." };
  const hide = (n) => ({ ...n, ...over, message: { ...n.message, subject: null, from: { name: null, address: null } } });
  const answers = { "notices/n-4": hide, notices: (all) => ({ ...all, notices: all.notices.map((n) => (n.id === "n-4" ? hide(n) : n)) }) };
  const page = await at(DESKTOP, answers, NOTICE);
  await page.getByRole("heading", { name: "Mail not checked by the model" }).waitFor();
  await page.getByText("No model read this mail, so Iris does not know if it is safe. No link of it opens here.").waitFor();
  assert.deepEqual(await steps(page), [["Done", "go"]]);
  // The link of the mail is only words, with its site.
  await page.locator("article.page .mail").getByText("Open the patient page (this link goes to clinic.example)").waitFor();
  assert.equal(await page.locator("article.page .door, article.page a[href]").count(), 0);
  assert.match(await row(page, "n-4").innerText(), /Mail not checked by the model/);
  // A mail that the model read can have no subject.
  page.answers = { "notices/n-4": (n) => ({ ...n, checked: true, message: { ...n.message, subject: null } }) };
  await page.clock.runFor(61_000);
  await page.getByRole("heading", { name: "No subject" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an answer that the engine has stays, also when the page cannot read again", async () => {
  for (const [hash, thing, verb, back] of [[CODE, "items/s-901", "dismiss", "undo"], [NOTICE, "notices/n-4", "done", "reopen"]]) {
    const page = await at(DESKTOP, {}, hash);
    await button(page, "Done").waitFor();
    page.answers = { [thing]: 503 };
    await button(page, "Done").click();
    await page.getByRole("alert").getByText("Iris has your answer, but it could not read this again.").waitFor();
    assert.match(await text(page), /You marked this as done/);
    assert.equal(await button(page, "Done").count(), 0);
    // Another visit shows the same, and the next read that works ends it.
    await page.evaluate(() => (location.hash = "#/brief"));
    await page.locator("article.page").waitFor({ state: "detached" });
    await page.evaluate((to) => (location.hash = to), hash);
    await page.getByText("You marked this as done").waitFor();
    assert.equal(await button(page, "Done").count(), 0);
    // The engine said the way back with the answer, so it is there before the next read. When it does not work, the answer stays.
    page.answers = { [thing]: 503, [`POST ${thing}/${back}`]: 500 };
    await button(page, "Undo").click();
    await page.getByRole("alert").getByText("The store is busy.").waitFor();
    assert.match(await text(page), /You marked this as done/);
    page.answers = { [thing]: 503 };
    await button(page, "Undo").click();
    await page.getByRole("alert").getByText("Iris took your answer back, but it could not read this again.").waitFor();
    if (hash === CODE) assert.match(page.sent.at(-1)[1].entry, /^l-\d+$/);
    assert.doesNotMatch(await text(page), /You marked this as done/);
    page.answers = {};
    await page.clock.runFor(61_000);
    await page.getByRole("alert").waitFor({ state: "detached" });
    await button(page, "Done").waitFor();
    assert.deepEqual(writes(page), [`${thing}/${verb}`, `${thing}/${back}`, `${thing}/${back}`]);
    await page.close();
  }
});

test("an answer that fails comes back, and the page says why", async () => {
  const page = await at(PHONE, { "POST items/s-901/dismiss": 500 }, CODE);
  await button(page, "Done").click();
  await page.getByRole("alert").getByText("The store is busy.").waitFor();
  await page.locator(".digits").waitFor();
  assert.deepEqual([(await steps(page)).map(([label]) => label), await count(page)], [["Done", "Copy the code"], "19"]);
  // The next try works, and the old words go away.
  page.answers = {};
  await button(page, "Done").click();
  await button(page, "Undo").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  // The way back that fails leaves the answer.
  page.answers = { "POST items/s-901/undo": 409 };
  await button(page, "Undo").click();
  await page.getByRole("alert").waitFor();
  assert.match(await text(page), /You marked this as done/);
  page.answers = {};
  // The page shows the code before the engine has the way back, and the next test needs that too.
  await Promise.all([page.waitForResponse("**/items/s-901/undo"), button(page, "Undo").click()]);
  await page.locator(".digits").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a press on Done while Undo still runs counts a moment later", async () => {
  let free;
  const slow = held(new Promise((ok) => (free = ok)));
  const page = await at(DESKTOP, { "POST notices/n-4/reopen": async (it) => (await slow, it) }, NOTICE);
  await button(page, "Done").click();
  await button(page, "Undo").click();
  await button(page, "Done").click();
  assert.deepEqual(writes(page), ["notices/n-4/done", "notices/n-4/reopen"]);
  free();
  await page.getByText("You marked this as done").waitFor();
  await button(page, "Undo").waitFor();
  assert.deepEqual(writes(page), ["notices/n-4/done", "notices/n-4/reopen", "notices/n-4/done"]);
  page.answers = {};
  await button(page, "Undo").click();
  await button(page, "Undo").waitFor({ state: "detached" });
  await button(page, "Open the page").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the answer shows before the engine has it, and Undo comes with the word of the engine", async () => {
  const page = await at(DESKTOP, { "POST items/s-901/dismiss": NEVER }, CODE);
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  assert.equal(await button(page, "Undo").count(), 0);
  await page.close();
  // A thing that something else changed since then has no way back here.
  const old = await at(DESKTOP, { "items/s-901": signal({ status: "dismissed" }), "items/s-901/undo": { entry: null } }, CODE);
  // A rule or an agent can have done it, so Iris does not say "You".
  await old.getByText("This is done").waitFor();
  assert.equal(await button(old, "Undo").count(), 0);
  await old.close();
});

test("a notice of a dangerous mail shows the address, and gives no way to its page", async () => {
  const bad = (m) => ({ ...m, holds: ["link"], hostile: ["link"] });
  const page = await at(DESKTOP, { "messages/m-1": bad }, NOTICE);
  await page.getByText("Do not trust this mail").waitFor();
  assert.match(await text(page), /results@clinic\.example\. You asked for this notice/);
  assert.equal(await page.locator("article.page a[href]").count(), 0);
  assert.deepEqual(await steps(page), [["Done", "go"]]);
  await page.close();
  const lost = await at(DESKTOP, { "messages/m-1": 503 }, NOTICE);
  await lost.getByText(/results@clinic\.example\. You asked for this notice/).waitFor();
  await lost.close();
});

test("the page of a code has the date of the mail provider, because the sender chooses the date of the mail", async () => {
  const page = await at(DESKTOP, { "messages/m-55500": (m) => ({ ...m, date: "2031-01-01T00:00:00Z", received: "2026-11-15T08:00:00Z" }) }, CODE);
  await page.locator(".digits").waitFor();
  assert.match(await text(page), /, Yesterday/);
  assert.doesNotMatch(await text(page), /2031/);
  await page.close();
});

test("a code of a dangerous mail: its page has the address of the sender, and nowhere the name", async () => {
  const issuer = { kind: "sender", sender: "p-5", name: "Northwind Bank", address: "codes@northwlnd.example" };
  const as = (holds, more = {}) => ({ "items/s-901": signal({ issuer, title: "Northwind Bank verification", ...more }), "messages/m-55500": (m) => ({ ...m, from: issuer, holds, hostile: holds }) });
  const good = await at(DESKTOP, as([]), CODE);
  await good.getByRole("heading", { name: "Northwind Bank code" }).waitFor();
  await good.close();
  const page = await at(DESKTOP, as(["spoof"]), CODE);
  await page.getByText("Do not trust this mail").waitFor();
  assert.match(await text(page), /codes@northwlnd\.example, /);
  // The mail itself says what its sender calls itself.
  assert.deepEqual((await text(page)).split("\n").filter((line) => line.includes("Northwind Bank") && !line.includes("Calls itself")), []);
  await page.getByRole("heading", { name: "A login code", exact: true }).waitFor();
  await page.close();
  const alert = await at(DESKTOP, as(["spoof"], { code: null, kind: "security", expires: null }), CODE);
  await alert.getByRole("heading", { name: "An alert", exact: true }).waitFor();
  assert.deepEqual((await text(alert)).split("\n").filter((line) => line.includes("Northwind Bank") && !line.includes("Calls itself")), []);
  await alert.close();
  // The page cannot know that a mail is dangerous when it does not load. So it says as little.
  for (const [more, title] of [[{}, "A login code"], [{ code: null, kind: "security", expires: null }, "An alert"]]) {
    const lost = await at(DESKTOP, { ...as(["spoof"], more), "messages/m-55500": 503 }, CODE);
    await lost.getByRole("heading", { name: title, exact: true }).waitFor();
    assert.match(await text(lost), /codes@northwlnd\.example, /);
    assert.doesNotMatch(await text(lost), /Northwind Bank/);
    await lost.close();
  }
});

test("a page that opens again reads its mail again, so a mail that became dangerous has no link that opens", async () => {
  const mail = (over) => (m) => ({ ...m, text: "[See the results](https://clinic.example/r)", ...over });
  const page = await at(DESKTOP, { "messages/m-1": mail({}) }, NOTICE);
  await page.locator("article.page a[href], article.page .btn.go").first().waitFor();
  await page.evaluate(() => (location.hash = "#/brief/n-2"));
  await page.getByText("The mail is not in your mailbox any more.").waitFor();
  page.answers = { "messages/m-1": mail({ holds: ["link"], hostile: ["link"] }) };
  await page.evaluate(() => (location.hash = "#/brief/n-4"));
  await page.getByText("Do not trust this mail").waitFor();
  assert.equal(await page.locator("article.page a[href]").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a notice says which mailbox has its mail, and the line above the title does not end with one word", async () => {
  const page = await at(PHONE, { "messages/m-3": (m) => ({ ...m, account: "a-2" }) }, "#/brief/n-1");
  await page.locator("article.page h1").waitFor();
  assert.deepEqual((await page.locator("dl > div").allInnerTexts()).map((t) => t.replace(/\s+/g, " ")), ["Rule Bank security codes", "Account northwind"]);
  const lines = await page.locator(".who .line").evaluate((line) => {
    const words = document.createRange();
    const [text] = line.childNodes;
    const tops = [...text.data.matchAll(/\S+/g)].map(({ 0: word, index }) => (words.setStart(text, index), words.setEnd(text, index + word.length), Math.round(words.getBoundingClientRect().top)));
    return [...new Set(tops)].map((top) => tops.filter((t) => t === top).length);
  });
  assert.equal(lines.length, 2);
  assert.ok(lines[1] > 1, `${lines} words`);
  await page.close();
});

/** Hold each answer of the engine for this path until the test lets it go. */
async function hold(page, path) {
  let go;
  const free = held(new Promise((ok) => (go = ok)));
  await page.route(`**/api/${path}`, async (route) => (await free, await route.fallback()));
  return go;
}

test("Iris finds a danger in the mail while its page is open: its links go away, and the mail is read only for that", async () => {
  let is = "good";
  let reads = 0;
  const page = await at(DESKTOP, {
    // The row shows what the page found only until the next list. A list that comes in the same minute would hide it here,
    // because this list, unlike the engine, still has a mail that Iris holds. So no list comes before Iris lets the mail in.
    notices: (a) => (is === "good" ? a : 500),
    messages: (a) => ({ messages: a.messages.map((m) => ({ ...m, held: is !== "good" })) }),
    "messages/m-1": (m) => (reads++, is === "good" ? m : { ...m, holds: [is], hostile: is === "link" ? [is] : [] }),
  }, NOTICE);
  await button(page, "Open the page").waitFor();
  await page.clock.runFor(61_000);
  await page.clock.runFor(61_000);
  assert.equal(reads, 1);
  assert.match(await row(page, "n-4").innerText(), /Harbor Clinic/);
  // New content waits for its link check first. The row says the same as the page at once: only the address.
  is = "check";
  await page.clock.runFor(61_000);
  await page.getByText("Iris checks this mail").waitFor();
  await row(page, "n-4").getByText("results@clinic.example").waitFor();
  assert.doesNotMatch(await row(page, "n-4").innerText(), /Harbor Clinic|Dangerous/);
  assert.equal(await page.locator(".mail a[href]").count(), 0);
  is = "link";
  await page.clock.runFor(61_000);
  await page.getByText("Do not trust this mail").waitFor();
  await row(page, "n-4").getByText("Dangerous").waitFor();
  assert.doesNotMatch(await row(page, "n-4").innerText(), /Harbor Clinic/);
  assert.equal(await button(page, "Open the page").count(), 0);
  assert.equal(await page.locator(".mail a[href]").count(), 0);
  // While the check waits, each read of the page can ask again. Then the mail is read no more.
  const had = reads;
  await page.clock.runFor(61_000);
  assert.equal(reads, had);
  // The page closes, and another window lets the mail in. The next list has the mail, so the row has its name again.
  await row(page, "s-901").click();
  await row(page, "n-4").getByText("Dangerous").waitFor();
  is = "good";
  await page.clock.runFor(61_000);
  await row(page, "n-4").getByText("Harbor Clinic").waitFor();
  assert.equal(await row(page, "n-4").getByText("Dangerous").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Iris cannot ask if the mail is still safe: no link of it opens until it can, and a mail that left the mailbox is read again", async () => {
  let is = "good";
  const page = await at(DESKTOP, {
    messages: (a) => (is === "down" ? 500 : { messages: a.messages.map((m) => (is === "gone" ? { id: m.id, gone: true } : m)) }),
    "messages/m-1": (m) => (is === "gone" ? 404 : m),
  }, NOTICE);
  await page.locator(".mail a[href]").first().waitFor();
  is = "down";
  await page.clock.runFor(61_000);
  await page.getByText("No link opens until it can.").waitFor();
  assert.equal(await page.locator(".mail a[href]").count(), 0);
  is = "good";
  await button(page, "Try again").click();
  await page.locator(".mail a[href]").first().waitFor();
  assert.equal(await page.getByText("No link opens until it can.").count(), 0);
  is = "gone";
  await page.clock.runFor(61_000);
  await page.getByText("The mail is not in your mailbox any more.").waitFor();
  assert.equal(await button(page, "Open the page").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("another window did it before: the page does not say that it was you, and offers no Undo of that", async () => {
  for (const [hash, answers] of [
    [NOTICE, { "POST notices/n-4/done": (made) => ({ ...made, changed: false }) }],
    [CODE, {}],
  ]) {
    const page = await at(DESKTOP, answers, hash);
    await button(page, "Done").waitFor();
    // The engine refuses to dismiss an item a second time.
    if (hash === CODE) assert.equal(await page.evaluate(async () => (await fetch("/api/items/s-901/dismiss", { method: "POST", body: "{}" })).status), 200);
    await button(page, "Done").click();
    await page.getByText("This is done").waitFor();
    await button(page, "Next").waitFor();
    assert.equal(await button(page, "Undo").count(), 0);
    // Iris starts again: now the page shows the state of the thing, with its way back.
    page.answers = {};
    await page.reload();
    await button(page, "Undo").click();
    await button(page, "Done").waitFor();
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

/** The notices of three mails of the conversation of a task are in the row of the task. */
const TASK = "#/brief/c-311";
const one = (all) => ({ ...all, notices: all.notices.filter((n) => n.id !== "n-2").map((n) => ({ ...n, message: { ...n.message, thread: "t-8841" } })) });

test("Undo brings back only the notices that ended with this answer, and not one that another window did", async () => {
  const page = await at(DESKTOP, { notices: one, "POST notices/n-1/done": 500 }, TASK);
  await button(page, "Done").waitFor();
  assert.equal(await row(page, "n-3").count(), 0);
  // The page reads the task again after the last write of a step.
  const doneThenUndo = async () => {
    page.sent.length = 0;
    await button(page, "Done").click();
    await button(page, "Undo").waitFor();
    const [read] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/items/c-311")), button(page, "Undo").click()]);
    await read.finished();
    await button(page, "Done").waitFor();
  };
  const other = await page.evaluate(async () => (await fetch("/api/notices/n-3/done", { method: "POST", body: "{}" })).json());
  assert.equal(other.changed, true);
  await doneThenUndo();
  assert.deepEqual(writes(page), ["items/c-311/close", "notices/n-4/done", "notices/n-3/done", "notices/n-1/done", "items/c-311/undo", "notices/n-4/reopen"]);
  // With no other window and no failure, each of them comes back.
  page.answers = { notices: one };
  await page.evaluate(() => fetch("/api/notices/n-3/reopen", { method: "POST", body: "{}" }));
  await page.reload();
  await button(page, "Done").waitFor();
  await doneThenUndo();
  assert.deepEqual(writes(page), ["items/c-311/close", "notices/n-4/done", "notices/n-3/done", "notices/n-1/done", "items/c-311/undo", "notices/n-4/reopen", "notices/n-3/reopen", "notices/n-1/reopen"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an answer that another window gave first ends no other notice, because it has no Undo", async () => {
  const page = await at(DESKTOP, { notices: one, "POST items/c-311/close": { changed: false } }, TASK);
  await button(page, "Done").click();
  await page.waitForResponse((r) => r.url().endsWith("/api/items/c-311"));
  assert.deepEqual(writes(page), ["items/c-311/close"]);
  // The page of a notice says it too.
  page.answers = {};
  await page.evaluate(() => (location.hash = "#/brief/n-4"));
  await button(page, "Open the page").waitFor();
  assert.equal(await page.evaluate(() => fetch("/api/notices/n-4/done", { method: "POST", body: "{}" }).then((r) => r.status)), 200);
  page.sent.length = 0;
  await button(page, "Done").click();
  await page.getByText("This is done").waitFor();
  assert.deepEqual(writes(page), ["notices/n-4/done"]);
  assert.equal(await page.evaluate(() => fetch("/api/notices/n-4/reopen", { method: "POST", body: "{}" }).then((r) => r.status)), 200);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the engine refuses Undo: it goes away until the engine says it again", async () => {
  const page = await at(DESKTOP, { "POST items/s-901/undo": 409 }, CODE);
  await button(page, "Done").click();
  await button(page, "Undo").waitFor();
  page.answers = { ...page.answers, "items/s-901": 503 };
  await button(page, "Undo").click();
  await page.getByRole("alert").waitFor();
  assert.equal(await button(page, "Undo").count(), 0);
  page.answers = {};
  await page.clock.runFor(61_000);
  await button(page, "Undo").click();
  await page.locator(".digits").waitFor();
  await page.close();
});

test("before the answer of now, a page that opens again opens no link of its mail", async () => {
  const links = "Hello [your page](https://clinic.example/r).\n\n[See the results](https://clinic.example/r)";
  const mail = (over) => (m) => ({ ...m, text: links, ...over });
  for (const [hash, thing, id, away] of [[NOTICE, "notices/n-4", "messages/m-1", "#/brief/n-2"], [CODE, "items/s-901", "messages/m-55500", NOTICE]]) {
    const page = await at(DESKTOP, { [id]: mail({}) }, hash);
    const link = page.locator("article.page .thread a[href]");
    await link.first().waitFor();
    await page.evaluate((to) => (location.hash = to), away);
    await page.waitForFunction((to) => location.hash === to, away);
    const go = await hold(page, thing);
    page.answers = { [id]: mail({ holds: ["link"], hostile: ["link"] }) };
    await page.evaluate((to) => (location.hash = to), hash);
    // The words of the last visit are there, and none of their links.
    await page.locator("article.page .thread").getByText("See the results").waitFor();
    assert.equal(await link.count(), 0, hash);
    const out = [];
    page.context().on("page", (p) => out.push(p.url()));
    if (hash === NOTICE) await button(page, "Open the page").click();
    go();
    await page.getByText("Do not trust this mail").waitFor();
    if (hash === NOTICE) await page.getByText("Iris did not open the page").waitFor();
    assert.deepEqual(out, []);
    assert.equal(await link.count(), 0, hash);
    assert.deepEqual(page.errors, []);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
  }
});

test("a press on the page of a mail before the answer of now waits for it", async () => {
  const page = await at(DESKTOP, {}, NOTICE);
  await button(page, "Open the page").waitFor();
  await page.evaluate(() => (location.hash = "#/brief/n-2"));
  await page.getByText("The mail is not in your mailbox any more.").waitFor();
  const go = await hold(page, "notices/n-4");
  await page.context().route("https://clinic.example/**", (route) => route.fulfill({ body: "ok" }));
  await page.evaluate(() => (location.hash = "#/brief/n-4"));
  const out = page.context().waitForEvent("page");
  await button(page, "Open the page").click();
  go();
  assert.match((await out).url(), /^(about:blank|https:\/\/clinic\.example\/results)$/);
  await button(page, "Open it again").waitFor();
  assert.deepEqual(page.errors, []);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
});

test("after a long wait the browser opens no new tab, so the person presses again", async () => {
  const page = await at(DESKTOP, {}, NOTICE);
  await button(page, "Open the page").waitFor();
  await page.evaluate(() => (location.hash = "#/brief/n-2"));
  await page.getByText("The mail is not in your mailbox any more.").waitFor();
  const go = await hold(page, "notices/n-4");
  await page.context().route("https://clinic.example/**", (route) => route.fulfill({ body: "ok" }));
  await page.evaluate(() => (location.hash = "#/brief/n-4"));
  await button(page, "Open the page").click();
  await page.evaluate(() => Object.defineProperty(navigator, "userActivation", { value: { isActive: false }, configurable: true }));
  go();
  await page.getByText("You can open the page now.").waitFor();
  assert.deepEqual([page.context().pages().length, await button(page, "Open it again").count()], [1, 0]);
  await page.evaluate(() => delete navigator.userActivation);
  const out = page.context().waitForEvent("page");
  await button(page, "Open the page").click();
  await out;
  await button(page, "Open it again").waitFor();
  assert.deepEqual(page.errors, []);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
});

test("an answer of the engine that gets lost: the page and the brief show what the engine has", async () => {
  // The engine did the work (`did`), or the request never came to it.
  for (const did of [true, false]) {
    const page = await at(DESKTOP, {}, CODE);
    await button(page, "Copy the code").waitFor();
    const cut = (path) => {
      let left = 1;
      return page.route(`**/api/${path}`, async (route) => {
        if (route.request().method() !== "POST" || !left--) return route.fallback();
        if (did) await route.fetch();
        return route.abort();
      });
    };
    await cut("items/s-901/dismiss");
    await button(page, "Done").click();
    await page.getByRole("alert").getByText("Iris got no answer from its engine. This is what Iris has now.").waitFor();
    assert.equal(await page.getByText("This is done").count(), did ? 1 : 0);
    const row = page.locator("[data-k='r:s-901']");
    if (did) {
      await page.evaluate(() => (location.hash = "#/brief/n-4"));
      await row.waitFor({ state: "detached" });
      await page.evaluate((to) => (location.hash = to), CODE);
      await cut("items/s-901/undo");
      await button(page, "Undo").click();
      await button(page, "Copy the code").waitFor();
    }
    await row.filter({ hasNotText: /Done|Comes back/ }).waitFor();
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("a notice whose mail is gone still has Done, and a notice that Iris does not have says so", async () => {
  const page = await at(PHONE, {}, "#/brief/n-2");
  await page.getByText("The mail is not in your mailbox any more.").waitFor();
  assert.deepEqual(await steps(page), [["Done", "go"]]);
  await page.evaluate(() => (location.hash = "#/brief/n-99"));
  await page.getByText("Iris does not have this notice.").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a mail that does not come has Try again, and one page reads its mail one time", async () => {
  const page = await at(DESKTOP, { "messages/m-1": 500 }, NOTICE);
  await page.getByText("Iris could not get the mail of this.").waitFor();
  page.answers = {};
  await button(page, "Try again").click();
  await button(page, "Open the page").waitFor();
  const asked = page.asked["messages/m-1"];
  await page.clock.runFor(3 * 60_000);
  assert.ok(page.asked["notices/n-4"] > 2);
  assert.equal(page.asked["messages/m-1"], asked);
  await page.close();
});

test("the pages fit a very small phone", async () => {
  for (const hash of [CODE, NOTICE]) {
    const page = await at({ ...PHONE, viewport: { width: 320, height: 300 } }, {}, hash);
    await page.locator(".dock .btn").first().waitFor();
    assert.deepEqual(await misfits(page), []);
    await page.close();
  }
});
