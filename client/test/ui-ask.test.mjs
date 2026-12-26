// The answer of Iris in the new look: the pieces of an answer, and the page in headless Chromium
// (docs/specs/2026-12-25-new-look.md, "Find").
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, held, misfits, PHONE, serve } from "./ui-page.mjs";

const { saying, sources } = await load("/src/ui/find.ts");
const { start } = await serve("ui-ask");
const mail = (n, more = {}) => ({ id: `m-${n}`, thread: `t-${n}`, received: "2026-11-16T08:12:00Z", from: { name: "Dana", address: "dana@northwind.example" }, subject: `Letter ${n}`, labels: [], ...more });
const source = (n, id = n, more = {}) => ({ n, quote: null, message: mail(id), stranger: false, ...more });

test("the marks stand after the point, on the line of the last word", () => {
  const plain = (answer, from) => saying(answer, from).map(({ text, last, marks }) => [text, last, marks.map((m) => m.n).join()]);
  const two = [source(1), source(2)];
  assert.deepEqual(plain("It leaves at 11:05 [1]. Dana agrees [1][2]!", two), [["It leaves at ", "11:05.", "1"], [" Dana ", "agrees!", "1,2"]]);
  assert.deepEqual(plain("No mark.", two), [["No mark.", "", ""]]);
  assert.deepEqual(plain("[1] says so", two), [["", "", "1"], [" says so", "", ""]]);
  // A mark with no mail stays as text.
  assert.deepEqual(plain("See [7].", two), [["See [7].", "", ""]]);
  // No word is lost, and none is there two times.
  const words = ["at 5", "[1]", " [2]", ".", ", and", " \n", "[9]", "…", "a".repeat(40)];
  let seed = 7;
  for (let i = 0; i < 500; i += 1) {
    const text = Array.from({ length: 8 }, () => words[(seed = (seed * 1103515245 + 12345) % 2147483648) % words.length]).join("");
    const all = (value) => value.replace(/\s|\[[12]\]/g, "");
    const got = saying(text, two);
    assert.equal(all(got.map((p) => p.text + p.last).join("")).split("").sort().join(""), all(text).split("").sort().join(""), text);
    assert.equal(got.flatMap((p) => p.marks).length, text.match(/\[[12]\]/g)?.length ?? 0, text);
  }
});

test("a mail has one number in all answers, and says when you do not know its sender", () => {
  const turns = [{ question: "a", answer: { answer: "x", sources: [source(1, 5)] } }, { question: "b", error: "no" }, { question: "c", answer: { answer: "y", sources: [source(1, 6, { stranger: true }), source(2, 5)] } }];
  const got = sources(turns, new Date("2026-11-16T12:00:00Z"));
  assert.deepEqual(got.map((m) => m.id), ["m-5", "m-6"]);
  assert.match(got[1].sub, /\. You do not know this sender$/);
  assert.doesNotMatch(got[0].sub, /know/);
});

const field = (page, name = "Ask another question") => page.getByRole("textbox", { name });
/** Ask on the page of Ask, and wait for the page of the answer. On the phone, a button opens the field. */
async function ask(page, question, name = "Ask a question", phone = false) {
  if (phone) await page.getByRole("button", { name }).click();
  await field(page, name).fill(question);
  if (phone) await page.getByRole("button", { name: "Ask", exact: true }).click();
  else await field(page, name).press("Enter");
  await page.locator("main").getByRole("heading", { level: 1, name: question }).waitFor();
}
/** Each answer of the engine, as the test wants it. */
async function engine(page, reply) {
  const asked = [];
  await page.route("**/api/ask", async (route) => {
    asked.push(route.request().postDataJSON().question);
    await reply(route, asked.length);
  });
  return asked;
}

test("desktop: the answer, its mails, and the next question below the first", async () => {
  const page = await start(DESKTOP, "#/find/ask");
  const main = page.locator("main");
  await ask(page, "When does my flight leave?");
  await main.getByText(/^Your flight to Tokyo leaves/).waitFor();
  assert.match(await main.innerText(), /Iris read 6 mails\. 0\.3 cents\./);
  assert.match(await main.getByRole("complementary").innerText(), /From these mails\s+1\s+Your flight to Tokyo: QX7K2P\s+Example Air, .*You do not know this sender/);
  await main.getByRole("button", { name: /^Mail 1: Your flight to Tokyo: QX7K2P\. You do not know this sender$/ }).first().waitFor();
  // Enter asks. With no words, the field says what to write.
  await field(page).press("Enter");
  await main.getByRole("alert").getByText("For example: Who booked the hotel?").waitFor();
  await field(page).fill("What did Priya ask?");
  await field(page).press("Enter");
  await main.getByRole("heading", { level: 1, name: "What did Priya ask?" }).waitFor();
  await main.getByText(/^Priya asked you/).waitFor();
  assert.deepEqual(await main.locator("h2").allInnerTexts(), ["When does my flight leave?", "From these mails"]);
  assert.equal(await field(page).inputValue(), "");
  assert.deepEqual(await misfits(page), []);
  // A mark opens its mail, and the way back has the answers still.
  await main.getByRole("button", { name: /^Mail 2: / }).click();
  await page.waitForFunction(() => location.hash === "#/find/m-55210");
  await page.goBack();
  await main.getByText(/^Priya asked you/).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("no answer says what Iris read, and a failure gives the question back", async () => {
  const page = await start(DESKTOP, "#/find/ask");
  const main = page.locator("main");
  const none = (read) => ({ answer: null, sources: [], read, cost_micro_usd: 20_000 });
  const asked = await engine(page, (route, n) => (n === 2 ? route.fulfill({ status: 503, json: { error: "Iris reads new mail now. Ask again in a minute." } }) : route.fulfill({ json: none(n === 1 ? 12 : 0) })));
  await ask(page, "Where is my bike?");
  await main.getByText("Your mail does not answer this question.").waitFor();
  assert.match(await main.innerText(), /Iris read 12 mails\. 2 cents\.\s+Try a name, a subject or a date\./);
  assert.equal(await main.getByRole("complementary").count(), 0);
  await field(page).fill("Who sold the bike?");
  await field(page).press("Enter");
  await main.getByText(/Iris reads new mail now\./).waitFor();
  assert.equal(await field(page).inputValue(), "Who sold the bike?");
  await main.getByRole("button", { name: "Try again" }).click();
  await main.getByText("Iris found no mail for this question.").waitFor();
  assert.doesNotMatch(await main.locator(".now").innerText(), /Iris read/);
  assert.deepEqual(asked, ["Where is my bike?", "Who sold the bike?", "Who sold the bike?"]);
  // The failed one does not stay above the answer.
  assert.deepEqual(await main.locator("h2").allInnerTexts(), ["Where is my bike?"]);
  assert.equal(await field(page).inputValue(), "");
  await page.close();
});

test("the same question again opens its answer and asks nothing", async () => {
  const page = await start(DESKTOP, "#/find/ask");
  const main = page.locator("main");
  const asked = await engine(page, (route) => route.fulfill({ json: { answer: `It is ${route.request().postDataJSON().question.length}.`, sources: [], read: 1, cost_micro_usd: 3_000 } }));
  const title = (name) => main.getByRole("heading", { level: 1, name }).waitFor();
  await ask(page, "Is it paid?");
  for (const [question, above] of [["And the hotel?", ["Is it paid?"]], ["And the hotel?", ["Is it paid?"]], [" Is it paid? ", ["And the hotel?"]]]) {
    await field(page).fill(question);
    await field(page).press("Enter");
    await title(question.trim());
    await main.locator(".now").getByText(`It is ${question.trim().length}.`).waitFor();
    assert.deepEqual(await main.locator("h2").allInnerTexts(), above);
    assert.equal(await field(page).inputValue(), "");
  }
  assert.deepEqual(asked, ["Is it paid?", "And the hotel?"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a mail keeps its number when an older question is asked again", async () => {
  const page = await start(DESKTOP, "#/find/ask");
  const main = page.locator("main");
  await engine(page, (route, n) => route.fulfill({ json: { answer: `Fact ${n} [1].`, sources: [source(1, n)], read: 1, cost_micro_usd: null } }));
  await ask(page, "First?");
  await main.getByText("Fact 1.").waitFor();
  for (const [question, fact] of [["Second?", 2], ["First?", 1]]) {
    await field(page).fill(question);
    await field(page).press("Enter");
    await main.locator(".now").getByText(`Fact ${fact}.`).waitFor();
    for (const n of [1, 2]) await main.getByRole("button", { name: `Mail ${n}: Letter ${n}` }).waitFor();
    assert.match(await main.getByRole("complementary").innerText(), /1\s+Letter 1\s[^]*2\s+Letter 2/);
  }
  await page.close();
});

test("Try again keeps another question that waits in the field", async () => {
  const page = await start(DESKTOP, "#/find/ask");
  const main = page.locator("main");
  const asked = await engine(page, (route, n) => (n === 1 ? route.fulfill({ status: 503, json: { error: "Not now." } }) : route.fulfill({ json: { answer: "Yes.", sources: [], read: 1, cost_micro_usd: null } })));
  await ask(page, "Is it paid?");
  await main.getByText("Not now.").waitFor();
  await field(page).fill("And the hotel?");
  await main.getByRole("button", { name: "Try again" }).click();
  await main.getByText("Yes.").waitFor();
  assert.equal(await field(page).inputValue(), "And the hotel?");
  assert.deepEqual(asked, ["Is it paid?", "Is it paid?"]);
  await page.close();
});

test("one question at a time, and at most 500 characters", async () => {
  const page = await start(DESKTOP, "#/find/ask");
  const main = page.locator("main");
  let free;
  const wait = held(new Promise((done) => (free = done)));
  const asked = await engine(page, async (route) => {
    await wait;
    await route.fulfill({ json: { answer: "Yes.", sources: [], read: 1, cost_micro_usd: null } });
  });
  await ask(page, "Is it paid?");
  await main.getByText("Iris reads your mail").waitFor();
  await field(page).fill("And the hotel?");
  await field(page).press("Enter");
  free();
  await main.getByText("Yes.").waitFor();
  assert.deepEqual(asked, ["Is it paid?"]);
  assert.equal(await field(page).inputValue(), "And the hotel?", "The words wait for the person.");
  await field(page).fill("a".repeat(501));
  await main.getByText("This question has 501 characters. Write at most 500.").waitFor();
  await field(page).press("Enter");
  await page.getByText("This question is too long").waitFor();
  assert.equal(asked.length, 1);
  // The engine counts characters, and 🙂 is one.
  await field(page).fill(`${"a".repeat(498)}🙂?`);
  await field(page).press("Enter");
  await main.getByRole("heading", { level: 1, name: "🙂?" }).waitFor();
  assert.equal(asked.length, 2);
  await page.close();
});

test("a press near a mark opens the nearest one, also with marks on each side and on the next line", async () => {
  const mails = [1, 2, 3, 4].map((n) => source(n));
  const answer = Array.from({ length: 6 }, () => "Dana and Priya both say that the hotel is paid [1][2][3]. The train is not [4].").join(" ");
  for (const [size, apart] of [[DESKTOP, 28], [PHONE, 44], [{ ...PHONE, viewport: { width: 320, height: 640 } }, 44]]) {
    const page = await start(size, "#/find/ask");
    const main = page.locator("main");
    await engine(page, (route) => route.fulfill({ json: { answer, sources: mails, read: 4, cost_micro_usd: null } }));
    await ask(page, "Is it paid?", undefined, size !== DESKTOP);
    await main.locator(".mark").nth(23).waitFor();
    const marks = await main.locator(".mark").evaluateAll((all) => all.map((e) => [e.dataset.mail, e.getBoundingClientRect()]).map(([id, r]) => ({ id, x: r.x + r.width / 2, y: r.y + r.height / 2 })));
    const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    marks.slice(1).forEach((m, i) => m.y !== marks[i].y || assert.ok(m.x - marks[i].x >= apart - 0.5, `${m.x - marks[i].x}`));
    for (const dx of [-20, 0, 20])
      for (const dy of [-13, 13]) {
        const at = { x: marks[1].x + dx, y: marks[1].y + dy };
        const want = marks.reduce((a, b) => (far(b, at) < far(a, at) ? b : a));
        if (size === DESKTOP) await page.mouse.click(at.x, at.y);
        else await page.touchscreen.tap(at.x, at.y);
        // A point with no mark near it opens nothing.
        if (Math.abs(want.x - at.x) > 22 || Math.abs(want.y - at.y) > 22) continue;
        await page.waitForFunction((id) => location.hash === `#/find/${id}`, want.id);
        await page.goBack();
        await main.locator(".mark").first().waitFor();
      }
    // A key opens the mark that has the focus.
    await main.locator(".mark").nth(2).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => location.hash === "#/find/m-3");
    await page.close();
  }
});

test("the page with no question asks for one", async () => {
  const page = await start(DESKTOP, "#/find/ask");
  await page.locator("main").getByRole("heading", { name: "Ask your mail." }).waitFor();
  await field(page, "Ask a question").fill("When does my flight leave?");
  await field(page, "Ask a question").press("Enter");
  await page.locator("main").getByText(/^Your flight to Tokyo leaves/).waitFor();
  await page.close();
});

test("phone: Enter keeps the next question in the open field while Iris reads", async () => {
  const page = await start(PHONE, "#/find/ask");
  const main = page.locator("main");
  let free;
  const wait = held(new Promise((done) => (free = done)));
  await page.route("**/api/ask", async (route) => (await wait, route.continue()));
  await ask(page, "When does my flight leave?", undefined, true);
  await main.getByText("Iris reads your mail").waitFor();
  await page.getByRole("button", { name: "Ask another question" }).click();
  await field(page).fill("What did Priya ask?");
  await field(page).press("Enter");
  assert.equal(await field(page).inputValue(), "What did Priya ask?");
  free();
  await main.getByText(/^Your flight to Tokyo leaves/).waitFor();
  await field(page).press("Enter");
  await main.locator(".now").getByText(/^Priya asked you/).waitFor();
  await page.close();
});

test("phone: the newest question comes to the top, and the way back stays in view", async () => {
  for (const viewport of [PHONE.viewport, { width: 320, height: 300 }]) {
    const page = await start({ ...PHONE, viewport }, "#/find/ask");
    const main = page.locator("main");
    await ask(page, "When does my flight leave?", undefined, true);
    await main.getByText(/^Your flight to Tokyo leaves/).waitFor();
    for (const question of ["What did Priya ask?", "What did Dana ask?"]) {
      await ask(page, question, "Ask another question", true);
      await main.locator(".now").getByText(/^Priya asked you/).waitFor();
    }
    const [strip, title] = await Promise.all([main.locator(".strip"), main.locator("h1")].map((e) => e.boundingBox()));
    assert.equal(strip.y, 0);
    assert.ok(title.y >= 48 && title.y < viewport.height - 100, `${viewport.height}: ${title.y}`);
    assert.deepEqual(await misfits(page), []);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});
