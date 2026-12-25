// The shared parts of the new look in headless Chromium, on the page dev/parts.html of the dev
// server: rows, groups, a page with its answers, the menus and the field for words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { start: open } = await serve("ui-parts");
async function start(options, hash = "#/brief") {
  const page = await open(options, hash, "dev/parts.html");
  await page.locator(hash === "#/brief" ? ".list" : "main article").first().waitFor();
  return page;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
const focus = (page) => page.evaluate(() => document.activeElement?.textContent?.trim() || document.activeElement?.tagName);

test("a row opens its page and shows that it is open, and its own button opens nothing", async () => {
  const page = await start(DESKTOP);
  const row = page.getByRole("button", { name: /^DW Review contract|^Review contract/ });
  assert.equal(await row.getAttribute("aria-current"), null);
  await row.click();
  assert.equal(await row.getAttribute("aria-current"), "true");
  await page.getByRole("heading", { level: 1, name: "Review contract section 4" }).waitFor();
  await button(page, "481 920").click();
  assert.equal(await page.evaluate(() => location.hash), "#/brief/c-2");
  // The face says nothing that the words do not say: a screen reader does not read its letters.
  assert.equal(await page.locator(".list .face:not([aria-hidden=true])").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a quiet group opens and closes, and a title with an arrow opens the full list", async () => {
  const page = await start(DESKTOP);
  const letter = page.getByText("Smaller inboxes, one year later");
  assert.equal(await letter.count(), 0);
  // The keyboard stays at the group: the next Tab goes to its first row.
  await page.getByRole("button", { name: /^To read/ }).focus();
  await page.keyboard.press("Enter");
  await letter.waitFor();
  assert.equal(await focus(page), "Close this group");
  await page.keyboard.press("Enter");
  await letter.waitFor({ state: "detached" });
  assert.match(await focus(page), /^To read/);
  await button(page, "Topics").click();
  assert.equal(await page.evaluate(() => location.hash), "#/find/topics");
  await page.close();
});

test("a list whose rows come late still goes back to where you left it, until you scroll", async () => {
  const page = await start({ ...DESKTOP, viewport: { width: 1280, height: 400 } });
  const top = () => page.locator(".roll").evaluate((e) => e.scrollTop);
  for (const [moves, want] of [[false, 300], [true, 0]]) {
    await page.evaluate(() => {
      window.box = document.createElement("div");
      window.box.style.cssText = "height: 100px; overflow: auto";
      window.box.innerHTML = "<div><h1>Head</h1></div>";
      document.body.append(window.box);
    });
    const at = await page.evaluate(async ([moves]) => {
      const { keep } = await import("/src/ui/scroll.ts");
      const wait = () => new Promise((done) => setTimeout(done, 60));
      const { box } = window;
      const rows = () => box.firstElementChild.insertAdjacentHTML("beforeend", "<p style='height: 50px'>Row</p>".repeat(20));
      rows();
      let stop = keep("late")(box);
      box.scrollTop = 300;
      await wait();
      stop();
      box.innerHTML = "<div><h1>Head</h1></div>";
      stop = keep("late")(box);
      if (moves) box.dispatchEvent(new Event("wheel"));
      await wait();
      rows();
      await wait();
      stop();
      const { scrollTop } = box;
      box.remove();
      return scrollTop;
    }, [moves]);
    assert.equal(at, want);
  }
  assert.equal(await top(), 0);
  // The scroll boxes of the frame have one child that holds all of their content.
  assert.equal(await page.locator(".roll > *").count(), 1);
  await page.close();
});

test("a list that you come back to stands where you left it, and one that you open starts at its top", async () => {
  for (const options of [{ ...DESKTOP, viewport: { width: 1280, height: 400 } }, { ...PHONE, viewport: { width: 390, height: 480 } }]) {
    const page = await start(options);
    const nav = (call, ...args) => page.evaluate(async ([call, args]) => (await import("/src/ui/nav.svelte.ts"))[call](...args), [call, args]);
    const top = () => page.locator(".roll").evaluate((e) => e.scrollTop);
    await page.locator(".roll").evaluate((e) => (e.scrollTop = 200));
    await page.waitForTimeout(50);
    await nav("pick", "c-1");
    if (options.isMobile) await nav("back");
    await page.waitForFunction((small) => document.querySelector(".roll") && (!small || !document.querySelector("main")), !!options.isMobile);
    assert.equal(await top(), 200, "after a page");
    await nav("go", "find");
    await page.getByRole("region", { name: "Find" }).waitFor();
    await nav("go", "brief");
    await page.getByRole("region", { name: "Brief" }).waitFor();
    assert.equal(await top(), 200, "after another place");
    await nav("go", "activity");
    await nav("show", "", "brief");
    await page.getByRole("region", { name: "Brief" }).waitFor();
    assert.equal(await top(), 0, "opened from another place");
    await page.close();
  }
});

test("Send with no words says what is missing, and the words stay when the page closes", async () => {
  const page = await start(DESKTOP, "#/brief/c-2");
  const field = page.getByRole("textbox", { name: "Reply to Dana" });
  assert.equal(await button(page, "Send").count(), 0, "A field that nobody uses is one line.");
  await field.click();
  // Send says that it waits (aria-disabled), and a press still answers.
  await button(page, "Send").click({ force: true });
  await page.getByRole("alert").filter({ hasText: "Write your reply first." }).waitFor();
  assert.equal(await field.getAttribute("aria-invalid"), "true");
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "TEXTAREA");
  await field.fill("Hi Dana, the 60 days are fine for us.");
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.getByText("comes from Iris, not from the mail").waitFor();
  await page.getByRole("button", { name: /Send the signed form/ }).click();
  await page.getByRole("heading", { level: 1, name: "Send the signed form for the office" }).waitFor();
  await page.getByRole("button", { name: /Review contract/ }).click();
  assert.equal(await field.inputValue(), "Hi Dana, the 60 days are fine for us.");
  await button(page, "Send").click();
  await page.getByRole("status").getByText("Your reply leaves in one minute").waitFor();
  await button(page, "Undo").click();
  assert.equal(await page.getByRole("status").count(), 0);
  await page.close();
});

test("a field for people over your words takes its own press", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const page = await start(options, "#/brief/c-4");
    await page.getByRole("textbox", { name: "Reply to Dana" }).click();
    const to = page.getByRole("textbox", { name: "To", exact: true });
    await to.click();
    await page.keyboard.press("End");
    await page.keyboard.type(", Priya Rao");
    assert.equal(await to.inputValue(), "Dana Whitfield, Priya Rao");
    await button(page, "Send").waitFor();
    await page.close();
  }
});

test("Send waits for all that the view asks for, and not only for words", async () => {
  const page = await start(DESKTOP, "#/brief/c-4");
  await page.getByRole("textbox", { name: "Reply to Dana" }).fill("Hi Dana, yes.");
  const send = button(page, "Send");
  assert.equal(await send.getAttribute("aria-disabled"), null);
  await page.getByRole("textbox", { name: "To", exact: true }).fill("");
  assert.equal(await send.getAttribute("aria-disabled"), "true");
  assert.equal(await page.locator(".say .btn.go").count(), 0);
  await send.click({ force: true });
  assert.equal(await page.getByRole("status").count(), 0);
  await page.close();
});

test("a press outside closes a menu whose button did not get the focus", async () => {
  // Safari gives no focus to a button that you press. A click with no pointer does the same here.
  const page = await start(DESKTOP, "#/brief/c-2");
  for (const [name, label] of [["Later", /Bring it back/], ["More", "More"]]) {
    await page.evaluate(() => document.activeElement.blur());
    await button(page, name).dispatchEvent("click");
    const menu = page.getByRole("group", { name: label });
    await menu.waitFor();
    // In each way that it closes, the keyboard goes back to its button. A press on a part that takes the keyboard gives it to that part.
    const ways = [() => page.locator(".roll h1").click({ position: { x: 4, y: 4 } }), () => button(page, name).dispatchEvent("click"), () => button(page, name).click(), () => page.keyboard.press("Escape")];
    for (const [i, close] of ways.entries()) {
      if (i) await button(page, name).dispatchEvent("click");
      await menu.waitFor();
      await page.waitForFunction(() => document.activeElement?.closest(".menu"));
      await close();
      await menu.waitFor({ state: "detached" });
      assert.equal(await focus(page), name, `way ${i}`);
    }
    await button(page, name).dispatchEvent("click");
    await menu.waitFor();
    await page.locator("main h1").click({ position: { x: 4, y: 4 } });
    await menu.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "ARTICLE");
  }
  await page.close();
});

test("the keyboard goes down a page in the order that you see", async () => {
  for (const [options, order] of [[{ ...DESKTOP, viewport: { width: 1100, height: 800 } }, ["Northwind contract", "Later"]], [{ ...PHONE, viewport: { width: 390, height: 844 } }, ["Northwind contract", "Later"]], [DESKTOP, ["Later", "Ask to change", "No", "Approve", "Northwind contract"]]]) {
    const page = await start(options, "#/brief/c-3");
    await button(page, "More").focus();
    const got = [];
    for (const _ of order) got.push((await page.keyboard.press("Tab"), await focus(page)));
    assert.deepEqual(got, order);
    await page.close();
  }
});

test("phone: the answers of a long page stand above the bar with the places", async () => {
  const page = await start(PHONE, "#/brief/c-1");
  const under = await page.evaluate(() => [...document.querySelectorAll(".answers button, nav button")].filter((e) => {
    const { left, top, width, height } = e.getBoundingClientRect();
    return ![0.1, 0.5, 0.9].every((y) => e.contains(document.elementFromPoint(left + width / 2, top + height * y)));
  }).map((e) => e.textContent.trim()));
  assert.deepEqual(under, []);
  assert.ok((await page.locator(".answers button").count()) >= 4);
  await page.close();
});

test("the keyboard walks through a menu, and Escape gives it back to the button", async () => {
  const page = await start(DESKTOP, "#/brief/c-2");
  await button(page, "Later").focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("group", { name: /Bring it back/ });
  await menu.waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent?.startsWith("Tomorrow"));
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(await focus(page), "Later");
  // A press outside closes it too. A second press on its button does not open it again.
  await button(page, "Later").click();
  await menu.waitFor();
  await button(page, "Later").click();
  await menu.waitFor({ state: "detached" });
  await button(page, "Later").click();
  await page.locator("main h1").click();
  await menu.waitFor({ state: "detached" });
  // Any day: the first open day is tomorrow, and a press sets it.
  await button(page, "Later").click();
  await button(page, "Pick a date").click();
  const days = page.locator("[data-day]:not([disabled])");
  const first = await days.first().getAttribute("aria-label");
  // The button is gone, so the keyboard stands on the first open day.
  await page.waitForFunction(() => document.activeElement?.matches("[data-day]"));
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), first);
  const tomorrow = await page.evaluate(() => new Date(Date.now() + 864e5).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }));
  assert.equal(first, tomorrow);
  await button(page, "The next weeks").click();
  assert.equal(await page.locator(".days button[disabled]").count(), 0);
  await days.first().click();
  await page.getByRole("status").getByText(/^Back on \d{4}-/).waitFor();
  await page.close();
});

test("a question of Iris takes the place of the steps, and the keyboard starts at the answer that changes nothing", async () => {
  const page = await start(DESKTOP, "#/brief/c-3");
  await button(page, "No").focus();
  await page.keyboard.press("Enter");
  const ask = page.getByRole("group", { name: "End this job?" });
  await ask.waitFor();
  assert.equal(await focus(page), "Keep it");
  assert.equal(await button(page, "Approve").count(), 0);
  await page.keyboard.press("Enter");
  await ask.waitFor({ state: "detached" });
  await button(page, "Approve").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "ARTICLE", "The keyboard stays in the page.");
  await page.close();
});

test("while a question of Iris is open, nothing else on its page takes a press or the keyboard", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const page = await start(options, "#/brief/c-3");
    await button(page, "No").click();
    const ask = page.getByRole("group", { name: "End this job?" });
    await ask.waitFor();
    const got = [];
    for (let i = 0; i < 4; i++) got.push((await page.keyboard.press("Shift+Tab"), await page.evaluate(() => document.activeElement.closest(".text, aside, .strip")?.className ?? "")));
    assert.deepEqual(got, ["", "", "", ""]);
    const pressed = await page.evaluate(() => [...document.querySelectorAll("main button")].filter((e) => !e.closest(".asks, [inert]")).map((e) => e.textContent.trim()));
    assert.deepEqual(pressed, []);
    // The page takes the keyboard again after the answer.
    await button(page, "Keep it").click();
    await ask.waitFor({ state: "detached" });
    await button(page, "More").click();
    await page.getByRole("group", { name: "More" }).waitFor();
    await page.close();
  }
});

test("a page opens at its top, and the way back finds the place where you were", async () => {
  for (const options of [DESKTOP, PHONE]) {
    const page = await start(options, "#/brief/c-1");
    const top = () => page.locator("main .scroll").evaluate((e) => e.scrollTop);
    await page.locator("main .scroll").evaluate((e) => (e.scrollTop = 600));
    await page.waitForTimeout(50);
    await page.evaluate(async () => (await import("/src/ui/nav.svelte.ts")).open("c-3"));
    await page.getByRole("heading", { level: 1, name: "The thing c-3" }).waitFor();
    assert.equal(await top(), 0);
    await button(page, "Send the signed form for the office").first().click();
    await page.getByText("Line 40 of a long mail").waitFor();
    assert.equal(await top(), 600);
    // The answers are always in view, below the words.
    await button(page, "Approve").waitFor();
    const box = await button(page, "Approve").boundingBox();
    assert.ok(box.y + box.height <= options.viewport.height, "The next step is in the window.");
    await page.close();
  }
});

test("on each width nothing scrolls sideways, and each control is at least 44 px", async () => {
  const cases = [320, 360, 390, 760, 900, 1100, 1440].flatMap((width) => ["#/brief", "#/brief/c-2", "#/brief/c-3", "#/brief/m-9", "#/brief/m-1", "#/brief/j-1"].map((hash) => [width, hash]));
  await Promise.all([0, 1, 2, 3].map(async (n) => {
    for (const [width, hash] of cases.filter((_, i) => i % 4 === n)) {
      const small = width <= 880;
      const page = await start({ ...(small ? PHONE : DESKTOP), viewport: { width, height: 800 } }, hash);
      if (await button(page, "Later").count()) await button(page, "Later").click();
      assert.deepEqual(await misfits(page), [], `${width} px, ${hash}`);
      await page.close();
    }
  }));
});
