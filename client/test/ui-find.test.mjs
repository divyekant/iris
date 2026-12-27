// Find: what a text means, the rows of its results, and the view in headless
// Chromium (docs/specs/2026-12-25-new-look.md, "Find").
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, held, misfits, PHONE, serve } from "./ui-page.mjs";

const { hit, isQuestion, joined, kept, laid, lately, mailRow, newest, topics, wanted } = await load("/src/ui/find.ts");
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
  ]) assert.equal(isQuestion(text) ? wanted(text).trimEnd() : wanted(text), words, text);
});

test("only the word at the end of the text can be the start of a longer one", () => {
  for (const [text, words] of [
    ["when is my fli", "fli"],
    ["when is my flight?", "flight "],
    ["when is my flight ", "flight "],
    ["where is the invoice from", "invoice "],
    ["who is Dana's", "Dana "],
    ["what about s, his", "s "],
    ["what is this?", ""],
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
    assert.equal(wanted(`${text}?`), want.length ? `${want.join(" ")} ` : "", JSON.stringify(text));
  }
});

const mail = { id: "m-1", thread: "t-1", date: "2031-01-01T00:00:00Z", received: "2026-11-16T08:12:00Z", from: { name: "Dana Whitfield", address: "dana@northwind.example" }, subject: "Contract", labels: ["INBOX"] };
test("the row of a mail: the sender and the day, and the address of a dangerous sender", () => {
  assert.deepEqual(mailRow(mail, false, NOW), { id: "m-1", title: "Contract", sub: "Dana Whitfield, Yesterday", face: { text: "DW" }, chip: undefined });
  assert.equal(mailRow({ ...mail, received: null }, false, NOW).sub, "Dana Whitfield");
  const bad = mailRow({ ...mail, subject: "" }, true, NOW);
  assert.equal(bad.title, "(no subject)");
  assert.equal(bad.sub, "dana@northwind.example, Yesterday");
  assert.deepEqual(bad.chip, { text: "Dangerous", tone: "bad" });
  assert.ok(!JSON.stringify(bad).includes("Whitfield"));
  assert.match(mailRow({ ...mail, labels: ["SENT"] }, false, NOW).sub, /^You, /);
  // Also when the mail says that you sent it.
  assert.deepEqual(mailRow({ ...mail, subject: "", labels: ["SENT"] }, true, NOW), bad);
});

test("a mail says the sentence with the words, in quotes, and a dangerous one never does", () => {
  const said = { "m-1": "Your visa is approved." };
  assert.deepEqual(hit(mail, { said }, NOW), { ...mailRow(mail, false, NOW), note: "“Your visa is approved.”" });
  for (const none of [{}, { said: {} }, { said: { "m-2": "Other" } }]) assert.deepEqual(hit(mail, none, NOW), mailRow(mail, false, NOW));
  assert.deepEqual(hit(mail, { said, hostile: ["m-1"] }, NOW), mailRow(mail, true, NOW));
});

test("what the person has: the jobs, then the things, with their own rows, and no code that is over", () => {
  const item = (id, more) => ({ id, form: "commitment", status: "open", direction: "you_owe", title: `Thing ${id}`, counterparty: { kind: "sender", sender: "p-9", name: "Dana" }, sources: [], created: "2026-11-16T08:00:00Z", ...more });
  const code = item("s-1", { form: "signal", status: "active", kind: "code", code: "123456", expires: "2026-11-17T09:00:00Z" });
  const things = { items: [item("c-1"), item("c-2", { status: "done", due: { date: "2026-11-01" } }), code, item("r-1", { form: "record", type: "receipt", issuer: { kind: "sender", sender: "p-8", name: "Shop" } })], next: null, mailed: {} };
  const job = (id, state, more = {}) => ({ id, goal: `Goal ${id}`, state, due: null, wait: null, question: null, end: null, updated: "2026-11-16T08:00:00Z", ...more });
  const jobs = { jobs: [job("j-2", "needs_you", { question: "Which day?" }), job("j-1", "done", { end: "complete" })], next: null, sessions: {} };
  const rows = kept({ messages: [], things, jobs }, NOW);
  assert.deepEqual(rows.map((t) => [t.id, t.title]), [["j-2", "Which day?"], ["j-1", "Goal j-1"], ["c-1", "Thing c-1"], ["c-2", "Thing c-2"], ["r-1", "Thing r-1"]]);
  assert.deepEqual(rows[3].chip, { text: "Done" });
  // An engine that does not know them yet gives none.
  assert.deepEqual(kept({ messages: [] }, NOW), []);
});

test("the first mail, at most five topics and things, and the other mails: Show more moves no row, and each row is there one time", () => {
  const ids = (kind, n) => Array.from({ length: n }, (_, i) => ({ id: `${kind}-${i}` }));
  const said = (list) => list.map((t) => t.id).join(" ");
  assert.equal(said(laid(ids("m", 3), [...ids("g", 1), ...ids("c", 2)], 12)), "m-0 g-0 c-0 c-1 m-1 m-2");
  assert.equal(said(laid([], ids("c", 7), 12)), "c-0 c-1 c-2 c-3 c-4");
  assert.equal(said(laid(ids("m", 2), [...ids("g", 6), ...ids("c", 2)], 12)), "m-0 g-0 g-1 g-2 g-3 g-4 m-1");
  for (const mails of [0, 1, 11, 12, 13, 49, 200]) for (const things of [0, 2, 3, 4, 82]) {
    let before = [];
    for (const rows of [12, 48, 192, 200]) {
      const now = laid(ids("m", mails), [...ids("g", 2), ...ids("c", things)], rows);
      assert.deepEqual(now.slice(0, before.length), before, `${mails} ${things} ${rows}`);
      assert.equal(new Set(now).size, now.length);
      before = now;
    }
    assert.equal(before.length, mails + 2 + things);
  }
});

test("the next answer keeps all that the answer before it had, whatever came or went since then", () => {
  const some = (kind, from, n) => Array.from({ length: n }, (_, i) => ({ id: `${kind}-${from + i}` }));
  const ids = (list) => list.map((t) => t.id);
  for (const [old, came] of [[13, 0], [13, 5], [13, 49], [13, 300], [0, 3], [3, 0]]) {
    const answer = (from, n) => ({ messages: some("m", from, n), things: { items: some("c", from, n), next: null }, jobs: { jobs: some("j", from, n), next: null } });
    const before = { ...answer(0, old), hostile: old ? ["m-0"] : [], said: { "m-1": "old" } };
    const seen = ["m", "c", "j"].flatMap((kind) => ids(some(kind, 0, old)));
    // The new ones are first, and the engine gives 49 of them.
    const all = joined({ messages: [...some("m", 500, came), ...before.messages].slice(0, 49), things: answer(500, came).things, jobs: answer(500, came).jobs, hostile: ["m-500"], said: {} }, before, seen, 49);
    for (const list of [all.messages, all.things.items, all.jobs.jobs]) {
      assert.deepEqual(ids(list).slice(0, old).map((id) => id.slice(2)), ids(before.messages).map((id) => id.slice(2)), `${old} ${came}`);
      assert.equal(new Set(ids(list)).size, list.length);
    }
    assert.equal(all.messages.length, Math.min(49, old + came));
    assert.ok(all.hostile.includes("m-500"));
    // A dangerous mail stays dangerous, and a mail keeps its sentence, while the new answer does not have it.
    if (old && came >= 49) assert.deepEqual([all.hostile.includes("m-0"), all.said["m-1"]], [true, "old"]);
  }
  // The new data of a row wins.
  assert.equal(joined({ messages: [{ id: "m-1", subject: "new" }], hostile: [] }, { messages: [{ id: "m-1", subject: "old" }], hostile: ["m-1"] }, ["m-1"], 49).messages[0].subject, "new");
  assert.deepEqual(joined({ messages: [{ id: "m-1" }], hostile: [] }, { messages: [{ id: "m-1" }], hostile: ["m-1"] }, ["m-1"], 49).hostile, []);
  // All of its data is new: what the new answer does not say of it any more is gone. A row that the new answer does not have keeps its data.
  const data = (ids) => {
    const by = (value) => Object.fromEntries(ids.map((id) => [id, value]));
    return { messages: ids.map((id) => ({ id })), hostile: ids, said: by("old"), things: { items: ids.map((id) => ({ id })), next: null, mailed: by("old"), duplicates: { "c-9": ids } }, jobs: { jobs: ids.map((id) => ({ id })), next: null, sessions: by({ agent: "iris" }), away: by("old") } };
  };
  const bare = { messages: [{ id: "x-1" }], things: { items: [{ id: "x-1" }], next: null }, jobs: { jobs: [{ id: "x-1" }], next: null } };
  const both = joined(bare, data(["x-1", "x-2"]), ["x-1", "x-2"], 49);
  for (const by of [both.said, both.things.mailed, both.jobs.sessions, both.jobs.away]) assert.deepEqual(Object.keys(by), ["x-2"]);
  assert.deepEqual([both.hostile, Object.values(both.things.duplicates).flat()], [["x-2"], ["x-2"]]);
  // An answer that failed has nothing, and the list keeps what it had.
  assert.deepEqual(ids(joined({ messages: [] }, { messages: some("m", 0, 13), jobs: { jobs: some("j", 0, 1), next: null } }, ["j-0", "m-1"], 49).jobs.jobs), ["j-0"]);
  // What the person did not see comes with the next answer only.
  assert.deepEqual(ids(joined({ messages: [] }, { messages: some("m", 0, 13) }, ["j-0", "m-1"], 49).messages), ["m-1"]);
});

test("a topic is there when its title has each word, and the last word can be the start of one", () => {
  const all = [["g-1", "Northwind contract", 7], ["g-2", "Voyage à Québec", 1]].map(([id, title, n]) => ({ id, title, items: Array(n).fill("c-1") }));
  const ids = (text) => topics(all, text).map((t) => t.id).join(" ");
  assert.equal(ids("con"), "g-1");
  assert.equal(ids("CONTRACT north"), "g-1");
  assert.equal(ids("northwind "), "g-1");
  assert.equal(ids("quebec"), "g-2");
  assert.equal(ids('"Northwind contract"'), "g-1");
  for (const text of ["", " ", "...", "tract", "con ", "north contract", "con?", "north zebra", "from:north"]) assert.equal(ids(text), "", text);
  assert.deepEqual(topics(all, "o").map((t) => t.sub), []);
  assert.deepEqual([...topics(all, "north"), ...topics(all, "voyage")].map((t) => t.sub), ["Seven items", "One item"]);
  // A topic that Iris suggests is a question.
  assert.deepEqual(topics([{ ...all[0], status: "proposed" }], "north").map((t) => [t.title, t.sub]), [["Make “Northwind contract” a topic?", "Seven items that can belong together"]]);
});

test("lately has one row for each conversation, and no code that is over", () => {
  const item = (n, thread, more = {}) => ({ id: `s-${n}`, form: "signal", status: "active", kind: "security", title: `Alert ${n}`, issuer: { kind: "sender", sender: "p-9", name: "Example Bank" }, sources: [{ message: `m-${n}`, thread, role: "origin", quote: "q" }], created: "2026-11-16T08:00:00Z", ...more });
  const over = item(1, "t-1", { kind: "code", code: "123456", expires: "2026-11-17T09:00:00Z" });
  const used = item(9, "t-9", { kind: "code", code: "654321", expires: "2026-11-17T23:00:00Z", status: "used" });
  const many = [over, used, item(2, "t-2"), item(3, "t-2"), ...[4, 5, 6, 7, 8].map((n) => item(n, `t-${n}`))];
  assert.deepEqual(lately(many, NOW).map((t) => t.id), ["s-2", "s-4", "s-5", "s-6", "s-7"]);
  // The mail that made a thing says its conversation. Another source can come before it.
  const proof = { message: "m-50", thread: "t-50", role: "evidence", quote: "q" };
  const late = { ...item(20, "t-2"), sources: [proof, ...item(20, "t-2").sources] };
  assert.deepEqual(lately([item(2, "t-2"), late, { ...item(21, "t-50") }], NOW).map((t) => t.id), ["s-2", "s-21"]);
});

test("lately reads on until it has five conversations, or all things", async () => {
  const item = (n, thread) => ({ id: `s-${n}`, form: "signal", status: "active", kind: "security", title: "Alert", issuer: { kind: "self" }, sources: [{ message: `m-${n}`, thread, role: "origin" }], created: "2026-11-16T08:00:00Z" });
  // One long conversation fills the first pages.
  let all = Array.from({ length: 300 }, (_, i) => item(i, i < 280 ? "t-1" : `t-${i}`));
  const old = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (path) => {
    const { pathname, searchParams: q } = new URL(String(path), "http://x");
    assert.equal(pathname, "/api/items");
    if (q.get("sort") === "latest") return Response.json({ items: [], next: null });
    asked.push(q.get("before"));
    const from = all.findIndex((i) => i.id === q.get("before")) + 1;
    const items = all.slice(from, from + Number(q.get("limit")));
    return Response.json({ items, next: from + items.length < all.length ? items.at(-1).id : null });
  };
  try {
    assert.deepEqual(lately(await newest(), NOW).map((t) => t.id), ["s-0", "s-280", "s-281", "s-282", "s-283"]);
    assert.deepEqual(asked, [null, "s-29", "s-229"]);
    // Thousands of old codes: Iris stops after 4 pages.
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
    const { searchParams: q } = new URL(String(path), "http://x");
    if (q.get("sort") === "latest") return Response.json({ items: [talk], next: null, mailed: { "c-1": at("02") } });
    // The engine says when each mail arrived. The sender wrote another date (`published`), and that one does not count.
    const things = [1, 2, 3, 4, 5, 6].map(alert).concat({ ...alert(0), id: "f-1", form: "feed", published: "2031-01-01T00:00:00Z", publisher: { kind: "self" } }, task);
    const mailed = Object.fromEntries(things.map((i, n) => [i.id, i === task ? at("02") : at(10 + ((n + 1) % 7))]));
    return Response.json({ items: things, next: "c-3", mailed });
  };
  try {
    const rows = lately(await newest(), NOW);
    assert.deepEqual(rows.map((t) => t.id), ["c-1", "s-6", "s-5", "s-4", "s-3"]);
    // The row of a letter shows the day when it arrived too.
    assert.match(lately((await newest()).filter((i) => i.form === "feed"), NOW)[0].sub, /Nov 10$/);
  } finally {
    globalThis.fetch = old;
  }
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
  assert.deepEqual(await heads(page), ["Found", "Ask Iris", "From now on"]);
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
  assert.deepEqual(await heads(page), ["Found", "Ask Iris", "From now on"]);
  await page.close();
});

test("a search finds a thing and a job too, says why a mail is there, and Enter opens a thing when no mail has the words", async () => {
  const page = await start(DESKTOP, "#/find");
  await field(page).fill("visa");
  await row(page, /Your visa application: decision.*“Your visa is approved\.”/s).waitFor();
  await field(page).fill("contract");
  await row(page, /Review contract section 4/).waitFor();
  // The engine that finds only these things.
  const item = { id: "c-1023", form: "commitment", status: "open", direction: "you_owe", title: "Renew the lease", counterparty: { kind: "sender", sender: "p-9", name: "Dana" }, sources: [], created: "2026-11-16T08:00:00Z" };
  const all = Array.from({ length: 9 }, (_, i) => ({ ...item, id: `c-${i + 1}`, title: `Lease ${i + 1}` }));
  const asked = [];
  await hold(page, (route, q) => {
    const most = Number(q.get("things"));
    asked.push(most);
    return route.fulfill({ json: { messages: [], said: {}, things: { items: all.slice(0, most), next: most < 9 ? "c-5" : null, mailed: {} }, jobs: { jobs: [], next: null, sessions: {} } } });
  });
  await field(page).fill("lease");
  // The topic with this word is one of the five rows.
  await row(page, /^\S*\s*Lease 4/).waitFor();
  const things = row(page, /^\S*\s*Lease \d/);
  assert.equal(await things.count(), 4);
  await list(page).getByRole("button", { name: "Show more" }).focus();
  await page.keyboard.press("Enter");
  await row(page, /Lease 9/).waitFor();
  await page.waitForFunction(() => document.activeElement.innerText.includes("Lease 5"));
  assert.deepEqual(asked, [5, 20]);
  assert.equal(await list(page).getByRole("button", { name: "Show more" }).count(), 0);
  await field(page).press("Enter");
  await page.waitForFunction(() => /^#\/find\/[cg]-/.test(location.hash));
  assert.deepEqual(page.errors, []);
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
  await list(page).getByText(/ items?$/).waitFor();
  const rows = await list(page).locator(".row").allInnerTexts();
  assert.equal(rows.findIndex((text) => / items?$/.test(text)), 1, rows.join(" | "));
  assert.equal(await list(page).getByText(/^Iris could not/).count(), 0);
  await field(page).press("Enter");
  await page.waitForFunction(() => location.hash.startsWith("#/find/m-"));
  await page.close();
});

test("a topic that Iris suggests is in the results, and Enter opens it before Iris asks a model", async () => {
  const page = await start(DESKTOP, "#/find");
  const asked = [];
  page.on("request", (r) => /api\/ask/.test(r.url()) && asked.push(r.url()));
  await page.route(/api\/search/, (route) => route.fulfill({ json: { messages: [], hostile: [] } }));
  await field(page).fill("office lea");
  await row(page, /Make “Office lease” a topic\?/).waitFor();
  await field(page).press("Enter");
  await page.waitForFunction(() => /^#\/find\/g-/.test(location.hash));
  assert.deepEqual(asked, []);
  await page.close();
});

test("a question that fails before or after the next one does not come back in the new talk", async () => {
  const page = await start(DESKTOP, "#/find");
  const main = page.locator("main");
  let fail = () => {};
  const wait = held(new Promise((done) => (fail = done)));
  await page.route(/api\/ask$/, async (route) => {
    const { question } = route.request().postDataJSON();
    if (!question.includes("first")) return route.fulfill({ json: { answer: "Here it is.", sources: [], read: 1, cost_micro_usd: 1_000 } });
    await wait;
    await route.fulfill({ status: 500, json: { error: "The model did not answer." } });
  });
  const ask = async (text) => {
    await field(page).fill(text);
    await field(page).press("Enter");
    await main.getByRole("heading", { level: 1, name: text }).waitFor();
  };
  // It fails after the next one.
  await ask("What is the first thing?");
  await ask("What is the second thing?");
  fail();
  await main.getByText("Here it is.").waitFor();
  assert.equal(await main.getByRole("textbox").inputValue(), "");
  // It fails before the next one: its own page has it in the field, and the next page does not.
  await ask("What is the first word?");
  await main.getByText("The model did not answer.").waitFor();
  assert.equal(await main.getByRole("textbox").inputValue(), "What is the first word?");
  await ask("What is the third thing?");
  await main.getByText("Here it is.").waitFor();
  assert.equal(await main.getByRole("textbox").inputValue(), "");
  // Words that the person wrote stay.
  await main.getByRole("textbox").fill("And the hotel?");
  await ask("What is the fourth thing?");
  await main.getByText("Here it is.").waitFor();
  assert.equal(await main.getByRole("textbox").inputValue(), "And the hotel?");
  await page.close();
});

test("Find reads what is new when the person comes back from another window that lay over it", async () => {
  const page = await start(DESKTOP, "#/find");
  await list(page).getByText("Lately").waitFor();
  const item = { id: "s-777", form: "signal", status: "active", kind: "security", title: "A new alert", issuer: { kind: "self" }, sources: [{ message: "m-777", thread: "t-777", role: "origin" }], created: "2026-11-16T08:00:00Z" };
  await page.route(/api\/items\?/, (route) => route.fulfill({ json: { items: /sort=latest/.test(route.request().url()) ? [] : [item], next: null, mailed: {} } }));
  assert.equal(await page.evaluate(() => document.visibilityState), "visible");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await row(page, /A new alert/).waitFor();
  await page.close();
});

test("a list that Iris could not read again stays, and says that it can be old", async () => {
  const page = await start(DESKTOP, "#/find");
  const rows = list(page).locator(".group", { hasText: "Lately" }).getByRole("button");
  await rows.first().waitFor();
  const before = await rows.allInnerTexts();
  const place = (name) => page.getByRole("navigation").getByRole("button", { name }).click();
  await place("Settings");
  let bad = true;
  for (const path of [/api\/items\?/, /api\/matters/, /api\/watches$/]) await page.route(path, (route) => (bad ? route.fulfill({ status: 500, json: { error: "The store is busy." } }) : route.continue()));
  await place("Find");
  await list(page).getByText("Iris could not read this list again, so it can be old. The store is busy.").waitFor();
  assert.deepEqual(await rows.allInnerTexts(), before);
  await field(page).fill("kyoto");
  await list(page).getByText("Iris could not read your topics again, so they can be old. The store is busy.").waitFor();
  await list(page).getByText("Iris could not read again what it watches for, so this can be old. The store is busy.").waitFor();
  await field(page).fill("");
  // Another list can still wait for its answer, which is a failure too.
  await page.still();
  bad = false;
  await list(page).getByRole("button", { name: "Try again" }).click();
  await list(page).getByText(/can be old/).waitFor({ state: "detached" });
  await page.close();
});

test("a day later, the row of a mail has the day and not the time", async () => {
  const page = await start(DESKTOP, "#/find");
  await page.clock.install({ time: new Date("2026-11-16T12:00:00Z") });
  await page.reload();
  await page.route(/api\/search/, (route) => route.fulfill({ json: { messages: [mail], hostile: [] } }));
  await field(page).fill("contract");
  await row(page, /Contract Dana Whitfield, \d+:\d\d [AP]M/).waitFor();
  await page.clock.fastForward(20 * 3_600_000);
  await row(page, /Contract Dana Whitfield, Yesterday/).waitFor();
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
  // The settings open their first page, so the address can be longer now.
  await page.goto(page.url().replace(/#.*/, "#/find"));
  await page.evaluate(() => (navigator.clipboard.writeText = async (text) => void (window.copied = text)));
  await row(page, /482 913/).click();
  await row(page, "Copied").waitFor();
  assert.equal(await page.evaluate(() => window.copied), "482913");
  assert.equal(await page.evaluate(() => location.hash), "#/find", "The copy opens no page.");
  await row(page, /Example Bank/).waitFor();
  await page.clock.runFor(61_000);
  await row(page, /Example Bank/).waitFor({ state: "detached" });
  // The time of the code ends while Iris still reads it, and before the next look at the clock (30 seconds).
  await page.route("**/api/items?form=conversation*", async (route) => {
    await page.waitForResponse(/items\?limit=30/);
    // The clock waits for each open request, so the test says that it holds this one.
    await held(page.clock.runFor(16_000));
    await route.fulfill({ json: { items: [], next: null } });
  });
  await page.route("**/api/items?limit=30", async (route) => {
    await route.fulfill({ json: { items: [{ ...code, expires: "2026-11-16T09:06:15Z" }, { ...code, id: "s-2", code: null, kind: "security", expires: null, title: "New sign-in", sources: [{ message: "m-2", thread: "t-2", role: "origin" }] }], next: null } });
  });
  await page.reload();
  await row(page, /New sign-in/).waitFor();
  assert.equal(await row(page, /482 913/).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a dangerous mail in the results shows its address, and never its name", async () => {
  const page = await start(DESKTOP, "#/find");
  const mail = { id: "m-1", thread: "t-1", date: "2031-01-01T00:00:00Z", received: "2026-11-16T08:12:00Z", from: { name: "Example Bank", address: "bank@evil.example" }, subject: "Your account", labels: [] };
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
  const wait = held(new Promise((done) => (free = done)));
  let go;
  const later = held(new Promise((done) => (go = done)));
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
  const first = held(new Promise((done) => (free = done)));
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

test("a job, a thing and a mail that come before Show more stand below the rows that the person sees", async () => {
  const page = await start(DESKTOP, "#/find");
  const mail = (n) => ({ id: `m-${n}`, thread: `t-${n}`, date: "2026-11-16T08:12:00Z", from: { name: "Dana", address: "dana@northwind.example" }, subject: `Lease letter ${n}`, labels: [] });
  const job = (n) => ({ id: `j-${n}`, goal: `Lease job ${n}`, state: "working", created: "2026-11-16T08:00:00Z", updated: "2026-11-16T08:00:00Z", scope: [] });
  const thing = (n) => ({ id: `r-${n}`, form: "record", type: "receipt", title: `Lease receipt ${n}`, status: "active", sources: [] });
  const many = (make, count) => Array.from({ length: count }, (_, i) => make(i + 1));
  let [mails, jobs, things] = [many(mail, 20), many(job, 2), many(thing, 2)];
  let broken = false;
  await hold(page, (route, q) => {
    if (broken) return route.fulfill({ status: 500, json: { error: "the store is busy" } });
    const [n, most] = [Number(q.get("things")), Number(q.get("limit"))];
    return route.fulfill({ json: { messages: mails.slice(0, most), hostile: [], things: { items: things.slice(0, n), next: null }, jobs: { jobs: jobs.slice(0, n), next: null, sessions: {} } } });
  });
  const rows = () => list(page).locator('[data-k^="r:"]').evaluateAll((all) => all.map((r) => r.dataset.k.slice(2)).filter((id) => /-/.test(id)));
  await field(page).fill("lease");
  await row(page, "Lease letter 12").waitFor();
  // The topic, the jobs and the things are five together.
  const before = await rows();
  assert.deepEqual(before.map((id) => (id.startsWith("g-") ? "g" : id)), ["m-1", "g", "j-1", "j-2", "r-1", "r-2", ...Array.from({ length: 11 }, (_, i) => `m-${i + 2}`)]);
  [mails, jobs, things] = [[mail(99), ...mails], [job(98), ...jobs], [thing(97), ...things]];
  // The rows keep their places also when the first try fails.
  broken = true;
  await list(page).getByRole("button", { name: "Show more" }).click();
  await list(page).getByRole("button", { name: "Try again" }).waitFor();
  assert.deepEqual(await rows(), before);
  assert.equal(await list(page).getByRole("button", { name: "Show more" }).count(), 0);
  broken = false;
  await list(page).getByRole("button", { name: "Try again" }).click();
  await row(page, "Lease letter 20").waitFor();
  const after = await rows();
  assert.deepEqual(after.slice(0, before.length), before);
  assert.deepEqual(after.slice(before.length).sort(), ["j-98", "m-13", "m-14", "m-15", "m-16", "m-17", "m-18", "m-19", "m-20", "m-99", "r-97"]);
  // Enter opens the first row, and not the newest mail below it.
  await field(page).press("Enter");
  await page.waitForFunction(() => location.hash === "#/find/m-1");
  await page.close();
});

test("the sentence of a mail shows all its words, also a word at its end", async () => {
  // As long as the engine gives it, and with a word that does not fit on one line.
  const long = "The final version with all of the changes from the meeting is in the shared folder since Monday, and it is your lease.";
  const wide = `${"abcdefghij".repeat(11)} lease.`;
  const mails = ["m-1", "m-2"].map((id, i) => ({ id, thread: `t-${i}`, date: "2026-11-16T08:12:00Z", from: { name: "Dana", address: "dana@northwind.example" }, subject: `Papers ${i + 1}`, labels: [] }));
  for (const size of [DESKTOP, PHONE, { ...PHONE, viewport: { width: 320, height: 568 } }]) {
    const page = await start(size, "#/find");
    await hold(page, (route) => route.fulfill({ json: { messages: mails, hostile: [], said: { "m-1": long, "m-2": wide } } }));
    await field(page).fill("lease");
    await row(page, "Papers 2").waitFor();
    const lines = await list(page).locator("small.note").evaluateAll((all) => all.map((e) => ({ text: e.innerText, cut: e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1 })));
    assert.deepEqual(lines, [{ text: `“${long}”`, cut: false }, { text: `“${wide}”`, cut: false }]);
    assert.deepEqual(await misfits(page), []);
    await page.close();
  }
});

test("many new mails before Show more push no row out of the list", async () => {
  const page = await start(DESKTOP, "#/find");
  const mail = (n) => ({ id: `m-${n}`, thread: `t-${n}`, date: "2026-11-16T08:12:00Z", from: { name: "Dana", address: "dana@northwind.example" }, subject: `Rent letter ${n}`, labels: [] });
  let mails = Array.from({ length: 20 }, (_, i) => mail(i + 1));
  await hold(page, (route, q) => route.fulfill({ json: { messages: mails.slice(0, Number(q.get("limit"))), hostile: [] } }));
  const rows = () => list(page).locator('[data-k^="r:m-"]').evaluateAll((all) => all.map((r) => r.dataset.k.slice(2)));
  await field(page).fill("rent");
  await row(page, "Rent letter 12").waitFor();
  const before = await rows();
  mails = [...Array.from({ length: 300 }, (_, i) => mail(i + 100)), ...mails];
  for (const [last, count] of [[134, 48], [278, 192], [286, 200]]) {
    await list(page).getByRole("button", { name: "Show more" }).click();
    await row(page, `Rent letter ${last}`).waitFor();
    const now = await rows();
    assert.deepEqual([now.slice(0, 12), now.length, new Set(now).size], [before, count, count]);
  }
  await list(page).getByText("This list shows 200 mails at most. Add a word to find another one.").waitFor();
  assert.equal(await list(page).getByRole("button", { name: "Show more" }).count(), 0);
  await page.close();
});

test("a search with more things than the list can show says so at its end", async () => {
  const page = await start(DESKTOP, "#/find");
  // The engine has 85 things. The list shows 84 of them beside 200 mails.
  const things = Array.from({ length: 85 }, (_, i) => ({ id: `r-${i + 1}`, form: "record", type: "receipt", title: `Receipt ${i + 1}`, status: "active", sources: [] }));
  let mails = [];
  await hold(page, (route, q) => {
    const n = Number(q.get("things"));
    return route.fulfill({ json: { messages: mails.slice(0, Number(q.get("limit"))), hostile: [], things: { items: things.slice(0, n), next: things.length > n ? `r-${n}` : null }, jobs: { jobs: [], next: null } } });
  });
  await field(page).fill("receipt");
  const end = list(page).getByText("There are more. Add a word to find them.");
  for (const last of [5, 20, 80]) {
    await row(page, new RegExp(`Receipt ${last}\\b`)).waitFor();
    assert.equal(await end.count(), 0);
    await list(page).getByRole("button", { name: "Show more" }).click();
  }
  await row(page, /Receipt 84\b/).waitFor();
  await end.waitFor();
  assert.equal(await list(page).getByRole("button", { name: "Show more" }).count(), 0);
  // With all of them on the list, it says nothing.
  things.pop();
  await field(page).fill("receipts");
  for (let n = 0; n < 3; n++) await list(page).getByRole("button", { name: "Show more" }).click();
  await row(page, /Receipt 84\b/).waitFor();
  assert.equal(await end.count(), 0);
  // With too many mails too, it says both.
  things.push({ ...things[0], id: "r-85" });
  mails = Array.from({ length: 200 }, (_, i) => ({ id: `m-${i + 1}`, thread: `t-${i}`, date: "2026-11-16T08:12:00Z", from: { name: "Dana", address: "dana@northwind.example" }, subject: `Letter ${i + 1}`, labels: [] }));
  await field(page).fill("receipt or");
  for (const last of [12, 48, 192]) {
    await row(page, `Letter ${last}`).waitFor();
    await list(page).getByRole("button", { name: "Show more" }).click();
  }
  await list(page).getByText("This list shows 200 mails at most, and there are more topics, jobs or things. Add a word to find them.").waitFor();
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
  await page.goto(page.url().replace("#/find", "#/find/m-90"));
  await page.locator("main").getByText("Your visa is approved.").waitFor();
  const { x, y } = await page.evaluate(() => {
    const box = document.querySelector(".seek").getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + 4 };
  });
  assert.ok(await page.evaluate(([x, y]) => !document.elementFromPoint(x, y).closest(".seek"), [x, y]), "An open page covers the field.");
  assert.deepEqual(page.errors, []);
  await page.close();
});
