// The shared parts of the new look in headless Chromium, on the page dev/parts.html of the dev
// server: rows and groups.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, misfits, PHONE, serve } from "./ui-page.mjs";

const { start: open } = await serve("ui-parts");
async function start(options, hash = "#/brief") {
  const page = await open(options, hash, "dev/parts.html");
  await page.locator(".list, main").first().waitFor();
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

test("on each width nothing scrolls sideways, and each control is at least 44 px", async () => {
  const cases = [320, 360, 390, 760, 900, 1100, 1440].flatMap((width) => [[width, "#/brief"], [width, "#/find/todo"]]);
  await Promise.all([0, 1, 2, 3].map(async (n) => {
    for (const [width, hash] of cases.filter((_, i) => i % 4 === n)) {
      const small = width <= 880;
      const page = await start({ ...(small ? PHONE : DESKTOP), viewport: { width, height: 800 } }, hash);
      assert.deepEqual(await misfits(page), [], `${width} px, ${hash}`);
      await page.close();
    }
  }));
});
