// Receipts and files (src/ui/records.ts, src/ui/places/Records.svelte, TypePage.svelte, RecordPage.svelte), and "Add to a topic".
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./mount.mjs";
import { DESKTOP, misfits, NOW, PHONE, serve } from "./ui-page.mjs";

const { cell, facts, heading, kindOf, main, short } = await load("/src/ui/records.ts");
const { access } = await load("/src/access.svelte.ts");
const now = new Date("2026-11-17T10:00:00Z");
const issuer = { kind: "sender", address: "trips@air.example" };
const lines = (item) => Object.fromEntries(facts(item, now).map(({ name, lines: all }) => [name, all.join(" | ")]));

test("a time shows on the clock of its place, and a time with no place on the clock of the person", () => {
  access.zone = "Europe/Amsterdam";
  const trip = { type: "booking", title: "Flight to Tokyo", issuer, fields: { kind: "flight", reference: "QX7K2P", start: "2026-12-10T11:05:00+01:00", end: "2026-12-11T00:40:00+09:00" } };
  assert.deepEqual(lines(trip), { Kind: "Flight", "Booking code": "QX7K2P", Starts: "Thu, Dec 10, 11:05 AM", Ends: "Fri, Dec 11, 12:40 AM local time", "Mail from": "trips@air.example" });
  assert.equal(cell(trip, "end", now), "Dec 11");
  const call = { type: "event", title: "Call", issuer, fields: { name: "Call", start: "2026-11-17T23:30:00Z" } };
  assert.equal(lines(call).Starts, "Wed, Nov 18, 12:30 AM");
  assert.equal(cell(call, "start", now), "Nov 18, 12:30 AM");
  assert.equal(cell(trip, "start", now), "Dec 10, 11:05 AM");
  assert.equal(short({ ...call, fields: { start: "2026-11-20T09:00:00+09:00" } }, "start", now), "Nov 20, 9:00 AM local time");
  access.zone = "Not/AZone";
  assert.match(lines(call).Starts, /^\w{3}, Nov 1[78], /);
  access.zone = undefined;
});

test("a field of any shape has words, and an empty one is not there", () => {
  const receipt = { type: "receipt", title: "Receipt: Example Books, 24.50 EUR", issuer, fields: { vendor: "Example Books", amount: { value: "24.50", currency: "EUR" }, date: "2025-11-02", order: "", items: [{ name: "Pen", quantity: 2, amount: { value: "8.00", currency: "EUR" } }, { name: "Book" }] } };
  assert.deepEqual(lines(receipt), { Shop: "Example Books", Amount: "24.50 EUR", Date: "Sun, Nov 2, 2025", Bought: "2 × Pen, 8.00 EUR | Book", "Mail from": "trips@air.example" });
  assert.equal(heading(receipt), "Example Books, 24.50 EUR");
  assert.equal(heading({ type: "receipt", title: "Receipt: " }), "Receipt: ");
  assert.equal(short(receipt, "amount", now), "24.50 EUR");
  assert.equal(short({ ...receipt, fields: { order: "EB-1" } }, "order", now), "Order: EB-1");
  // Property: no value of a field breaks a line, and a field that no table knows has a name too.
  for (const type of ["receipt", "booking", "statement", "ticket", "contract", "event", "other", "constructor", "new_type", undefined])
    for (const value of [null, undefined, "", "2026-13-45", "2026-13-45T99:99:99Z", 0, 7, true, [], [null], [{}], {}, { value: 1 }, "<b>x</b>", "x".repeat(500)]) {
      const item = { type, title: "Title", issuer, fields: { vendor: value, amount: value, date: value, start: value, items: value, parties: value, summary: value, toString: value } };
      assert.equal(typeof main(item), "string");
      assert.ok(kindOf(type).name);
      for (const key of ["vendor", "start", "items", "missing"]) assert.equal(typeof short(item, key, now), "string");
      for (const fact of facts(item)) assert.ok(fact.name && fact.lines.every((line) => typeof line === "string" && line), `${type}: ${JSON.stringify(value)}`);
    }
});

test("the year shows when it is not the year of now where the person is", () => {
  const bill = { type: "invoice", title: "T", issuer, fields: { due: "2027-01-01" } };
  const says = (at) => facts(bill, new Date(at)).find((fact) => fact.lines[0].includes("Jan 1"))?.lines[0];
  access.zone = "Asia/Tokyo";
  assert.equal(says("2026-12-31T23:30:00Z"), "Fri, Jan 1");
  assert.equal(says("2026-12-31T14:30:00Z"), "Fri, Jan 1, 2027");
  access.zone = "America/Los_Angeles";
  assert.equal(says("2027-01-01T07:30:00Z"), "Fri, Jan 1, 2027");
  access.zone = undefined;
});

test("property: a real time shows its day and its clock, and any other text stays as it is", () => {
  // A small generator with a fixed start, so that a failure comes again.
  let seed = 20261225;
  const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const two = (n) => String(n).padStart(2, "0");
  access.zone = "UTC";
  let [real, none] = [0, 0];
  for (let i = 0; i < 4000; i++) {
    const [y, m, d, h, min] = [1990 + pick(60), pick(14), pick(33), pick(26), pick(62)];
    const zone = ["Z", "z", "+01:00", "-07:00", "+05:45", "+14:00", "+1", "", " +01:00"][pick(9)];
    const day = `${y}-${two(m)}-${two(d)}`;
    const value = `${day}T${two(h)}:${two(min)}${["", ":00", ":59.25", ":7"][pick(4)]}${zone}`;
    const isDay = m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
    const isTime = isDay && h < 24 && min < 60 && /^\S+T\d\d:\d\d(:\d\d(\.\d+)?)?(z|[+-]\d\d:\d\d)$/i.test(value);
    const item = { type: "event", title: "T", issuer, fields: { start: value, name: day } };
    const says = lines(item);
    if (isTime) {
      real++;
      assert.ok(says.Starts.includes(` ${d}, `), `${value}: ${says.Starts}`);
      assert.ok(says.Starts.includes(`${h % 12 || 12}:${two(min)} ${h < 12 ? "AM" : "PM"}`), `${value}: ${says.Starts}`);
    } else {
      none++;
      assert.equal(says.Starts, value);
      assert.equal(cell(item, "start", now), value);
    }
    assert.equal(says.Name === day, !isDay, day);
  }
  assert.ok(real > 300 && none > 300, `${real} real, ${none} not`);
  // Property: text of any letters stays, too.
  for (let i = 0; i < 2000; i++) {
    const value = Array.from({ length: 1 + pick(24) }, () => "0123456789-:T.Z+ ü\n"[pick(19)]).join("").trim() || "x";
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) continue;
    assert.equal(cell({ type: "event", title: "T", fields: { start: value } }, "start", now), value);
  }
  access.zone = undefined;
});

const { start: opens } = await serve("ui-records");
const start = (options, page = "") => opens({ ...options, now: NOW }, `#/find/records${page && `/${page}`}`);
const button = (page, name) => page.getByRole("button", { name, exact: true });
const json = (body, code = 200) => ({ status: code, contentType: "application/json", body: JSON.stringify(body) });
const notice = (page, text) => page.locator(".notice", { hasText: text });
const HOLD = 5100;
const added = async (page, topic) => {
  await button(page, "More").click();
  await button(page, "Add to a topic").click();
  if (topic) return button(page, topic).click();
  await page.getByRole("textbox", { name: "Name of a new topic" }).fill("Mine");
  await button(page, "Add").click();
};
const writes = (page) => {
  const sent = [];
  page.on("request", (r) => r.method() === "POST" && sent.push(new URL(r.url()).pathname));
  return sent;
};

test("each type has a row, its table shows more on a press, and the way back keeps them", async () => {
  const page = await start(DESKTOP);
  await page.getByRole("button", { name: /^Receipts/ }).click();
  await page.getByRole("heading", { name: "Receipts", exact: true }).waitFor();
  assert.deepEqual(await page.locator("main thead th").allInnerTexts(), ["Shop", "Date", "Amount", "Order"]);
  const lines = page.locator("main tbody tr");
  assert.equal(await lines.count(), 12);
  // The list knows how many there are only at its end.
  await page.locator("main").getByText("From your mail, newest first", { exact: true }).waitFor();
  await button(page, "Show more").focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length === 35);
  // The button is gone, and the keyboard goes on at the first new thing.
  assert.ok(await lines.nth(12).getByRole("button").evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.getByText("A receipt, from your mail").waitFor();
  assert.equal(await page.locator(".row[aria-current]").innerText().then((t) => t.split("\n")[0]), "Receipts", "The row of the table stays lit.");
  await button(page, "Receipts").click();
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length === 35);
  await page.locator("main").getByText("35 from your mail, newest first").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Show more shows older things, also when many new ones came in", async () => {
  const page = await start(DESKTOP);
  let ids = Array.from({ length: 80 }, (_, i) => `r-2${i}`);
  await page.route("**/api/items?form=record&type=receipt*", async (r) => {
    const q = new URL(r.request().url()).searchParams;
    const from = q.get("before") ? ids.indexOf(q.get("before")) + 1 : 0;
    // As the engine: below a thing that is not there any more, there is nothing.
    if (q.get("before") && !from) return r.fulfill(json({ items: [], next: null }));
    const some = ids.slice(from, from + Number(q.get("limit")));
    const [one] = (await (await r.fetch({ url: r.request().url().replace(/&before=[^&]*/, "") })).json()).items;
    return r.fulfill(json({ items: some.map((id) => ({ ...one, id })), next: from + some.length < ids.length ? some.at(-1) : null }));
  });
  await page.evaluate(() => (location.hash = "#/find/records/type/receipt"));
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length === 12);
  await button(page, "Show more").focus();
  ids = [...Array.from({ length: 900 }, (_, i) => `r-9${i}`), ...ids];
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length === 62);
  await page.locator("main tbody tr").nth(12).locator("button:focus").waitFor();
  // The end of the list: a part of it is from before the new ones came, so the page gives no total.
  await button(page, "Show more").click();
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length === 80);
  await page.locator("main").getByText("From your mail, newest first", { exact: true }).waitFor();
  // The old ones are gone, so nobody knows the place of the last one: the list starts again at the newest thing.
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length === 12);
  ids = Array.from({ length: 2000 }, (_, i) => `r-8${i}`);
  await button(page, "Show more").click();
  await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length === 62);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a possible duplicate says so in the table, also when the older one is on the next page", async () => {
  for (const view of [DESKTOP, PHONE]) {
    const page = await start(view);
    const [one] = (await page.evaluate(() => fetch("/api/items?form=record&type=receipt&limit=1").then((r) => r.json()))).items;
    // r-300 and r-250 are the same as r-200, and r-288 is the same as r-240.
    const twins = { "r-200": ["r-300", "r-250"], "r-240": ["r-288"] };
    const ids = Array.from({ length: 101 }, (_, i) => `r-${300 - i}`);
    await page.route("**/api/items?form=record&type=receipt*", (r) => {
      const q = new URL(r.request().url()).searchParams;
      const from = q.get("before") ? ids.indexOf(q.get("before")) + 1 : 0;
      const some = ids.slice(from, from + Number(q.get("limit")));
      // As the engine: a page names only its own things.
      const duplicates = Object.fromEntries(Object.entries(twins).map(([id, all]) => [id, all.filter((t) => some.includes(t))]).filter(([, all]) => all.length));
      return r.fulfill(json({ items: some.map((id) => ({ ...one, id })), next: from + some.length < ids.length ? some.at(-1) : null, ...(Object.keys(duplicates).length && { duplicates }) }));
    });
    const marked = () => page.locator("main tbody tr", { hasText: "Maybe the same thing again" }).evaluateAll((all) => all.map((row) => row.dataset.k));
    await page.evaluate(() => (location.hash = "#/find/records/type/receipt"));
    await page.waitForFunction(() => document.querySelectorAll("main tbody tr").length === 12);
    assert.deepEqual(await marked(), ["r:r-300"]);
    for (const n of [62, 101]) {
      await button(page, "Show more").click();
      await page.waitForFunction((n) => document.querySelectorAll("main tbody tr").length === n, n);
    }
    assert.deepEqual(await marked(), ["r:r-300", "r:r-288", "r:r-250"]);
    // The button covers its line, so a press on the mark opens the thing.
    const mark = page.locator("main tbody tr small").first();
    await mark.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await mark.boundingBox();
    await page.mouse.click(x + width / 2, y + height / 2);
    await page.waitForFunction(() => location.hash.endsWith("/r-300"));
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("a list from two answers gives no total, because a new thing can come between them", async () => {
  const page = await start(DESKTOP);
  const [one] = (await page.evaluate(() => fetch("/api/items?form=record&type=receipt&limit=1").then((r) => r.json()))).items;
  let ids = Array.from({ length: 210 }, (_, i) => `r-2${i}`);
  let grows = false;
  await page.route("**/api/items?form=record&type=receipt*", (r) => {
    const q = new URL(r.request().url()).searchParams;
    const from = q.get("before") ? ids.indexOf(q.get("before")) + 1 : 0;
    const some = ids.slice(from, from + Number(q.get("limit")));
    const next = from + some.length < ids.length ? some.at(-1) : null;
    if (grows && !from) ids = ["r-9000", ...ids];
    return r.fulfill(json({ items: some.map((id) => ({ ...one, id })), next }));
  });
  const lines = (n) => page.waitForFunction((n) => document.querySelectorAll("main tbody tr").length === n, n);
  await page.evaluate(() => (location.hash = "#/find/records/type/receipt"));
  for (const n of [12, 62, 112, 162, 210]) {
    await lines(n);
    if (n < 210) await button(page, "Show more").click();
  }
  // The way back reads all of them in two answers, and one comes in between.
  await page.evaluate(() => (location.hash = "#/find/records"));
  await page.locator("article h1", { hasText: "Receipts" }).waitFor({ state: "detached" });
  grows = true;
  const last = page.waitForResponse((r) => r.url().includes("before="));
  await page.evaluate(() => (location.hash = "#/find/records/type/receipt"));
  await last;
  await lines(210);
  await page.locator("main").getByText("From your mail, newest first", { exact: true }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the table is two lines for each thing on the phone, and each one opens in full", async () => {
  const page = await start({ ...PHONE, viewport: { width: 320, height: 568 } }, "type/contract");
  const line = page.locator("main tbody tr").first();
  await line.waitFor();
  assert.deepEqual((await line.innerText()).split(/\s*[\n\t]\s*/).filter(Boolean), ["Office lease", "Starts: Jan 1, 2027", "Ends: Dec 31, 2029", "Between: Harbor Offices, You"]);
  await page.evaluate(() => (location.hash = "#/find/records/type/other"));
  await page.getByRole("heading", { name: "Files", exact: true }).waitFor();
  assert.deepEqual((await line.innerText()).split(/\s*[\n\t]\s*/).filter(Boolean), ["Warranty of your bike", "The frame has a warranty of 10 years, until August 2036."]);
  // The button covers its row, so `misfits` cannot measure it here.
  assert.deepEqual((await misfits(page)).filter((bad) => !bad.startsWith('"Warranty')), []);
  assert.ok((await line.boundingBox()).height >= 44);
  await page.goBack();
  await page.getByRole("heading", { name: "Contracts", exact: true }).waitFor();
  const box = await line.boundingBox();
  assert.ok(box.height >= 44);
  // The whole line is the target.
  await page.mouse.click(box.x + box.width - 4, box.y + box.height - 4);
  await page.getByRole("heading", { name: "Office lease" }).waitFor();
  assert.deepEqual(await misfits(page), []);
  await page.getByRole("button", { name: "Read it" }).click();
  await page.waitForFunction(() => /\/m-\d+$/.test(location.hash));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a thing shows each mail that it comes from, with the words that say it", async () => {
  const sources = [
    { message: "m-55210", thread: "t-8700", role: "origin", quote: "Your flight leaves at 11:05." },
    { message: "m-55211", thread: "t-8700", role: "update", quote: "Your flight leaves at 12:40 now." },
    { message: "m-55380", thread: "t-8701", role: "evidence" },
  ];
  let some = sources;
  const page = await opens({ ...PHONE, viewport: { width: 320, height: 568 } });
  await page.route("**/api/items/r-1202", async (r) => r.fulfill(json({ ...(await (await r.fetch()).json()), sources: some })));
  await page.evaluate(() => (location.hash = "#/find/records/r-1202"));
  const mails = page.locator("article section", { hasText: "From your mail" }).getByRole("button");
  await mails.first().waitFor();
  const said = (await mails.allInnerTexts()).map((text) => text.split(/\s*\n\s*/).filter(Boolean));
  assert.deepEqual(said, [["The mail that it comes from", "“Your flight leaves at 11:05.”"], ["A later mail changed it", "“Your flight leaves at 12:40 now.”"], ["Another mail about it"]]);
  assert.equal(await button(page, "Read it").count(), 0);
  assert.deepEqual(await misfits(page), []);
  await mails.nth(1).click();
  await page.waitForFunction(() => location.hash.endsWith("/m-55211"));
  // One mail with no quote has only the way to it.
  some = [sources[2]];
  await page.evaluate(() => (location.hash = "#/find/records"));
  await page.reload();
  await page.evaluate(() => (location.hash = "#/find/records/r-1202"));
  await button(page, "Read it").waitFor();
  assert.equal(await mails.count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an empty list, a list that does not come and a page that fails have their own words", async () => {
  const page = await opens(PHONE);
  let code = 500;
  await page.route("**/api/records", (r) => r.fulfill(json(code === 200 ? {} : { error: "The disk is full." }, code)));
  await page.evaluate(() => (location.hash = "#/find/records"));
  await page.getByText("Iris cannot show your receipts and files now. The disk is full.").waitFor();
  code = 200;
  await button(page, "Try again").click();
  await page.getByText("There is nothing here yet.").waitFor();
  // A type with one thing has its count, too.
  await page.route("**/api/records", (r) => r.fulfill(json({ receipt: 1 })));
  await page.reload();
  await page.locator(".row", { hasText: /1\. Newest: \w/ }).waitFor();
  await page.evaluate(() => (location.hash = "#/find/records/r-404"));
  await page.getByRole("heading", { name: "Iris does not have this thing." }).waitFor();
  await page.close();
});

test("a thing goes into a topic, and Undo takes it out", async () => {
  const page = await start(PHONE, "r-2042");
  await button(page, "More").click();
  await button(page, "Add to a topic").click();
  assert.deepEqual(await misfits(page), []);
  assert.ok(await button(page, "Tokyo trip").evaluate((el) => el === document.activeElement), "The keyboard goes on in the second menu.");
  await button(page, "Tokyo trip").click();
  await notice(page, "Added to “Tokyo trip”").waitFor();
  const topic = page.locator("aside").getByRole("button", { name: "Tokyo trip" });
  await topic.waitFor();
  assert.equal(await button(page, "More").count(), 0, "A thing is in one topic at most.");
  await notice(page, "Added to").getByRole("button", { name: "Undo" }).click();
  await notice(page, "Taken out of “Tokyo trip”").waitFor();
  await button(page, "More").waitFor();
  assert.equal(await topic.count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the page shows the topic of now, also when nothing can be read after the step", async () => {
  const page = await start(DESKTOP, "r-2041");
  await button(page, "More").waitFor();
  const topic = page.locator("aside").getByRole("button", { name: "Tokyo trip" });
  await page.route("**/api/items/**", (r) => r.fulfill(json({ error: "The disk is full." }, 500)));
  await added(page, "Tokyo trip");
  await topic.waitFor();
  await notice(page, "Added to").getByRole("button", { name: "Undo" }).click();
  await notice(page, "Taken out of “Tokyo trip”").waitFor();
  assert.equal(await topic.count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the step is there only when the engine says that the thing can join, and a read that failed goes again", async () => {
  const page = await opens(DESKTOP);
  await page.clock.install();
  let fails = true;
  await page.route("**/api/items/*/joinable", (r) => (fails ? r.fulfill(json({ error: "The disk is full." }, 500)) : r.continue()));
  await page.evaluate(() => (location.hash = "#/find/records/r-2002"));
  await page.locator("article h1").waitFor();
  await page.clock.runFor(1000);
  assert.equal(await button(page, "More").count(), 0);
  fails = false;
  await page.clock.runFor(10_000);
  await button(page, "More").waitFor();
  // Another tab puts it into a topic and takes it out again.
  let joinable = false;
  await page.unroute("**/api/items/*/joinable");
  await page.route("**/api/items/r-2002/joinable", (r) => r.fulfill(json({ joinable })));
  await page.clock.runFor(60_000);
  await page.waitForLoadState("networkidle");
  await button(page, "More").waitFor({ state: "detached" });
  joinable = true;
  await page.clock.runFor(60_000);
  await button(page, "More").waitFor();
  // This one is in a topic that Iris suggests.
  await page.evaluate(() => (location.hash = "#/find/records/r-1201"));
  await page.getByRole("heading", { name: /Example Books/ }).waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(await button(page, "More").count(), 0);
  await page.close();
});

test("a new topic needs a name, and waits 5 seconds for an Undo that sends nothing", async () => {
  const page = await start(DESKTOP, "r-2043");
  await button(page, "More").waitFor();
  await page.clock.install();
  const sent = writes(page);
  await button(page, "More").click();
  await button(page, "Add to a topic").click();
  await button(page, "Add").click();
  await page.getByRole("alert").getByText("A topic needs a name.").waitFor();
  const name = page.getByRole("textbox", { name: "Name of a new topic" });
  await name.fill(" Team ");
  await name.press("Enter");
  await notice(page, "Added to “Team”").waitFor();
  assert.equal(await button(page, "More").count(), 0, "A thing is in one topic at most.");
  await notice(page, "Added to").getByRole("button", { name: "Undo" }).click();
  await button(page, "More").waitFor();
  await page.clock.runFor(HOLD);
  assert.deepEqual(sent, []);
  // With no Undo it goes out, also when the person left. Then a notice with no Undo says that the engine has it, although the pointer is on the old one.
  await added(page);
  await notice(page, "Added to “Mine”").hover();
  await page.evaluate(() => (location.hash = "#/find/records/r-2042"));
  await page.clock.runFor(HOLD);
  await page.waitForFunction(() => document.querySelector(".notice") && !/Undo/.test(document.querySelector(".notice").innerText));
  assert.match(await notice(page, "Added to “Mine”").innerText(), /Team day/);
  await page.evaluate(() => (location.hash = "#/find/records/r-2043"));
  await page.locator("aside").getByRole("button", { name: "Mine" }).waitFor();
  assert.deepEqual(sent, ["/api/matters"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a lost answer that the engine did is a success with no Undo, and an Undo that the engine refuses says why", async () => {
  const page = await start(DESKTOP, "r-2044");
  // "lost": the engine did it, or another tab did the same in the meantime. Nobody can know which.
  let how = "lost";
  await page.route("**/api/matters/g-4/edit", async (r) =>
    how === "lost" ? (await r.fetch(), r.abort()) : how === "good" ? r.fallback() : r.fulfill(json({ error: "This topic is full." }, 409)));
  await added(page, "Tokyo trip");
  await notice(page, "Added to “Tokyo trip”").waitFor();
  assert.equal(await notice(page, "Added to").getByRole("button", { name: "Undo" }).count(), 0);
  how = "good";
  await page.evaluate(() => (location.hash = "#/find/records/r-2008"));
  await page.locator("aside").getByRole("button", { name: "Tokyo trip" }).waitFor({ state: "detached" });
  await added(page, "Tokyo trip");
  const back = notice(page, "Added to").getByRole("button", { name: "Undo" });
  await back.waitFor();
  how = "refused";
  await back.click();
  await page.getByText("This topic is full.").waitFor();
  await page.locator("aside").getByRole("button", { name: "Tokyo trip" }).waitFor();
  await page.close();
});

test("after an error of the engine, the thing itself says if the change is there", async () => {
  const page = await start(DESKTOP, "r-2009");
  const sent = writes(page);
  let did = true;
  await page.route("**/api/matters/g-4/edit", async (r) => (did && (await r.fetch()), r.fulfill(json({ error: "The disk is full." }, 500))));
  await added(page, "Tokyo trip");
  await notice(page, "Added to “Tokyo trip”").waitFor();
  assert.equal(await notice(page, "The disk is full.").count(), 0);
  did = false;
  await page.evaluate(() => (location.hash = "#/find/records/r-2010"));
  await page.locator("aside").getByRole("button", { name: "Tokyo trip" }).waitFor({ state: "detached" });
  await added(page, "Tokyo trip");
  await notice(page, "The disk is full.").getByRole("button", { name: "Try again" }).waitFor();
  assert.equal(sent.length, 2);
  await page.close();
});

test("the first read after a lost answer is enough to know how the change ended", async () => {
  const page = await start(DESKTOP, "r-2011");
  await button(page, "More").waitFor();
  const sent = writes(page);
  let reads = 0;
  await page.route("**/api/matters/g-4/edit", async (r) => (await r.fetch(), r.abort()));
  await page.route("**/api/items/r-2011", (r) => (sent.length && ++reads > 1 ? r.abort() : r.fallback()));
  await added(page, "Tokyo trip");
  await notice(page, "Added to “Tokyo trip”").waitFor();
  assert.equal(await notice(page, "Iris does not know").count(), 0);
  await page.close();
});

test("a step that the engine refused is no success, also when another tab did the same before", async () => {
  const page = await start(DESKTOP, "r-2003");
  await page.route("**/api/matters/g-4/edit", async (r) => (await r.fetch(), r.fulfill(json({ error: "An item to add is in a matter." }, 409))));
  await added(page, "Tokyo trip");
  const no = notice(page, "An item to add is in a matter.");
  await no.waitFor();
  assert.equal(await notice(page, "Added to").count(), 0);
  // The page shows the topic of now.
  await page.locator("aside").getByRole("button", { name: "Tokyo trip" }).waitFor();
  await page.close();
});

test("while nobody knows if the engine did it, a press reads and does not write again", async () => {
  const page = await start(DESKTOP, "r-2040");
  await page.locator("article h1").waitFor();
  await button(page, "More").waitFor();
  const sent = writes(page);
  let down = true;
  await page.route("**/api/matters", async (r) => (r.request().method() === "POST" ? (await r.fetch(), r.abort()) : r.fallback()));
  await page.route("**/api/items/r-2040", (r) => (down && sent.length ? r.abort() : r.fallback()));
  await page.clock.install();
  await added(page);
  await notice(page, "Added to").waitFor();
  await page.clock.runFor(HOLD);
  const unknown = notice(page, "Iris does not know if it made this topic.");
  await unknown.getByRole("button", { name: "Look again" }).click();
  await unknown.getByRole("button", { name: "Look again" }).waitFor();
  assert.equal(sent.length, 1);
  down = false;
  await unknown.getByRole("button", { name: "Look again" }).click();
  await notice(page, "Added to “Mine”").waitFor();
  // The topic is there now, and its own page can take it away: no Undo here.
  assert.equal(await notice(page, "Added to “Mine”").getByRole("button", { name: "Undo" }).count(), 0);
  assert.equal(sent.length, 1);
  await page.close();
});

test("no second change goes out while nobody knows the end of the first, also from a page that opens again", async () => {
  for (const [id, topic] of [["r-2005"], ["r-2006", "Tokyo trip"]]) {
    const page = await start(DESKTOP, id);
    await button(page, "More").waitFor();
    const sent = writes(page);
    let down = true;
    // The engine does it, and the answer gets lost. The thing does not come, but the engine still says that it can join a topic.
    await page.route("**/api/matters{,/g-4/edit}", async (r) => (r.request().method() === "POST" ? (await r.fetch(), r.abort()) : r.fallback()));
    await page.route(`**/api/items/${id}`, (r) => (down && sent.length ? r.abort() : r.fallback()));
    await page.route(`**/api/items/${id}/joinable`, (r) => r.fulfill(json({ joinable: true })));
    await page.clock.install();
    await added(page, topic);
    if (!topic) await page.clock.runFor(HOLD);
    const unknown = notice(page, "Iris does not know if it");
    await unknown.waitFor();
    assert.equal(await button(page, "More").count(), 0);
    // One time the person closes the notice, and one time it stays.
    if (topic) await unknown.getByRole("button", { name: "Close" }).click();
    await page.evaluate(() => (location.hash = "#/find/records/r-2007"));
    await button(page, "More").waitFor();
    await page.evaluate((to) => (location.hash = `#/find/records/${to}`), id);
    await page.locator("article h1").waitFor();
    await page.clock.runFor(15_000);
    assert.deepEqual([await button(page, "More").count(), await unknown.count(), sent.length], [0, topic ? 0 : 1, 1]);
    // The page looks by itself, also with no notice.
    down = false;
    // In small steps: the new notice stays for 4 seconds, and one long step can go past its end.
    for (let i = 0; i < 12 && !(await notice(page, "Added to").count()); i++) await page.clock.runFor(1000);
    await notice(page, "Added to").waitFor();
    await page.locator("aside").getByRole("button", { name: topic ?? "Mine" }).waitFor();
    assert.equal(sent.length, 1);
    // The old notice does not come back behind the new one.
    assert.equal(await notice(page, "Added to").getByRole("button", { name: "Undo" }).count(), 0);
    await notice(page, "Added to").getByRole("button", { name: "Close" }).click();
    await notice(page, "Added to").waitFor({ state: "detached" });
    assert.equal(await page.locator(".notice").count(), 0);
    await page.close();
  }
});

test("a write that did not arrive says so and can go again, and two topics can have one name", async () => {
  const page = await start(DESKTOP, "r-2001");
  await page.route("**/api/matters", async (r) => {
    const list = await (await r.fetch()).json();
    return r.fulfill(json({ ...list, confirmed: [...list.confirmed, { ...list.confirmed[0], id: "g-801", title: "Twin" }, { ...list.confirmed[0], id: "g-802", title: "Twin" }] }));
  });
  let lost = true;
  await page.route("**/api/matters/g-4/edit", (r) => (lost ? r.abort() : r.fallback()));
  await added(page, "Tokyo trip");
  assert.deepEqual(page.errors, []);
  const no = notice(page, "Iris did not save this.");
  // The press does not wait for its request. The notice comes after the engine lost that request.
  await no.waitFor();
  lost = false;
  await no.getByRole("button", { name: "Try again" }).click();
  await notice(page, "Added to “Tokyo trip”").waitFor();
  await page.close();
});
