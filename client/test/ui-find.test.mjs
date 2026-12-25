// Find in the new look: what a text means, the rows of its results, and the view in headless
// Chromium (docs/specs/2026-12-25-new-look.md, "Find").
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { dayWord, isQuestion, lately, mailRow, newest, topics, wanted, watchFor, watchHint, watchRow } = await load("/src/ui/find.ts");
const { factDay } = await load("/src/ui/say.ts");
const { access } = await load("/src/access.svelte.ts");
access.zone = "Europe/London";
const NOW = new Date("2026-11-17T09:41:00Z");
const { start } = await serve("ui-find");

test("a question is a question, and all other words are a search", () => {
  for (const text of ["When does my flight leave?", "who booked the hotel", "contract?", "Did Dana sign ", "  is it paid", "When's my flight", "who’s Dana", "can't Dana come", "didn’t it come", "Could Dana attend", "should I pay", "has it arrived", "Whose turn is it"]) assert.ok(isQuestion(text), text);
  // Each word that starts a question says nothing about the mail.
  for (const start of "when what where who whose whom how why which did does do is are am can could was were will would shall should has have had".split(" ")) {
    assert.ok(isQuestion(`${start} visa`), start);
    assert.equal(wanted(`${start} visa`), "visa", start);
  }
  for (const text of ["flight", "whenever", "Will", "from:dana", "island trip", "", "?!x"]) assert.ok(!isQuestion(text), text);
});

test("the search of a question has only the words that say what it is about", () => {
  for (const [text, words] of [
    ["When does my flight leave?", "flight leave"],
    ["Who are you?", ""],
    // Not a question: the space at the end says that the word is complete.
    ["flight ", "flight "],
    ["the contract", "the contract"],
    // The person wrote the filters or the quotes on purpose.
    ['did "my flight" leave?', '"my flight" leave'],
    ["what from:dana?", "from:dana"],
    ["When did I get mail after:2026-01-31?", "after:2026-01-31"],
    ['Where is the form from:"Dana Whitfield"?', 'form from:"Dana Whitfield"'],
    ['from:dana "what is this?"', 'from:dana "what is this?"'],
    ["When's my flight?", "flight"],
    ["What’s in Dana's contract?", "Dana contract"],
    ["Why don't they pay?", "pay"],
    ["Could you show my visa?", "visa"],
  ]) assert.equal(wanted(text), words, text);
});

test("the search of any question is its words in their order, with no small word and no end of one", () => {
  const big = ["flight", "Dana", "O'Brien", "AT&T", "e-mail", "Q3", "naïve", "100%", "d'accord", "東京", "🙂"];
  const small = ["When's", "who’s", "don't", "Can’t", "THE", "I'm", "you've", "what", "I'd", "isn't", ""];
  const between = [" ", "  ", ", ", "? ", "\n", "; ", "... "];
  let seed = 11;
  const any = (list) => list[(seed = (seed * 1103515245 + 12345) % 2147483648) % list.length];
  for (let i = 0; i < 1000; i += 1) {
    const want = [];
    const exact = ["from:dana", '"what is the plan?"', "after:2026-01-31", 'label:"To do"'];
    let text = "";
    for (let n = 0; n < 6; n += 1) {
      const list = any([big, small, exact]);
      const word = any(list);
      if (list !== small) want.push(word);
      text += word + (list === big ? any(["", "", "'s", "’s"]) : "") + any(between);
    }
    assert.equal(wanted(`${text}?`), want.join(" "), JSON.stringify(text));
  }
});

const mail = { id: "m-1", thread: "t-1", date: "2026-11-16T08:12:00Z", from: { name: "Dana Whitfield", address: "dana@northwind.example" }, subject: "Contract", labels: ["INBOX"] };
test("the row of a mail: the sender and the day, and the address of a dangerous sender", () => {
  assert.deepEqual(mailRow(mail, false, NOW), { id: "m-1", title: "Contract", sub: "Dana Whitfield, Yesterday", face: { text: "DW" }, chip: undefined });
  const bad = mailRow({ ...mail, subject: "" }, true, NOW);
  assert.equal(bad.title, "(no subject)");
  assert.equal(bad.sub, "dana@northwind.example, Yesterday");
  assert.deepEqual(bad.chip, { text: "Dangerous", tone: "bad" });
  assert.ok(!JSON.stringify(bad).includes("Whitfield"));
  assert.match(mailRow({ ...mail, labels: ["SENT"] }, false, NOW).sub, /^You, /);
  // Also when the mail says that you sent it.
  assert.deepEqual(mailRow({ ...mail, subject: "", labels: ["SENT"] }, true, NOW), bad);
});

test("a topic is there when each word starts a word of its title", () => {
  const all = [["g-1", "Northwind contract", 7], ["g-2", "Voyage à Québec", 1]].map(([id, title, n]) => ({ id, title, items: Array(n).fill("c-1") }));
  const ids = (text) => topics(all, text).map((t) => t.id).join(" ");
  assert.equal(ids("con"), "g-1");
  assert.equal(ids("CON north"), "g-1");
  assert.equal(ids("quebec"), "g-2");
  assert.equal(ids('"Northwind contract"'), "g-1");
  for (const text of ["", " ", "...", "tract", "north zebra", "from:north"]) assert.equal(ids(text), "", text);
  assert.deepEqual(topics(all, "o").map((t) => t.sub), []);
  assert.deepEqual([...topics(all, "north"), ...topics(all, "voyage")].map((t) => t.sub), ["7 things", "1 thing"]);
});

test("lately has one row for each conversation, and no code that is over", () => {
  const item = (n, thread, more = {}) => ({ id: `s-${n}`, form: "signal", status: "active", kind: "security", title: `Alert ${n}`, issuer: { kind: "sender", sender: "p-9", name: "Example Bank" }, sources: [{ message: `m-${n}`, thread, role: "origin", quote: "q" }], created: "2026-11-16T08:00:00Z", ...more });
  const over = item(1, "t-1", { kind: "code", code: "123456", expires: "2026-11-17T09:00:00Z" });
  const used = item(9, "t-9", { kind: "code", code: "654321", expires: "2026-11-17T23:00:00Z", status: "used" });
  const many = [over, used, item(2, "t-2"), item(3, "t-2"), ...[4, 5, 6, 7, 8].map((n) => item(n, `t-${n}`))];
  assert.deepEqual(lately(many, NOW).map((t) => t.id), ["s-2", "s-4", "s-5", "s-6", "s-7"]);
});

test("lately reads on until it has five conversations, or all things", async () => {
  const item = (n, thread) => ({ id: `s-${n}`, form: "signal", status: "active", kind: "security", title: "Alert", issuer: { kind: "self" }, sources: [{ message: `m-${n}`, thread, role: "origin" }], created: "2026-11-16T08:00:00Z" });
  // One long conversation fills the first pages.
  let all = Array.from({ length: 300 }, (_, i) => item(i, i < 280 ? "t-1" : `t-${i}`));
  const old = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (path) => {
    const { pathname, searchParams: q } = new URL(String(path), "http://x");
    if (pathname.endsWith("/messages")) return Response.json({ messages: [] });
    if (q.get("sort") === "latest") return Response.json({ items: [], next: null });
    asked.push(q.get("before"));
    const from = all.findIndex((i) => i.id === q.get("before")) + 1;
    const items = all.slice(from, from + Number(q.get("limit")));
    return Response.json({ items, next: from + items.length < all.length ? items.at(-1).id : null });
  };
  try {
    assert.deepEqual(lately(await newest(), NOW).map((t) => t.id), ["s-0", "s-280", "s-281", "s-282", "s-283"]);
    assert.deepEqual(asked, [null, "s-29", "s-229"]);
    // Thousands of old codes: Iris stops after 4 pages, and it asks for the dates of a few mails only.
    all = Array.from({ length: 5000 }, (_, i) => ({ ...item(i, `t-${i}`), status: i === 7 ? "active" : "used" }));
    asked.length = 0;
    assert.deepEqual([(await newest()).map((i) => i.id), asked.length], [["s-7"], 4]);
    all = Array.from({ length: 40 }, (_, i) => item(i, "t-1"));
    assert.equal(lately(await newest(), NOW).length, 1);
  } finally {
    globalThis.fetch = old;
  }
});

test("lately has an old conversation with a reply of today first, and each thing by the date of its mail", async () => {
  const at = (day) => `2026-11-${day}T08:00:00Z`;
  const alert = (n) => ({ id: `s-${n}`, form: "signal", status: "active", kind: "security", title: "Alert", issuer: { kind: "self" }, sources: [{ message: `m-${n}`, thread: `t-${n}`, role: "origin" }], created: at("01") });
  const talk = { id: "c-1", form: "conversation", status: "active", title: "Old talk", thread: "t-99", participants: [], latest: { at: at("17"), from: { kind: "self" }, snippet: "Hello" }, sources: [{ message: "m-99", thread: "t-99", role: "origin" }], created: at("01") };
  // The task of the same conversation came with its first mail.
  const task = { ...alert(98), id: "c-2", form: "commitment", direction: "you_owe", counterparty: { kind: "self" }, sources: [{ message: "m-99", thread: "t-99", role: "origin" }] };
  const old = globalThis.fetch;
  globalThis.fetch = async (path) => {
    const { pathname, searchParams: q } = new URL(String(path), "http://x");
    if (pathname.endsWith("/messages")) return Response.json({ messages: q.get("ids").split(",").map((id) => ({ id, date: id === "m-99" ? at("02") : at(10 + Number(id.slice(2)) % 7) })) });
    if (q.get("sort") === "latest") return Response.json({ items: [talk], next: null });
    return Response.json({ items: [1, 2, 3, 4, 5, 6].map(alert).concat(task), next: "c-3" });
  };
  try {
    assert.deepEqual(lately(await newest(), NOW).map((t) => t.id), ["c-1", "s-6", "s-5", "s-4", "s-3"]);
  } finally {
    globalThis.fetch = old;
  }
});

test("a watch takes the full words, and its row says it", () => {
  assert.equal(watchHint("vis"), "One notice, for the full word “vis”");
  assert.equal(watchHint("visa decision "), "One notice, for the full words “visa decision”");
  assert.equal(watchHint("from:dana"), "One notice, in your brief");
});

test("a watch says since when, or when the mail came", () => {
  const watch = { id: "w-1", text: "visa from:consulate", created: "2026-11-12T09:00:00Z", state: "waits", arrived: null, message: null };
  assert.equal(watchRow(watch, NOW).sub, "Since Nov 12");
  assert.equal(watchRow({ ...watch, state: "arrived", arrived: "2026-11-17T08:00:00Z" }, NOW).sub, "The mail came today");
  assert.equal(dayWord("2026-11-16T23:30:00Z", NOW), "yesterday");
  assert.equal(watchFor([watch], " Visa from:CONSULATE "), watch);
  assert.equal(watchFor([{ ...watch, state: "arrived" }], watch.text), undefined);
  assert.equal(factDay("2026-11-12T09:00:00Z", NOW), "November 12");
  assert.equal(factDay("2025-11-12T09:00:00Z", NOW), "November 12, 2025");
});

// ---- The view.
const field = (page) => page.getByRole("textbox", { name: "Search or ask" });
const list = (page) => page.getByRole("region", { name: "Find", exact: true });
const row = (page, name) => list(page).getByRole("button", { name });
const heads = (page) => list(page).locator("h2").allInnerTexts();
/** Hold each search until the test lets it go. `asked` has the words of each one. */
async function hold(page, reply) {
  const asked = [];
  await page.route("**/api/search?*", async (route) => {
    const q = new URL(route.request().url()).searchParams;
    asked.push(q.get("q"));
    await reply(route, q);
  });
  return asked;
}

test("desktop: Find opens with the cursor in the field, no page, the lists, and what came lately", async () => {
  const page = await start(DESKTOP, "#/find");
  await page.getByRole("heading", { name: "Ask your mail." }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.ariaLabel), "Search or ask");
  assert.deepEqual(await heads(page), ["Lately", "Iris watches for"]);
  assert.deepEqual(await list(page).locator(".doors button").allInnerTexts(), ["Topics", "To do", "Conversations", "Receipts and files", "To read", "Alerts"]);
  assert.equal(await page.evaluate(() => location.hash), "#/find", "Iris opens nothing that nobody chose.");
  assert.deepEqual(await misfits(page), []);
  await row(page, "To do").click();
  await page.waitForFunction(() => location.hash === "#/find/todo");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the results follow the words, and the words stay for the next visit", async () => {
  const page = await start(DESKTOP, "#/find");
  await field(page).fill("vis");
  await row(page, /Your visa application: decision/).waitFor();
  assert.deepEqual(await heads(page), ["In your mail", "Ask Iris", "From now on"]);
  // A word that is complete finds only that word.
  await field(page).fill("vis ");
  await list(page).getByText("No mail has these words. Iris can still try to answer.").waitFor();
  assert.deepEqual(await heads(page), ["Ask Iris", "From now on"]);
  await field(page).fill("visa");
  await row(page, /Your visa application: decision/).waitFor();
  const places = page.getByRole("navigation", { name: "Places" });
  await places.getByRole("button", { name: "Brief", exact: true }).click();
  await places.getByRole("button", { name: "Find", exact: true }).click();
  assert.equal(await field(page).inputValue(), "visa");
  await row(page, /Your visa application: decision/).waitFor();
  // Enter opens the first thing. Escape brings the lists back.
  await field(page).press("Enter");
  await page.waitForFunction(() => location.hash === "#/find/m-90");
  await field(page).press("Escape");
  await row(page, "To do").waitFor();
  assert.equal(await field(page).inputValue(), "");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a topic can have the words when no mail has them, and Iris says so", async () => {
  const page = await start(DESKTOP, "#/find");
  await hold(page, (route) => route.fulfill({ json: { messages: [], hostile: [] } }));
  await field(page).fill("tokyo");
  await list(page).getByText("No mail has these words. Iris can still try to answer.").waitFor();
  assert.deepEqual(await heads(page), ["Topics", "Ask Iris", "From now on"]);
  await page.close();
});

test("the first mail comes first, then the topics, and topics that Iris could not read say so", async () => {
  const page = await start(DESKTOP, "#/settings");
  let broken = true;
  await page.route("**/api/matters", (route) => (broken ? route.fulfill({ status: 500, json: { error: "the store is busy" } }) : route.continue()));
  await page.evaluate(() => (location.hash = "#/find"));
  await field(page).fill("tokyo");
  await list(page).getByText(/^Iris could not search your topics\./).waitFor();
  broken = false;
  await list(page).getByRole("button", { name: "Try again" }).click();
  await list(page).getByText(/^\d+ things?$/).waitFor();
  const rows = await list(page).locator(".row").allInnerTexts();
  assert.equal(rows.findIndex((text) => /\d+ things?$/.test(text)), 1, rows.join(" | "));
  assert.equal(await list(page).getByText(/^Iris could not/).count(), 0);
  await field(page).press("Enter");
  await page.waitForFunction(() => location.hash.startsWith("#/find/m-"));
  await page.close();
});

test("Enter goes by the words of now, also when the list still shows the mails of older words", async () => {
  const page = await start(DESKTOP, "#/find");
  await page.route("**/api/ask", (route) => route.fulfill({ json: { answer: null, sources: [], read: 0, cost_micro_usd: 0 } }));
  await field(page).fill("visa");
  await row(page, /Your visa application: decision/).waitFor();
  await field(page).fill("zebra");
  await field(page).press("Enter");
  await page.waitForFunction(() => location.hash !== "#/find");
  assert.equal(await page.evaluate(() => location.hash), "#/find/ask");
  await page.close();
});

test("a code in Find has its copy button, and goes away at its minute", async () => {
  const page = await start(DESKTOP, "#/settings");
  await page.clock.install({ time: new Date("2026-11-16T09:05:00Z") });
  const code = { id: "s-1", form: "signal", status: "active", kind: "code", code: "482913", title: "Login code", issuer: { kind: "sender", sender: "p-9", name: "Example Bank" }, sources: [{ message: "m-1", thread: "t-1", role: "origin" }], created: "2026-11-16T09:04:00Z", expires: "2026-11-16T09:06:00Z" };
  await page.route("**/api/items?*", (route) => route.fulfill({ json: { items: [code], next: null } }));
  await page.goto(page.url().replace("#/settings", "#/find"));
  await page.evaluate(() => (navigator.clipboard.writeText = async (text) => void (window.copied = text)));
  await row(page, /482 913/).click();
  await row(page, "Copied").waitFor();
  assert.equal(await page.evaluate(() => window.copied), "482913");
  assert.equal(await page.evaluate(() => location.hash), "#/find", "The copy opens no page.");
  await row(page, /Example Bank/).waitFor();
  await page.clock.runFor(61_000);
  await row(page, /Example Bank/).waitFor({ state: "detached" });
  // The time of the code ends while Iris still reads it.
  await page.route("**/api/items?*", async (route) => {
    await page.clock.runFor(61_000);
    await route.fulfill({ json: { items: [{ ...code, expires: "2026-11-16T09:07:20Z" }, { ...code, id: "s-2", code: null, kind: "security", expires: null, title: "New sign-in", sources: [{ message: "m-2", thread: "t-2", role: "origin" }] }], next: null } });
  });
  await page.reload();
  await row(page, /New sign-in/).waitFor();
  assert.equal(await row(page, /482 913/).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a dangerous mail in the results shows its address, and never its name", async () => {
  const page = await start(DESKTOP, "#/find");
  const mail = { id: "m-1", thread: "t-1", date: "2026-11-16T08:12:00Z", from: { name: "Example Bank", address: "bank@evil.example" }, subject: "Your account", labels: [] };
  await hold(page, (route) => route.fulfill({ json: { messages: [mail], hostile: ["m-1"] } }));
  await field(page).fill("account");
  const hit = row(page, /Your account/);
  await hit.waitFor();
  assert.match(await hit.innerText(), /bank@evil\.example/);
  assert.match(await hit.innerText(), /Dangerous/);
  assert.ok(!(await hit.innerText()).includes("Example Bank"));
  await page.close();
});

test("a question has the answer first, and Enter asks it one time", async () => {
  const page = await start(DESKTOP, "#/find");
  const main = page.locator("main");
  const asked = [];
  let free;
  const wait = new Promise((done) => (free = done));
  let go;
  const later = new Promise((done) => (go = done));
  await page.route("**/api/ask", async (route) => {
    asked.push(route.request().postDataJSON().question);
    const n = asked.length;
    if (n === 1) await wait;
    if (n === 5) await later;
    await route.fulfill({ json: { answer: `Answer ${n}.`, sources: [], read: 1, cost_micro_usd: 1_000 } });
  });
  const [first, second] = ["When does my flight leave?", "What did Priya ask?"];
  await field(page).fill(first);
  await row(page, /Iris reads your mail and answers/).waitFor();
  assert.equal((await heads(page))[0], "Ask Iris");
  assert.ok(!(await heads(page)).includes("From now on"), "No mail has the words of a question.");
  await field(page).press("Enter");
  await page.waitForFunction(() => location.hash === "#/find/ask");
  await main.getByText("Iris reads your mail").waitFor();
  // The same question again is not a second one. Another one starts a new talk at once, and goes to the engine after the first.
  const next = main.getByRole("textbox", { name: "Ask another question" });
  for (const text of ["Is it late?", first, second]) {
    await field(page).fill(text);
    await field(page).press("Enter");
    await main.getByRole("heading", { level: 1, name: text }).waitFor();
    await main.getByText("Iris reads your mail").waitFor();
    assert.equal(await main.locator("h2").count(), 0);
  }
  assert.deepEqual(asked, [first]);
  free();
  await main.getByText("Answer 2.").waitFor();
  assert.deepEqual(asked, [first, second]);
  assert.equal(await main.getByRole("heading", { level: 1 }).innerText(), second);
  assert.equal(await main.locator("h2").count(), 0);
  await next.fill("And Dana?");
  await next.press("Enter");
  await main.getByText("Answer 3.").waitFor();
  // The same question from Find opens its answer, and the talk goes on.
  await field(page).fill(second);
  await field(page).press("Enter");
  await main.getByRole("heading", { level: 1, name: second }).waitFor();
  assert.deepEqual(await main.locator("h2").allInnerTexts(), ["And Dana?"]);
  assert.deepEqual(asked, [first, second, "And Dana?"]);
  // Another question from Find starts a new talk.
  await field(page).fill("Who booked the hotel?");
  await field(page).press("Enter");
  await main.getByText("Answer 4.").waitFor();
  assert.equal(await main.locator("h2").count(), 0);
  // While Iris reads for the next question, an answer that is there opens. The question goes on above it.
  await next.fill("Where is the hotel?");
  await next.press("Enter");
  await main.getByRole("heading", { level: 1, name: "Where is the hotel?" }).waitFor();
  await field(page).press("Enter");
  await main.getByRole("heading", { level: 1, name: "Who booked the hotel?" }).waitFor();
  assert.equal(await next.inputValue(), "");
  await main.getByText("Iris reads your mail").waitFor();
  go();
  await main.getByText("Answer 5.").waitFor();
  assert.deepEqual(asked.length, 5);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("one request at a time, and always the words of now", async () => {
  const page = await start(DESKTOP, "#/find");
  let free;
  const first = new Promise((done) => (free = done));
  const asked = await hold(page, async (route) => {
    if (asked.length === 1) await first;
    await route.continue();
  });
  await field(page).pressSequentially("vi");
  await field(page).pressSequentially("sa");
  await page.waitForTimeout(100);
  assert.deepEqual(asked, ["v"]);
  free();
  await row(page, /Your visa application: decision/).waitFor();
  assert.deepEqual(asked, ["v", "visa"]);
  await page.close();
});

test("words that are not complete, and a search that fails, say what to do", async () => {
  const page = await start(DESKTOP, "#/find");
  await field(page).fill("from:");
  await list(page).getByText(/^These words are not complete\./).waitFor();
  let broken = true;
  await hold(page, (route) => (broken ? route.fulfill({ status: 500, json: { error: "the store is busy" } }) : route.continue()));
  await field(page).fill("visa");
  await list(page).getByText(/^Iris could not search\./).waitFor();
  broken = false;
  await list(page).getByRole("button", { name: "Try again" }).click();
  await row(page, /Your visa application: decision/).waitFor();
  await page.close();
});

test("Show more brings the next mails, and the keyboard goes to the first new one", async () => {
  const page = await start(DESKTOP, "#/find");
  const mails = Array.from({ length: 60 }, (_, i) => ({ id: `m-${i + 1}`, thread: `t-${i}`, date: "2026-11-16T08:12:00Z", from: { name: "Dana", address: "dana@northwind.example" }, subject: `Letter ${i + 1}`, labels: [] }));
  const limits = [];
  await hold(page, (route, q) => {
    limits.push(Number(q.get("limit")));
    return route.fulfill({ json: { messages: mails.slice(0, Number(q.get("limit"))), hostile: [] } });
  });
  await field(page).fill("letter");
  await row(page, "Letter 12").waitFor();
  assert.equal(await row(page, /^\S*\s*Letter/).count(), 12);
  // The button stays after the first press, and goes away after the second one.
  for (const [first, last, buttons] of [[13, 48, 1], [49, 60, 0]]) {
    await list(page).getByRole("button", { name: "Show more" }).focus();
    await page.keyboard.press("Enter");
    await row(page, `Letter ${last}`).waitFor();
    await page.waitForFunction((n) => document.activeElement.innerText.includes(`Letter ${n}`), first);
    assert.equal(await list(page).getByRole("button", { name: "Show more" }).count(), buttons);
  }
  assert.deepEqual(limits, [13, 49, 193]);
  await page.close();
});

test("a watch: start it from the words, stop it, and take that back", async () => {
  const page = await start(DESKTOP, "#/find");
  await page.clock.install();
  await page.reload();
  await field(page).fill("zebra");
  await row(page, /Tell me when a new mail matches/).click();
  await row(page, /Iris watches for these words/).click();
  const main = page.locator("main");
  await main.getByRole("heading", { name: "zebra" }).waitFor();
  const first = await page.evaluate(() => location.hash);
  const ends = [];
  await page.route("**/api/watches/*/remove", (route) => (ends.push(route.request().url().split("/").at(-2)), ends.length === 1 ? route.abort() : route.continue()));
  // Undo keeps the same watch, so no mail falls in between.
  await main.getByRole("button", { name: "Stop watching" }).click();
  await main.getByText("You stopped this watch").waitFor();
  await field(page).fill("");
  await row(page, /zebra You stopped this watch/).waitFor();
  await main.getByRole("button", { name: "Undo" }).click();
  await main.getByRole("button", { name: "Stop watching" }).waitFor();
  await page.clock.fastForward(6000);
  await page.waitForLoadState("networkidle");
  assert.deepEqual([ends, await page.evaluate(() => location.hash)], [[], first]);
  // A stop that failed says so, and the watch is there again.
  await main.getByRole("button", { name: "Stop watching" }).click();
  await main.getByText("You stopped this watch").waitFor();
  await page.clock.fastForward(6000);
  await page.getByText("Iris could not stop the watch").waitFor();
  await main.getByRole("button", { name: "Stop watching" }).click();
  // After 5 seconds the engine has the step. A new watch starts then.
  await main.getByText("You stopped this watch").waitFor();
  await page.clock.fastForward(6000);
  await main.getByRole("button", { name: "Watch again" }).click();
  await main.getByRole("button", { name: "Stop watching" }).waitFor();
  assert.notEqual(await page.evaluate(() => location.hash), first);
  assert.equal(ends.length, 2);
  // The fixtures keep the change for the other tests: leave them as they were. The step runs also when the page is closed.
  await main.getByRole("button", { name: "Stop watching" }).click();
  await row(page, /To do/).click();
  await page.waitForFunction(() => !location.hash.includes("/w-"));
  await page.clock.fastForward(6000);
  await page.goBack();
  await main.getByRole("heading", { name: "This watch is over." }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a watch whose answer got lost starts and stops, because the list says so", async () => {
  const page = await start(DESKTOP, "#/find");
  await page.clock.install();
  await page.reload();
  await page.route(/api\/watches(\/[^/]+\/remove)?$/, async (route) => {
    if (route.request().method() === "GET") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await field(page).fill("giraffe");
  await row(page, /Tell me when a new mail matches/).click();
  await row(page, /Iris watches for these words/).click();
  const main = page.locator("main");
  await main.getByRole("button", { name: "Stop watching" }).click();
  await main.getByText("You stopped this watch").waitFor();
  await page.clock.fastForward(6000);
  await main.getByRole("button", { name: "Watch again" }).waitFor();
  assert.equal(await page.getByText(/^Iris could not/).count(), 0);
  await page.close();
});

test("a watch that started is there also when the list does not come after it", async () => {
  const page = await start(DESKTOP, "#/find");
  await row(page, /invoice from:dana/).waitFor();
  let made = 0;
  await page.route(/api\/watches$/, (route) => (route.request().method() !== "GET" ? ((made += 1), route.continue()) : made ? route.abort() : route.continue()));
  await field(page).fill("ostrich");
  await row(page, /Tell me when a new mail matches/).click();
  await row(page, /Iris watches for these words/).click();
  assert.equal(made, 1);
  await page.unroute(/api\/watches$/);
  // The fixtures keep the watch for the other tests: take it away.
  await page.evaluate(() => fetch(`api/watches/${location.hash.split("/").at(-1)}/remove`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
  await page.close();
});

test("the same words never start two watches, also when Iris does not know if the first start is there", async () => {
  const page = await start(DESKTOP, "#/find");
  await row(page, /invoice from:dana/).waitFor();
  let [made, blind] = [0, false];
  await page.route(/api\/watches$/, async (route) => {
    if (route.request().method() === "GET") return blind ? route.abort() : route.continue();
    made += 1;
    blind = true;
    await route.fetch();
    await route.abort();
  });
  await field(page).fill("walrus");
  const begin = row(page, /Tell me when a new mail matches/);
  for (let i = 0; i < 2; i += 1) {
    await begin.click();
    await page.getByText("Iris could not start the watch").first().waitFor();
    await begin.waitFor();
  }
  blind = false;
  await begin.click();
  await row(page, /Iris watches for these words/).click();
  assert.equal(made, 1);
  await page.evaluate(() => fetch(`api/watches/${location.hash.split("/").at(-1)}/remove`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
  await page.close();
});

test("a second watch starts after the first one, also when the first one is slow", async () => {
  const page = await start(DESKTOP, "#/find");
  await row(page, /invoice from:dana/).waitFor();
  const made = [];
  let free;
  const wait = new Promise((done) => (free = done));
  await page.route(/api\/watches$/, async (route) => {
    if (route.request().method() === "POST") (made.push(route.request().postDataJSON().text), await wait);
    await route.continue();
  });
  for (const text of ["walrus", "flight"]) {
    await field(page).fill(text);
    await row(page, /Tell me when a new mail matches/).click();
    await row(page, /Iris starts to watch/).waitFor();
  }
  free();
  await row(page, /Iris watches for these words/).waitFor();
  await field(page).fill("walrus");
  await row(page, /Iris watches for these words/).waitFor();
  assert.deepEqual(made, ["walrus", "flight"]);
  await page.evaluate(async () => {
    for (const w of await (await fetch("api/watches")).json()) if (["walrus", "flight"].includes(w.text)) await fetch(`api/watches/${w.id}/remove`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  });
  await page.close();
});

test("words that Iris watches for already start no second watch, also before Iris read its list", async () => {
  const page = await start(DESKTOP, "#/settings");
  let [made, free] = [0, null];
  const wait = new Promise((done) => (free = done));
  await page.route(/api\/watches$/, async (route) => {
    if (route.request().method() !== "GET") made += 1;
    await wait;
    await route.continue();
  });
  await page.goto(page.url().replace("#/settings", "#/find"));
  await page.reload();
  await field(page).fill("Invoice from:dana");
  await row(page, /Tell me when a new mail matches/).click();
  await row(page, /Iris starts to watch/).waitFor();
  free();
  await row(page, /Iris watches for these words/).waitFor();
  assert.equal(made, 0);
  await page.close();
});

test("the page of a watch shows the mail that came, and its mail opens", async () => {
  const page = await start(DESKTOP, "#/find/w-3");
  const main = page.locator("main");
  await main.getByText("Your visa is approved.").waitFor();
  await main.getByRole("button", { name: "Open the mail" }).click();
  await page.waitForFunction(() => location.hash === "#/find/m-90");
  await page.goto(page.url().replace("m-90", "w-999"));
  await main.getByRole("heading", { name: "This watch is over." }).waitFor();
  await page.close();
});

test("another mail takes the place of the one that came: the page has the words of the new one", async () => {
  const page = await start(DESKTOP, "#/find/w-3");
  const main = page.locator("main");
  await main.getByText("Your visa is approved.").waitFor();
  const [watches, next] = await page.evaluate(async () => Promise.all(["watches", "messages/m-55210"].map(async (path) => (await fetch(`api/${path}`)).json())));
  const words = next.text.trim().split("\n")[0];
  await page.route(/api\/watches$/, (route) => route.fulfill({ json: watches.map((w) => (w.id === "w-3" ? { ...w, message: { ...w.message, id: next.id, subject: next.subject, from: next.from } } : w)) }));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await main.getByRole("heading", { level: 1, name: next.subject }).waitFor();
  await main.getByText(words).first().waitFor();
  assert.equal(await main.getByText("Your visa is approved.").count(), 0);
  await page.close();
});

test("the same words in the 5 seconds after a stop keep the watch, and start no second one", async () => {
  const page = await start(DESKTOP, "#/find");
  await page.clock.install();
  await page.reload();
  const sent = [];
  page.on("request", (r) => r.method() === "POST" && /api\/watches/.test(r.url()) && sent.push(new URL(r.url()).pathname));
  await field(page).fill("invoice from:dana");
  await row(page, /Iris watches for these words/).click();
  await page.locator("main").getByRole("button", { name: "Stop watching" }).click();
  await row(page, /Tell me when a new mail matches/).click();
  await row(page, /Iris watches for these words/).waitFor();
  await page.locator("main").getByRole("button", { name: "Stop watching" }).waitFor();
  await page.clock.fastForward(6000);
  await page.waitForLoadState("networkidle");
  assert.deepEqual(sent, []);
  await page.close();
});

test("Done with a mail that came: its row in the brief gets quiet, and Undo brings it back", async () => {
  const page = await start(DESKTOP, "#/brief/w-3");
  await page.clock.install();
  await page.reload();
  const main = page.locator("main");
  const mine = page.getByRole("region", { name: "Brief", exact: true }).getByRole("button", { name: /Your visa application: decision/ });
  await main.getByRole("button", { name: "Done" }).click();
  await mine.filter({ hasText: "Done" }).waitFor();
  await main.getByRole("button", { name: "Undo" }).click();
  await mine.filter({ hasNotText: "Done" }).waitFor();
  await main.getByRole("button", { name: "Done" }).waitFor();
  await page.clock.fastForward(6000);
  await page.waitForLoadState("networkidle");
  assert.ok(await page.evaluate(async () => (await (await fetch("api/watches")).json()).some((w) => w.id === "w-3")));
  await page.close();
});

test("phone: the field stands on the bar, on the keyboard while it is open, and under an open page", async () => {
  for (const size of [PHONE.viewport, { width: 320, height: 568 }, { width: 320, height: 300 }]) {
    const page = await start({ ...PHONE, viewport: size }, "#/find");
    await row(page, "To do").waitFor();
    const said = `${size.width} x ${size.height}`;
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "The keyboard stays closed.");
    const [seek, bar] = await Promise.all([page.locator(".seek"), page.locator(".foot .dock")].map((e) => e.boundingBox()));
    assert.ok(seek.y + seek.height <= bar.y && bar.y - seek.y - seek.height <= 16, `${said}: ${JSON.stringify([seek, bar])}`);
    assert.deepEqual(await misfits(page), [], said);
    // The last row can stand above the field.
    await list(page).locator(".row").last().waitFor();
    const last = await page.evaluate(() => {
      const roll = document.querySelector(".roll");
      roll.scrollTop = roll.scrollHeight;
      return [...roll.querySelectorAll(".row")].at(-1).getBoundingClientRect().bottom;
    });
    assert.ok(last <= seek.y, `${said}: the last row ends at ${last}, and the field starts at ${seek.y}`);
    await page.close();
  }
  const page = await start(PHONE, "#/find");
  await field(page).tap();
  await page.evaluate(() => document.documentElement.style.setProperty("--keys", "300px"));
  await page.waitForFunction(() => Math.round(document.querySelector(".seek").getBoundingClientRect().bottom) === innerHeight - 308);
  await page.evaluate(() => document.documentElement.style.removeProperty("--keys"));
  await field(page).fill("visa");
  // Enter closes the keyboard and shows what Iris found. It never asks a question that costs money.
  let asked = 0;
  await page.route("**/api/ask", (route) => ((asked += 1), route.abort()));
  await field(page).fill("zebra");
  await field(page).press("Enter");
  await list(page).getByText("No mail has these words. Iris can still try to answer.").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  assert.deepEqual([asked, await page.evaluate(() => location.hash)], [0, "#/find"]);
  await field(page).fill("visa");
  await field(page).press("Enter");
  await row(page, /Your visa application: decision/).waitFor();
  assert.equal(await page.evaluate(() => location.hash), "#/find");
  assert.notEqual(await page.evaluate(() => document.activeElement.ariaLabel), "Search or ask");
  await page.goto(page.url().replace("#/find", "#/find/w-2"));
  await page.getByRole("button", { name: "Stop watching" }).waitFor();
  const { x, y } = await page.evaluate(() => {
    const box = document.querySelector(".seek").getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + 4 };
  });
  assert.ok(await page.evaluate(([x, y]) => !document.elementFromPoint(x, y).closest(".seek"), [x, y]), "An open page covers the field.");
  assert.deepEqual(page.errors, []);
  await page.close();
});
