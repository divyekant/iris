// The one bar of the phone in headless Chromium, on the page dev/parts.html of the dev server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PHONE, serve } from "./ui-page.mjs";

const { start: open } = await serve("ui-dock");
async function start(hash, options = {}) {
  const page = await open({ ...PHONE, ...options }, hash, "dev/parts.html");
  await page.locator(".dock").waitFor();
  return page;
}
const dock = (page) => page.locator(".dock");
const button = (page, name) => page.getByRole("button", { name, exact: true });
/** The words in the bar, from left to right and from the first line to the last. */
const bar = (page) => dock(page).locator("button").allInnerTexts();
const main = (page) => dock(page).locator("[data-k=main]");
/** How far the end of `query` is above the bar. */
const above = (page, query) => page.evaluate((query) => document.querySelector(".dock").getBoundingClientRect().top - [...document.querySelectorAll(query)].at(-1).getBoundingClientRect().bottom, query);
const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

test("one bar: the places, then the answers of the open page, and the places again", async () => {
  const page = await start("#/brief");
  const places = ["Brief", "Find", "Activity", "Settings", "Write"];
  assert.deepEqual(await bar(page), places);
  // Only the bar has a color. The list shows on each side of it and under it.
  assert.deepEqual(await dock(page).evaluate((e) => [getComputedStyle(e.parentElement).backgroundColor, e.parentElement.offsetHeight]), ["rgba(0, 0, 0, 0)", 0]);
  await page.getByRole("button", { name: /Review contract/ }).tap();
  assert.deepEqual(await bar(page), ["Later", "Done", "Reply"]);
  await button(page, "Done").tap();
  await page.getByRole("status").getByText("You marked it as done").waitFor();
  assert.deepEqual(await bar(page), ["Next"]);
  await page.locator(".strip").getByRole("button", { name: "Brief" }).tap();
  await page.locator("main").waitFor({ state: "detached" });
  assert.deepEqual(await bar(page), places);
  // A page with nothing to answer keeps the places.
  await page.evaluate(() => (location.hash = "#/brief/m-9"));
  await page.locator("main").waitFor();
  assert.deepEqual(await bar(page), places);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the field opens in the press itself, says what is missing, and gives your words to the page", async () => {
  const page = await start("#/brief/c-2");
  // The keyboard of a phone opens only when the field has the focus before the press ends.
  assert.equal(await main(page).evaluate((e) => (e.click(), document.activeElement.tagName)), "TEXTAREA");
  await button(page, "Send").tap({ force: true });
  await page.getByRole("alert").filter({ hasText: "Write your reply first." }).waitFor();
  await page.keyboard.type("Hi Dana, yes.");
  await button(page, "Close").tap();
  const mine = page.getByRole("group", { name: "Your reply to Dana" });
  assert.match(await mine.innerText(), /Hi Dana, yes\./);
  assert.deepEqual(await bar(page), ["Later", "Done", "Send"]);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Send", "The keyboard goes on at the next step.");
  // Edit opens the field again, with the cursor after the last word.
  await button(page, "Edit").tap();
  await page.keyboard.type(" Thank you.");
  assert.equal(await page.locator("textarea").inputValue(), "Hi Dana, yes. Thank you.");
  await button(page, "Send").tap();
  await page.getByRole("status").getByText("Your reply leaves in one minute").waitFor();
  assert.deepEqual(await bar(page), ["Next"]);
  assert.equal(await mine.count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a step that sends words says so only when you see the end of them", async () => {
  // A small phone: the draft is far below.
  const page = await start("#/brief/c-4", { viewport: { width: 360, height: 560 } });
  for (const [hash, first, last, words] of [["#/brief/c-4", "Read the draft", "Send", ".mine"], ["#/brief/c-1", "Read the mail", "Approve", "main .box"]]) {
    await page.evaluate((hash) => (location.hash = hash), hash);
    await main(page).filter({ hasText: first }).waitFor();
    for (let i = 0; i < 20 && (await main(page).innerText()) === first; i++) {
      assert.ok((await above(page, words)) < 0, "The end is not in view yet.");
      await main(page).tap();
      await settle(page);
    }
    assert.equal(await main(page).innerText(), last);
    assert.ok((await above(page, words)) >= 0, "The end is above the bar.");
    // Words that come late, and a scroll back up, change the button again.
    await page.locator(words).last().evaluate((e) => (e.style.minHeight = "900px"));
    await main(page).filter({ hasText: first }).waitFor();
    await page.locator(words).last().evaluate((e) => (e.style.minHeight = ""));
    await main(page).filter({ hasText: last }).waitFor();
    await page.locator("main .scroll").evaluate((e) => (e.scrollTop = 0));
    await main(page).filter({ hasText: first }).waitFor();
  }
  await page.close();
});

test("the end of the mail is not seen while the bar covers it, also when its words take two lines", async () => {
  const page = await start("#/brief/c-1", { viewport: { width: 320, height: 568 } });
  assert.ok((await dock(page).locator(".tell").boundingBox()).height > 40, "The words above the steps take two lines.");
  /** Scroll until the end of the mail is `px` above the bar. */
  const go = async (px) => {
    await page.evaluate((px) => {
      const end = [...document.querySelectorAll("[data-read=text]")].at(-1).getBoundingClientRect().bottom;
      document.querySelector("main .scroll").scrollTop += end - document.querySelector(".dock").getBoundingClientRect().top + px;
    }, px);
    await settle(page);
    assert.ok(Math.abs((await above(page, "[data-read=text]")) - px) < 1, `The page can go to ${px} px.`);
    return main(page).innerText();
  };
  for (const px of [-40, -12, -2]) assert.equal(await go(px), "Read the mail", `${px}px`);
  assert.equal(await go(24), "Approve");
  // The keyboard of another field pushes the bar over the end of the mail.
  await see(page, 400);
  await main(page).filter({ hasText: "Read the mail" }).waitFor();
  await page.close();
});

test("a mail that is in view needs no “Read the mail” after its sheet came up", async () => {
  const page = await start("#/brief", { reducedMotion: "no-preference" });
  for (const id of ["c-3", "c-1", "c-3"]) {
    await page.evaluate(async (id) => (await import("/src/ui/nav.svelte.ts")).pick(id), id);
    await page.waitForFunction((id) => location.hash.endsWith(id) && !document.querySelector(".ghost") && !document.getAnimations().length, id);
    assert.equal(await main(page).innerText(), id === "c-3" ? "Approve" : "Read the mail", id);
  }
  await page.close();
});

test("a double press on “Read the draft” sends nothing", async () => {
  const page = await start("#/brief/c-4", { reducedMotion: "no-preference" });
  const { x, y, width, height } = await main(page).boundingBox();
  await page.mouse.click(x + width / 2, y + height / 2, { clickCount: 2, delay: 5 });
  await main(page).filter({ hasText: "Send" }).waitFor();
  assert.equal(await page.getByRole("status").count(), 0);
  await page.close();
});

test("a change that you ask for stands above No and Approve, and does not take their place", async () => {
  const page = await start("#/brief/c-3");
  assert.deepEqual(await bar(page), ["Later", "Change", "No", "Approve"]);
  await button(page, "Change").tap();
  await page.keyboard.type("Make it shorter.");
  await button(page, "Close").tap();
  assert.deepEqual(await bar(page), ["Ask to change", "Later", "No", "Approve"]);
  assert.equal(await dock(page).locator(".btn.go").count(), 1, "Only one step is violet.");
  assert.ok((await above(page, ".mine")) >= 0);
  await button(page, "Ask to change").tap();
  await page.getByRole("status").getByText("You asked for a change").waitFor();
  await page.close();
});

test("your words do not take the place of what you must read before Approve", async () => {
  // The mail to approve is far down the page, and your change request stands below it.
  const page = await start("#/brief/c-1");
  await page.evaluate(async () => {
    const { dock } = await import("/src/ui/dock.svelte.ts");
    dock.bar.words.text = "Make it shorter.";
  });
  assert.deepEqual(await bar(page), ["Read it", "Later", "No", "Read the mail"]);
  await button(page, "Read the mail").tap();
  await button(page, "Approve").waitFor();
  assert.ok((await above(page, "[data-read=text]")) >= 0, "The end of the mail is above the bar.");
  assert.equal(await button(page, "Read it").count(), 1, "Your words are further down.");
  await button(page, "Read it").tap();
  await button(page, "Ask to change").waitFor();
  assert.equal(await page.getByRole("status").count(), 0, "No press sent or approved a thing.");
  await page.close();
});

test("the answers of an agent have a line for another answer above them", async () => {
  const page = await start("#/brief/v-1");
  assert.deepEqual(await bar(page), ["Other answer", "Later", "Pay 2,400 EUR", "Ask Brightline"]);
  await button(page, "Other answer").tap();
  await page.keyboard.type("Wait for me.");
  await button(page, "Answer").tap();
  await page.getByRole("status").getByText("You answered").waitFor();
  await page.close();
});

test("a question and the days of Later step the page back, and a press on the page only closes the days", async () => {
  const page = await start("#/brief/c-3");
  await button(page, "Later").tap();
  await page.getByRole("group", { name: /Bring it back/ }).waitFor();
  const way = await page.getByRole("button", { name: "Northwind contract" }).last().boundingBox();
  await page.touchscreen.tap(way.x + 8, 200);
  await page.getByRole("group", { name: /Bring it back/ }).waitFor({ state: "detached" });
  await button(page, "No").tap();
  await page.getByRole("group", { name: "End this job?" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === "Keep it");
  const under = await page.evaluate(() => document.elementFromPoint(100, 200).closest("main"));
  assert.equal(under, null, "Nobody can press the page behind the question.");
  await button(page, "Keep it").tap();
  assert.deepEqual(await bar(page), ["Later", "Change", "No", "Approve"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the days of Later close when another page takes the bar", async () => {
  const page = await start("#/brief/c-2");
  await page.evaluate(() => (location.hash = "#/brief/c-3"));
  await button(page, "Approve").waitFor();
  await button(page, "Later").tap();
  await page.getByRole("group", { name: /Bring it back/ }).waitFor();
  await page.goBack();
  await button(page, "Approve").waitFor({ state: "detached" });
  await settle(page);
  assert.ok((await bar(page)).includes("Later"), "This page can wait too.");
  assert.equal(await page.getByRole("group", { name: /Bring it back/ }).count(), 0);
  assert.equal(await button(page, "Later").getAttribute("aria-expanded"), "false");
  await page.close();
});

test("the bar stands above the keyboard of the phone", async () => {
  const page = await start("#/brief/c-2");
  const bottom = () => dock(page).evaluate((e) => e.getBoundingClientRect().bottom);
  // The bar with the places has no field, so it stays at the bottom. The bar of the page goes up.
  await main(page).waitFor();
  assert.equal(await bottom(), 836);
  // Headless Chromium has no such keyboard. It makes the visible part of the window smaller, and not the window.
  const keys = (height) => see(page, height);
  await keys(500);
  assert.equal(await bottom(), 492);
  await keys(844);
  assert.equal(await bottom(), 836);
  // The keyboard can be open when Iris starts.
  await page.addInitScript(() => Object.defineProperty(visualViewport, "height", { value: 500, configurable: true }));
  await page.reload();
  await main(page).waitFor();
  assert.equal(await bottom(), 492);
  await page.close();
});

/** Makes the visible part of the window smaller, as the keyboard of a phone does. */
const see = (page, high) => page.evaluate((high) => (Object.defineProperty(visualViewport, "height", { value: high, configurable: true }), visualViewport.dispatchEvent(new Event("resize"))), high);
/** The bar is in the visible part of the window, and a finger can get to each of `queries`, if it scrolls. */
async function reach(page, high, queries) {
  const box = await dock(page).evaluate((e) => e.getBoundingClientRect().toJSON());
  assert.ok(box.top >= 0 && box.bottom <= high, `${high}px: from ${box.top} to ${box.bottom}`);
  for (const query of queries) {
    const free = await page.locator(`.dock ${query}`).first().evaluate((e) => {
      e.scrollIntoView({ block: "nearest" });
      const { left, top, width, height } = e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    });
    assert.ok(free, `${high}px: ${query}`);
  }
}

test("a long reply on a small phone with its keyboard: each part of the field is in reach", async () => {
  const page = await start("#/brief/c-4", { viewport: { width: 320, height: 568 } });
  await button(page, "Edit").tap();
  await page.keyboard.type("One more line.\n".repeat(30), { delay: 0 });
  for (const high of [568, 300, 200]) {
    await see(page, high);
    await reach(page, high, ["input[aria-label=To]", "[aria-label=Close]", ".check", "textarea", "[data-k='main'], .say .btn"]);
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a long question and the days of Later on a small phone: each part is in reach", async () => {
  const page = await start("#/brief/c-3", { viewport: { width: 320, height: 300 } });
  await button(page, "Later").tap();
  await button(page, "Pick a date").tap();
  await reach(page, 300, [".menu b", "[data-day]:not(:disabled)", ".menu [data-day]:last-child"]);
  await page.keyboard.press("Escape");
  await page.evaluate(async () => {
    const step = (label) => ({ label, act() {} });
    const text = "The job stops, and its copy of the mail is gone. ".repeat(20);
    (await import("/src/ui/dock.svelte.ts")).dock.take({ bar: { ask: { title: "End this job?", text, no: step("Keep it"), yes: step("End the job") } }, unread: () => "", read() {} });
  });
  await button(page, "Keep it").waitFor();
  await reach(page, 300, [".asks b", ".two .btn:first-child", ".two .btn:last-child"]);
  const text = dock(page).locator(".asks p");
  assert.ok(await text.evaluate((e) => ((e.scrollTop = 9999), e.scrollTop > 0)), "The words of the question scroll.");
  await reach(page, 300, [".two .btn:first-child", ".two .btn:last-child"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});
