// What Iris watches for: the row in Find, the start, the stop and its way back, and the page of a watch
// in headless Chromium (docs/specs/2026-11-16-watch.md and docs/specs/2026-12-25-new-look.md, "Find").
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, held, serve } from "./ui-page.mjs";

const { dayWord, watchHint, watchRow } = await load("/src/ui/find.ts");
const { factDay } = await load("/src/ui/say.ts");
const { access } = await load("/src/access.svelte.ts");
access.zone = "Europe/London";
const NOW = new Date("2026-11-17T09:41:00Z");
const { start } = await serve("ui-watch");

const field = (page) => page.getByRole("textbox", { name: "Search or ask" });
const list = (page) => page.getByRole("region", { name: "Find", exact: true });
const row = (page, name) => list(page).getByRole("button", { name });

test("a watch takes the full words, and its row says it", () => {
  assert.equal(watchHint("vis"), "One notice, for the full word “vis”");
  assert.equal(watchHint("visa decision "), "One notice, for the full words “visa decision”");
  assert.equal(watchHint("from:dana"), "One notice, in your brief");
  assert.equal(watchHint('from:"Dana W" after:2026-01-31'), "One notice, in your brief");
  for (const text of ["from:dana vis", "vis from:dana", 'from:"Dana W" vis', '"visa dec', '"visa decision"']) {
    assert.equal(watchHint(text), "One notice, for full words only", text);
  }
});

test("a watch says since when, or when the mail came", () => {
  const watch = { id: "w-1", text: "visa from:consulate", created: "2026-11-12T09:00:00Z", state: "waits", arrived: null, message: null };
  assert.equal(watchRow(watch, NOW).sub, "Since Nov 12");
  assert.equal(watchRow({ ...watch, state: "arrived", arrived: "2026-11-17T08:00:00Z" }, NOW).sub, "The mail came today");
  // With its mail, the day is the day of the mail. The provider can give none.
  const came = (received) => ({ ...watch, state: "arrived", arrived: "2026-11-17T08:00:00Z", message: { id: "m-1", thread: "t-1", received, from: { name: "Visa Office", address: "visa@consulate.example" }, subject: "x", labels: [] } });
  assert.deepEqual([came("2026-11-14T08:00:00Z"), came(null)].map((w) => watchRow(w, NOW).sub), ["The mail came Nov 14", "The mail came"]);
  // The name of a dangerous mail proves nothing.
  assert.deepEqual(watchRow(came(null), NOW, new Map([["m-1", true]])), { id: "w-1", title: watch.text, sub: "visa@consulate.example", face: { text: "V" }, chip: { text: "Dangerous", tone: "bad" } });
  assert.equal(dayWord("2026-11-16T23:30:00Z", NOW), "yesterday");
  assert.equal(factDay("2026-11-12T09:00:00Z", NOW), "November 12");
  assert.equal(factDay("2025-11-12T09:00:00Z", NOW), "November 12, 2025");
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
  const wait = held(new Promise((done) => (free = done)));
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
  const wait = held(new Promise((done) => (free = done)));
  await page.route(/api\/watches$/, async (route) => {
    if (route.request().method() !== "GET") made += 1;
    await wait;
    await route.continue();
  });
  await page.goto(page.url().replace(/#.*/, "#/find"));
  await page.reload();
  await field(page).fill("invoice from:dana");
  await row(page, /Tell me when a new mail matches/).click();
  await row(page, /Iris starts to watch/).waitFor();
  free();
  await row(page, /Iris watches for these words/).waitFor();
  assert.equal(made, 0);
  await page.close();
});

test("other words for the same search get the watch that is there, also while its stop waits", async () => {
  const page = await start(DESKTOP, "#/find");
  await page.clock.install();
  await page.reload();
  const watches = () => page.evaluate(async () => (await (await fetch("api/watches")).json()).map((w) => w.id));
  const before = await watches();
  // The engine says that the texts are the same search: it gives the watch that waits.
  await page.route(/api\/watches$/, async (route) => {
    const old = route.request().method() === "POST" && (await (await route.fetch({ method: "GET", postData: undefined })).json()).find((w) => w.id === "w-1");
    await (old ? route.fulfill({ status: 201, json: old }) : route.continue());
  });
  // Only the engine knows that this is the same search, so the row offers a watch first.
  await field(page).fill("from:dana, INVOICE");
  await row(page, /Tell me when a new mail matches/).click();
  await row(page, /Iris watches for these words/).click();
  const main = page.locator("main");
  await main.getByRole("heading", { name: "invoice from:dana" }).waitFor();
  assert.deepEqual(await watches(), before);
  // The stop waits for 5 seconds. The person wants the watch again, in new words.
  await main.getByRole("button", { name: "Stop watching" }).click();
  await field(page).fill("Invoice from:dana");
  await row(page, /Tell me when a new mail matches/).click();
  await row(page, /Iris watches for these words/).waitFor();
  await page.clock.runFor(6000);
  assert.deepEqual(await watches(), before);
  // The stop is on its way when the person asks again: a new watch comes after it.
  let free;
  const wait = held(new Promise((done) => (free = done)));
  await page.route("**/api/watches/*/remove", async (route) => (await wait, route.continue()));
  const id = await page.evaluate(() => location.hash.split("/").at(-1));
  await main.getByRole("button", { name: "Stop watching" }).click();
  await page.clock.runFor(6000);
  await field(page).fill("INVOICE from:dana");
  await row(page, /Tell me when a new mail matches/).click();
  free();
  await row(page, /Iris watches for these words/).waitFor();
  const after = await watches();
  assert.deepEqual([after.includes(id), after.length], [false, before.length]);
  // The tests share one server, so the next one gets the watches of before.
  await page.unroute("**/api/watches/*/remove");
  const added = after.find((w) => !before.includes(w));
  await page.evaluate(async (paths) => {
    for (const path of paths) await fetch(`api/watches/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  }, [`${added}/remove`, `${id}/restore`]);
  assert.deepEqual(await watches(), before);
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

test("a watch that is there keeps its place in the list, and its day follows the clock", async () => {
  const page = await start(DESKTOP, "#/find");
  await page.clock.install({ time: new Date("2026-11-16T12:00:00Z") });
  const one = { id: "w-1", text: "visa", created: "2026-11-16T09:00:00Z", state: "waits", arrived: null, message: null };
  const two = { ...one, id: "w-2", text: "lease" };
  // The engine says that "Visa," is the search of the older watch. The read after the start does not come.
  let made = false;
  await page.route(/api\/watches$/, (route) => {
    if (route.request().method() === "POST") return (made = true), route.fulfill({ status: 201, json: one });
    return made ? route.abort() : route.fulfill({ json: [two, one] });
  });
  await page.reload();
  await row(page, /visa Since today/).waitFor();
  await field(page).fill("Visa,");
  await row(page, /Tell me when a new mail matches/).click();
  await row(page, /Iris watches for these words/).waitFor();
  await field(page).fill("");
  const names = async () => (await list(page).locator(".row").allInnerTexts()).filter((text) => /Since/.test(text)).map((text) => /visa|lease/.exec(text)[0]);
  await row(page, /visa Since today/).waitFor();
  assert.deepEqual(await names(), ["lease", "visa"]);
  await page.clock.fastForward(20 * 3_600_000);
  await row(page, /visa Since yesterday/).waitFor();
  await page.close();
});

test("no row of a watch moves while the lists are open", async () => {
  const page = await start(DESKTOP, "#/find");
  const watch = (n, text) => ({ id: `w-${n}`, text, created: "2026-11-16T09:00:00Z", state: "waits", arrived: null, message: null });
  let all = [watch(3, "three"), watch(2, "two"), watch(1, "one")];
  await page.route(/api\/watches$/, (route) => route.fulfill({ json: all }));
  await page.reload();
  const names = async () => (await list(page).locator(".row").allInnerTexts()).flatMap((text) => /\b(one|two|three|four)\b/.exec(text)?.[0] ?? []);
  await row(page, /three Since/).waitFor();
  // Another window stops one and starts one.
  all = [watch(4, "four"), all[0], all[2]];
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await row(page, /four Since/).waitFor();
  await row(page, /two This watch is over/).waitFor();
  assert.deepEqual(await names(), ["three", "two", "one", "four"]);
  // A new visit has the order and the watches of now.
  await field(page).fill("zebra");
  await row(page, /Tell me when a new mail matches/).waitFor();
  await field(page).fill("");
  await row(page, /four Since/).waitFor();
  assert.deepEqual(await names(), ["four", "three", "one"]);
  await page.close();
});

test("other words for the same search have the Undo of its watch, and it asks the engine nothing", async () => {
  const page = await start(DESKTOP, "#/find/w-1");
  await page.clock.install();
  await page.reload();
  // The engine says that both texts are the same search.
  await page.route(/api\/search/, (route) => route.fulfill({ json: { messages: [], hostile: [], watch: "w-1" } }));
  await page.locator("main").getByRole("button", { name: "Stop watching" }).click();
  await field(page).fill("Dana's INVOICE");
  await row(page, /Undo: watch for these words/).waitFor();
  const sent = [];
  page.on("request", (r) => /api\/watches/.test(r.url()) && sent.push(r.url()));
  await row(page, /Undo: watch for these words/).click();
  await row(page, /Iris watches for these words/).waitFor();
  assert.deepEqual(sent, []);
  await page.close();
});

test("a watch that comes back is there again, and it can stop again", async () => {
  const page = await start(DESKTOP, "#/find/w-1");
  await page.clock.install();
  await page.reload();
  const main = page.locator("main");
  const there = () => page.evaluate(async () => (await (await fetch("api/watches")).json()).some((w) => w.id === "w-1"));
  for (let turn = 1; turn <= 2; turn += 1) {
    await main.getByRole("button", { name: "Stop watching" }).click();
    await main.getByText("You stopped this watch").waitFor();
    await page.clock.runFor(6000);
    await main.getByRole("button", { name: "Watch again" }).waitFor();
    assert.equal(await there(), false);
    // The person takes the stop back in the list of the decisions, or in another window.
    await page.evaluate(() => fetch("api/watches/w-1/restore", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await main.getByRole("button", { name: "Stop watching" }).waitFor();
    await row(page, /invoice from:dana Since/).waitFor();
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the page of a watch shows no older answer of its mail, because that one can be safe and the mail is not", async () => {
  const page = await start(DESKTOP, "#/find/w-3");
  const main = page.locator("main");
  let [holds, free] = [[], () => {}];
  let wait = Promise.resolve();
  await page.route(/api\/messages\/m-90$/, async (route) => {
    await wait;
    if (holds === null) return route.abort();
    const mail = await (await route.fetch()).json();
    await route.fulfill({ json: { ...mail, text: "Look at https://trick.example/now", holds } });
  });
  await page.reload();
  const link = main.locator("a[href*='trick.example']");
  await link.waitFor();
  const away = async () => {
    await page.goto(page.url().replace(/#.*/, "#/find/w-1"));
    await main.getByRole("heading", { name: "invoice from:dana" }).waitFor();
  };
  const back = () => page.goto(page.url().replace(/#.*/, "#/find/w-3"));
  await away();
  [holds, wait] = [["spam"], held(new Promise((done) => (free = done)))];
  await back();
  await main.getByRole("heading", { name: "Your visa application: decision" }).waitFor();
  assert.equal(await link.count(), 0);
  free();
  await main.getByText("Dangerous", { exact: true }).waitFor();
  assert.equal(await link.count(), 0);
  // Iris cannot read the mail now, so it does not know.
  await away();
  holds = null;
  await back();
  await main.getByText("Iris could not read this mail.").waitFor();
  assert.equal(await main.getByText(/trick\.example/).count(), 0);
  await page.close();
});

test("a mail that Iris could not read again keeps its words, and no link of it opens until it can", async () => {
  const page = await start(DESKTOP, "#/find/w-3");
  const main = page.locator("main");
  let bad = false;
  await page.route(/api\/messages\/m-90$/, async (route) => {
    if (bad) return route.fulfill({ status: 500, json: { error: "The store is busy." } });
    await route.fulfill({ json: { ...(await (await route.fetch()).json()), text: "Look at https://trick.example/now" } });
  });
  await page.reload();
  const link = main.locator("a[href*='trick.example']");
  await link.waitFor();
  bad = true;
  // The same as after an engine that did not answer for some time.
  await page.evaluate(async () => (await import("/src/ui/load.svelte.ts")).wake());
  await main.getByText("Iris could not read this mail again, so its links do not open. The store is busy.").waitFor();
  assert.equal(await main.getByText(/trick\.example/).count(), 1);
  assert.equal(await link.count(), 0);
  bad = false;
  await main.getByRole("button", { name: "Try again" }).click();
  await link.waitFor();
  assert.equal(await main.getByText(/could not read this mail/).count(), 0);
  await page.close();
});

test("a watched mail that is dangerous now says so, and no link of it opens", async () => {
  const page = await start(DESKTOP, "#/find");
  let holds = ["spam"];
  // The label of spam comes with no mark, and a check of the links can wait.
  await page.route(/api\/messages\/m-90$/, async (route) => {
    const mail = await (await route.fetch()).json();
    await route.fulfill({ json: { ...mail, text: "Look at https://trick.example/now", hostile: [], released: null, holds } });
  });
  const main = page.locator("main");
  for (const [now, chip, links] of [[["spam"], "Dangerous", 0], [["check"], "Iris checks it", 0], [[], "", 1]]) {
    holds = now;
    await page.goto(page.url().replace(/#.*/, "#/find/w-3"));
    await page.reload();
    await main.getByText(/trick\.example/).first().waitFor();
    assert.equal(await main.locator("a[href*='trick.example']").count(), links, now.join());
    if (chip) await main.getByText(chip, { exact: true }).waitFor();
  }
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
  // The engine still has the watch, so the row is the way back and not a new watch.
  await row(page, /Undo: watch for these words/).waitFor();
  assert.equal(await row(page, /Tell me when a new mail matches/).count(), 0);
  await row(page, /Undo: watch for these words/).click();
  await row(page, /Iris watches for these words/).waitFor();
  await page.locator("main").getByRole("button", { name: "Stop watching" }).waitFor();
  await page.clock.fastForward(6000);
  await page.waitForLoadState("networkidle");
  assert.deepEqual(sent, []);
  // After the time for Undo, the words get a new watch.
  await page.locator("main").getByRole("button", { name: "Stop watching" }).click();
  await page.clock.runFor(6000);
  await row(page, /Tell me when a new mail matches/).waitFor();
  assert.deepEqual(sent.length, 1);
  await page.evaluate((path) => fetch(path.replace("remove", "restore"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), sent[0]);
  await page.close();
});

test("a mail that Iris watched for has the face of its row, and Done is the next step, as on the page of a notice", async () => {
  const page = await start(DESKTOP, "#/brief/w-3");
  const look = (face) => face.evaluate((el) => [el.innerText, el.classList.contains("square")]);
  const rows = { "#/brief/w-3": ["Brief", /Your visa application: decision/], "#/find/w-3": ["Find", /visa from:consulate/] };
  const faces = async (hash, wanted) => {
    await page.goto(page.url().replace(/#.*/, hash));
    await page.locator("main .came").waitFor();
    const mine = page.getByRole("region", { name: rows[hash][0], exact: true }).getByRole("button", { name: rows[hash][1] });
    for (const face of [mine.locator(".face"), page.locator("main .face").first(), page.locator("main .came .face")]) assert.deepEqual(await look(face), [wanted, true], hash);
  };
  for (const hash of Object.keys(rows)) await faces(hash, "CV");
  await page.locator("main .btn.go").getByText("Done", { exact: true }).waitFor();
  // A sender with no name.
  const from = { name: null, address: "no-reply@embassy.example" };
  await page.route("**/api/watches", async (route) => route.fulfill({ json: (await (await route.fetch()).json()).map((w) => (w.id === "w-3" ? { ...w, message: { ...w.message, from } } : w)) }));
  await page.reload();
  for (const hash of Object.keys(rows)) await faces(hash, "E");
  await page.unroute("**/api/watches");
  // The mail left the mailbox.
  await page.route("**/api/watches", async (route) => route.fulfill({ json: (await (await route.fetch()).json()).map((w) => (w.id === "w-3" ? { ...w, message: null } : w)) }));
  await page.reload();
  await page.locator("main").getByText("It is not in your mailbox any more.").waitFor();
  await page.locator("main .btn.go").getByText("Done", { exact: true }).waitFor();
  // A watch that waits needs nothing from the person.
  await page.goto(page.url().replace(/#.*/, "#/find/w-1"));
  await page.locator("main").getByRole("button", { name: "Stop watching" }).waitFor();
  assert.equal(await page.locator("main .btn.go").count(), 0);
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

/** An engine with one mail that came for three watches and for the notice of a rule. `page.engine` has what is open, and `sent` each request that changed it. */
async function oneMail() {
  const page = await start(DESKTOP, "#/find");
  await page.clock.install({ time: new Date("2026-11-16T12:00:00Z") });
  const message = { id: "m-90", thread: "t-90", received: "2026-11-16T09:41:00Z", from: { name: "Consulate Visa Office", address: "visa@consulate.example" }, subject: "Your visa application: decision", labels: ["INBOX"] };
  const came = (n, text) => ({ id: `w-${n}`, text, created: "2026-11-09T08:00:00Z", state: "arrived", arrived: "2026-11-16T09:42:00Z", message });
  const waits = (n, text) => ({ id: `w-${n}`, text, created: "2026-11-09T08:00:00Z", state: "waits", arrived: null, message: null });
  const notice = (n, about) => ({ id: `n-${n}`, rule: n, rule_name: "Visa", title: "Consulate Visa Office", text: about.subject, created: about.received, message: about });
  const watches = [came(3, "visa from:consulate"), came(2, '"visa application"'), came(1, "embassy"), waits(9, "lease")];
  const notices = [notice(70, message), notice(71, { ...message, id: "m-91", thread: "t-91", subject: "Opening hours" })];
  const engine = (page.engine = { ended: [], sent: [], fails: false });
  const open = (list) => list.filter((x) => !engine.ended.includes(x.id));
  await page.route(/api\/watches$/, (route) => route.fulfill({ json: open(watches) }));
  await page.route(/api\/notices(\?|$)/, (route) => route.fulfill({ json: { count: open(notices).length, notices: open(notices), next: null } }));
  await page.route(/api\/(watches|notices)\/[^/]+\/(remove|done|restore|reopen)(\?|$)/, (route) => {
    const [id, verb] = new URL(route.request().url()).pathname.split("/").slice(-2);
    if (engine.fails) return route.fulfill({ status: 500, json: { error: "The store is busy." } });
    engine.sent.push(`${id} ${verb}`);
    const mail = ["w-3", "w-2", "w-1", "n-70"];
    const ended = mail.includes(id) ? open(mail.map((m) => ({ id: m }))).map((m) => m.id) : [id];
    engine.ended = verb === "restore" || verb === "reopen" ? [] : [...engine.ended, ...ended];
    return route.fulfill({ json: verb === "remove" ? { removed: id, ended } : { ...notice(70, message), done: verb === "done" && id, changed: true, ended } });
  });
  page.rows = (name) => page.getByRole("region", { name: "Brief", exact: true }).getByRole("button", { name });
  page.to = (hash) => page.goto(page.url().replace(/#.*/, hash));
  return page;
}
const VISA = /Your visa application: decision/;

test("one mail that came for some watches and a rule is one notice: one Done ends all, one Undo keeps all", async () => {
  const page = await oneMail();
  const { engine } = page;
  const main = page.locator("main");
  await page.to("#/brief");
  await page.reload();
  await page.rows(VISA).waitFor();
  assert.equal(await page.rows(VISA).count(), 1);
  await page.rows(VISA).click();
  await main.getByText(/"visa application".*embassy/).first().waitFor();
  const done = main.getByRole("button", { name: "Done", exact: true });
  await done.click();
  await main.getByRole("button", { name: "Undo" }).click();
  await done.waitFor();
  await page.clock.runFor(6000);
  assert.deepEqual(engine.sent, []);
  // Nothing ended when the engine could not do it, so nothing is lost.
  engine.fails = true;
  await done.click();
  await page.clock.runFor(6000);
  await page.getByText("Iris could not stop the watch").waitFor();
  await done.waitFor();
  engine.fails = false;
  await done.click();
  // The watches were over when the mail came, so the words can have a new watch at once. Each page of them has the Undo.
  await page.to("#/find/w-2");
  await main.getByRole("button", { name: "Undo" }).waitFor();
  await field(page).fill("visa from:consulate");
  await row(page, /Tell me when a new mail matches/).waitFor();
  await field(page).fill("");
  const last = page.waitForResponse(/remove\?mail=m-90$/);
  await page.clock.runFor(6000);
  await last;
  assert.deepEqual(engine.sent, ["w-3 remove"]);
  await page.to("#/brief");
  await page.rows(/Opening hours/).waitFor();
  assert.equal(await page.rows(VISA).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Done ends also what this window did not read yet: a watch and a notice that came meanwhile", async () => {
  const page = await oneMail();
  const { engine } = page;
  // The lists of this window are from before the two other watches and the notice had the mail.
  let old = true;
  await page.route(/api\/watches$/, (route) => (old ? route.fulfill({ json: [{ id: "w-3", text: "visa", created: "2026-11-09T08:00:00Z", state: "arrived", arrived: "2026-11-16T09:42:00Z", message: { id: "m-90", thread: "t-90", received: "2026-11-16T09:41:00Z", from: { name: "Consulate Visa Office", address: "visa@consulate.example" }, subject: "Your visa application: decision", labels: ["INBOX"] } }] }) : route.fallback()));
  await page.route(/api\/notices(\?|$)/, (route) => (old ? route.fulfill({ status: 503, json: { error: "The store is busy." } }) : route.fallback()));
  await page.to("#/find/w-3");
  await page.reload();
  await page.locator("main").getByRole("button", { name: "Done", exact: true }).click();
  const last = page.waitForResponse(/remove\?mail=m-90$/);
  await page.clock.runFor(6000);
  await last;
  old = false;
  assert.deepEqual([engine.sent, engine.ended], [["w-3 remove"], ["w-3", "w-2", "w-1", "n-70"]]);
  await page.to("#/brief");
  await page.clock.runFor(60_000);
  await page.rows(/Opening hours/).waitFor();
  assert.equal(await page.rows(VISA).count(), 0);
  await page.close();
});

test("Done on the page of the notice of a watched mail is one step too, and Undo brings back the watches", async () => {
  const page = await oneMail();
  const { engine } = page;
  const main = page.locator("main");
  await page.route(/api\/notices\/n-70$/, async (route) => route.fulfill({ json: { id: "n-70", rule: 7, rule_name: "Visa", title: "Consulate Visa Office", text: "Your visa application: decision", created: "2026-11-16T09:41:00Z", message: null, done: engine.ended.includes("n-70") } }));
  await page.to("#/brief/n-70");
  await page.reload();
  await page.rows(VISA).waitFor();
  await main.getByRole("button", { name: "Done", exact: true }).click();
  await main.getByRole("button", { name: "Undo" }).waitFor();
  assert.deepEqual([engine.sent, engine.ended.length], [["n-70 done"], 4]);
  await page.clock.runFor(60_000);
  await page.rows(VISA).waitFor({ state: "detached" });
  await main.getByRole("button", { name: "Undo" }).click();
  await page.rows(VISA).waitFor();
  assert.deepEqual(engine.sent, ["n-70 done", "n-70 reopen"]);
  await page.close();
});
