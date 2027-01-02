// The page of something to read (Read.svelte) and of a bundle (Bundle.svelte), in a browser on the fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, held, misfits, NEVER, PHONE, serve } from "./ui-page.mjs";

const { at } = await serve("read");
const MAIL = "#/brief/f-5001";
const BUNDLE = "#/brief/bundle/3";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const text = (page) => page.locator("article.page").innerText();
const lines = (page) => page.locator("article.page li");
const steps = (page) => page.locator(".answers .btn, .dock .btn").allInnerTexts();
/** An engine with a bundle of `items`, newest first. It skips and gives back as the engine does. */
function engine(items) {
  let made = 0;
  const undo = () => (items.some((i) => i.status === "skipped") ? `cs-${69 + made}` : null);
  const waits = () => items.filter((i) => i.status !== "skipped");
  const letters = () => waits().filter((i) => i.form === "feed");
  // One Done takes the newest 1,000 (`BUNDLE_DONE` of the engine).
  const takes = () => letters().slice(0, 1000).map((i) => i.id.slice(2)).join();
  const part = (_, query) => {
    const limit = Number(query.get("limit"));
    const from = Number(query.get("after") ?? 0);
    const all = waits();
    return { count: all.length, items: all.slice(from, from + limit), next: all.length > from + limit ? String(from + limit) : null, bundle: { name: "Shop news", takes: takes(), undo: undo() } };
  };
  const skip = (_, { takes }) => {
    const seen = letters().filter((i) => takes.split(",").includes(i.id.slice(2)));
    if (!seen.length) return { changeset: null };
    for (const i of seen) i.status = "skipped";
    return { changeset: `cs-${69 + ++made}` };
  };
  const back = () => {
    for (const i of items) if (i.status === "skipped") i.status = "new";
    return {};
  };
  return {
    brief: (b) => ({ ...b, bundles: waits().length ? [{ rule: 3, name: "Shop news", count: waits().length, takes: takes(), items: waits().slice(0, 20) }] : [] }),
    "brief/bundle-3": part,
    "POST brief/bundle-3/skip": skip,
    "POST changesets/cs-70/unskip": back,
  };
}
const letter = (n, over = {}) => ({ id: `f-${n}`, form: "feed", status: "new", title: `Letter ${n}`, published: "2026-11-15T06:00:00Z", publisher: { kind: "sender", name: `Shop ${n}`, address: "news@shop.example" }, sources: [], ...over });
const letters = (count) => Array.from({ length: count }, (_, i) => letter(1000 + count - i));

for (const [name, size] of [["desktop", DESKTOP], ["phone", PHONE]]) {
  test(`${name}: something to read, Done and Undo`, async () => {
    const page = await at(size, { "senders/p-50": { items: [], letters: [letter(9), letter(8), letter(7), letter(5001)] } }, MAIL);
    await page.getByRole("heading", { name: "This week in mail standards" }).waitFor();
    assert.match(await text(page), /Mail Weekly, Yesterday[^]*This is a fixture message[^]*More from this sender\s+Letter 9[^]*Letter 8[^]*Letter 7/);
    assert.doesNotMatch(await text(page), /Letter 5001/);
    assert.equal(await page.locator("article.page mark").count(), 0);
    assert.deepEqual(await steps(page), ["Done"]);
    assert.deepEqual(await misfits(page), []);
    await button(page, "Done").click();
    await page.getByText("You marked this as done").waitFor();
    await button(page, "Undo").click();
    await button(page, "Done").waitFor();
    assert.deepEqual(page.sent.map(([path]) => path), ["items/f-5001/skip", "items/f-5001/undo"]);
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test(`${name}: a bundle shows the newest, then all, and Done takes all of them`, async () => {
    const page = await at(size, engine(letters(14)), BUNDLE);
    await page.getByRole("heading", { name: "Shop news" }).waitFor();
    assert.equal(await lines(page).count(), 6);
    assert.deepEqual([await misfits(page), page.asked["brief/bundle-3"]], [[], 1]);
    await button(page, "Show all 14").click();
    await page.waitForFunction(() => document.querySelectorAll("article.page li").length === 14);
    await button(page, "Done with all").click();
    await page.getByText("You find them in Activity.").waitFor();
    assert.equal(await lines(page).count(), 0);
    await button(page, "Undo").click();
    await button(page, "Done with all").waitFor();
    await lines(page).first().waitFor();
    assert.deepEqual(page.sent, [["brief/bundle-3/skip", { takes: "1014,1013,1012,1011,1010,1009,1008,1007,1006,1005,1004,1003,1002,1001" }], ["changesets/cs-70/unskip", {}]]);
    assert.deepEqual([await misfits(page), page.errors], [[], []]);
    await page.close();
  });
}

test("the rule of a bundle opens in Settings, where the rules are", async () => {
  const page = await at(DESKTOP, {}, BUNDLE);
  await page.locator("article.page").getByRole("button", { name: "More", exact: true }).first().click();
  await page.getByText("See the rule").click();
  await page.waitForURL(/#\/settings\/rule\/3$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a mail of the bundle opens, and the way back leads to the bundle", async () => {
  const page = await at(PHONE, {}, BUNDLE);
  await lines(page).first().getByRole("button").click();
  await page.getByRole("heading", { name: "This week in mail standards" }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "Bundle the feed" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a thing that wants an answer stays in the bundle, and so does a mail that comes after Done", async () => {
  const items = [letter(12), { id: "s-11", form: "signal", status: "active", title: "Your order is late", created: "2026-11-15T06:00:00Z", issuer: { kind: "sender", name: "Paper Mill" }, sources: [] }, letter(10)];
  const page = await at(DESKTOP, engine(items), BUNDLE);
  await button(page, "Done with all").click();
  await page.getByText("What is below still waits for you.").waitFor();
  assert.equal(await lines(page).count(), 1);
  assert.match(await lines(page).innerText(), /Paper Mill[^]*Your order is late/);
  items.unshift(letter(13));
  await page.clock.runFor(61_000);
  await page.getByText("Letter 13").waitFor();
  // Undo is there as long as the page is open, and Done is there for the new mail. On the next visit, the new mail comes first.
  await button(page, "Undo").waitFor();
  await button(page, "Done with all").waitFor();
  await page.evaluate(() => (location.hash = "#/brief/f-5001"));
  await page.getByRole("heading", { name: "This week in mail standards" }).waitFor();
  await page.evaluate(() => (location.hash = "#/brief/bundle/3"));
  await button(page, "Done with all").waitFor();
  assert.equal(await page.getByText("You marked these as done").count(), 0);
  // The way back of the last Done stays, under the new things.
  await page.getByText("You marked older things here as done.").waitFor();
  await button(page, "Undo").click();
  await page.getByText("Letter 12").waitFor();
  await page.getByText("You marked older things here as done.").waitFor({ state: "detached" });
  assert.equal(await lines(page).count(), 4);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a mail that comes after Done can be done on the same visit", async () => {
  const items = [letter(12), letter(11)];
  const page = await at(PHONE, engine(items), BUNDLE);
  await button(page, "Done with all").click();
  await button(page, "Undo").waitFor();
  items.unshift(letter(13));
  await page.clock.runFor(61_000);
  await page.getByText("Letter 13").waitFor();
  await button(page, "Done").click();
  await page.getByText("You find them in Activity.").waitFor();
  assert.deepEqual([items.every((i) => i.status === "skipped"), page.sent.map(([, body]) => body)], [true, [{ takes: "12,11" }, { takes: "13" }]]);
  await page.close();
});

test("Done of a bundle is there when only the things that are not on the page yet are something to read", async () => {
  const alert = (n) => ({ id: `s-${n}`, form: "signal", status: "active", title: `Alert ${n}`, created: "2026-11-15T06:00:00Z", issuer: { kind: "sender", name: "Paper Mill" }, sources: [] });
  const alerts = [20, 19, 18, 17, 16, 15, 14].map(alert);
  const page = await at(PHONE, engine([...alerts, letter(10)]), BUNDLE);
  assert.doesNotMatch(await text(page), /Letter 10/);
  await button(page, "Done with all").click();
  await page.getByText("What is below still waits for you.").waitFor();
  await button(page, "Undo").click();
  await button(page, "Done with all").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
  // Nothing there is something to read, so each thing wants an answer of its own, and the page offers no Done.
  const none = await at(PHONE, engine(alerts), BUNDLE);
  await lines(none).nth(5).waitFor();
  assert.equal(await button(none, "Done with all").count(), 0);
  await button(none, "Show all 7").click();
  await lines(none).nth(6).waitFor();
  assert.equal(await button(none, "Done with all").count(), 0);
  await none.close();
});

test("the page of a letter does not wait for the other letters of its sender", async () => {
  const page = await at(DESKTOP, { "senders/p-50": NEVER }, MAIL);
  await button(page, "Done").waitFor();
  await page.getByText("This is a fixture message").first().waitFor();
  assert.equal(await page.getByText("More from this sender").count(), 0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
});

test("something to read that a rule or an agent marked as done does not say that you did it", async () => {
  const page = await at(DESKTOP, { "items/f-5001": (i) => ({ ...i, status: "skipped" }) }, MAIL);
  await page.getByText("This is done").waitFor();
  assert.doesNotMatch(await text(page), /You marked/);
  await page.close();
});

test("something to read from a dangerous mail: the page has the address of the sender, and nowhere the name", async () => {
  const from = { name: "Mail Weekly", address: "weekly@mai1.example" };
  const page = await at(DESKTOP, { "items/f-5001": (i) => ({ ...i, title: "Mail Weekly, issue 12", publisher: { ...i.publisher, ...from } }), "messages/m-55100": (m) => ({ ...m, from, holds: ["spoof"], hostile: ["spoof"] }) }, MAIL);
  await page.getByText("Do not trust this mail").waitFor();
  assert.match(await text(page), /weekly@mai1\.example, Yesterday/);
  await page.getByRole("heading", { name: "Something to read", exact: true }).waitFor();
  assert.deepEqual((await text(page)).split("\n").filter((line) => line.includes("Mail Weekly") && !line.includes("Calls itself")), []);
  await page.close();
  // The page cannot know that a mail is dangerous when it does not load.
  const lost = await at(DESKTOP, { "items/f-5001": (i) => ({ ...i, title: "Mail Weekly, issue 12", publisher: { ...i.publisher, ...from } }), "messages/m-55100": 503 }, MAIL);
  await lost.getByRole("heading", { name: "Something to read", exact: true }).waitFor();
  assert.doesNotMatch(await text(lost), /Mail Weekly/);
  await lost.close();
});

test("a rule puts an older thing in the bundle after the page: Done leaves it, and the page shows it", async () => {
  const items = letters(3);
  const page = await at(DESKTOP, engine(items), BUNDLE);
  await button(page, "Done with all").waitFor();
  items.push(letter(7));
  await button(page, "Done with all").click();
  await page.getByText("What is below still waits for you.").waitFor();
  await page.getByText("Letter 7").waitFor();
  assert.deepEqual(items.map((i) => i.status), ["skipped", "skipped", "skipped", "new"]);
  // The words come at the press, before the engine has the write.
  const answer = page.waitForResponse((r) => r.request().method() === "POST");
  await button(page, "Done").click();
  await answer;
  await page.getByText("You find them in Activity.").waitFor();
  assert.ok(items.every((i) => i.status === "skipped"));
  await page.close();
});

test("a letter that came during a read stays: Done takes what the bundle had at the press", async () => {
  let open;
  const shut = held(new Promise((next) => (open = next)));
  const items = letters(3);
  const answers = engine(items);
  let reads = 0;
  const page = await at(DESKTOP, { ...answers, "brief/bundle-3": async (...a) => (reads++ && (await shut), answers["brief/bundle-3"](...a)) }, BUNDLE);
  await button(page, "Done with all").waitFor();
  await page.clock.runFor(61_000);
  for (let i = 0; i < 100 && reads < 2; i++) await new Promise((next) => setTimeout(next, 20));
  await button(page, "Done with all").click();
  items.unshift(letter(2000));
  open();
  await page.getByText("What is below still waits for you.").waitFor();
  await page.getByText("Letter 2000").waitFor();
  assert.deepEqual([page.sent[0][1], items[0].status], [{ takes: "1003,1002,1001" }, "new"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a bundle with more than 1,000 letters: the button does not say all, and the others stay with a Done of their own", async () => {
  const items = letters(1003);
  const page = await at(PHONE, engine(items), BUNDLE);
  await button(page, "Done with the newest").click();
  await page.getByText("What is below still waits for you.").waitFor();
  await page.getByText("Letter 1003").waitFor();
  assert.equal(await lines(page).count(), 3);
  assert.deepEqual([await misfits(page), items.filter((i) => i.status === "new").length], [[], 3]);
  await button(page, "Done with all").click();
  await page.getByText("You find them in Activity.").waitFor();
  assert.ok(items.every((i) => i.status === "skipped"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an answer that fails brings the bundle back, and the page says why", async () => {
  const page = await at(PHONE, { ...engine(letters(3)), "POST brief/bundle-3/skip": 500 }, BUNDLE);
  await button(page, "Done with all").click();
  await page.getByRole("alert").getByText("The store is busy.").waitFor();
  assert.equal(await lines(page).count(), 3);
  await button(page, "Done with all").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the engine did it and the next read fails: Undo is there all the same", async () => {
  const answers = engine(letters(3));
  const page = await at(PHONE, answers, BUNDLE);
  await button(page, "Done with all").waitFor();
  page.answers = { ...answers, "brief/bundle-3": 503 };
  await button(page, "Done with all").click();
  await page.getByText("Iris has your answer, but it could not read this again.").waitFor();
  await button(page, "Undo").click();
  await page.getByText("Iris took your answer back, but it could not read this again.").waitFor();
  assert.equal(await lines(page).count(), 3);
  assert.match(page.sent.at(-1)[0], /^changesets\/cs-\d+\/unskip$/);
  await button(page, "Done with all").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the engine took Done back and the next read fails: the page does not say that the bundle is empty", async () => {
  const answers = engine(letters(3));
  const page = await at(PHONE, answers, BUNDLE);
  await button(page, "Done with all").click();
  await button(page, "Undo").waitFor();
  await page.getByText("You find them in Activity.").waitFor();
  page.answers = { ...answers, "brief/bundle-3": 503 };
  await button(page, "Undo").click();
  await page.getByText("Iris took your answer back, but it could not read this again.").waitFor();
  assert.equal(await page.getByText("New mail that your rule puts here").count(), 0);
  page.answers = answers;
  await page.clock.runFor(61_000);
  await lines(page).nth(2).waitFor();
  await button(page, "Done with all").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an answer that fails is not the answer of before: the new thing stays, with its Done", async () => {
  const items = letters(3);
  const answers = engine(items);
  const page = await at(DESKTOP, answers, BUNDLE);
  await button(page, "Done with all").click();
  await button(page, "Undo").waitFor();
  items.unshift(letter(2000));
  await page.reload();
  page.answers = { ...answers, "POST brief/bundle-3/skip": 500 };
  await button(page, "Done").click();
  await page.getByRole("alert").getByText("The store is busy.").waitFor();
  await page.getByText("Letter 2000").waitFor();
  assert.equal(await page.getByText("You marked these as done").count(), 0);
  await button(page, "Done").waitFor();
  // The engine changed nothing, because the thing went away: Iris does not say that it is done.
  page.answers = { ...answers, "POST brief/bundle-3/skip": { changeset: null } };
  await button(page, "Done").click();
  await page.getByRole("alert").getByText("Iris marked nothing as done").waitFor();
  assert.equal(await page.getByText("You marked these as done").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a bundle with nothing in it, and one that Iris does not have", async () => {
  const page = await at(PHONE, engine([]), BUNDLE);
  await page.getByRole("heading", { name: "Shop news" }).waitFor();
  await page.getByText("New mail that your rule puts here comes to your brief.").waitFor();
  assert.equal(await button(page, "Done with all").count(), 0);
  await page.evaluate(() => (location.hash = "#/brief/bundle/99"));
  await page.getByText("Iris does not have this bundle.").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the way back of a bundle is there after a reload, and it goes when the engine refuses it", async () => {
  const answers = engine(letters(3));
  const page = await at(DESKTOP, answers, BUNDLE);
  await button(page, "Done with all").click();
  await button(page, "Undo").waitFor();
  await page.reload();
  await button(page, "Undo").click();
  await button(page, "Done with all").click();
  await button(page, "Undo").waitFor();
  // Something changed since then, so the engine has no way back any more.
  const part = answers["brief/bundle-3"];
  page.answers = { ...answers, "POST changesets/cs-71/unskip": 409, "brief/bundle-3": (...a) => ({ ...part(...a), bundle: { ...part(...a).bundle, undo: null } }) };
  await button(page, "Undo").click();
  await page.getByRole("alert").waitFor();
  await page.getByText("New mail that your rule puts here comes to your brief.").waitFor();
  assert.equal(await button(page, "Undo").count(), 0);
  assert.deepEqual(page.sent.map(([path]) => path), ["brief/bundle-3/skip", "changesets/cs-70/unskip", "brief/bundle-3/skip", "changesets/cs-71/unskip"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a long bundle comes in parts, only as the person asks, and the pages fit a very small phone", async () => {
  const small = { ...PHONE, viewport: { width: 320, height: 300 } };
  const items = letters(230);
  const page = await at(small, engine(items), BUNDLE);
  for (const count of [56, 106, 156, 206]) {
    await button(page, "Show more").click();
    await lines(page).nth(count - 1).waitFor();
    assert.equal(await lines(page).count(), count);
  }
  // A long list is as new as a short one.
  items.unshift(letter(2000));
  await page.clock.runFor(61_000);
  await page.getByText("Letter 2000").waitFor();
  assert.equal(await lines(page).count(), 206);
  await button(page, "Show all 231").press("Enter");
  await lines(page).nth(230).waitFor();
  await button(page, "Show all 231").waitFor({ state: "detached" });
  // The keyboard goes on where the new things begin.
  assert.equal(await lines(page).nth(206).getByRole("button").evaluate((b) => b === document.activeElement), true);
  assert.deepEqual(await misfits(page), []);
  await page.close();
  const mail = await at(small, {}, MAIL);
  await mail.locator(".dock .btn").first().waitFor();
  assert.deepEqual(await misfits(mail), []);
  await mail.close();
});
