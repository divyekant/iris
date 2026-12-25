// What reads the mail, in the new look: the test before the save, the key that never comes back, and the money.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, misfits, PHONE } from "./ui-page.mjs";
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
  assert.deepEqual(page.sent, [["model/list", { provider: "anthropic" }]]);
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
  await field.fill("0");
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

test("the wait after an error says when Iris tries again, and Try now ends it", async () => {
  let retry_at = "2026-11-17T10:20:00Z";
  const page = await start(DESKTOP, "#/settings/model", { ...engine({}), model: () => ({ ...fixtures.model, model: { ...fixtures.model.model, retry_at } }), "POST model/try": () => ((retry_at = null), fixtures.status) });
  await page.getByText("Iris tries again by itself at 10:20 AM.").waitFor();
  await pane(page, "Try now").click();
  await row(page, /^What reads your mail 2\.86 USD left$/).waitFor();
  assert.equal(await page.getByText("The AI does not answer").count(), 0);
  await page.close();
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
