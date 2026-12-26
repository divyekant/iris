// The push of a row of the brief on the phone (push.ts), in a browser: Done to the right, Later to the left, and the way back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, finger, held, NEVER, PHONE, serve } from "./ui-page.mjs";
import { engine, things } from "./ui-todo-engine.mjs";

const { at } = await serve("push");
const row = (page, id) => page.locator(`.list [data-k="r:${id}"]:not(.ghost *)`);
const lane = (page, id) => row(page, id).locator(".lane").innerText();
const notice = (page) => page.locator(".notice:not(.ghost *)");
const says = (page, ...words) => words.reduce((all, hasText) => all.filter({ hasText }), notice(page)).waitFor();
const button = (page, name) => notice(page).getByRole("button", { name, exact: true });
async function start(answers, first) {
  const page = await at(PHONE, answers, "#/brief");
  await row(page, first).waitFor();
  await finger(page);
  return page;
}
/** Open the quiet group of `name`. */
const unfold = (page, name) => page.locator(".list .group button[aria-expanded=false]").filter({ hasText: name }).click();
const gone = (page, id) => row(page, id).waitFor({ state: "detached" });
async function wrote(page, count) {
  for (let i = 0; i < 100 && page.sent.length < count; i++) await new Promise((next) => setTimeout(next, 20));
  return page.sent.map(([path, body]) => `${path} ${Object.values(body ?? {}).join(" ")}`.trim());
}
async function end(page) {
  assert.deepEqual(page.errors, []);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
}

test("a push to the right ends the thing to do and its conversation, and Undo brings both back", async () => {
  const page = await start(engine(), "c-311");
  await page.push(row(page, "c-311"), 140, 0);
  await gone(page, "c-311");
  await says(page, "Done", "Review contract section 4");
  assert.equal(await row(page, "v-87").count(), 0, "Its conversation is not a row now.");
  assert.equal(await page.locator("main").count(), 0, "A push is not a press.");
  await button(page, "Undo").tap();
  await row(page, "c-311").waitFor();
  assert.deepEqual(await wrote(page, 2), ["items/c-311/close m-103,m-101,m-102", "items/c-311/undo l-101"]);
  assert.equal(await page.getByText(/came in\. Show/).count(), 0, "What you bring back is not new.");
  await end(page);
});

test("a push to the left sets a thing aside until tomorrow, and it is in Later at once", async () => {
  const page = await start(engine(), "c-311");
  for (const [id, title] of [["c-311", "Review contract section 4"], ["v-88", "Dinner on Thursday?"]]) {
    await page.push(row(page, id), -140, 0);
    await says(page, "Back tomorrow", title);
  }
  await unfold(page, "Later");
  await page.locator('.list .group:has(h2:text-is("Later")) [data-k="r:c-311"]').waitFor();
  assert.deepEqual(await wrote(page, 2), ["items/c-311/defer m-103,m-101,m-102 2026-11-17", "later v-88 2026-11-17 m-111"]);
  // A row of Later does not move: its page brings it back.
  assert.equal(await row(page, "v-88").evaluate((e) => e.classList.contains("swipes")), false);
  await button(page, "Undo").tap();
  await page.locator('.list .group:has(h2:text-is("Can wait")) [data-k="r:v-88"]').waitFor();
  assert.deepEqual((await wrote(page, 3)).slice(2), ["later/remove v-88 2"]);
  // The one before it has its Undo too.
  await says(page, "Back tomorrow", "Review contract section 4");
  await button(page, "Undo").tap();
  assert.deepEqual((await wrote(page, 4)).slice(3), ["items/c-311/undo l-101"]);
  await end(page);
});

test("a push sends the newest mail of the row. When another one came, the row comes back, and Iris says why", async () => {
  const world = things();
  const page = await start(engine(world), "v-88");
  const [first] = world.mails["t-11"];
  page.meanwhile = () => world.mails["t-11"].push({ ...first, id: "m-112" });
  await page.push(row(page, "v-88"), 140, 0);
  await says(page, "Dinner on Thursday?");
  assert.deepEqual(await wrote(page, 1), ["items/v-88/done m-111"]);
  assert.equal(await notice(page).filter({ hasText: "Done" }).count(), 0, "Iris never says that it is done.");
  assert.equal(await button(page, "Undo").count(), 0);
  await row(page, "v-88").waitFor();
  await button(page, "Open").tap();
  await page.locator("main h1").filter({ hasText: "Dinner on Thursday?" }).waitFor();
  await end(page);
});

test("the conversation has a mail that the brief does not know: the task ends, and the conversation is a row of its own", async () => {
  const world = things();
  const page = await start(engine(world), "c-311");
  page.meanwhile = () => world.mails["t-10"].push({ ...world.mails["t-10"][0], id: "m-104" });
  await page.push(row(page, "c-311"), 140, 0);
  await says(page, "Done", "Review contract section 4");
  assert.deepEqual(await wrote(page, 1), ["items/c-311/close m-103,m-101,m-102"]);
  await page.getByRole("button", { name: /came in\. Show it/ }).tap();
  await row(page, "v-87").waitFor();
  await end(page);
});

test("a thing to do with a mail of a second conversation: that one is a row of its own, and it stays", async () => {
  const world = things();
  world.items.find((i) => i.id === "c-311").sources.push({ message: "m-111", thread: "t-11", role: "update" });
  const page = await start(engine(world), "c-311");
  await row(page, "v-88").waitFor();
  await page.push(row(page, "c-311"), 140, 0);
  await says(page, "Done", "Review contract section 4");
  assert.deepEqual(await wrote(page, 1), ["items/c-311/close m-103,m-101,m-102"]);
  await row(page, "v-88").waitFor();
  await end(page);
});

test("a notice that came after the person saw the row stays, because a push ends only what the row had", async () => {
  const world = things();
  const answers = engine(world);
  const notice = (n) => ({ id: `n-${n}`, rule: 1, rule_name: "Contracts", title: "Iris", text: `Notice ${n}`, created: "2026-11-16T08:00:00Z", message: { id: `m-10${n}`, thread: "t-10", from: { name: "Dana Whitfield", address: "dana@northwind.example" }, received: "2026-11-16T08:00:00Z", subject: "Contract", labels: [] } });
  let list = [notice(1)];
  const page = await start({ ...answers, notices: () => ({ count: list.length, notices: list, next: null }) }, "c-311");
  list = [notice(1), notice(2)];
  await page.clock.runFor(61_000);
  await page.push(row(page, "c-311"), 140, 0);
  await says(page, "Done", "Review contract section 4");
  const sent = await wrote(page, 2);
  assert.ok(sent.includes("notices/n-1/done"), String(sent));
  assert.equal(sent.some((s) => s.startsWith("notices/n-2")), false);
  await end(page);
});

test("a promise has a row of its own: a push of it leaves the conversation in the brief", async () => {
  const world = things();
  world.items.push({ ...world.items.find((i) => i.id === "v-88"), id: "v-89", title: "The SDK", thread: "t-12", sources: [{ message: "m-121", thread: "t-12", role: "origin" }] });
  const page = await start(engine(world), "v-89");
  await unfold(page, "You wait for");
  await page.push(row(page, "c-207"), 140, 0);
  await says(page, "Done");
  assert.deepEqual(await wrote(page, 1), ["items/c-207/close"]);
  await row(page, "v-89").waitFor();
  await end(page);
});

test("the bundle changed, and the engine marked nothing: its row comes back, and Iris does not say Done", async () => {
  const page = await start({ "POST brief/bundle-3/skip": { changeset: null } }, "s-901");
  await unfold(page, "To read");
  await row(page, "bundle/3").scrollIntoViewIfNeeded();
  await page.push(row(page, "bundle/3"), 140, 0);
  await says(page, "Iris marked nothing as done");
  await row(page, "bundle/3").waitFor();
  assert.equal(await button(page, "Undo").count(), 0);
  await end(page);
});

test("a bundle whose things in the brief are nothing to read: its row does not move, because Done could change nothing", async () => {
  const alert = { id: "s-950", form: "signal", status: "active", title: "Your order is late", created: "2026-11-15T06:00:00Z", issuer: { kind: "sender", name: "Paper Mill" }, sources: [] };
  for (const count of [21, 1]) {
    const brief = (b) => ({ ...b, bundles: [{ ...b.bundles.find((x) => x.rule === 3), count, takes: "", items: [alert] }] });
    const page = await start({ brief, "POST brief/bundle-3/skip": { changeset: "cs-9001" } }, "s-901");
    await unfold(page, "To read");
    await row(page, "bundle/3").scrollIntoViewIfNeeded();
    assert.equal(await page.locator('.swipes[data-k="r:bundle/3"]').count(), 0);
    await page.push(row(page, "bundle/3"), 140, 0);
    assert.deepEqual(page.sent, []);
    await end(page);
  }
});

test("something to read that came into a bundle after the person saw its row gives the row no step", async () => {
  const alert = { id: "s-950", form: "signal", status: "active", title: "Your order is late", created: "2026-11-15T06:00:00Z", issuer: { kind: "sender", name: "Paper Mill" }, sources: [] };
  let news = [];
  const brief = (b) => {
    const bundle = b.bundles.find((x) => x.rule === 3);
    return { ...b, bundles: [{ ...bundle, count: 1 + news.length, takes: news.join(), items: [...news.map(() => bundle.items.find((i) => i.form === "feed")), alert] }] };
  };
  const page = await start({ brief, "POST brief/bundle-3/skip": { changeset: "cs-9001" } }, "s-901");
  await unfold(page, "To read");
  await row(page, "bundle/3").scrollIntoViewIfNeeded();
  news = [1];
  const asked = page.asked.brief;
  await page.clock.runFor(61_000);
  for (let i = 0; i < 100 && page.asked.brief === asked; i++) await new Promise((next) => setTimeout(next, 20));
  await page.clock.runFor(1000);
  assert.equal(await page.locator('.swipes[data-k="r:bundle/3"]').count(), 0);
  await page.push(row(page, "bundle/3"), 140, 0);
  assert.deepEqual(page.sent, []);
  await end(page);
});

test("another window ended the conversation before: there is no Undo, because this push changed nothing", async () => {
  const page = await start({ ...engine(), "POST items/v-88/done": { id: "v-88", done: false, record: null } }, "v-88");
  await page.push(row(page, "v-88"), 140, 0);
  await says(page, "Done", "Dinner on Thursday?");
  assert.equal(await button(page, "Undo").count(), 0);
  await end(page);
});

test("another window did the thing already: there is no Undo, because this push changed nothing", async () => {
  const page = await start(engine(), "c-311");
  await page.answers["POST items/c-311/close"](null, { seen: [] });
  await page.push(row(page, "c-311"), 140, 0);
  await says(page, "Done", "Review contract section 4");
  assert.equal(await button(page, "Undo").count(), 0);
  await end(page);
});

test("another window did the thing already: its notice stays, because this push has no Undo", async () => {
  const world = things();
  const notice = { id: "n-1", rule: 1, rule_name: "Contracts", title: "Iris", text: "Notice 1", created: "2026-11-16T08:00:00Z", message: { id: "m-103", thread: "t-10", from: { name: "Dana Whitfield", address: "dana@northwind.example" }, received: "2026-11-16T08:00:00Z", subject: "Contract", labels: [] } };
  const page = await start({ ...engine(world), notices: { count: 1, notices: [notice], next: null } }, "c-311");
  await page.answers["POST items/c-311/close"](null, { seen: [] });
  await page.push(row(page, "c-311"), 140, 0);
  await says(page, "Done", "Review contract section 4");
  assert.equal(await button(page, "Undo").count(), 0);
  assert.equal(page.sent.some(([path]) => path.startsWith("notices/")), false);
  await end(page);
});

test("the page of a thing that the person pushed has the same way back, also when it cannot read again", async () => {
  for (const [id, x, shows, label, back] of [["c-311", 140, "You marked this as done", "Undo", "items/c-311/undo l-101"], ["v-88", -140, "Back tomorrow", "Bring it back", "later/remove v-88 1"]]) {
    const page = await start(engine(), id);
    const go = (hash) => page.evaluate((hash) => (location.hash = hash), hash);
    await go(`#/brief/${id}`);
    await page.locator("article.page").getByRole("button", { name: "Later" }).or(page.locator(".dock").getByRole("button", { name: "Later" })).first().waitFor();
    await go("#/brief");
    await row(page, id).waitFor();
    page.answers[`items/${id}`] = 500;
    await page.push(row(page, id), x, 0);
    await says(page, x > 0 ? "Done" : "Back tomorrow");
    await go(`#/brief/${id}`);
    await page.locator("article.page").getByText(shows).first().waitFor();
    await page.locator("article.page").getByRole("button", { name: label, exact: true }).tap();
    assert.equal((await wrote(page, 2))[1], back);
    await end(page);
  }
});

test("a mail came after the person saw the row: Later does not hide it, and the row comes back", async () => {
  const world = things();
  const page = await start(engine(world), "v-88");
  const [first] = world.mails["t-11"];
  page.meanwhile = () => world.mails["t-11"].push({ ...first, id: "m-112", text: "Or is Friday better?" });
  await page.push(row(page, "v-88"), -140, 0);
  await notice(page).waitFor();
  await row(page, "v-88").waitFor();
  assert.deepEqual([await wrote(page, 1), await button(page, "Undo").count()], [["later v-88 2026-11-17 m-111"], 0]);
  await end(page);
});

test("another thing came into the bundle after the person saw its row, and one went away: Done names only what was there", async () => {
  let more = 0;
  const brief = (b) => ({ ...b, bundles: b.bundles.map((x) => ({ ...x, count: 2 + more, takes: more ? "90,12,7" : "12,11" })) });
  const page = await start({ brief, "POST brief/bundle-3/skip": { changeset: "cs-9001" } }, "s-901");
  await unfold(page, "To read");
  await row(page, "bundle/3").scrollIntoViewIfNeeded();
  more = 1;
  await page.clock.runFor(61_000);
  await row(page, "bundle/3").getByText("3", { exact: true }).waitFor();
  await page.push(row(page, "bundle/3"), 140, 0);
  await says(page, "Done");
  assert.deepEqual(page.sent, [["brief/bundle-3/skip", { takes: "12,11" }]]);
  await end(page);
});

test("another window set it aside until the same day: there is no Undo, because it would take back that decision", async () => {
  const page = await start({ ...engine(), "POST later": { id: "v-88", until: "2026-11-17", record: null } }, "v-88");
  await page.push(row(page, "v-88"), -140, 0);
  await says(page, "Back tomorrow", "Dinner on Thursday?");
  assert.equal(await button(page, "Undo").count(), 0);
  await end(page);
});

test("Undo takes back this push, and never a later decision", async () => {
  const page = await start(engine(), "c-311");
  await page.push(row(page, "c-311"), 140, 0);
  await says(page, "Done", "Review contract section 4");
  // Another window took it back, and ended it again.
  page.answers["items/c-311/undo"] = { entry: "l-999", away: null };
  await button(page, "Undo").tap();
  assert.equal((await wrote(page, 2))[1], "items/c-311/undo l-101");
  await end(page);
});

test("the engine takes long: the row stays away, and Iris says Done or Later only when the engine has it", async () => {
  for (const [verb, x] of [["close", 140], ["defer", -140]]) {
    const page = await start({ ...engine(), [`POST items/c-207/${verb}`]: NEVER }, "c-311");
    await unfold(page, "You wait for");
    await page.push(row(page, "c-207"), x, 0);
    await gone(page, "c-207");
    await wrote(page, 1);
    await new Promise((next) => setTimeout(next, 700));
    assert.equal(await row(page, "c-207").count(), 0);
    assert.equal(await notice(page).count(), 0);
    await end(page);
  }
});

test("each kind of row has the steps of its page, and each step has its way back", async () => {
  const page = await start({}, "s-901");
  await unfold(page, "To read");
  const back = { "s-901": "items/s-901/undo", "n-4": "notices/n-4/reopen", "bundle/3": "changesets/cs-" };
  const go = { "s-901": "items/s-901/dismiss", "n-4": "notices/n-4/done", "bundle/3": "brief/bundle-3/skip" };
  let n = 0;
  for (const id of Object.keys(go)) {
    await row(page, id).scrollIntoViewIfNeeded();
    await page.push(row(page, id), 140, 0);
    await gone(page, id);
    await says(page, "Done");
    assert.ok((await wrote(page, ++n)).at(-1).startsWith(go[id]), `${id}: ${page.sent.at(-1)}`);
    await button(page, "Undo").tap();
    await row(page, id).waitFor();
    assert.ok((await wrote(page, ++n)).at(-1).startsWith(back[id]), `${id}: ${page.sent.at(-1)}`);
  }
  // A new person needs a yes or a no, so there is no Done. Later is there.
  await row(page, "p-73").scrollIntoViewIfNeeded();
  await page.push(row(page, "p-73"), 200, 0, { hold: true });
  assert.equal(await lane(page, "p-73"), "Needs your answer");
  await page.lift();
  await page.waitForFunction(() => !document.querySelector("[data-lane]"));
  await page.push(row(page, "p-73"), -140, 0);
  await says(page, "Back tomorrow");
  assert.match((await wrote(page, ++n)).at(-1), /^later p-73 2026-11-17 m-60103$/);
  await button(page, "Undo").tap();
  await row(page, "p-73").waitFor();
  // What another page decides does not move.
  for (const id of ["rules", "j-16", "cs-77"]) assert.equal(await row(page, id).evaluate((e) => e.classList.contains("swipes")), false, id);
  await end(page);
});

test("Undo before the lists were read again: the row comes back to its place, and it is not new", async () => {
  const page = await start({}, "s-901");
  // The brief that Iris reads after Done comes late, so the person presses Undo first.
  let late;
  page.answers.brief = (b) => held(new Promise((go) => (late = () => go(b))));
  await page.push(row(page, "s-901"), 140, 0);
  await says(page, "Done");
  while (!late) await new Promise((next) => setTimeout(next, 20));
  await button(page, "Undo").tap();
  assert.equal((await wrote(page, 2)).length, 2);
  delete page.answers.brief;
  late();
  await row(page, "s-901").waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-k="b:news"]').count(), 0);
  await end(page);
});

test("a notice that another window did already has no Undo here", async () => {
  const page = await start({ "POST notices/n-4/done": { done: "n-4", changed: false } }, "n-4");
  await page.push(row(page, "n-4"), 140, 0);
  await says(page, "Done");
  assert.deepEqual([await button(page, "Undo").count(), await wrote(page, 1)], [0, ["notices/n-4/done"]]);
  await end(page);
});

test("on the desktop no row moves", async () => {
  const page = await at(DESKTOP, engine(), "#/brief");
  await row(page, "c-311").waitFor();
  assert.equal(await page.locator(".list .swipes").count(), 0);
  await end(page);
});
