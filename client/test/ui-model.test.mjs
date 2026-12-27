// What reads the mail: the test before the save, the key that never comes back, and the money.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { load } from "./render.mjs";
import { DESKTOP, held, misfits, PHONE } from "./ui-page.mjs";
import { row, settings } from "./ui-settings.mjs";
import * as fixtures from "../dev/fixtures.ts";

const words = await load("/src/ui/model.ts");
const start = await settings("ui-model");
const pane = (page, name) => page.locator(".pane").getByRole("button", { name, exact: true });
const alert = (page, hasText) => page.locator(".pane").getByRole("alert").filter({ hasText }).waitFor();
// No real key has this form.
const KEY = "not-a-real-key";
const REFUSED = [400, { error: "Anthropic refused the API key: nothing changed", field: "key" }];

/** An engine with one model setting. `own` changes or adds an answer. */
function engine(more, own = {}) {
  let now = { ...fixtures.model, model: more && { ...fixtures.model.model, ...more } };
  const save = (next) => ((now = { ...now, ...next }), { ...now, unchecked: null });
  return {
    model: () => now,
    "POST model/list": ({ provider }) => ({ models: provider === "local" ? [{ id: "one", name: "one", price_in: null, price_out: null }, { id: "two", name: "two", price_in: null, price_out: null }] : fixtures.models, prices_from: "2026-12-22" }),
    "POST model": ({ provider, model, base_url }) => save({ model: { ...fixtures.model.model, provider, model, base_url: base_url ?? null, has_key: provider === "anthropic", budget_left: null, ...(provider === "local" ? { price_in: null, price_out: null } : {}) } }),
    "POST model/key": () => save({}),
    "POST model/jobs": ({ model = now.jobs.model, limit_usd = now.jobs.limit_usd }) => save({ jobs: { model, limit_usd } }),
    "POST model/estimate": { messages: 412, recent: 120, cost: "1.8", code: "code-1" },
    "POST model/budget": ({ budget }) => save({ model: { ...now.model, budget_left: budget } }),
    ...own,
  };
}
const sent = (page, path) => page.sent.filter(([to]) => to === path).map(([, body]) => body);

test("an amount is read as the person means it, or refused", () => {
  for (const [text, amount] of [["5", "5"], ["5.00 USD", "5"], [" $5 ", "5"], ["5,50", "5.5"], ["0.000001", "0.000001"], ["007", "7"], ["10 dollars", "10"], ["0.50", "0.5"]]) assert.equal(words.usd(text), amount, text);
  for (const text of ["", "-1", "1,000", "1.000.000", "five", "1e3", "5 EUR", ".5", "5.", "0.0000001", "1 2"]) assert.equal(words.usd(text), undefined, text);
});

test("each amount that Iris takes is a plain number, and it is the one that the person wrote", () => {
  // A fixed seed, so a failure comes again.
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const signs = ["0", "1", "5", "9", ".", ",", " ", "$", "-", "+", "e", "x", "U", "S", "D", "usd", "dollars", "\u0661", "\n"];
  let taken = 0;
  for (let i = 0; i < 50_000; i++) {
    const text = Array.from({ length: next(8) }, () => signs[next(signs.length)]).join("");
    const amount = words.usd(text);
    if (amount === undefined) continue;
    taken++;
    // The engine takes at most 6 places. The digits are those of the text, and no sign or exponent gets lost.
    assert.match(amount, /^(0|[1-9]\d*)(\.\d{1,6})?$/, JSON.stringify(text));
    assert.ok(!/[-+ex\u0661]/.test(text), JSON.stringify(text));
    assert.equal(Number(amount), Number(text.replace(",", ".").replace(/[^\d.]/g, "")), JSON.stringify(text));
    assert.equal(words.usd(amount), amount, "The same amount again gives the same text.");
  }
  assert.ok(taken > 500, `${taken} amounts`);
  for (let i = 0; i < 2000; i++) {
    const n = `${next(100_000)}.${String(next(1_000_000)).padStart(6, "0")}`;
    for (const text of [n, `$${n}`, `${n} USD`]) assert.equal(Number(words.usd(text)), Number(n), text);
    // A comma takes 1 or 2 places. With 3, it can be a thousand.
    const cents = n.slice(0, -4);
    assert.equal(Number(words.usd(`${cents.replace(".", ",")} usd`)), Number(cents), cents);
    assert.equal(words.usd(n.slice(0, -3).replace(".", ",")), undefined, n);
  }
});

test("Iris starts with the cheapest model of a known price, and offers enough money for the mail that waits", () => {
  assert.equal(words.cheapest(fixtures.models).id, "claude-haiku-5-5");
  assert.equal(words.cheapest([fixtures.models[3]]), undefined);
  // The price of what the model writes counts too, in each order of the list.
  const [low, even] = [["1", "20"], ["2", "3"]].map(([price_in, price_out]) => ({ id: price_in, name: price_in, price_in, price_out }));
  for (const list of [[low, even], [even, low]]) assert.equal(words.cheapest(list), even);
  const of = (cost, messages = 412) => ({ messages, recent: 0, cost, code: "c" });
  assert.equal(words.offer(of("1.8")), "5.00");
  assert.equal(words.offer(of("40.2")), "51.00");
  assert.equal(words.costs(of("1.8")), "Iris must read about 412 mails. That costs about 1.80 USD. Each new mail costs a little more.");
  assert.equal(words.costs(of("0.004", 1)), "Iris must read about 1 mail. That costs less than 0.01 USD. Each new mail costs a little more.");
  assert.equal(words.costs(of("0", 0)), "No mail waits now. Each new mail costs a little.");
});

test("the first model: Iris tests the key, saves it, and then asks for the money", async () => {
  let good = false;
  const api = engine(null);
  const list = api["POST model/list"];
  const page = await start(DESKTOP, "#/settings/model", { ...api, "POST model/list": (body) => (good ? list(body) : REFUSED) });
  await page.getByText("Choose what reads your mail", { exact: true }).waitFor();
  await pane(page, "Test and save").click();
  await alert(page, "Choose one of the two first.");
  await page.getByText("Anthropic", { exact: true }).click();
  await pane(page, "Test and save").click();
  await alert(page, "Paste your key first.");
  assert.deepEqual(page.sent, []);
  const field = page.getByLabel("API key");
  assert.equal(await field.getAttribute("type"), "password");
  await field.fill(` ${KEY} `);
  await pane(page, "Test and save").click();
  await alert(page, "Anthropic refused this key. Check it, or get a new one.");
  assert.deepEqual(sent(page, "model"), [], "A refused key is not saved.");
  good = true;
  await pane(page, "Test and save").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  assert.deepEqual(sent(page, "model"), [{ provider: "anthropic", model: "claude-haiku-5-5", key: KEY }]);
  await page.getByText("Iris must read about 412 mails.").waitFor();
  await pane(page, "Approve").click();
  await page.getByText("You approved 5.00 USD").waitFor();
  assert.deepEqual(sent(page, "model/budget"), [{ code: "code-1", budget: "5" }]);
  await row(page, /^What reads your mail 5\.00 USD left$/).waitFor();
  // The key is nowhere: not in the page, not in a field, not in the address, not in the storage.
  const left = await page.evaluate(() => [document.documentElement.outerHTML, ...[...document.querySelectorAll("input")].map((i) => i.value), location.href, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })].join("\n"));
  assert.ok(!left.includes(KEY));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a typed key goes when the page closes, and the other words stay", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({}));
  await page.getByLabel("API key").fill(KEY);
  await page.getByLabel("Iris may spend on one job").fill("2");
  await row(page, /^Time zone/).click();
  await page.getByRole("heading", { name: "Time zone" }).waitFor();
  await row(page, /^What reads your mail/).click();
  await page.getByText("Not saved yet.").waitFor();
  assert.equal(await page.getByLabel("API key").inputValue(), "");
  assert.equal(await page.getByLabel("Iris may spend on one job").inputValue(), "2");
  await pane(page, "Cancel").click();
  assert.equal(await page.getByLabel("Iris may spend on one job").inputValue(), "1.00 USD");
  assert.equal(await page.getByText("Not saved yet.").count(), 0);
  await page.close();
});

test("a new key keeps the model and the money, and a new job limit is a change of its own", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({}));
  await page.getByLabel("API key").fill(KEY);
  await page.getByLabel("Iris may spend on one job").fill("0.50 USD");
  await pane(page, "Test and save").click();
  await page.getByText("Saved. It works").waitFor();
  assert.deepEqual(sent(page, "model/key"), [{ key: KEY }]);
  assert.deepEqual(sent(page, "model/jobs"), [{ limit_usd: "0.5" }]);
  assert.deepEqual(sent(page, "model"), []);
  await row(page, /^What reads your mail 2\.86 USD left$/).waitFor();
  await page.getByLabel("Iris may spend on one job").fill("much");
  await pane(page, "Test and save").click();
  await alert(page, "Write an amount in USD, such as 0.50.");
  assert.equal(sent(page, "model/jobs").length, 1);
  await page.close();
});

test("another model says before the press that the money goes, and a model with no known price needs one", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({}));
  const model = page.getByLabel("Model", { exact: true }).first();
  await page.waitForFunction(() => document.querySelector(".pane select")?.options.length === 4);
  await model.selectOption("claude-next");
  await page.getByText("After that, you approve the money again.").waitFor();
  await pane(page, "Test and save").click();
  await alert(page, "Write both prices in USD, such as 1.50.");
  await page.getByLabel("USD for 1 million tokens that it reads").fill("3");
  await page.getByLabel("USD for 1 million tokens that it writes").fill("15");
  await pane(page, "Test and save").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  assert.deepEqual(sent(page, "model"), [{ provider: "anthropic", model: "claude-next", price_in: "3", price_out: "15" }]);
  await page.close();
});

test("your own server: Iris shows its models, asks for one, and needs no money", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({}));
  await page.getByText("My own server").click();
  await pane(page, "Test and save").click();
  await alert(page, "Write the address of your server first.");
  await page.getByLabel("Address of your AI server").fill("http://localhost:11434/v1");
  await pane(page, "Test and save").click();
  await alert(page, "Choose one of these models.");
  await page.getByLabel("Model", { exact: true }).selectOption("two");
  await pane(page, "Test and save").click();
  await page.getByText("Saved. It works").waitFor();
  assert.deepEqual(sent(page, "model"), [{ provider: "local", model: "two", base_url: "http://localhost:11434/v1" }]);
  await page.getByText("None. It runs on your machine").waitFor();
  await row(page, /^What reads your mail Your own server$/).waitFor();
  assert.equal(await page.getByText("Jobs that Iris does").count(), 0);
  await page.close();
});

test("another server has models of its own, and a late answer of the old one changes nothing", async () => {
  const lists = { "http://localhost:1/v1": ["one"], "http://localhost:2/v1": ["two", "three"] };
  let hold;
  const slow = held(new Promise((done) => (hold = done)));
  const page = await start(DESKTOP, "#/settings/model", engine({ provider: "local", model: "one", base_url: "http://localhost:1/v1", has_key: false, price_in: null, price_out: null }, {
    "POST model/list": async ({ base_url }) => {
      if (base_url.includes(":1/")) await slow;
      return { models: lists[base_url].map((id) => ({ id, name: id, price_in: null, price_out: null })), prices_from: "2026-12-22" };
    },
  }));
  const address = page.getByLabel("Address of your AI server");
  await address.fill("http://localhost:2/v1");
  // The first look at the old server ends only now.
  hold();
  await page.waitForTimeout(200);
  assert.equal(await page.getByLabel("Model", { exact: true }).count(), 0, "No model of the old server is there to choose.");
  await pane(page, "Test and save").click();
  await alert(page, "Choose one of these models.");
  assert.deepEqual(sent(page, "model"), [], "Iris does not send the old model to the new server.");
  await page.getByLabel("Model", { exact: true }).selectOption("three");
  await pane(page, "Test and save").click();
  await page.getByText("Saved. It works").waitFor();
  assert.deepEqual(sent(page, "model"), [{ provider: "local", model: "three", base_url: "http://localhost:2/v1" }]);
  await page.close();
});

test("a hosted model that Iris could not test says so where you approve the money", async () => {
  const api = engine(null);
  const page = await start(DESKTOP, "#/settings/model", { ...api, "POST model": (body) => ({ ...api["POST model"](body), unchecked: "No connection to Anthropic." }) });
  await page.getByText("Anthropic", { exact: true }).click();
  await page.getByLabel("API key").fill(KEY);
  await pane(page, "Test and save").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  await page.getByText("Saved, but not tested").waitFor();
  await page.close();
});

test("the AI is saved and the change of the jobs is not: the page says both, and has the way to the money", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({}, { "POST model/jobs": [500, { error: "The store is busy." }] }));
  const model = page.getByLabel("Model", { exact: true }).first();
  await page.waitForFunction(() => document.querySelectorAll(".pane select")[0]?.options.length > 1);
  const other = await model.evaluate((s) => [...s.options].find((o) => o.value !== s.value).value);
  await model.selectOption(other);
  // A limit that the engine would refuse stops both changes.
  for (const limit of ["0", "101"]) {
    await page.getByLabel("Iris may spend on one job").fill(limit);
    await pane(page, "Test and save").click();
    await alert(page, "Write an amount from 0.01 to 100 USD.");
  }
  assert.deepEqual(sent(page, "model"), []);
  await page.getByLabel("Iris may spend on one job").fill("2");
  await pane(page, "Test and save").click();
  await page.getByText("Only a part is saved").waitFor();
  assert.equal(sent(page, "model").length, 1);
  await page.getByText("The AI that reads your mail is saved. The change for the jobs is not.").waitFor();
  await pane(page, "Say how much Iris may spend").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  await page.close();
});

test("a new key is saved and the change of the jobs is not: the page says both, and the next press sends only the change of the jobs", async () => {
  let answer = [500, { error: "The store is busy." }];
  const api = engine({});
  const page = await start(DESKTOP, "#/settings/model", { ...api, "POST model/jobs": (body) => answer ?? api["POST model/jobs"](body) });
  await page.getByLabel("API key").fill(KEY);
  await page.getByLabel("Iris may spend on one job").fill("2");
  await pane(page, "Test and save").click();
  await page.getByText("Your new key is saved. The change for the jobs is not.").waitFor();
  await alert(page, "The store is busy.");
  answer = undefined;
  await pane(page, "Test and save").click();
  await page.getByText("It counts for each new job of Iris.").waitFor();
  assert.equal(await page.getByText("Only a part is saved").count(), 0);
  assert.equal(sent(page, "model/key").length, 1);
  await page.close();
});

test("a server with no model says what to do", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine(null, { "POST model/list": { models: [], prices_from: "2026-12-22" } }));
  await page.getByText("My own server").click();
  await page.getByLabel("Address of your AI server").fill("http://localhost:11434/v1");
  await pane(page, "Test and save").click();
  await alert(page, "This server has no model. Add one there first.");
  await page.close();
});

test("a new job limit does not say that the AI works", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({}, { "POST model/list": [502, { error: "No connection to Anthropic." }] }));
  await page.getByText("Iris could not test it now").waitFor();
  await page.getByLabel("Iris may spend on one job").fill("0.75");
  await pane(page, "Test and save").click();
  await page.getByText("It counts for each new job of Iris.").waitFor();
  assert.deepEqual(sent(page, "model/jobs"), [{ limit_usd: "0.75" }]);
  assert.equal(await page.getByText("It works").count(), 0);
  await page.getByText("Iris could not test it now").waitFor();
  await page.close();
});

test("a server that does not answer takes a name that you write, and the page says that it is not tested", async () => {
  const api = engine(null, { "POST model/list": [502, { error: "No connection to the server." }] });
  const save = api["POST model"];
  const page = await start(DESKTOP, "#/settings/model", { ...api, "POST model": (body) => ({ ...save(body), unchecked: "No connection to the server." }) });
  await page.getByText("My own server").click();
  await page.getByLabel("Address of your AI server").fill("http://localhost:11434/v1");
  await pane(page, "Test and save").click();
  await alert(page, "No connection to the server.");
  await page.getByLabel("Model", { exact: true }).fill("mine");
  await pane(page, "Test and save").click();
  await page.getByText("Saved, but not tested").waitFor();
  assert.equal(await page.getByText("It works").count(), 0);
  assert.deepEqual(sent(page, "model"), [{ provider: "local", model: "mine", base_url: "http://localhost:11434/v1" }]);
  await pane(page, "Test again").waitFor();
  await page.close();
});

test("a saved key that the provider refuses shows at the first look, on the page and in the list", async () => {
  let good = false;
  const api = engine({});
  const page = await start(DESKTOP, "#/settings/model", {
    ...api,
    "POST model/list": (body) => (good ? api["POST model/list"](body) : REFUSED),
    "POST model/key": () => ((good = true), api["POST model/key"]()),
  });
  await page.getByText("The API key does not work").waitFor();
  await row(page, /^What reads your mail The key does not work Needs you$/).waitFor();
  // The first look sends no key and changes nothing.
  assert.ok(page.sent.length);
  for (const one of page.sent) assert.deepEqual(one, ["model/list", { provider: "anthropic" }]);
  await page.getByLabel("API key").fill(KEY);
  await pane(page, "Test and save").click();
  await page.getByText("Saved. It works").waitFor();
  await row(page, /^What reads your mail 2\.86 USD left$/).waitFor();
  await page.close();
});

test("the money: a lost answer is not called approved, and an old estimate comes new", async () => {
  let answer = "lost";
  let code = 0;
  const api = engine({ budget_left: "-0.02" });
  const approve = api["POST model/budget"];
  const page = await start(DESKTOP, "#/settings/model", {
    ...api,
    "POST model/estimate": () => ({ messages: 23, recent: 23, cost: "6", code: `code-${++code}` }),
    "POST model/budget": (body) => (answer ? answer : approve(body)),
  });
  await page.getByText("The money that you approved is used up").waitFor();
  const field = page.getByLabel("Iris may spend");
  await page.waitForFunction(() => document.querySelector(".pane input")?.value === "8.00 USD");
  await field.fill("no");
  await pane(page, "Approve").click();
  await alert(page, "Write an amount in USD, such as 5.00.");
  assert.deepEqual(sent(page, "model/budget"), []);
  await field.fill("2");
  await page.getByText("This is less than the mail that waits costs.").waitFor();
  await pane(page, "Approve").click();
  await alert(page, "Iris does not know if it approved this amount.");
  answer = [409, { error: "no estimate approves this code" }];
  await pane(page, "Approve").click();
  await alert(page, "no estimate approves this code");
  answer = undefined;
  assert.equal(await field.inputValue(), "2");
  await pane(page, "Approve").click();
  await page.getByText("You approved 2.00 USD").waitFor();
  assert.deepEqual(sent(page, "model/budget").at(-1), { code: "code-2", budget: "2" });
  await page.close();
});

test("the words of the engine for a refused key and a missing price are the ones that the form looks for", async () => {
  const source = await readFile(new URL("../../crates/iris-setting/src/lib.rs", import.meta.url), "utf8");
  assert.match(source, /Field::Key,\s+"Anthropic refused the API key/);
  assert.match(source, /Field::Price,\s+format!\(\s+"Iris does not know the price/);
  assert.equal(source.match(/refused the API key/g).length, 1, "Only HTTP 401 says it.");
});

test("Anthropic gives no list of its models: the key is not called refused, and you write the model and its price", async () => {
  const api = engine(null, { "POST model/list": [400, { error: "Anthropic does not give the models for this API key (HTTP 403)", field: "key" }] });
  const save = api["POST model"];
  const page = await start(DESKTOP, "#/settings/model", {
    ...api,
    "POST model": (body) => (body.price_in ? save(body) : [400, { error: "Iris does not know the price of \"claude-new\": give the price of the input and of the output (`--price-in` and `--price-out`) from there", field: "price" }]),
  });
  await page.getByText("Anthropic", { exact: true }).click();
  await page.getByLabel("API key").fill(KEY);
  await pane(page, "Test and save").click();
  await alert(page, "Anthropic does not give the models for this API key");
  assert.equal(await page.getByText("The API key does not work").count(), 0);
  await page.getByLabel("Model", { exact: true }).first().fill("claude-new");
  await pane(page, "Test and save").click();
  await page.getByText("Write both prices in USD, such as 1.50.").waitFor();
  await page.getByLabel("USD for 1 million tokens that it reads").fill("3");
  await page.getByLabel("USD for 1 million tokens that it writes").fill("15");
  await pane(page, "Test and save").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  const first = { provider: "anthropic", model: "claude-new", key: KEY };
  assert.deepEqual(sent(page, "model"), [first, { ...first, price_in: "3", price_out: "15" }]);
  // The save tested the model, so a missing list says nothing against it.
  assert.equal(await page.getByText("Iris could not test it now").count(), 0);
  await page.close();
});

test("a saved key stays good when Anthropic gives no list of its models", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({}, { "POST model/list": [400, { error: "Anthropic does not give the models for this API key (HTTP 403)", field: "key" }] }));
  await page.getByText("Iris could not test it now").waitFor();
  await row(page, /^What reads your mail 2\.86 USD left$/).waitFor();
  assert.equal(await page.getByText("The API key does not work").count(), 0);
  await page.close();
});

test("with no new cost, you cannot approve an amount for the old one", async () => {
  let good = true;
  const page = await start(DESKTOP, "#/settings/model", engine({ budget_left: "-0.02" }, { "POST model/estimate": () => (good ? { messages: 23, recent: 23, cost: "6", code: "code-1" } : [502, { error: "The store is busy." }]), "POST model/budget": [409, { error: "no estimate approves this code" }] }));
  await page.waitForFunction(() => document.querySelector(".pane input")?.value === "8.00 USD");
  good = false;
  await pane(page, "Approve").click();
  await page.getByText("Iris does not know what your mail costs").waitFor();
  await page.waitForFunction(() => !document.querySelector("[aria-busy=true]"));
  assert.equal(await pane(page, "Approve").evaluate((b) => b.disabled || b.getAttribute("aria-disabled") === "true"), true);
  await pane(page, "Approve").click({ force: true });
  assert.equal(sent(page, "model/budget").length, 1);
  await page.close();
});

test("the wait after an error says when Iris tries again, and Try now ends it", async () => {
  let retry_at = "2026-11-17T10:20:00Z";
  const page = await start(DESKTOP, "#/settings/model", { ...engine({}), model: () => ({ ...fixtures.model, model: { ...fixtures.model.model, retry_at } }), "POST model/try": () => ((retry_at = null), fixtures.status) });
  await page.getByText("Iris tries again by itself at 10:20 AM.").waitFor();
  await pane(page, "Try now").click();
  await row(page, /^What reads your mail 2\.86 USD left$/).waitFor();
  assert.equal(await page.getByText("The AI does not answer").count(), 0);
  await page.close();
});

test("a list that does not come leaves the way to try again now", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({ retry_at: "2026-11-17T10:20:00Z" }, { "POST model/list": [502, { error: "No connection to Anthropic." }] }));
  await page.getByText("Iris could not test it now").waitFor();
  await page.getByText("Iris tries again by itself at 10:20 AM.").waitFor();
  await pane(page, "Try now").waitFor();
  await page.close();
});

test("a save, a job limit and an amount whose answer got lost count when the next read shows them", async () => {
  const api = engine({});
  let version = fixtures.model.model.version;
  const lost = (path) => (body) => (api[`POST ${path}`](body), path === "model" && version++, "lost");
  const page = await start(DESKTOP, "#/settings/model", {
    ...api,
    model: () => ({ ...api.model(), model: { ...api.model().model, version } }),
    "POST model": lost("model"),
    "POST model/jobs": lost("model/jobs"),
    "POST model/budget": lost("model/budget"),
  });
  await page.waitForFunction(() => document.querySelectorAll(".pane select")[0]?.options.length > 1);
  await page.getByLabel("Iris may spend on one job").fill("0.75");
  await pane(page, "Test and save").click();
  await page.getByText("It counts for each new job of Iris.").waitFor();
  const model = page.getByLabel("Model", { exact: true }).first();
  await model.selectOption(await model.evaluate((s) => [...s.options].find((o) => o.value !== s.value && o.value !== "claude-next").value));
  await pane(page, "Test and save").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  // Nobody saw the end of the test.
  await page.getByText("Saved, but not tested").waitFor();
  await page.getByLabel("Iris may spend").fill("4");
  await pane(page, "Approve").click();
  await page.getByText("You approved 4.00 USD").waitFor();
  assert.deepEqual(page.sent.map(([path]) => path).filter((p) => !/list|estimate/.test(p)), ["model/jobs", "model", "model/budget"]);
  await page.close();
});

test("a price that you gave can be corrected, and then you approve the money again", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({ model: "claude-next", price_in: "3", price_out: "15" }));
  const reads = page.getByLabel("USD for 1 million tokens that it reads");
  await reads.waitFor();
  assert.deepEqual([await reads.inputValue(), await page.getByLabel("USD for 1 million tokens that it writes").inputValue()], ["3", "15"]);
  assert.equal(await page.getByText("Not saved yet.").count(), 0);
  await reads.fill("3.00");
  assert.equal(await page.getByText("Not saved yet.").count(), 0, "The same amount in other words.");
  await reads.fill("4");
  await page.getByText("After that, you approve the money again.").waitFor();
  await pane(page, "Test and save").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  assert.deepEqual(sent(page, "model"), [{ provider: "anthropic", model: "claude-next", price_in: "4", price_out: "15" }]);
  await page.close();
});

test("the model that you typed is there again when you come back to its server, and only there", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine(null, { "POST model/list": [502, { error: "No connection to the server." }] }));
  const model = page.getByLabel("Model", { exact: true });
  const address = page.getByLabel("Address of your AI server");
  await page.getByText("My own server").click();
  await address.fill("http://localhost:1/v1");
  await pane(page, "Test and save").click();
  await model.fill("mine");
  await address.fill("http://localhost:2/v1");
  assert.equal(await model.count(), 0);
  await address.fill("http://localhost:1/v1");
  assert.equal(await model.inputValue(), "mine");
  await page.getByText("Anthropic", { exact: true }).click();
  assert.equal(await model.count(), 0);
  await page.getByText("My own server").click();
  assert.deepEqual([await address.inputValue(), await model.inputValue()], ["http://localhost:1/v1", "mine"]);
  await page.close();
});

test("a job model that Iris could not test says so for the jobs, and not for the AI that reads the mail", async () => {
  const api = engine({});
  const page = await start(DESKTOP, "#/settings/model", { ...api, "POST model/jobs": (body) => ({ ...api["POST model/jobs"](body), unchecked: "No connection to Anthropic." }) });
  const jobs = page.getByLabel("Model", { exact: true }).last();
  await page.waitForFunction(() => [...document.querySelectorAll(".pane select")].at(-1)?.options.length > 1);
  await jobs.selectOption(await jobs.evaluate((s) => [...s.options].find((o) => o.value !== s.value).value));
  await pane(page, "Test and save").click();
  const box = page.getByText("Saved, but Iris could not test this model for the jobs");
  await box.waitFor();
  await pane(page, "Test it").click();
  // This test reads only the list of models, so it says no more than that.
  await page.getByText("The key works", { exact: true }).waitFor();
  await page.getByText("Anthropic took the key, and this model is on its list.").waitFor();
  await box.waitFor();
  assert.equal(await page.getByText("Saved, but not tested").count(), 0);
  await page.close();
});

test("the approval of an amount goes with its setting", async () => {
  const api = engine({ budget_left: "-0.02" });
  let other = false;
  const page = await start(DESKTOP, "#/settings/model", { ...api, model: () => (other ? { ...fixtures.model, model: { ...fixtures.model.model, provider: "local", model: "one", base_url: "http://localhost:1/v1", version: 99, price_in: null, price_out: null } } : api.model()) });
  await page.waitForFunction(() => document.querySelector(".pane input")?.value.endsWith(" USD"));
  await pane(page, "Approve").click();
  await page.getByText(/^You approved /).waitFor();
  await row(page, /^Time zone/).click();
  await page.getByRole("heading", { name: "Time zone" }).waitFor();
  // `iris model set local` in Terminal.
  other = true;
  await row(page, /^What reads your mail/).click();
  await row(page, /^What reads your mail Your own server$/).waitFor();
  assert.equal(await page.getByText(/^You approved /).count(), 0);
  await page.close();
});

test("a model that you type while the list is on its way stays, and Iris saves no other one", async () => {
  let answer = [502, { error: "No connection to Anthropic." }];
  const page = await start(DESKTOP, "#/settings/model", engine(null, { "POST model/list": () => answer }));
  await page.getByText("Anthropic", { exact: true }).click();
  await page.getByLabel("API key").fill(KEY);
  await pane(page, "Test and save").click();
  const model = page.getByLabel("Model", { exact: true }).first();
  await model.waitFor();
  let give;
  answer = held(new Promise((done) => (give = () => done({ models: fixtures.models, prices_from: "2026-12-22" }))));
  await pane(page, "Test and save").click();
  await model.fill("claude-mine");
  give();
  await page.waitForFunction(() => !document.querySelector("[aria-busy=true], .btn.busy"));
  assert.equal(await model.inputValue(), "claude-mine");
  assert.deepEqual(sent(page, "model"), []);
  await page.close();
});

test("a refused key goes with its setting, also when a command changes the setting", async () => {
  const api = engine({});
  let other = false;
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/model", {
    ...api,
    "POST model/list": REFUSED,
    model: () => (other ? { ...fixtures.model, model: { ...fixtures.model.model, provider: "local", model: "one", base_url: "http://localhost:1/v1", version: 99, price_in: null, price_out: null } } : api.model()),
  });
  await page.getByText("The API key does not work").waitFor();
  other = true;
  await page.clock.fastForward(61_000);
  await row(page, /^What reads your mail Your own server$/).waitFor();
  assert.equal(await page.getByText("The API key does not work").count(), 0);
  await page.close();
});

test("a key that you change in Terminal ends the refusal, on the page and in the list", async () => {
  let good = false;
  const api = engine({});
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/model", { ...api, "POST model/list": (body) => (good ? api["POST model/list"](body) : REFUSED) });
  await page.getByText("The API key does not work").waitFor();
  await page.clock.fastForward(61_000);
  await page.getByText("The API key does not work").waitFor();
  // The page is closed, and the list goes on.
  await row(page, /^Time zone/).click();
  good = true;
  await page.clock.fastForward(61_000);
  await row(page, /^What reads your mail 2\.86 USD left$/).waitFor();
  assert.ok(sent(page, "model/list").length < 8, "One test for each read.");
  await page.close();
});

test("a key that worked and stops working shows while Settings stays open, and a provider that is silent says nothing about it", async () => {
  const api = engine({});
  let answer = api["POST model/list"];
  const page = await start({ ...PHONE, clock: true }, "#/settings", { ...api, "POST model/list": (body) => (typeof answer === "function" ? answer(body) : answer) });
  const later = async () => {
    const before = sent(page, "model/list").length;
    for (let i = 0; i < 12 && sent(page, "model/list").length === before; i++) {
      await page.clock.fastForward(31_000);
      await page.waitForTimeout(100);
    }
    assert.equal(sent(page, "model/list").length, before + 1);
  };
  await row(page, /^What reads your mail 2\.86 USD left$/).waitFor();
  answer = [502, { error: "No connection to Anthropic." }];
  await later();
  await row(page, /^What reads your mail 2\.86 USD left$/).waitFor();
  answer = REFUSED;
  await later();
  await row(page, /^What reads your mail The key does not work Needs you$/).waitFor();
  // No answer about the key: it is still the refused one.
  answer = [502, { error: "No connection to Anthropic." }];
  await later();
  await row(page, /^What reads your mail The key does not work Needs you$/).waitFor();
  await page.close();
});

test("the price of a listed model is behind one press, and a corrected one goes to the engine", async () => {
  const old = { id: "claude-old", name: "Old", price_in: "1", price_out: "5" };
  const list = { "POST model/list": { models: [old, { id: "claude-other", name: "Other", price_in: "2", price_out: "10" }], prices_from: "2026-12-22" } };
  const page = await start(DESKTOP, "#/settings/model", engine({ model: "claude-old", price_in: "1", price_out: "5" }, list));
  const [reads, writes] = ["reads", "writes"].map((x) => page.getByLabel(`USD for 1 million tokens that it ${x}`));
  const values = async () => [await reads.inputValue(), await writes.inputValue()];
  const model = page.getByLabel("Model", { exact: true }).first();
  const correct = pane(page, "Correct the price");
  await correct.waitFor();
  assert.equal(await reads.count(), 0, "Most people never need the fields.");
  await correct.click();
  await reads.waitFor();
  assert.equal(await correct.count(), 0);
  assert.deepEqual(await values(), ["1", "5"]);
  await page.getByText("Iris counts with these prices.").waitFor();
  assert.equal(await page.getByText("Not saved yet.").count(), 0, "The same price changes nothing.");
  // The correction is for one model.
  await model.selectOption("claude-other");
  await correct.waitFor();
  await correct.click();
  assert.deepEqual(await values(), ["2", "10"]);
  await model.selectOption("claude-old");
  await correct.click();
  await writes.fill("6");
  await page.getByText("After that, you approve the money again.").waitFor();
  await pane(page, "Test and save").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  assert.deepEqual(sent(page, "model"), [{ provider: "anthropic", model: "claude-old", price_in: "1", price_out: "6" }]);
  await page.close();
});

test("the price of a listed model can be corrected before the first save", async () => {
  let down = true;
  const api = engine(null);
  const save = api["POST model"];
  const page = await start(DESKTOP, "#/settings/model", { ...api, "POST model": (body) => (down ? [500, { error: "The disk is full." }] : save(body)) });
  await page.getByText("Anthropic", { exact: true }).click();
  await page.getByLabel("API key").fill(KEY);
  await pane(page, "Test and save").click();
  // Iris read the list with the key, and saved nothing.
  await pane(page, "Correct the price").click();
  await page.getByLabel("USD for 1 million tokens that it reads").fill("1.5");
  down = false;
  await pane(page, "Test and save").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  const first = fixtures.models.find((m) => m.id === "claude-haiku-5-5");
  assert.deepEqual(sent(page, "model").at(-1), { provider: "anthropic", model: first.id, key: KEY, price_in: "1.5", price_out: first.price_out });
  await page.close();
});

test("the price that Iris counts with is there to correct, also when Anthropic does not list the model or its list has another price", async () => {
  const listed = [{ id: "claude-old", name: "Old", price_in: "1", price_out: "5" }];
  for (const list of [[502, { error: "No connection to Anthropic." }], { models: fixtures.models, prices_from: "2026-12-22" }, { models: listed, prices_from: "2026-12-22" }]) {
    const page = await start(DESKTOP, "#/settings/model", engine({ model: "claude-old", price_in: "3", price_out: "15" }, { "POST model/list": list }));
    const writes = page.getByLabel("USD for 1 million tokens that it writes");
    await writes.waitFor();
    assert.equal(await writes.inputValue(), "15");
    await page.getByText("Iris counts with these prices.").waitFor();
    assert.equal(await page.getByText("A token is a part of a word.").count(), 0, "No other price stands beside it.");
    await writes.fill("16");
    await pane(page, "Test and save").click();
    await page.getByText("Iris may not spend anything yet").waitFor();
    assert.deepEqual(sent(page, "model"), [{ provider: "anthropic", model: "claude-old", price_in: "3", price_out: "16" }]);
    await page.close();
  }
});

test("the cost of the model before this one never takes the place of the new cost", async () => {
  const gives = [];
  const page = await start(DESKTOP, "#/settings/model", engine({ budget_left: "-0.02" }, { "POST model/estimate": () => held(new Promise((done) => gives.push(done))) }));
  const until = async (n) => { while (gives.length < n) await page.waitForTimeout(20); };
  await until(1);
  // The person takes another model while Iris still counts for the first one.
  await page.locator("[data-k=\"f:Model\"] button").click();
  await pane(page, "Test it").waitFor();
  const model = page.getByLabel("Model", { exact: true }).first();
  await model.selectOption(await model.evaluate((s) => [...s.options].find((o) => o.value !== s.value && o.value !== "claude-next").value));
  await pane(page, "Test and save").click();
  await until(2);
  gives[1]({ messages: 5, recent: 5, cost: "2", code: "code-2" });
  await page.getByText("Iris must read about 5 mails.").waitFor();
  gives[0]({ messages: 900, recent: 9, cost: "70", code: "code-1" });
  await page.waitForTimeout(200);
  assert.equal(await page.getByText("Iris must read about 5 mails.").count(), 1);
  await pane(page, "Approve").click();
  await page.getByText(/^You approved /).waitFor();
  assert.equal(sent(page, "model/budget")[0].code, "code-2");
  await page.close();
});

test("after a look at the model, you come back to the money that waits for your yes", async () => {
  for (const budget_left of [null, "-0.02"]) {
    const page = await start(DESKTOP, "#/settings/model", engine({ budget_left }, { "POST model/estimate": { messages: 5, recent: 5, cost: "2", code: "code-1" } }));
    await pane(page, "Approve").waitFor();
    await page.locator('[data-k="f:Model"] button').click();
    await pane(page, "Test it").waitFor();
    await page.locator('[data-k="f:Money left"] button').click();
    await page.getByText("Iris must read about 5 mails.").waitFor();
    await pane(page, "Approve").click();
    await page.getByText(/^You approved /).waitFor();
    await page.close();
  }
});

test("0 USD is an amount: it takes the money back, and Iris makes no paid call", async () => {
  let code = 0;
  const page = await start(DESKTOP, "#/settings/model", engine({ budget_left: "5" }, { "POST model/estimate": () => ({ messages: 5, recent: 5, cost: "2", code: `code-${++code}` }) }));
  await page.locator('[data-k="f:Money left"] button').click();
  await page.getByLabel("Iris may spend").fill("0");
  await page.getByText("With 0 USD, Iris makes no paid call.").waitFor();
  await pane(page, "Approve").click();
  await page.getByText("You approved 0 USD").waitFor();
  assert.deepEqual(sent(page, "model/budget"), [{ code: "code-1", budget: "0" }]);
  assert.equal(await page.getByText("Iris reads the mail that waits now.").count(), 0);
  assert.equal(await page.getByText("The money that you approved is used up").count(), 0);
  // A look at the model does not say that Iris reads the mail.
  await page.locator('[data-k="f:Model"] button').click();
  await page.locator('[data-k="f:Money left"]').getByText("None").waitFor();
  assert.equal(await page.getByText("Iris reads the mail that waits now.").count(), 0);
  await page.locator('[data-k="f:Money left"] button').click();
  // The engine takes a code one time, so the next approval has a new one.
  await page.getByLabel("Iris may spend", { exact: true }).fill("3");
  await pane(page, "Approve").click();
  await page.getByText("You approved 3.00 USD").waitFor();
  assert.notEqual(sent(page, "model/budget")[1].code, "code-1");
  await page.close();
});

test("an approval of 0 USD is for the model of that moment, and another model ends the words about it", async () => {
  const model = (version, budget_left) => ({ ...fixtures.model, model: { ...fixtures.model.model, model: `claude-${version}`, version, budget_left } });
  let now = model(1, null);
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/model", engine({}, { model: () => now, "POST model/budget": () => (now = model(1, "0")), "POST model/estimate": () => ({ messages: now.model.version * 100, recent: 1, cost: "2", code: "code-1" }) }));
  await page.getByLabel("Iris may spend", { exact: true }).fill("0");
  await pane(page, "Approve").click();
  await page.getByText("You approved 0 USD").waitFor();
  // Another window or a command changes the model, when the page has all its answers about the approval.
  await page.still();
  now = model(2, null);
  await page.clock.fastForward(31_000);
  await page.getByText("about 200 mails").waitFor();
  assert.equal(await page.getByText("You approved 0 USD").count(), 0);
  await page.close();
});

test("the words about an approval end when another window approves another amount", async () => {
  for (const [mine, said, theirs] of [["5", "You approved 5.00 USD", "3"], ["0", "You approved 0 USD", "4"]]) {
    let now = { ...fixtures.model, model: { ...fixtures.model.model, budget_left: null } };
    const budget = (budget_left) => (now = { ...now, model: { ...now.model, budget_left } });
    const page = await start({ ...DESKTOP, clock: true }, "#/settings/model", engine({}, { model: () => now, "POST model/budget": (body) => budget(body.budget) }));
    await page.getByLabel("Iris may spend", { exact: true }).fill(mine);
    await pane(page, "Approve").click();
    await page.getByText(said).waitFor();
    await page.still();
    budget(theirs);
    await page.clock.fastForward(31_000);
    await row(page, new RegExp(`^What reads your mail ${theirs}\\.00 USD left$`)).waitFor();
    await page.getByText(said).waitFor({ state: "detached" });
    await page.close();
  }
});

test("a refused key shows in the list of Settings, also when nobody opened the page of the AI", async () => {
  const page = await start(PHONE, "#/settings", { ...engine({}), "POST model/list": REFUSED });
  await page.getByText("The key does not work").first().waitFor();
  assert.deepEqual(page.sent, [["model/list", { provider: "anthropic" }]]);
  await page.close();
});

test("a lost answer to an approval proves nothing when the model is another one after it", async () => {
  const model = (version, budget_left) => ({ ...fixtures.model, model: { ...fixtures.model.model, model: `claude-${version}`, version, budget_left } });
  for (const other of [false, true]) {
    let now = model(1, null);
    const page = await start(DESKTOP, "#/settings/model", engine({}, { model: () => now, "POST model/budget": () => ((now = model(other ? 2 : 1, "3")), "lost"), "POST model/estimate": { messages: 5, recent: 5, cost: "2", code: "code-1" } }));
    await page.getByLabel("Iris may spend", { exact: true }).fill("3");
    await pane(page, "Approve").click();
    // The page shows what the setting has now. It says that you approved it only if the amount is for your model.
    await page.locator('[data-k="f:Money left"]').getByText("3.00 USD").waitFor();
    if (!other) await page.getByText("You approved 3.00 USD").waitFor();
    assert.equal(await page.getByText("You approved 3.00 USD").count(), other ? 0 : 1);
    await page.close();
  }
});

test("the cost follows the model, also when another window changes the model while the page is open", async () => {
  const model = (version) => ({ ...fixtures.model, model: { ...fixtures.model.model, model: `claude-${version}`, version, budget_left: null } });
  let now = model(1);
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/model", engine({}, { model: () => now, "POST model/budget": [409, { error: "This estimate is for another model." }], "POST model/estimate": () => ({ messages: now.model.version * 100, recent: 1, cost: "2", code: `code-${now.model.version}` }) }));
  await page.getByText("about 100 mails").waitFor();
  // An amount that you wrote for the first model says nothing about the next one.
  const field = page.getByLabel("Iris may spend", { exact: true });
  const offer = await field.inputValue();
  await field.fill("40");
  now = model(2);
  await page.clock.fastForward(31_000);
  await page.getByText("about 200 mails").waitFor();
  assert.equal(await field.inputValue(), offer);
  // The model changes after the page read it, and before the engine counts. The page never offers that amount for the old model.
  now = model(3);
  await pane(page, "Approve").click();
  await page.getByText("about 300 mails").waitFor();
  assert.deepEqual(sent(page, "model/budget").map((b) => b.code), ["code-2"]);
  await page.close();
});

test("an amount that you type while Iris approves another one stays", async () => {
  let give;
  const api = engine({ budget_left: "5" }, { "POST model/estimate": { messages: 5, recent: 5, cost: "2", code: "code-1" } });
  const page = await start(DESKTOP, "#/settings/model", { ...api, "POST model/budget": (body) => held(new Promise((done) => (give = () => done(api["POST model/budget"](body))))) });
  const left = page.locator('[data-k="f:Money left"] button');
  const field = page.getByLabel("Iris may spend", { exact: true });
  await left.click();
  await field.fill("6");
  await pane(page, "Approve").click();
  while (!give) await page.waitForTimeout(20);
  await field.fill("7");
  give();
  await page.getByText("You approved 6.00 USD").waitFor();
  await left.click();
  await field.waitFor();
  assert.equal(await field.inputValue(), "7");
  await page.close();
});

test("an amount that you wrote stays while you look at the model", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({ budget_left: "5" }, { "POST model/estimate": { messages: 5, recent: 5, cost: "2", code: "code-1" } }));
  const left = page.locator('[data-k="f:Money left"] button');
  const field = page.getByLabel("Iris may spend", { exact: true });
  await left.click();
  await field.fill("7");
  await page.locator('[data-k="f:Model"] button').click();
  await left.click();
  await field.waitFor();
  assert.equal(await field.inputValue(), "7");
  // Also on another page and back.
  for (const hash of ["zone", "model"]) await page.evaluate((h) => (location.hash = `#/settings/${h}`), hash);
  await left.click();
  await field.waitFor();
  assert.equal(await field.inputValue(), "7");
  await pane(page, "Cancel").click();
  await left.click();
  await field.waitFor();
  assert.notEqual(await field.inputValue(), "7");
  await page.close();
});

test("a new key with no list of models: you write the ID, also when the saved key has a list", async () => {
  const id = fixtures.model.model.model;
  const api = engine({ budget_left: "5" });
  let other = false;
  const page = await start(DESKTOP, "#/settings/model", {
    ...api,
    "POST model/list": () => (other ? [400, { error: "Anthropic does not let this key list the models (HTTP 403).", field: "key" }] : { models: [{ id, name: "Old", price_in: "1", price_out: "2" }] }),
    "POST model/key": (body) => ((other = true), api["POST model/key"](body)),
  });
  await page.getByLabel("Model", { exact: true }).first().locator("option", { hasText: "Old" }).waitFor({ state: "attached" });
  await page.getByLabel("API key").fill(KEY);
  await pane(page, "Test and save").click();
  await page.getByText("You can write the ID of one").waitFor();
  await page.getByLabel("Model", { exact: true }).first().fill("claude-mine");
  assert.equal(await page.getByLabel("Model", { exact: true }).first().inputValue(), "claude-mine");
  await page.close();
});

test("a new key with a new model whose answer got lost is not called saved", async () => {
  let model = { ...fixtures.model.model };
  const page = await start(DESKTOP, "#/settings/model", { ...engine({ budget_left: "5" }), model: () => ({ ...fixtures.model, model }), "POST model": (body) => ((model = { ...model, version: 99, model: body.model }), "lost") });
  await page.getByLabel("API key").fill(KEY);
  const field = page.getByLabel("Model", { exact: true }).first();
  await field.selectOption(await field.evaluate((s) => [...s.options].find((o) => o.value !== s.value && o.value !== "claude-next").value));
  await pane(page, "Test and save").click();
  await alert(page, "Iris does not know if it saved this.");
  assert.equal(await page.getByLabel("API key").inputValue(), KEY, "You can press again.");
  assert.equal(await page.getByText("Only a part is saved").count(), 0);
  await page.close();
});

test("with no list of models, you write the ID of the model for the jobs", async () => {
  const page = await start(DESKTOP, "#/settings/model", engine({ budget_left: "5" }, { "POST model/list": [502, { error: "No connection to Anthropic." }] }));
  await page.getByText("You can write the ID of one").waitFor();
  const job = page.locator(".pair").getByLabel("Model", { exact: true });
  await job.fill(" ");
  await pane(page, "Test and save").click();
  await alert(page, "Write the ID of a model first.");
  await job.fill(" claude-mine ");
  await pane(page, "Test and save").click();
  await page.getByText("It counts for each new job of Iris.").waitFor();
  assert.deepEqual(sent(page, "model/jobs"), [{ model: "claude-mine" }]);
  await page.close();
});

test("a price that you type stays with its model", async () => {
  const models = [...fixtures.models, { id: "claude-other", name: "Claude Other", price_in: null, price_out: null }];
  const page = await start(DESKTOP, "#/settings/model", engine({ budget_left: "5" }, { "POST model/list": { models, prices_from: "2026-12-22" } }));
  const model = page.getByLabel("Model", { exact: true }).first();
  const [reads, writes] = ["reads", "writes"].map((x) => page.getByLabel(`USD for 1 million tokens that it ${x}`));
  await model.locator("option", { hasText: "Claude Other" }).waitFor({ state: "attached" });
  await model.selectOption("claude-next");
  await reads.fill("1");
  await writes.fill("2");
  await model.selectOption("claude-other");
  assert.deepEqual([await reads.inputValue(), await writes.inputValue()], ["", ""]);
  await pane(page, "Test and save").click();
  await alert(page, "Write both prices in USD, such as 1.50.");
  assert.deepEqual(sent(page, "model"), []);
  await model.selectOption("claude-next");
  assert.deepEqual([await reads.inputValue(), await writes.inputValue()], ["1", "2"]);
  await pane(page, "Test and save").click();
  await page.getByText("Iris may not spend anything yet").waitFor();
  assert.deepEqual(sent(page, "model"), [{ provider: "anthropic", model: "claude-next", price_in: "1", price_out: "2" }]);
  await page.close();
});

test("an answer about the key before says nothing about a key that Iris saved after it", async () => {
  const gives = [];
  const page = await start(DESKTOP, "#/settings/model", engine({ budget_left: "5" }, { "POST model/list": () => held(new Promise((done) => gives.push(done))) }));
  while (!gives.length) await page.waitForTimeout(20);
  await page.getByLabel("API key").fill(KEY);
  await pane(page, "Test and save").click();
  await page.getByText("Saved. It works").waitFor();
  gives[0]([400, { error: "Anthropic refused the API key.", field: "key" }]);
  await page.waitForTimeout(200);
  assert.equal(await page.getByText("The API key does not work").count(), 0);
  await page.close();
});

test("a long look at other pages keeps the test of the key with its setting", async () => {
  let model = { ...fixtures.model.model, budget_left: "5" };
  const page = await start(DESKTOP, "#/settings/model", engine({}, { model: () => ({ ...fixtures.model, model }), "POST model/list": ({ provider }) => (provider === "local" ? { models: [{ id: "one", name: "one", price_in: null, price_out: null }] } : REFUSED) }));
  await row(page, /The key does not work/).waitFor();
  // More pages than the window remembers. Each mail is a thing of its own.
  for (let id = 1; id <= 30; id++) await page.evaluate((h) => (location.hash = h), `#/brief/m-${id}`).then(() => page.waitForTimeout(30));
  // A command in Terminal chooses an own server.
  model = { ...model, version: 99, provider: "local", model: "one", base_url: "http://localhost:1/v1", has_key: false, price_in: null, price_out: null, budget_left: null };
  await page.evaluate(() => (location.hash = "#/settings/zone"));
  await row(page, /^What reads your mail (?!.*The key does not work)/).waitFor();
  await page.evaluate(() => (location.hash = "#/settings/model"));
  await pane(page, "Test it").click();
  await page.getByText("Your server has this model.").waitFor();
  assert.equal(await row(page, /The key does not work/).count(), 0);
  await page.close();
});

test("while Iris saves, Cancel does nothing: the change can be there already", async () => {
  let give;
  const api = engine({ budget_left: "5" }, { "POST model/estimate": { messages: 5, recent: 5, cost: "2", code: "code-1" } });
  const slow = (path) => (body) => held(new Promise((done) => (give = () => done(api[path](body)))));
  const page = await start(DESKTOP, "#/settings/model", { ...api, "POST model": slow("POST model"), "POST model/budget": slow("POST model/budget") });
  const field = page.getByLabel("Model", { exact: true }).first();
  const other = await field.evaluate((s) => [...s.options].find((o) => o.value !== s.value && o.value !== "claude-next").value);
  for (const [press, change] of [["Test and save", () => field.selectOption(other)], ["Approve", () => page.getByLabel("Iris may spend", { exact: true }).fill("7")]]) {
    await change();
    give = undefined;
    await pane(page, press).click();
    while (!give) await page.waitForTimeout(20);
    const cancel = pane(page, "Cancel");
    if (await cancel.count()) {
      assert.equal(await cancel.getAttribute("aria-disabled"), "true", press);
      await cancel.click({ force: true });
    }
    if (press === "Test and save") assert.equal(await field.inputValue(), other, "The page still shows what Iris saves.");
    give();
    if (press === "Test and save") await page.getByText("Iris may not spend anything yet").waitFor();
    else await page.getByText("You approved 7.00 USD").waitFor();
  }
  await page.close();
});

test("one press sends the words of that moment, and a later change waits for the next press", async () => {
  let give;
  const api = engine({ budget_left: "5" });
  const page = await start(DESKTOP, "#/settings/model", { ...api, "POST model": (body) => held(new Promise((done) => (give = () => done(api["POST model"](body))))) });
  const field = page.getByLabel("Model", { exact: true }).first();
  const limit = page.getByLabel("Iris may spend on one job");
  await field.selectOption(await field.evaluate((s) => [...s.options].find((o) => o.value !== s.value && o.value !== "claude-next").value));
  await limit.fill("0.75");
  await pane(page, "Test and save").click();
  while (!give) await page.waitForTimeout(20);
  await limit.fill("no");
  give();
  while (!sent(page, "model/jobs").length) await page.waitForTimeout(20);
  assert.deepEqual(sent(page, "model/jobs"), [{ limit_usd: "0.75" }]);
  await page.waitForTimeout(100);
  assert.equal(await limit.inputValue(), "no");
  assert.equal(sent(page, "model").length, 1);
  await page.close();
});

test("a list of models counts only for its server and its key", async () => {
  const named = (id) => ({ id, name: id, price_in: "1", price_out: "2" });
  const options = (page) => page.getByLabel("Model", { exact: true }).first().locator("option").allTextContents();
  const has = async (page, id) => { while (!(await options(page)).some((o) => o.includes(id))) await page.waitForTimeout(20); };
  let page = await start(DESKTOP, "#/settings/model", engine({ provider: "local", model: "one", base_url: "http://localhost:1/v1", has_key: false, price_in: null, price_out: null }, {
    "POST model/list": ({ base_url }) => ({ models: (base_url.includes(":1/") ? ["one", "a"] : ["b", "c"]).map(named) }),
  }));
  await has(page, "a");
  await page.getByLabel("Address of your AI server").fill("http://localhost:2/v1");
  await pane(page, "Test and save").click();
  await has(page, "b");
  await pane(page, "Cancel").click();
  await has(page, "a");
  assert.ok(!(await options(page)).some((o) => /^[bc]/.test(o)));
  await page.close();
  // The key that you typed has a list of its own. After Cancel, the list is that of the saved key.
  const saved = fixtures.model.model.model;
  page = await start(DESKTOP, "#/settings/model", engine({ budget_left: "5" }, { "POST model/list": ({ key }) => ({ models: [saved, key ? "new" : "old"].map(named) }), "POST model/key": [502, { error: "no answer" }] }));
  await has(page, "old");
  await page.close();
});

test("a price whose answer got lost is not called saved when another price is there", async () => {
  for (const other of [false, true]) {
    let model = { ...fixtures.model.model, model: "claude-next", price_in: "3", price_out: "15" };
    const page = await start(DESKTOP, "#/settings/model", { ...engine({}), model: () => ({ ...fixtures.model, model }), "POST model": (body) => ((model = { ...model, version: 99, budget_left: null, price_in: other ? "5" : body.price_in }), "lost") });
    await page.getByLabel("USD for 1 million tokens that it reads").fill("4");
    await pane(page, "Test and save").click();
    if (other) await page.locator(".pane").getByText("Iris does not know if it saved this.").waitFor();
    else await page.getByText("Iris may not spend anything yet").waitFor();
    assert.equal(await page.getByText("Saved, but not tested").count(), other ? 0 : 1);
    await page.close();
  }
});

test("the page of the AI fits a small phone", async () => {
  const id = "a-model-with-a-very-long-name-that-has-no-space-in-it-and-goes-on";
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }])
    for (const [more, press] of [[{ model: id }, ""], [{ budget_left: null }, ""], [null, "My own server"], [{ provider: "local", base_url: `http://localhost:1/${id}`, model: id, price_in: null, price_out: null }, ""]]) {
      const page = await start({ ...PHONE, viewport }, "#/settings/model", engine(more));
      await page.locator(".pane .field, .pane .choice").first().waitFor();
      if (press) await page.getByText(press).tap();
      assert.deepEqual(await misfits(page), [], `${viewport.width} ${JSON.stringify(more)}`);
      await page.close();
    }
});
