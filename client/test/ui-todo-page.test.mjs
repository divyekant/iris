// The pages of a thing to do, of a promise and of a conversation (Todo.svelte, Talk.svelte), in a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, misfits, NEVER, NOW, PHONE, serve } from "./ui-page.mjs";
import { engine, things } from "./ui-todo-engine.mjs";

const { at } = await serve("todo");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const text = (page) => page.locator("article.page").innerText();
const steps = (page) => page.locator(".answers .btn, .dock .btn").allInnerTexts();
const paths = (page) => page.sent.map(([path]) => path);
/** The page shows an answer before the engine has it. This waits for `count` writes. */
async function wrote(page, count) {
  for (let i = 0; i < 100 && page.sent.length < count; i++) await new Promise((next) => setTimeout(next, 20));
}
/** Waits until `ready` gives something. */
async function wait(ready) {
  for (let i = 0; i < 100 && !ready(); i++) await new Promise((next) => setTimeout(next, 20));
}
async function start(size, id, world = things()) {
  const page = await at(size, engine(world), `#/brief/${id}`);
  await page.locator(".mail").first().waitFor();
  return page;
}
async function end(page) {
  assert.deepEqual(await misfits(page), []);
  assert.deepEqual(page.errors, []);
  // A read of the brief can still run: it ends with the page.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
}
async function menu(page, name) {
  await button(page, "More").first().click();
  await page.getByRole("button", { name }).click();
}

for (const [name, size] of [["desktop", DESKTOP], ["phone", PHONE]]) {
  const small = size === PHONE;
  test(`${name}: a thing to do has its summary, its mails and the draft. Done ends its conversation too, and Undo brings both back`, async () => {
    const page = await start(size, "c-311");
    await page.getByText("Hi Dana, the 60 days are fine for us.").or(page.locator("textarea")).first().waitFor();
    assert.match(await text(page), /Dana Whitfield waits for this\s+Tomorrow[^]*Review contract section 4\s+Legal changed the notice period from 30 to 60 days\.[^]*Iris wrote this summary from the mails up to Sunday, November 15, 3:20 PM\. Read the mail for the exact words\.[^]*Version 2 is here[^]*You\s+Thanks\.[^]*Hi, version 3 is here/);
    assert.deepEqual(await page.locator("article.page mark").allInnerTexts(), ["Can you review section 4 by Tuesday?"]);
    assert.match(await text(page), /Due\s+Tuesday, November 17\s+Topic\s+Northwind contract[^]*With Dana Whitfield\s+Get the signed renewal from Dana\s+You wait for this, Friday/);
    // The conversation of the same mail is on this page, so it is not near it.
    assert.doesNotMatch(await text(page), /Contract draft v3/);
    assert.deepEqual(await misfits(page), []);
    await button(page, "Done").click();
    await page.getByText("You marked this as done").waitFor();
    assert.equal(await button(page, "Send").count(), 0);
    await button(page, "Undo").click();
    await button(page, "Done").waitFor();
    await wrote(page, 2);
    assert.deepEqual(page.sent, [["items/c-311/close", { seen: ["m-101", "m-102", "m-103"] }], ["items/c-311/undo", { entry: "l-101" }]]);
    await end(page);
  });

  test(`${name}: Later sets a thing and its conversation aside, and the page brings them back`, async () => {
    const page = await start(size, "c-311");
    await button(page, "Later").click();
    await page.getByRole("button", { name: /^Tomorrow/ }).click();
    await page.getByRole("status").getByText("Back tomorrow").waitFor();
    assert.match(await text(page), /Until then, it is under “Later” at the end of your brief\./);
    await wrote(page, 1);
    assert.deepEqual(page.sent, [["items/c-311/defer", { seen: ["m-101", "m-102", "m-103"], date: "2026-11-17" }]]);
    await button(page, "Bring it back").click();
    await button(page, "Later").waitFor();
    await wrote(page, 2);
    assert.deepEqual(page.sent.slice(1), [["items/c-311/undo", { entry: "l-101" }]]);
    await end(page);
  });

  test(`${name}: a conversation goes into a topic, and Undo takes it out`, async () => {
    const page = await start(size, "v-88");
    await button(page, "More").click();
    await button(page, "Add to a topic").click();
    await button(page, "Northwind contract").click();
    const topic = page.locator("article.page").getByRole("button", { name: "Northwind contract" });
    await topic.waitFor();
    assert.deepEqual(await misfits(page), []);
    await button(page, "Undo").click();
    await topic.waitFor({ state: "detached" });
    await wrote(page, 2);
    assert.deepEqual(page.sent, [["matters/g-4/edit", { add: ["v-88"] }], ["matters/g-4/edit", { remove: ["v-88"] }]]);
    await end(page);
  });

  test(`${name}: a conversation: Done until a new mail, Undo, and Mute`, async () => {
    const page = await start(size, "v-88");
    assert.match(await text(page), /Sam Ortiz waits for you[^]*Dinner on Thursday\?[^]*Are you free for dinner on Thursday\?[^]*Came\s+Yesterday, 7:12 PM/);
    assert.equal(await page.locator("article.page mark").count(), 0);
    await button(page, "Done").click();
    await page.getByText("It comes back when a new mail comes.").waitFor();
    await button(page, "Undo").click();
    await button(page, "Done").waitFor();
    await menu(page, /^Mute it/);
    await page.getByText("You muted this").waitFor();
    await button(page, "Undo").click();
    await button(page, "Done").waitFor();
    await wrote(page, 4);
    assert.deepEqual(paths(page), ["items/v-88/done", "later/remove", "items/v-88/mute", "items/v-88/undo"]);
    assert.deepEqual(page.sent.find(([path]) => path === "later/remove")[1], { id: "v-88", record: 1 }, "it names the decision that the page shows");
    await end(page);
  });

  test(`${name}: a thing that is open goes to Iris as a job, and a thing that is done does not`, async () => {
    for (const id of ["c-311", "c-207", "v-88"]) {
      const page = await start(size, id);
      await menu(page, /^Give this to Iris/);
      assert.equal(await page.evaluate(() => location.hash), `#/brief/give/${id}`);
      await page.close();
    }
    // The start of a job needs only the thing, so it does not wait for the reply.
    const early = await at(size, { ...engine(), "threads/t-11/reply": NEVER }, "#/brief/v-88");
    await early.locator("article.page h1").waitFor();
    // The time stands still, so the page still waits for the reply.
    await early.clock.pauseAt(new Date(NOW).getTime() + 3000);
    await menu(early, /^Give this to Iris/);
    assert.equal(await early.evaluate(() => location.hash), "#/brief/give/v-88");
    await early.close();
    const page = await start(size, "c-311");
    await button(page, "Done").click();
    await page.getByText("You marked this as done").waitFor();
    await button(page, "More").first().click();
    await button(page, "Open the whole mail").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Give this to Iris/ }).count(), 0);
    await end(page);
  });

  test(`${name}: a promise that is late has a reminder, and you can say that you do not need it`, async () => {
    const page = await start(size, "c-207");
    await page.getByText("did the SDK examples get stuck?").or(page.locator("textarea")).first().waitFor();
    assert.match(await text(page), /Alex Chen promised this\s+3 days late[^]*Was due\s+Friday, November 13/);
    await menu(page, /^I do not need this/);
    await page.getByText("You do not need this").waitFor();
    assert.match(await text(page), /No mail goes out\. You find it in Activity\./);
    await wrote(page, 1);
    assert.deepEqual(paths(page), ["items/c-207/decline"]);
    await end(page);
  });

  test(`${name}: a bill opens its page, and a reply waits in More`, async () => {
    const page = await start(size, "c-300");
    await page.evaluate(() => (HTMLAnchorElement.prototype.click = function () { document.title = this.href; }));
    assert.match(await text(page), /Example Cloud waits for this[^]*Amount\s+312\.77 USD[^]*From Example Cloud\s+Example Cloud, 298\.10 USD/);
    assert.deepEqual(await steps(page), ["Later", "Done", "Open the invoice"]);
    await page.locator(".answers, .dock").getByRole("button", { name: "Open the invoice" }).click();
    assert.equal(await page.title(), "https://billing.cloud.example/i/2291");
    await menu(page, "Write a reply");
    await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
    await end(page);
  });

  test(`${name}: after Send, the mail can be stopped, and the next thing is one press away`, async () => {
    const world = things();
    const page = await at(size, { ...engine(world), status: (s) => ({ ...s, mode: "apply" }), "POST write": { write: "cs-900" }, "write/cs-900": { state: "waiting", draft: "d-9", sending: true, leaves_at: "2026-11-16T09:06:00Z" } }, "#/brief/v-88");
    await page.locator(".mail").first().waitFor();
    if (small) await button(page, "Reply").click();
    else await page.locator("textarea").click();
    await page.keyboard.type("Hi Sam, yes.");
    await button(page, "Send").click();
    await page.getByText(/^Leaves in \d:\d\d$/).waitFor();
    await button(page, "Stop it").waitFor();
    assert.deepEqual((await steps(page)).filter((s) => s !== "Later"), ["Done", "Next"]);
    await end(page);
  });
}

test("another window sets a task aside until a later day: this page does not take that back unseen", async () => {
  const world = things();
  const page = await start(DESKTOP, "c-311", world);
  await button(page, "Later").click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await button(page, "Bring it back").waitFor();
  // The other window. This page did not read it yet.
  page.answers["POST items/c-311/defer"](null, { seen: [], date: "2026-11-20" });
  await button(page, "Bring it back").click();
  await page.locator("article.page").getByRole("alert").waitFor();
  await page.getByText("Back on Friday").first().waitFor();
  assert.equal(world.items[0].status, "deferred");
  // Now the page shows that day, and its own way back. Then it shows the day before it, again with its own way back.
  await button(page, "Bring it back").click();
  await page.getByText("Back tomorrow").first().waitFor();
  await button(page, "Bring it back").click();
  await button(page, "Later").waitFor();
  await wrote(page, 4);
  assert.deepEqual([world.items[0].status, page.sent.slice(1)], ["open", ["l-101", "l-102", "l-101"].map((entry) => ["items/c-311/undo", { entry }])]);
  await end(page);
});

test("a dangerous mail has no field for a reply, no summary and no way that opens", async () => {
  const world = things();
  world.mails["t-10"][2].holds = ["dmarc"];
  world.items[0].title = "Sign the contract for Dana Whitfield";
  const page = await start(DESKTOP, "c-311", world);
  assert.match(await text(page), /Do not trust this mail/);
  // A name proves nothing there, so only the mail itself says what its sender calls itself.
  assert.match(await text(page), /dana@northwind\.example waits for this/);
  await page.getByRole("heading", { name: "Something to do", exact: true }).waitFor();
  assert.doesNotMatch((await text(page)).split("Do not trust this mail")[0], /Dana Whitfield/);
  assert.doesNotMatch(await text(page), /Legal changed the notice period from 30 to 60 days\. Dana signs/);
  assert.equal(await page.locator("textarea").count(), 0);
  assert.deepEqual(await steps(page), ["Later", "Done"]);
  await end(page);
});

test("the newest mail of the conversation is dangerous: a warning, and no field for a reply", async () => {
  const world = things();
  world.mails["t-10"].push({ ...world.mails["t-10"][2], id: "m-104", text: "Pay at https://bad.example/pay", holds: ["link"], items: [] });
  const page = await start(DESKTOP, "c-311", world);
  assert.match(await text(page), /Do not trust each of these mails/);
  assert.equal(await page.locator("textarea").count(), 0);
  await end(page);
});

test("an older mail of the conversation is dangerous: a warning, and the reply stays", async () => {
  for (const [id, n] of [["c-311", 0], ["c-207", 0]]) {
    const world = things();
    const list = Object.values(world.mails).find((list) => list.some((m) => m.items.includes(id)));
    if (id === "c-207") list.push({ ...list[0], id: "m-122", received: "2026-11-14T10:00:00Z", text: "This one is from me.", items: [] });
    // For the promise, it is also the mail that made the thing: its words are nowhere outside that mail.
    list[n].holds = ["dmarc"];
    world.summary["c-207"] = { text: "Words from the bad mail.", based_on: "m-121" };
    const page = await start(DESKTOP, id, world);
    await page.getByText("Do not trust each of these mails").waitFor();
    await page.locator("textarea").waitFor();
    assert.doesNotMatch(await text(page), /Words from the bad mail/);
    await end(page);
  }
});

test("a promise is a row of its own: Done on it leaves the conversation alone", async () => {
  const world = things();
  world.items.push({ ...world.items.find((i) => i.id === "v-88"), id: "v-89", title: "SDK examples", thread: "t-12", sources: [{ message: "m-121", thread: "t-12", role: "origin" }] });
  world.mails["t-12"][0].items.push("v-89");
  const page = await start(DESKTOP, "c-207", world);
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  await button(page, "Undo").waitFor();
  await wrote(page, 1);
  assert.deepEqual(paths(page), ["items/c-207/close"]);
  await end(page);
});

test("Undo brings back what this step ended, and not what the person set aside before it", async () => {
  const page = await start(DESKTOP, "v-87");
  await button(page, "Done").click();
  await button(page, "Undo").waitFor();
  await page.evaluate(() => (location.hash = "#/brief/c-311"));
  await page.getByText("Dana Whitfield waits for this").waitFor();
  await button(page, "Done").click();
  await button(page, "Undo").click();
  await button(page, "Done").waitFor();
  await wrote(page, 3);
  assert.deepEqual(paths(page), ["items/v-87/done", "items/c-311/close", "items/c-311/undo"]);
  await end(page);
});

test("the watch that told you about the thing ends with it, and comes back with Undo", async () => {
  const page = await start(DESKTOP, "c-311", { ...things(), watched: true });
  await button(page, "Done").click();
  await button(page, "Undo").click();
  await button(page, "Done").waitFor();
  await wrote(page, 4);
  assert.deepEqual(paths(page), ["items/c-311/close", "watches/w-1/remove", "items/c-311/undo", "watches/w-1/restore"]);
  await end(page);
});

test("a mail came that the person did not see: the task ends, and the page says that its conversation still waits", async () => {
  const world = things();
  const page = await start(DESKTOP, "c-311", world);
  await page.getByText("Version 2 is here").waitFor();
  page.meanwhile = () => world.mails["t-10"].push({ ...world.mails["t-10"][2], id: "m-104", received: "2026-11-15T20:00:00Z", text: "One more thing." });
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  await page.getByText("The conversation of this mail still waits in your brief.").waitFor();
  await button(page, "Open the conversation").click();
  await page.getByText("Dana Whitfield waits for you").waitFor();
  assert.deepEqual(paths(page), ["items/c-311/close"]);
  await end(page);
});

test("the mails do not come again: no link opens until they do", async () => {
  const world = things();
  world.mails["t-11"][0].text = "See [the menu](https://menu.example/today).";
  const page = await start(PHONE, "v-88", world);
  const link = page.locator("a[href='https://menu.example/today']");
  await link.waitFor();
  const { "threads/t-11/reply": reply } = page.answers;
  page.answers["threads/t-11/reply"] = 500;
  await page.clock.runFor(61_000);
  await page.getByText("No link opens until it can.").waitFor();
  assert.equal(await link.count(), 0);
  page.answers["threads/t-11/reply"] = reply;
  await button(page, "Try again").click();
  await link.waitFor();
  assert.equal(await page.getByText("No link opens until it can.").count(), 0);
  await end(page);
});

test("what stands around the thing never answers: the page shows the thing and its mails", async () => {
  const page = await at(DESKTOP, { ...engine(), "senders/p-42": NEVER, "items/c-311/summary": NEVER }, "#/brief/c-311");
  await wait(() => page.asked["items/c-311/summary"]);
  await page.clock.runFor(5000);
  await page.getByText("Version 2 is here").waitFor();
  await button(page, "Done").waitFor();
  await end(page);
});

test("a mail with two things to do: its conversation ends with the last one", async () => {
  const world = things();
  world.items.push({ ...world.items[0], id: "c-312", title: "Send the signed copy" });
  const page = await start(DESKTOP, "c-311", world);
  await button(page, "Done").click();
  await page.getByText("The conversation of this mail still waits in your brief.").waitFor();
  await page.evaluate(() => (location.hash = "#/brief/c-312"));
  await page.getByRole("heading", { name: "Send the signed copy" }).waitFor();
  await button(page, "Done").click();
  await button(page, "Undo").waitFor();
  assert.equal(await page.getByText(/still waits in your brief/).count(), 0);
  await page.evaluate(() => (location.hash = "#/brief/v-87"));
  await page.getByText("It comes back when a new mail comes.").waitFor();
  await end(page);
});

test("a newer thing that can be the same is not in the brief: the page has the way to it", async () => {
  const answers = engine();
  const page = await at(PHONE, { ...answers, brief: (b) => ({ ...answers.brief(b), you_owe: { ...answers.brief(b).you_owe, duplicates: { "c-311": ["c-300"] } } }) }, "#/brief/c-311");
  await page.getByText("Maybe the same thing came again.").waitFor();
  await button(page, "Look at the new one").click();
  await page.getByRole("heading", { name: "Pay the cloud invoice" }).waitFor();
  assert.equal(await page.getByText("Maybe the same thing").count(), 0);
  await end(page);
});

test("Undo needs only what the engine says: it brings back both after a reload too", async () => {
  const world = things();
  const page = await start(DESKTOP, "c-311", world);
  await button(page, "Done").click();
  await button(page, "Undo").waitFor();
  await page.reload();
  // Now Iris does not know that it was you: a rule or an agent can do it too.
  await page.getByText("This is done").waitFor();
  await button(page, "Undo").click();
  await button(page, "Done").waitFor();
  await wrote(page, 2);
  assert.deepEqual(paths(page), ["items/c-311/close", "items/c-311/undo"]);
  await page.evaluate(() => (location.hash = "#/brief/v-87"));
  await page.getByText("Dana Whitfield waits for you").waitFor();
  await end(page);
});

test("the engine did not say which conversation it is: the task still ends it, with the mails on the page", async () => {
  const page = await at(DESKTOP, { ...engine(), "messages/m-103": 500, "items/v-87": 500 }, "#/brief/c-311");
  await page.locator(".mail").first().waitFor();
  await button(page, "Done").click();
  await button(page, "Undo").waitFor();
  assert.deepEqual(page.sent, [["items/c-311/close", { seen: ["m-101", "m-102", "m-103"] }]]);
  await end(page);
});

test("a link of an older read does not open before the engine says the mails of now", async () => {
  const world = things();
  world.mails["t-11"][0].text = "See [the menu](https://menu.example/today).";
  const page = await start(DESKTOP, "v-88", world);
  await page.locator("a[href='https://menu.example/today']").waitFor();
  await page.evaluate(() => (location.hash = "#/brief/c-300"));
  await page.getByText("Your invoice for October is ready.").waitFor();
  let go;
  const reply = page.answers["threads/t-11/reply"];
  page.answers["threads/t-11/reply"] = () => held(new Promise((ok) => (go = () => ok(reply()))));
  await page.evaluate(() => (location.hash = "#/brief/v-88"));
  await page.locator(".mail a", { hasText: "the menu" }).waitFor();
  assert.equal(await page.locator(".mail a[href]").count(), 0);
  await wait(() => go);
  go();
  await page.locator("a[href='https://menu.example/today']").waitFor();
  await end(page);
});

test("a long conversation: the page says how many mails it does not show, and Done names them too", async () => {
  const world = things();
  const item = world.items.find((i) => i.id === "v-88");
  item.sources = ["m-90", "m-91", ...item.sources.map((s) => s.message)].map((message, i) => ({ message, thread: "t-11", role: i ? "update" : "origin" }));
  const answers = engine(world);
  const reply = answers["threads/t-11/reply"];
  const page = await at(DESKTOP, { ...answers, "messages/m-90": 404, "threads/t-11/reply": () => ({ ...reply(), earlier: 2 }) }, "#/brief/v-88");
  await page.getByText("2 more mails are not shown here.").waitFor();
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  await wrote(page, 1);
  assert.deepEqual(page.sent[0][1].seen.toSorted(), ["m-111", "m-90", "m-91"]);
  await end(page);
});

test("a conversation of more than 20 mails shows the newest 20, and counts its first mail in the others", async () => {
  const world = things();
  const item = world.items.find((i) => i.id === "v-88");
  const [mail] = world.mails["t-11"];
  // `m-111` made the conversation. 20 newer mails came after it.
  const later = Array.from({ length: 20 }, (_, i) => ({ ...mail, id: `m-${200 + i}`, text: `Mail ${i + 1}` }));
  item.sources = [mail, ...later].map(({ id }, i) => ({ message: id, thread: "t-11", role: i ? "update" : "origin" }));
  const answers = engine(world);
  const reply = answers["threads/t-11/reply"];
  const page = await at(DESKTOP, { ...answers, "threads/t-11/reply": () => ({ ...reply(), earlier: 1, conversation: later.map((m) => ({ ...reply().conversation[0], id: m.id, text: m.text })) }) }, "#/brief/v-88");
  await page.getByText("1 more mail is not shown here.").waitFor();
  await page.getByRole("button", { name: /older mails/ }).click();
  await page.locator("article.page [data-mail]").nth(19).waitFor();
  assert.equal(await page.locator("article.page [data-mail]").count(), 20);
  assert.doesNotMatch(await text(page), /Are you free for dinner/);
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  await wrote(page, 1);
  assert.deepEqual(page.sent[0][1].seen.toSorted(), ["m-111", ...later.map((m) => m.id)].toSorted());
  await end(page);
});

test("a mail with an old date comes to a conversation of more than 20 mails: it is open, and says why", async () => {
  const world = things();
  const item = world.items.find((i) => i.id === "v-88");
  const [mail] = world.mails["t-11"];
  const all = Array.from({ length: 20 }, (_, i) => ({ ...mail, id: `m-${200 + i}`, text: `Mail ${i + 1}` }));
  item.sources = [mail, ...all].map(({ id }, i) => ({ message: id, thread: "t-11", role: i ? "update" : "origin" }));
  const answers = engine(world);
  const reply = answers["threads/t-11/reply"];
  const asked = [];
  let [came, since] = [[], "m-219"];
  const page = await at(DESKTOP, { ...answers, "threads/t-11/reply": (_, query) => (asked.push(query.get("since")), { ...reply(), earlier: 1, since, conversation: [...came, ...all].map((m) => ({ ...reply().conversation[0], ...m, hostile: false })) }) }, "#/brief/v-88");
  await page.getByText("1 more mail is not shown here.").waitFor();
  came = [{ id: "m-220", text: "The late words", late: true }];
  item.sources.push({ message: "m-220", thread: "t-11", role: "update" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const late = page.locator('[data-mail="m-220"]');
  await late.getByText("The late words").waitFor();
  await late.getByText("This mail came later than its date says.").waitFor();
  assert.equal(await page.getByText("This mail came later than its date says.").count(), 1);
  // Each read after the first one asks for the mails that came since the page opened.
  assert.deepEqual([asked[0], asked.at(-1)], [null, "m-219"]);
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  await wrote(page, 1);
  assert.ok(page.sent[0][1].seen.includes("m-220"));
  // A page that opens after Done starts at that answer: its first read asks for no older mail, and the next ones ask from there.
  const reads = asked.length;
  since = "m-220";
  await page.evaluate(() => (location.hash = "#/settings"));
  await late.waitFor({ state: "detached" });
  came = [];
  await page.evaluate(() => (location.hash = "#/brief/v-88"));
  await page.locator('[data-mail="m-219"]').waitFor();
  await late.waitFor({ state: "detached" });
  item.sources.push({ message: "m-221", thread: "t-11", role: "update" });
  came = [{ id: "m-221", text: "A second late mail", late: true }];
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.locator('[data-mail="m-221"]').waitFor();
  assert.deepEqual([asked[reads], asked.at(-1)], [null, "m-220"]);
  await end(page);
});

test("a mail whose text is not here yet is not a mail that the person saw: Done does not name it", async () => {
  for (const [id, thread, did] of [["v-88", "t-11", "done"], ["c-311", "t-10", "close"]]) {
    const world = things();
    const [mail] = world.mails[thread];
    const item = world.items.find((i) => i.id === (id === "v-88" ? id : "v-87"));
    world.mails[thread].unshift({ ...mail, id: "m-190", text: null });
    // The conversation names it too, because Iris reads it at this moment.
    item.sources = [...item.sources, { message: "m-190", thread, role: "update" }];
    const answers = engine(world);
    const reply = answers[`threads/${thread}/reply`];
    let here = false;
    const talk = () => ({ ...reply(), conversation: reply().conversation.map((m) => (m.id !== "m-190" ? m : { ...m, late: true, ...(here ? { text: "The late words" } : { reading: true }) })) });
    const page = await at(DESKTOP, { ...answers, [`threads/${thread}/reply`]: talk }, `#/brief/${id}`);
    await page.locator('[data-mail="m-190"]').getByText("Iris does not have the text of this mail now.").waitFor();
    // The text comes, but the page did not show it at the press.
    here = true;
    await button(page, "Done").click();
    await wrote(page, 1);
    assert.equal(page.sent[0][0], `items/${id}/${did}`);
    assert.ok(!page.sent[0][1].seen.includes("m-190"));
    assert.equal(item.status, "active");
    if (id === "v-88") {
      // The engine refused it, so the page reads again and shows the words.
      await page.getByText("The late words").waitFor();
      await button(page, "Done").click();
      await page.getByText("You marked this as done").waitFor();
      await wrote(page, 2);
      assert.ok(page.sent[1][1].seen.includes("m-190"));
    } else await page.getByText("The conversation of this mail still waits in your brief.").waitFor();
    await end(page);
  }
});

test("another window marked the conversation as done first: this page can bring it back all the same", async () => {
  const world = things();
  const page = await start(DESKTOP, "v-88", world);
  page.answers["POST items/v-88/done"](null, { seen: ["m-111"] });
  await button(page, "Done").click();
  // The engine says that nothing changed. The next read has the decision that stands.
  await page.getByText("This is done").first().waitFor();
  await button(page, "Undo").click();
  await button(page, "Done").waitFor();
  await wrote(page, 2);
  assert.deepEqual(page.sent.at(-1), ["later/remove", { id: "v-88", record: 1 }]);
  await end(page);
});

test("a mail came after the page: Later does not hide it, and the page shows it", async () => {
  const world = things();
  const page = await start(DESKTOP, "v-88", world);
  const [first] = world.mails["t-11"];
  page.meanwhile = () => world.mails["t-11"].push({ ...first, id: "m-112", received: "2026-11-15T20:00:00Z", text: "Or is Friday better?" });
  await button(page, "Later").click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByRole("alert").waitFor();
  await page.getByText("Or is Friday better?").waitFor();
  await button(page, "Later").click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await button(page, "Bring it back").waitFor();
  assert.deepEqual(page.sent.map(([, body]) => body.seen), [["m-111"], ["m-111", "m-112"]]);
  await end(page);
});

test("the mail of the task is in the bin: the page counts each older mail that it does not show", async () => {
  const world = things();
  const [first, mine, last] = world.mails["t-10"];
  for (const [labels, earlier, says] of [[["TRASH"], 1, "1 more mail is not shown here."], [["INBOX"], 2, "1 more mail is not shown here."]]) {
    const answers = engine(world);
    const reply = answers["threads/t-10/reply"];
    const page = await at(DESKTOP, { ...answers, "messages/m-103": { ...last, thread: "t-10", labels }, "threads/t-10/reply": () => ({ ...reply(), earlier, conversation: reply().conversation.filter((m) => [first.id, mine.id].includes(m.id)) }) }, "#/brief/c-311");
    await page.getByText(says).waitFor();
    await end(page);
  }
});

test("a mail of the conversation is in the bin: the page says that it does not show it, and Done names it", async () => {
  const world = things();
  world.items.find((i) => i.id === "v-88").sources.push({ message: "m-119", thread: "t-11", role: "update" });
  const page = await at(DESKTOP, engine(world), "#/brief/v-88");
  await page.getByText("1 more mail is not shown here.").waitFor();
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  await wrote(page, 1);
  assert.deepEqual(page.sent[0][1].seen.toSorted(), ["m-111", "m-119"]);
  await end(page);
});

test("Iris finds a danger while the page is open: the field for a reply and the links go away", async () => {
  const world = things();
  const page = await start(DESKTOP, "c-311", world);
  await page.locator("textarea").waitFor();
  world.mails["t-10"].at(-1).holds = ["link"];
  await page.clock.runFor(61_000);
  await page.getByText("Do not trust this mail").waitFor();
  await page.locator("textarea").waitFor({ state: "detached" });
  await end(page);
});

test("Iris finds a danger, and the full mail does not come: the links and the field for a reply go away all the same", async () => {
  const world = things();
  const mail = world.mails["t-10"].at(-1);
  mail.text += " [Read it](https://files.northwind.example/c)";
  const safe = engine(world);
  const reply = safe["threads/t-10/reply"]();
  const page = await at(DESKTOP, { ...safe, "threads/t-10/reply": () => reply }, "#/brief/c-311");
  await page.locator("textarea").waitFor();
  await page.locator(".mail a[href]").first().waitFor();
  mail.holds = ["link"];
  // The read of the conversation still has the answer from before.
  page.answers = { ...page.answers, "messages/m-103": 503 };
  await page.clock.runFor(61_000);
  await page.getByText("Do not trust this mail").waitFor();
  await page.locator("textarea").waitFor({ state: "detached" });
  assert.equal(await page.locator("article.page a[href]").count(), 0);
  await end(page);
});

test("the conversation knows first that the mail is dangerous: no link opens, and the page of the mail is no step", async () => {
  const world = things();
  const answers = engine(world);
  const reply = answers["threads/t-13/reply"];
  const page = await at(DESKTOP, { ...answers, "threads/t-13/reply": () => ({ ...reply(), conversation: reply().conversation.map((m) => ({ ...m, hostile: true })) }) }, "#/brief/c-300");
  await button(page, "Done").waitFor();
  await page.getByText(/Do not trust/).first().waitFor();
  assert.equal(await button(page, "Open the invoice").count(), 0);
  assert.equal(await page.locator("article.page a[href]").count(), 0);
  await end(page);
});

test("the mail of a task does not load: its name, title and summary stand there only when the conversation says that it is safe", async () => {
  for (const [hostile, listed] of [[false, true], [true, true], [false, false]]) {
    const answers = engine(things());
    const reply = answers["threads/t-10/reply"];
    const mails = () => reply().conversation.filter((m) => listed || m.id !== "m-103").map((m) => ({ ...m, hostile: hostile && m.id === "m-103" }));
    const page = await at(DESKTOP, { ...answers, "messages/m-103": 503, "threads/t-10/reply": () => ({ ...reply(), conversation: mails() }) }, "#/brief/c-311");
    const safe = !hostile && listed;
    await page.getByRole("heading", { name: safe ? "Review contract section 4" : "Something to do", exact: true }).waitFor();
    assert.match(await text(page), safe ? /Dana Whitfield waits for this/ : /dana@northwind\.example waits for this/);
    assert.equal(await page.getByText(/^Iris wrote this summary/).count(), safe ? 1 : 0);
    await end(page);
  }
});

test("each mail of a conversation is in the bin: the page counts them, and Done still ends it", async () => {
  // The engine gives no start of a reply then (409), so it gives no mails of the conversation.
  const world = things();
  for (const m of world.mails["t-10"]) m.labels = ["TRASH"];
  const page = await at(PHONE, { ...engine(world), "threads/t-10/reply": 409 }, "#/brief/v-87");
  await page.getByText("2 more mails are not shown here.").waitFor();
  await page.getByText("Version 2 is here.").waitFor();
  assert.equal(await button(page, "Send").count(), 0);
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  assert.deepEqual(page.sent, [["items/v-87/done", { seen: ["m-101", "m-102", "m-103"] }]]);
  assert.equal(await page.getByText("not shown here").count(), 0);
  await end(page);
});

test("the mails of a conversation do not load: Done names only the mail that the page shows", async () => {
  for (const [id, shown] of [["v-87", "m-101"], ["c-311", "m-103"]]) {
    const world = things();
    const talk = world.items.find((i) => i.id === "v-87");
    world.mails["t-10"].push({ ...world.mails["t-10"].at(-1), id: "m-104", received: "2026-11-15T21:00:00Z", text: "One more thing." });
    talk.sources = [...talk.sources, { message: "m-104", thread: "t-10", role: "update" }];
    const page = await at(DESKTOP, { ...engine(world), "threads/t-10/reply": 503 }, `#/brief/${id}`);
    await button(page, "Done").click();
    await wrote(page, 1);
    assert.deepEqual(page.sent[0][1].seen, [shown], id);
    assert.equal(talk.status, "active", "The conversation has a mail that the person did not see.");
    await end(page);
  }
});

test("a page load with no brief and no mail of the task: Done still ends the conversation with it", async () => {
  const world = things();
  const answers = engine(world);
  const reply = answers["threads/t-10/reply"];
  // The conversation has more mails than the engine gives, and the list waits for its brief when the page asks.
  let asked = 0;
  let free;
  const gate = held(new Promise((go) => (free = go)));
  const page = await at(PHONE, { ...answers, "messages/m-103": 503, brief: async (b) => (asked++ || (await gate), answers.brief(b)), "threads/t-10/reply": () => ({ ...reply(), earlier: 2, conversation: reply().conversation.slice(-1) }) }, "#/brief/c-311");
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  await wrote(page, 1);
  assert.ok(asked > 1);
  free();
  assert.deepEqual(page.sent[0][1].seen.toSorted(), ["m-101", "m-102", "m-103"]);
  assert.equal(await page.getByText(/still waits in your brief/).count(), 0);
  await end(page);
});

test("a mail that came during a read is not in the answer, before the page shows it", async () => {
  const late = (world) => {
    world.mails["t-11"].push({ ...world.mails["t-11"][0], id: "m-112", received: "2026-11-15T20:00:00Z", text: "Or is Friday better?" });
    const item = world.items.find((i) => i.id === "v-88");
    item.sources = [...item.sources, { message: "m-112", thread: "t-11", role: "update" }];
  };
  // The mails came first, then the new mail, then the end of the read of the conversation, which names it.
  // Or the person pressed Done during both reads, and then both came with the new mail.
  for (const pressed of [false, true]) {
    const world = things();
    const answers = engine(world);
    const page = await at(DESKTOP, answers, "#/brief/v-88");
    await page.locator(".mail").first().waitFor();
    await button(page, "Done").waitFor();
    const gate = () => {
      let open;
      const shut = held(new Promise((next) => (open = next)));
      return { shut, open };
    };
    const [item, mails] = [gate(), gate()];
    const [was, reads] = [page.asked["items/v-88"], page.asked["threads/t-11/reply"]];
    page.answers = {
      ...answers,
      "items/v-88": async () => (await item.shut, answers["items/v-88"]()),
      "threads/t-11/reply": async () => (pressed && (await mails.shut), answers["threads/t-11/reply"]()),
    };
    await page.clock.runFor(61_000);
    await wait(() => page.asked["items/v-88"] > was && page.asked["threads/t-11/reply"] > reads);
    if (pressed) await button(page, "Done").click();
    else {
      await new Promise((next) => setTimeout(next, 300));
      page.answers["threads/t-11/reply"] = NEVER;
    }
    late(world);
    mails.open();
    if (pressed) await page.getByText("Or is Friday better?").waitFor();
    item.open();
    if (!pressed) {
      // The page asks for the mails again, because it does not have the new one.
      await wait(() => page.asked["threads/t-11/reply"] > reads + 1);
      await button(page, "Done").click();
    }
    await page.locator("article.page").getByRole("alert").waitFor();
    assert.deepEqual([page.sent.map(([, body]) => body.seen), world.items.find((i) => i.id === "v-88").status], [[["m-111"]], "active"]);
    await end(page);
  }
});

test("a mail that comes later shows on the page before Done takes it", async () => {
  const world = things();
  const page = await start(DESKTOP, "v-88", world);
  const [first] = world.mails["t-11"];
  world.mails["t-11"].push({ ...first, id: "m-112", received: "2026-11-15T20:00:00Z", text: "Or is Friday better?" });
  const item = world.items.find((i) => i.id === "v-88");
  item.sources = [...item.sources, { message: "m-112", thread: "t-11", role: "update" }];
  await page.clock.runFor(61_000);
  await page.getByText("Or is Friday better?").waitFor();
  await end(page);
});

test("a summary with no date of its mail says so in another way", async () => {
  const page = await at(DESKTOP, { ...engine(), messages: { messages: [{ id: "m-103", gone: true }] } }, "#/brief/c-311");
  await page.getByText("Iris wrote this summary from the newest mail. Read the mail for the exact words.").waitFor();
  await end(page);
});

test("the mail never comes: the page shows the thing and its answers without it", async () => {
  // The conversation of the thing is not in the brief, so only the mail knows it. The page asks for the mail one time.
  const world = engine();
  const page = await at(DESKTOP, { ...world, brief: (all) => { const it = world.brief(all); return { ...it, conversations: { ...it.conversations, items: [] } }; }, "messages/m-103": NEVER }, "#/brief/c-311");
  await wait(() => page.asked["messages/m-103"]);
  await page.clock.runFor(5000);
  await page.getByRole("heading", { name: "Review contract section 4" }).waitFor();
  await button(page, "Done").waitFor();
  assert.equal(page.asked["messages/m-103"], 1);
  await end(page);
});

test("the answers come with the mails, because an answer names the mails that the person saw", async () => {
  const world = engine();
  const reply = world["threads/t-10/reply"];
  let go;
  const gate = held(new Promise((next) => (go = next)));
  const page = await at(DESKTOP, { ...world, "threads/t-10/reply": async () => (await gate, reply()) }, "#/brief/c-311");
  await page.getByRole("heading", { name: "Review contract section 4" }).waitFor();
  await wait(() => page.came.has("messages/m-103"));
  assert.equal(await page.locator(".thread, .mail").count(), 0);
  for (const name of ["Done", "Later"]) assert.equal(await button(page, name).count(), 0, name);
  go();
  await button(page, "Done").waitFor();
  assert.ok(await page.locator("article.page").getByText("Dana Whitfield").count());
  await end(page);
  // The conversation never comes: after 5 seconds the page has the mail of the thing, and Done names only this one.
  const alone = await at(DESKTOP, { ...engine(), "threads/t-10/reply": NEVER }, "#/brief/c-311");
  await alone.getByRole("heading", { name: "Review contract section 4" }).waitFor();
  assert.equal(await button(alone, "Done").count(), 0);
  await alone.clock.runFor(5000);
  await button(alone, "Done").click();
  await wrote(alone, 1);
  assert.deepEqual(alone.sent[0], ["items/c-311/close", { seen: ["m-103"] }]);
  await end(alone);
});

test("a task that waits until a day, with no number of that decision, still comes back", async () => {
  const world = things();
  Object.assign(world.items[0], { status: "deferred", deferred_until: "2026-11-20" });
  const page = await start(PHONE, "c-311", world);
  await button(page, "Bring it back").click();
  await wrote(page, 1);
  assert.deepEqual(page.sent, [["later/remove", { id: "c-311" }]]);
  await end(page);
});

test("the engine ended it: the page says so, with no Undo that is not true", async () => {
  const world = things();
  world.items[0].status = "done";
  const page = await start(DESKTOP, "c-311", world);
  assert.match(await text(page), /This is done\s+It does not wait for you any more\./);
  assert.equal(await button(page, "Undo").count(), 0);
  await end(page);
});

test("each mail of a thing left the mailbox: the page says so, and asks for nothing", async () => {
  for (const [n, id, thread] of [[0, "c-311", "t-10"], [1, "v-87", "t-10"], [2, "v-88", "t-11"]]) {
    const world = things();
    world.items[n].status = "gone";
    const answers = { ...engine(world), [`threads/${thread}/reply`]: 404 };
    for (const m of world.mails[thread]) answers[`messages/${m.id}`] = 404;
    const page = await at(PHONE, answers, `#/brief/${id}`);
    await page.getByText("The mail of this is gone").waitFor();
    await page.getByText("The mail is not in your mailbox any more.").waitFor();
    for (const name of ["Done", "Later", "Undo", "Send"]) assert.equal(await button(page, name).count(), 0, `${id} ${name}`);
    const more = button(page, "More").first();
    if (await more.count()) {
      await more.click();
      assert.equal(await page.getByRole("button", { name: /^(Mute it|I will not do this)/ }).count(), 0, id);
    }
    await end(page);
  }
});

test("the mail of a task has no text or is gone, and later mails are there: a line says why", async () => {
  // The mail with the task is an older one of the conversation, or the conversation does not have it any more.
  for (const [over, here, says] of [[{ gone: true }, false, /Iris removed its text/], [{}, true, /Iris did not read this mail yet/], [404, false, /The mail is not in your mailbox any more/], [503, false, /Iris could not get the mail of this/]]) {
    const world = things();
    const old = world.mails["t-10"].find((m) => m.id === "m-103");
    world.items[0].sources = [{ ...world.items[0].sources[0], message: "m-103" }];
    const late = { ...old, id: "m-104", received: "2026-11-15T21:00:00Z", text: "One more thing about the notice period." };
    world.mails["t-10"] = here ? [{ ...old, ...over, text: null }, late] : [late];
    const page = await at(DESKTOP, { ...engine(world), "messages/m-103": typeof over === "number" ? over : { ...old, ...over, text: null } }, "#/brief/c-311");
    await page.locator("article.page").getByText("One more thing about the notice period.").waitFor();
    await page.locator("article.page").getByText(says).waitFor();
    assert.equal(await page.getByText(says).count(), 1);
    await end(page);
  }
});

test("the engine did it and the next read fails: the way back is there all the same", async () => {
  for (const [id, press, back] of [["c-311", "Done", /^items\/c-311\/undo$/], ["v-88", "Done", /^later\/remove$/]]) {
    const page = await start(DESKTOP, id);
    await button(page, press).waitFor();
    const good = page.answers;
    page.answers = { ...good, [`items/${id}`]: 503 };
    await button(page, press).click();
    await page.getByText("Iris has your answer, but it could not read this again.").waitFor();
    await button(page, "Undo").click();
    await page.getByText("Iris took your answer back, but it could not read this again.").waitFor();
    const [path, body] = page.sent.at(-1);
    assert.match(path, back);
    assert.ok(body.entry || body.record, "The way back names the answer.");
    page.answers = good;
    await page.clock.runFor(61_000);
    await button(page, press).waitFor();
    await end(page);
  }
});

test("the engine refuses Done: the thing waits again, and the page says why", async () => {
  const page = await start(DESKTOP, "c-311");
  page.answers["POST items/c-311/close"] = 409;
  await button(page, "Done").click();
  await page.getByRole("alert").filter({ hasText: "The store is busy." }).waitFor();
  await button(page, "Done").waitFor();
  assert.deepEqual(paths(page), ["items/c-311/close"], "The conversation stays when the thing stays.");
  await end(page);
});

test("a mail that came while you read is not done with the others: the page shows it", async () => {
  const world = things();
  const page = await start(DESKTOP, "v-88", world);
  const [first] = world.mails["t-11"];
  page.meanwhile = () => world.mails["t-11"].push({ ...first, id: "m-112", received: "2026-11-15T20:00:00Z", text: "Or is Friday better?" });
  await button(page, "Done").click();
  await page.getByRole("alert").waitFor();
  await page.getByText("Or is Friday better?").waitFor();
  await button(page, "Done").click();
  await page.getByText("You marked this as done").waitFor();
  await wrote(page, 2);
  assert.deepEqual(page.sent.map(([, body]) => body), [{ seen: ["m-111"] }, { seen: ["m-111", "m-112"] }]);
  await end(page);
});

test("a conversation that you answered asks for nothing", async () => {
  const world = things();
  Object.assign(world.items.find((i) => i.id === "v-88"), { your_turn: false, new: 0 });
  const page = await start(DESKTOP, "v-88", world);
  await page.locator("textarea").waitFor();
  assert.equal(await button(page, "Done").count() + await button(page, "Later").count(), 0);
  await end(page);
});

test("a bill whose conversation takes no reply offers none", async () => {
  for (const [answer, offers] of [[undefined, 1], [409, 0], [503, 0]]) {
    const page = await at(DESKTOP, { ...engine(), ...(answer && { "threads/t-13/reply": answer }) }, "#/brief/c-300");
    await button(page, "Done").waitFor();
    await button(page, "More").first().click();
    await page.getByRole("button", { name: /^I will not do this/ }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Write a reply" }).count(), offers, String(answer));
    await end(page);
  }
});

test("the conversation does not load: the mail that made the thing still shows", async () => {
  const page = await at(DESKTOP, { ...engine(), "threads/t-10/reply": 500 }, "#/brief/c-311");
  await page.getByText("Hi, version 3 is here.").waitFor();
  await button(page, "Done").waitFor();
  await end(page);
});

test("a thing that is not there", async () => {
  const page = await at(DESKTOP, { ...engine(), "items/c-311": 404 }, "#/brief/c-311");
  await page.getByText("Iris does not have this task.").waitFor();
  await end(page);
});
