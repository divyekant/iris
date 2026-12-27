// The page of a sender that you do not know (Person.svelte) and the list of the senders that you ignored (Ignored.svelte), in a browser on the fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, misfits, NEVER, PHONE, serve } from "./ui-page.mjs";

const { at } = await serve("person");
const MARIA = "#/brief/p-71";
const MAIL = "maria@brightpath.example";
const button = (page, name) => page.getByRole("button", { name, exact: true });
/** The buttons of the answers, from left to right, and "go" for the violet one. */
const steps = (page) => page.locator(".answers .btn, .dock .btn").evaluateAll((all) => all.map((b) => [b.textContent.trim(), b.classList.contains("go") ? "go" : ""]));
const row = (page, id) => page.locator(`.list [data-k="r:${id}"]`);
const count = (page) => page.locator(".list .eye text").first().textContent();
const counts = (page, n) => page.waitForFunction((n) => document.querySelector(".list .eye text")?.textContent === n, n);
const text = (page) => page.locator("article.page").innerText();
/** The line above the name of the sender. */
const above = (page) => page.locator("article.page .who .line").innerText();
const writes = (page) => page.sent.map(([name, body]) => [name, ...Object.values(body ?? {})].join(" "));
/** Another person has the name of a person that you know. */
const twin = (s) => ({ ...s, name: "Dana Whitfield", address: "dana.whitfield@mailbox.example", known_as: "dana@northwind.example" });

for (const [name, size] of [["desktop", DESKTOP], ["phone", PHONE]]) {
  test(`${name}: Accept, then Undo`, async () => {
    const page = await at(size, {}, MARIA);
    await page.locator("mark").waitFor();
    assert.match(await text(page), /A new sender[^]*Could you look at our pitch deck[^]*You see it when you accept this sender\./);
    assert.deepEqual(await steps(page), [["Later", ""], ["Ignore", ""], ["Accept", "go"]]);
    await button(page, "Accept").click();
    await page.getByText("You accepted this sender", { exact: true }).waitFor();
    assert.equal(await above(page), MAIL);
    assert.match(await row(page, "p-71").innerText(), /\nAccepted$/);
    assert.equal(await count(page), "18");
    await button(page, "Undo").waitFor();
    // What the person let in is one press away.
    await page.getByRole("button", { name: /Intro from Sam Ortiz/ }).first().waitFor();
    assert.deepEqual((await steps(page)).map(([label]) => label), ["Next"]);
    assert.deepEqual(await misfits(page), []);
    await button(page, "Undo").click();
    await button(page, "Accept").waitFor();
    await counts(page, "19");
    assert.deepEqual(writes(page).map((w) => w.split("/").at(-1)), ["accept", "reopen"]);
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test(`${name}: Ignore, then Undo`, async () => {
    const page = await at(size, {}, MARIA);
    await button(page, "Ignore").click();
    await page.getByText("You ignored this sender", { exact: true }).waitFor();
    assert.match(await text(page), /The sender does not see that\./);
    assert.equal(await above(page), MAIL);
    assert.match(await row(page, "p-71").innerText(), /\nIgnored$/);
    await button(page, "Undo").click();
    await button(page, "Ignore").waitFor();
    await counts(page, "19");
    assert.deepEqual([await misfits(page), page.errors], [[], []]);
    await page.close();
  });

  test(`${name}: Later, then bring it back`, async () => {
    const page = await at(size, {}, MARIA);
    await button(page, "Later").click();
    await page.getByRole("button", { name: /^Tomorrow/ }).click();
    await page.getByRole("status").getByText("Back tomorrow").waitFor();
    assert.match(await text(page), /Until then, this sender is under “Later” at the end of your brief\./);
    assert.match(await row(page, "p-71").innerText(), /\nBack tomorrow$/);
    assert.deepEqual((await steps(page)).map(([label]) => label), ["Next"]);
    await counts(page, "18");
    await button(page, "Bring it back").waitFor();
    // The page still knows it after a reload, and the row waits in Later.
    await page.reload();
    await button(page, "Bring it back").waitFor();
    if (name === "desktop") assert.match(await row(page, "p-71").innerText(), /Maria[^]*New sender[^]*Tomorrow/);
    assert.deepEqual(await misfits(page), []);
    await button(page, "Bring it back").click();
    await button(page, "Accept").waitFor();
    await counts(page, "19");
    // It names the decision that the page shows.
    const [aside, back] = page.sent.slice(-2);
    assert.deepEqual([aside, back], [["later", { id: "p-71", until: "2026-11-17", seen: ["m-60101"] }], ["later/remove", { id: "p-71", record: back[1].record }]]);
    assert.equal(typeof back[1].record, "number");
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test(`${name}: a name that you know with a new address has a warning, and the address is the title`, async () => {
    const page = await at(size, { "senders/p-72": twin }, "#/brief/p-72");
    await page.getByRole("heading", { name: "dana.whitfield@mailbox.example" }).waitFor();
    assert.match(await text(page), /A new address[^]*Look at the address\s+You know a person with this name at dana@northwind\.example\./);
    // No answer is the easy one.
    assert.deepEqual(await steps(page), [["Later", ""], ["Ignore", ""], ["Accept", ""]]);
    assert.deepEqual([await misfits(page), page.errors], [[], []]);
    await page.close();
  });

  test(`${name}: the senders that you ignored, and the way back for each of them`, async () => {
    const page = await at(size, {}, MARIA);
    await button(page, "More").click();
    await page.getByText("Senders that you ignored").click();
    await page.getByRole("heading", { name: "Senders that you ignored" }).waitFor();
    const line = page.locator("article.page li");
    assert.match(await line.innerText(), /Dana Brooks[^]*dana@leadgen\.example\./);
    assert.deepEqual(await misfits(page), []);
    await line.getByRole("button", { name: /^Accept/ }).click();
    await line.getByText("Accepted. New mail comes to your brief.").waitFor();
    // What stands above the list is true for this row too.
    await page.getByText("New mail from a sender that you ignore stays out of your brief.").waitFor();
    // The row stays after the list comes again.
    await page.clock.runFor(61_000);
    await line.getByRole("button", { name: /^Undo/ }).click();
    await line.getByRole("button", { name: /^Accept/ }).waitFor();
    await page.waitForFunction(() => !document.querySelector("article.page li [aria-disabled=true]"));
    assert.deepEqual(writes(page).map((w) => w.split("/").at(-1)), ["accept", "reopen", "decline"]);
    assert.deepEqual([await misfits(page), page.errors], [[], []]);
    await page.close();
  });

  test(`${name}: "Ask again" puts the question about a sender that you ignored back into the brief`, async () => {
    const page = await at(size, {}, "#/brief/ignored");
    const line = page.locator("article.page li");
    await line.waitFor();
    const high = async () => (await line.boundingBox()).height;
    const before = await high();
    await line.getByRole("button", { name: /^Ask again/ }).click();
    await line.getByText("This sender waits for your answer in your brief.").waitFor();
    // The buttons keep their line. Only the words can be one line shorter.
    assert.ok(before - (await high()) <= 20);
    await page.clock.runFor(61_000);
    assert.deepEqual((await line.locator(".ways .btn").allInnerTexts()).map((words) => words.split("\n")[0]), ["Undo"]);
    if (name === "desktop") await page.locator(".list").getByText("1 new thing came in. Show it").waitFor();
    assert.deepEqual(await misfits(page), []);
    await line.getByRole("button", { name: /^Undo/ }).click();
    await line.getByRole("button", { name: /^Ask again/ }).waitFor();
    await page.waitForFunction(() => !document.querySelector("article.page li [aria-disabled=true]"));
    assert.deepEqual(writes(page).map((w) => w.split("/").at(-1)), ["reopen", "decline"]);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test("another window answers a person that stays on the list: the row says the answer of now", async () => {
  const page = await at(PHONE, {}, "#/brief/ignored");
  const line = page.locator("article.page li");
  const other = (verb) => page.request.post(new URL(`/api/senders/p-74/${verb}`, page.url()).href, { data: {} });
  await line.getByRole("button", { name: /^Ask again/ }).click();
  await line.getByText("This sender waits for your answer in your brief.").waitFor();
  await other("accept");
  await page.clock.runFor(61_000);
  await line.getByText("Accepted. New mail comes to your brief.").waitFor();
  await other("reopen");
  await other("decline");
  await page.clock.runFor(61_000);
  await line.getByRole("button", { name: /^Accept/ }).waitFor();
  assert.equal(await line.getByRole("button", { name: /^Undo/ }).count(), 0);
  assert.deepEqual(writes(page), ["senders/p-74/reopen"]);
  await page.close();
});

test("another window answered first: this page never takes that answer back, and has no Undo for it", async () => {
  // The list of the ignored people is old. "Ask again" there does not take back the yes of the other window.
  const list = await at(PHONE, {}, "#/brief/ignored");
  const other = (page, path) => page.request.post(new URL(`/api/senders/${path}`, page.url()).href, { data: {} });
  const line = list.locator("article.page li");
  await line.getByRole("button", { name: /^Ask again/ }).waitFor();
  await other(list, "p-74/accept");
  await line.getByRole("button", { name: /^Ask again/ }).click();
  await line.getByRole("alert").getByText("This sender has another answer now. Look at it again.").waitFor();
  await line.getByText("Accepted. New mail comes to your brief.").waitFor();
  assert.deepEqual((await (await list.request.get(new URL("/api/senders/p-74", list.url()).href)).json()).answer, "accepted");
  await other(list, "p-74/reopen");
  await other(list, "p-74/decline");
  await list.close();

  const page = await at(DESKTOP, {}, MARIA);
  await button(page, "Accept").waitFor();
  await other(page, "p-71/accept");
  await button(page, "Accept").click();
  await page.getByText("You accepted this sender", { exact: true }).waitFor();
  await button(page, "Next").waitFor();
  assert.equal(await button(page, "Undo").count(), 0);
  // The other window changes its mind: Ignore on this page, then the old Undo.
  await other(page, "p-71/reopen");
  await page.reload();
  await button(page, "Ignore").click();
  await button(page, "Undo").waitFor();
  await other(page, "p-71/accept");
  await button(page, "Undo").click();
  await page.getByRole("alert").getByText("This sender has another answer now. Look at it again.").waitFor();
  await page.getByText("You accepted this sender", { exact: true }).waitFor();
  await other(page, "p-71/reopen");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("another window gives the same answer again: Undo never takes that one back (issue 1388)", async () => {
  const other = (page, path) => page.request.post(new URL(`/api/senders/${path}`, page.url()).href, { data: {} });
  const answerOf = async (page, id) => (await (await page.request.get(new URL(`/api/senders/${id}`, page.url()).href)).json()).answer;
  const refused = "This sender has another answer now. Look at it again.";

  const page = await at(DESKTOP, {}, MARIA);
  await button(page, "Accept").click();
  await button(page, "Undo").waitFor();
  await other(page, "p-71/reopen");
  await other(page, "p-71/accept");
  await button(page, "Undo").click();
  await page.getByRole("alert").getByText(refused).waitFor();
  assert.equal(await answerOf(page, "p-71"), "accepted");
  // The next read shows the answer of now, and that one the person can take back.
  await page.reload();
  await button(page, "Undo").click();
  await button(page, "Accept").waitFor();
  assert.equal(await answerOf(page, "p-71"), "waiting");
  assert.deepEqual(page.errors, []);
  await page.close();

  const list = await at(PHONE, {}, "#/brief/ignored");
  const line = list.locator("article.page li");
  await line.getByRole("button", { name: /^Ask again/ }).waitFor();
  await other(list, "p-74/reopen");
  await other(list, "p-74/decline");
  await line.getByRole("button", { name: /^Ask again/ }).click();
  await line.getByRole("alert").getByText(refused).waitFor();
  assert.equal(await answerOf(list, "p-74"), "declined");
  // The page asked for the answer of now, so the next press works.
  await line.getByRole("button", { name: /^Ask again/ }).click();
  await line.getByText("This sender waits for your answer in your brief.").waitFor();
  await line.getByRole("button", { name: /^Undo/ }).click();
  await line.getByRole("button", { name: /^Accept/ }).waitFor();
  assert.equal(await answerOf(list, "p-74"), "declined");
  // Also after a read of the list: the words are the same, and Undo is not there for the answer of the other window.
  await line.getByRole("button", { name: /^Ask again/ }).click();
  await line.getByRole("button", { name: /^Undo/ }).waitFor();
  await list.clock.runFor(61_000);
  assert.equal(await line.getByRole("button", { name: /^Undo/ }).count(), 1);
  await other(list, "p-74/decline");
  await other(list, "p-74/reopen");
  await list.clock.runFor(61_000);
  await line.getByRole("button", { name: /^Undo/ }).waitFor({ state: "detached" });
  await line.getByText("This sender waits for your answer in your brief.").waitFor();
  // The next tests need the sender on the list.
  await other(list, "p-74/decline");
  assert.deepEqual(list.errors, []);
  await list.close();
});

test("a mail came after the page: Later does not hide it, and the page says why", async () => {
  // The engine has a newer mail than the answer that the page has.
  let came = false;
  const page = await at(DESKTOP, { "senders/p-71": (p) => ({ ...p, newest: came ? p.newest : "m-60100" }) }, MARIA);
  await button(page, "Later").click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByRole("alert").getByText("This has a mail that you did not see. Look at it first.").waitFor();
  await button(page, "Accept").waitFor();
  came = true;
  await page.clock.runFor(61_000);
  await button(page, "Later").click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await button(page, "Bring it back").waitFor();
  assert.deepEqual(writes(page), ["later p-71 2026-11-17 m-60100", "later p-71 2026-11-17 m-60101"]);
  await button(page, "Bring it back").click();
  await button(page, "Ignore").waitFor();
  await page.close();
});

test("a mail that came during a read is not in the answer: Later names what the page showed at the press", async () => {
  let open;
  const shut = held(new Promise((next) => (open = next)));
  let [reads, came] = [0, false];
  const page = await at(DESKTOP, { "senders/p-71": async (p) => (reads++ && (await shut), { ...p, newest: came ? p.newest : "m-60100" }) }, MARIA);
  await button(page, "Later").waitFor();
  await page.clock.runFor(61_000);
  for (let i = 0; i < 100 && reads < 2; i++) await new Promise((next) => setTimeout(next, 20));
  await button(page, "Later").click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  came = true;
  open();
  await page.getByRole("alert").getByText("This has a mail that you did not see. Look at it first.").waitFor();
  assert.deepEqual(writes(page), ["later p-71 2026-11-17 m-60100"]);
  await page.close();
});

test("another window ignored the person first, and the notices do not come again: the notice of their mail is a row", async () => {
  const one = (all) => ({ ...all, notices: all.notices.filter((n) => n.id === "n-3").map((n) => ({ ...n, message: { ...n.message, id: "m-60101", thread: "t-60101" } })) });
  const page = await at(DESKTOP, { notices: one }, MARIA);
  await button(page, "Ignore").waitFor();
  const notice = page.locator('.list [data-k="r:n-3"]');
  // The notice of the mail is in the row of the person.
  assert.equal(await notice.count(), 0);
  const other = (path) => page.request.post(new URL(`/api/senders/p-71/${path}`, page.url()).href, { data: {} });
  assert.equal((await other("decline")).status(), 200);
  page.answers = { notices: 503 };
  await button(page, "Ignore").click();
  await page.getByText("You ignored this sender").waitFor();
  // It is there when the person goes on.
  await page.evaluate(() => (location.hash = "#/brief/s-901"));
  await notice.waitFor();
  assert.deepEqual(page.sent.map(([path]) => path), ["senders/p-71/decline"]);
  assert.equal((await other("reopen")).status(), 200);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("another window set the person aside until the same day: the page still brings them back", async () => {
  const page = await at(DESKTOP, {}, MARIA);
  await button(page, "Later").click();
  const other = page.request.post(new URL("/api/later", page.url()).href, { data: { id: "p-71", until: "2026-11-17" } });
  assert.equal((await other).status(), 200);
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await button(page, "Bring it back").click();
  await button(page, "Ignore").waitFor();
  assert.deepEqual(writes(page).map((w) => w.split(" ")[0]), ["later", "later/remove"]);
  await page.close();
});

test("the brief has the way to the senders that you ignored, also when nobody waits for an answer", async () => {
  const nobody = (declined) => (b) => ({ ...b, gate: { ...b.gate, count: 0, senders: [], items: [] }, declined });
  const page = await at(PHONE, { brief: nobody(1) }, "#/brief");
  await page.getByText("You ignored 1 sender.").waitFor();
  await button(page, "See them").click();
  await page.getByText("Senders that you ignored").first().waitFor();
  await page.close();
  const none = await at(PHONE, { brief: nobody(0) }, "#/brief");
  await none.getByText(/dangerous mail/).first().waitFor();
  assert.equal(await none.getByText(/You ignored/).count(), 0);
  await none.close();
});

test("a name that you know with a new address has a warning on the list, and Accept only on its page", async () => {
  const page = await at(PHONE, { "gate/declined": (list) => ({ ...list, senders: list.senders.map(twin) }), "senders/p-74": twin }, "#/brief/ignored");
  const line = page.locator("article.page li");
  assert.match(await line.innerText(), /dana\.whitfield@mailbox\.example\s+It uses the name of a person that you know at dana@northwind\.example\. This is a new address\./);
  assert.equal(await line.getByRole("button", { name: /^Accept/ }).count(), 0);
  assert.equal(await line.getByRole("button", { name: /^Ask again/ }).count(), 1);
  assert.deepEqual(await misfits(page), []);
  await line.getByRole("button", { name: /^(DW )?dana/ }).click();
  await page.getByRole("heading", { name: "dana.whitfield@mailbox.example" }).waitFor();
  await button(page, "Undo").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a person that moves to the next part of the list between two answers has one row", async () => {
  // The engine gives 200 of them at a time. Person 2 has a new mail while the page reads the second part.
  const people = (list, ids) => ids.map((n) => ({ ...list.senders[0], id: `p-90${n}`, name: `Person ${n}`, address: `n${n}@leadgen.example` }));
  const list = (all, query) => (query.get("after") ? { ...all, senders: people(all, [2, 3, 4]), next: null } : { ...all, senders: people(all, [1, 2]), next: "two" });
  const page = await at(PHONE, { "gate/declined": list }, "#/brief/ignored");
  await button(page, "Show more").click();
  await page.locator("article.page li strong", { hasText: "Person 4" }).waitFor();
  assert.deepEqual((await page.locator("article.page li").allInnerTexts()).map((row) => /Person \d/.exec(row)[0]), ["Person 1", "Person 2", "Person 3", "Person 4"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the answer stays when the engine has it and the next read fails, also on a page that opens again", async () => {
  let down = false;
  const page = await at(DESKTOP, { "senders/p-71": (s) => (down ? 500 : s) }, MARIA);
  await button(page, "Ignore").waitFor();
  down = true;
  await button(page, "Ignore").click();
  await page.getByText("Iris has your answer, but it could not read this again. It tries again in a minute.").waitFor();
  await page.getByText("You ignored this sender", { exact: true }).waitFor();
  assert.equal(await button(page, "Accept").count(), 0);
  await page.evaluate(() => (location.hash = "#/brief/n-1"));
  await page.evaluate(() => (location.hash = "#/brief/p-71"));
  await page.getByText("You ignored this sender", { exact: true }).waitFor();
  // The way back does not wait for the next read.
  await button(page, "Undo").click();
  // Iris can know the sender now, and then an answer does nothing. So the page asks only after it could read again.
  const unread = async () => {
    await page.getByText("Iris took your answer back, but it could not read this again.").waitFor();
    for (const name of ["Accept", "Ignore", "Later", "Undo", "Bring it back"]) assert.equal(await button(page, name).count(), 0, name);
  };
  await unread();
  down = false;
  await page.clock.runFor(61_000);
  // The day of Later has a way back of its own.
  await button(page, "Later").click();
  down = true;
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await button(page, "Bring it back").click();
  await unread();
  down = false;
  await page.clock.runFor(61_000);
  await button(page, "Ignore").waitFor();
  await page.locator("article.page").getByRole("alert").waitFor({ state: "detached" });
  assert.match(writes(page).at(-1), /^later\/remove p-71 \d+$/);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
});

test("a sentence of Iris has no word of the name that a sender chose: it can be a company, or a trick", async () => {
  for (const name of ["Bank of America", "You accepted. Iris says", "https://bank.example", "Х".repeat(60)]) {
    const page = await at(PHONE, { "senders/p-72": (s) => ({ ...s, name }) }, "#/brief/p-72");
    await page.locator(".dock .btn").first().waitFor();
    assert.match(await page.locator(".dock").innerText(), /Accept lets this sender into your brief\. Ignore keeps it out\./);
    assert.match(await text(page), /^\S+\s+A new sender\s/);
    assert.deepEqual([await misfits(page), page.errors], [[], []]);
    await page.close();
  }
  // With no name at all, the address is the title.
  const page = await at(DESKTOP, {}, "#/brief/p-73");
  await page.getByRole("heading", { name: "billing@vendorhub.example" }).waitFor();
  assert.match(await text(page), /Accept lets this address into your brief\. Ignore keeps it out\./);
  await button(page, "Accept").click();
  await page.getByText("You accepted this address", { exact: true }).waitFor();
  assert.equal(await above(page), "", "The title says the address already.");
  await page.close();
});

test("a dangerous mail of a sender shows no link and no mark", async () => {
  const bad = (m) => ({ ...m, holds: ["link"], hostile: ["link"], text: "Could you look at our pitch deck before Friday? [Here](https://bad.example)" });
  const page = await at(DESKTOP, { "messages/m-60101": bad }, MARIA);
  await page.getByText("Do not trust this mail").waitFor();
  assert.equal(await page.locator("article.page a[href], article.page mark").count(), 0);
  await page.close();
});

test("a notice of the same mail ends with the answer, and comes back with Undo", async () => {
  let done = false;
  const notices = (all) => {
    const [first] = all.notices;
    return { count: 1, next: null, notices: done ? [] : [{ ...first, id: "n-1", job: undefined, message: { ...first.message, id: "m-60101", thread: "t-60101" } }] };
  };
  const page = await at(DESKTOP, { notices, "POST notices/n-1/done": () => ((done = true), {}), "POST notices/n-1/reopen": () => ((done = false), {}) }, MARIA);
  await button(page, "Accept").waitFor();
  assert.equal(await row(page, "n-1").count(), 0);
  const before = await count(page);
  await button(page, "Accept").click();
  await button(page, "Undo").waitFor();
  assert.equal(await row(page, "n-1").count(), 0);
  await button(page, "Undo").click();
  await button(page, "Accept").waitFor();
  await counts(page, before);
  assert.deepEqual(writes(page), ["senders/p-71/accept", "notices/n-1/done", "senders/p-71/reopen", "notices/n-1/reopen"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("you take back the trust in a sender, and the next read fails: the page does not ask about a sender that Iris holds", async () => {
  let down = false;
  const page = await at(DESKTOP, { "senders/p-71": (s) => (down ? 500 : { ...s, kind: "person", answer: "trusted" }), "POST senders/p-71/reopen": () => ((down = true), {}) }, MARIA);
  await button(page, "Undo").click();
  await page.getByText("Iris took your answer back, but it could not read this again.").waitFor();
  await page.getByText("Iris keeps this address out of your brief").waitFor();
  for (const name of ["Accept", "Ignore", "Later", "Undo"]) assert.equal(await button(page, name).count(), 0, name);
  await page.close();
});

test("a sender that you trust after a hold has its way back", async () => {
  let answer = "trusted";
  const page = await at(DESKTOP, { "senders/p-71": (s) => ({ ...s, kind: answer ? "person" : "hostile", answer }), "POST senders/p-71/reopen": () => ((answer = null), {}) }, MARIA);
  await page.getByText("You said that this sender is safe", { exact: true }).waitFor();
  assert.equal(await above(page), MAIL);
  await button(page, "Undo").click();
  await page.getByText("Iris keeps this address out of your brief").waitFor();
  assert.equal(await button(page, "Undo").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an answer that fails comes back, and the page says why", async () => {
  const page = await at(PHONE, { "POST senders/p-71/accept": 500 }, MARIA);
  await button(page, "Accept").click();
  await page.getByRole("alert").getByText("The store is busy.").waitFor();
  assert.deepEqual((await steps(page)).map(([label]) => label), ["Later", "Ignore", "Accept"]);
  await counts(page, "19");
  page.answers = { "POST senders/p-71/accept": NEVER };
  await button(page, "Accept").click();
  await page.getByText("You accepted this sender", { exact: true }).waitFor();
  // No way back before the engine has the answer.
  assert.equal(await button(page, "Undo").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an answer that fails after the person went on has a way back to the thing", async () => {
  let end;
  const slow = held(new Promise((ok) => (end = ok)));
  const page = await at(DESKTOP, { "POST senders/p-71/accept": async () => (await slow, 500) }, MARIA);
  await button(page, "Accept").click();
  await button(page, "Next").click();
  await page.waitForFunction(() => location.hash !== "#/brief/p-71");
  end();
  const notice = page.getByRole("group", { name: /The store is busy|could not save/ });
  await notice.getByText("Maria Ruiz").waitFor();
  await notice.getByRole("button", { name: "Open" }).click();
  await page.getByRole("heading", { name: "Maria Ruiz" }).waitFor();
  await page.getByRole("alert").getByText(/The store is busy|could not save/).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("another window gave the same answer first: the list has no Undo for it, and never takes it back", async () => {
  for (const [label, verb, says] of [["Accept", "accept", "Accepted. New mail comes to your brief."], ["Ask again", "reopen", "This sender waits for your answer in your brief."]]) {
    const page = await at(DESKTOP, {}, "#/brief/ignored");
    const other = (verb) => page.request.post(new URL(`/api/senders/p-74/${verb}`, page.url()).href, { data: {} });
    const line = page.locator("article.page li");
    const press = line.getByRole("button", { name: new RegExp(`^${label}`) });
    await press.waitFor();
    await other(verb);
    await press.click();
    await line.getByText(says).waitFor();
    await page.waitForFunction(() => !document.querySelector("article.page li [aria-disabled=true]"));
    assert.equal(await line.getByRole("button", { name: /^(Undo|Accept|Ask again)/ }).count(), 0, label);
    // The page of the person is the way on.
    await other("reopen");
    await other("decline");
    await page.close();
  }
  // Another window takes back the answer of this one, and asks again. Undo of this window stops there.
  const page = await at(DESKTOP, {}, "#/brief/ignored");
  const line = page.locator("article.page li");
  await line.getByRole("button", { name: /^Accept/ }).click();
  await line.getByRole("button", { name: /^Undo/ }).waitFor();
  await page.waitForFunction(() => !document.querySelector("article.page li [aria-disabled=true]"));
  const other = (verb) => page.request.post(new URL(`/api/senders/p-74/${verb}`, page.url()).href, { data: {} });
  await other("reopen");
  await line.getByRole("button", { name: /^Undo/ }).click();
  await line.getByText("This sender waits for your answer in your brief.").waitFor();
  await page.waitForFunction(() => !document.querySelector("article.page li [aria-disabled=true]"));
  assert.deepEqual([writes(page).map((w) => w.split("/").at(-1).split(" ")[0]), await line.getByRole("button", { name: /^Undo/ }).count()], [["accept", "reopen"], 0]);
  await other("decline");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the list says what is true after a way back that stopped in the middle", async () => {
  const page = await at(PHONE, {}, "#/brief/declined");
  const line = page.locator("article.page li");
  await line.getByRole("button", { name: /^Accept/ }).click();
  await line.getByRole("button", { name: /^Undo/ }).waitFor();
  await page.waitForFunction(() => !document.querySelector("article.page li [aria-disabled=true]"));
  page.answers = { "POST senders/p-74/decline": 500 };
  await line.getByRole("button", { name: /^Undo/ }).click();
  await line.getByRole("alert").waitFor();
  await line.getByText("This sender waits for your answer in your brief.").waitFor();
  assert.deepEqual(await misfits(page), []);
  page.answers = {};
  await line.getByRole("button", { name: /^Undo/ }).click();
  await line.getByRole("button", { name: /^Accept/ }).waitFor();
  await page.waitForFunction(() => !document.querySelector("article.page li [aria-disabled=true]"));
  assert.equal(await line.getByRole("alert").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the way back finds a person that you know now: the row says so, and has no button", async () => {
  const page = await at(PHONE, {}, "#/brief/declined");
  const line = page.locator("article.page li");
  const ready = () => page.waitForFunction(() => !document.querySelector("article.page li [aria-disabled=true]"));
  await line.getByRole("button", { name: /^Accept/ }).click();
  await line.getByRole("button", { name: /^Undo/ }).waitFor();
  await ready();
  // You wrote to this address since then. The engine takes the first half of the way back, and refuses the other one.
  page.answers = { "POST senders/p-74/decline": 409, "senders/p-74": (s) => ({ ...s, answer: null, kind: "person" }) };
  await line.getByRole("button", { name: /^Undo/ }).click();
  await line.getByText("Iris does not ask about this sender any more.").waitFor();
  assert.equal(await line.getByRole("button", { name: /^(Undo|Accept|Ask again|Look again)/ }).count(), 0);
  assert.deepEqual([await misfits(page), page.errors], [[], []]);
  // The next test needs the old answer.
  assert.equal((await page.request.post(new URL("/api/senders/p-74/decline", page.url()).href, { data: {} })).status(), 200);
  await page.close();
});

test("the question about an ignored person comes back, and no read says it: the list does not say it either", async () => {
  let down = false;
  const page = await at(DESKTOP, { "gate/declined": (all) => (down ? 500 : all), "senders/p-74": (s) => (down ? 500 : { ...s, kind: "person", answer: null }) }, "#/brief/ignored");
  const line = page.locator("article.page li");
  await line.getByRole("button", { name: /^Ask again/ }).waitFor();
  down = true;
  await line.getByRole("button", { name: /^Ask again/ }).click();
  await line.getByText("Iris could not read which answer this sender has now.").waitFor();
  assert.doesNotMatch(await line.innerText(), /waits for your answer/);
  down = false;
  await line.getByRole("button", { name: /^Look again/ }).click();
  await line.getByText("Iris does not ask about this sender any more.").waitFor();
  await page.request.post(new URL("/api/senders/p-74/decline", page.url()).href, { data: {} });
  await page.close();
});

test("when a way back stops in the middle and the engine does not say what is true, the list does not say it either", async () => {
  const page = await at(PHONE, {}, "#/brief/declined");
  const line = page.locator("article.page li");
  const ready = () => page.waitForFunction(() => !document.querySelector("article.page li [aria-disabled=true]"));
  await line.getByRole("button", { name: /^Accept/ }).click();
  await line.getByRole("button", { name: /^Undo/ }).waitFor();
  await ready();
  page.answers = { "POST senders/p-74/decline": 500, "senders/p-74": 503 };
  await line.getByRole("button", { name: /^Undo/ }).click();
  await line.getByRole("alert").getByText("Iris could not read which answer this sender has now.").waitFor();
  assert.doesNotMatch(await line.innerText(), /Accepted|waits for your answer/);
  assert.equal(await line.getByRole("button", { name: /^(Undo|Accept|Ask again)/ }).count(), 0);
  assert.deepEqual(await misfits(page), []);
  // It asks again, and then it says what is true.
  page.answers = {};
  await line.getByRole("button", { name: /^Look again/ }).click();
  await line.getByText("This sender waits for your answer in your brief.").waitFor();
  assert.equal(await line.getByRole("alert").count(), 0);
  await line.getByRole("button", { name: /^Undo/ }).click();
  await line.getByRole("button", { name: /^Accept/ }).waitFor();
  await ready();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("after your yes, a letter that a rule keeps in a bundle is one press away too, and nothing is there two times", async () => {
  const letter = (id, title) => ({ id, form: "feed", status: "new", title, created: "2026-11-16T08:00:00Z", sources: [], publisher: null });
  const more = (s) => {
    // The mail has a sentence that made this letter.
    const said = { message: s.mails[0], role: "origin", quote: "Could you look at our pitch deck" };
    return { ...s, answer: "accepted", items: [letter("f-1", "Both")], letters: [letter("f-1", "Both"), { ...letter("f-2", "In a bundle"), sources: [said] }] };
  };
  const page = await at(DESKTOP, { "senders/p-71": more }, MARIA);
  assert.match(await page.locator("article.page mark").first().innerText(), /^Could you look at our pitch deck/);
  await page.getByRole("button", { name: /In a bundle/ }).waitFor();
  assert.equal(await page.locator("article.page").getByRole("button", { name: /Both/ }).count(), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("nobody on the list, a list that does not come, and a sender that Iris does not have", async () => {
  const page = await at(DESKTOP, { "gate/declined": { count: 0, senders: [], next: null } }, "#/brief/declined");
  await page.getByRole("heading", { name: "You ignored nobody." }).waitFor();
  await page.close();
  const bad = await at(DESKTOP, { "gate/declined": 500 }, "#/brief/declined");
  await bad.getByRole("button", { name: "Try again" }).waitFor();
  await bad.evaluate(() => (location.hash = "#/brief/p-999"));
  await bad.getByText("Iris does not have this sender.").waitFor();
  assert.deepEqual(bad.errors, []);
  await bad.close();
});

test("the pages fit a very small phone", async () => {
  for (const [hash, answers] of [[MARIA, {}], ["#/brief/p-72", { "senders/p-72": twin }], ["#/brief/declined", {}]]) {
    const page = await at({ ...PHONE, viewport: { width: 320, height: 300 } }, answers, hash);
    await page.locator("article.page h1").first().waitFor();
    assert.deepEqual(await misfits(page), []);
    await page.close();
  }
});
