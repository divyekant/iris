// The band of Iris in a browser (client/src/ui/parts/Band.svelte): Iris is stopped, and Iris does not answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { atPress, DESKTOP, held, misfits, PHONE, serve } from "./ui-page.mjs";

const { browser, base, start: open } = await serve("band");
const NOW = "2026-11-16T09:05:00Z";
const mail = (draft, more = {}) => ({ draft, state: "held", approved: NOW, leaves: NOW, flags: [], readable: true, to: ["dana@example.com"], subject: "Hi", bcc_check: null, ...more });

/** Open `hash` with an engine that the test can stop, change and take away. */
async function start(options = DESKTOP, hash = "#/brief", at = {}) {
  const page = await browser.newPage({ timezoneId: "Europe/London", ...options });
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.clock.install({ time: new Date(NOW) });
  page.at = { stopped: false, live: 0, busy: false, away: false, fails: {}, sends: [mail("d-1")], posts: [], asked: {}, ...at };
  await page.route("**/api/**", async (route) => {
    const { at } = page;
    const name = new URL(route.request().url()).pathname.replace(/^\/api\//, "");
    at.asked[name] = (at.asked[name] ?? 0) + 1;
    if (at.after === name) await new Promise((done) => setTimeout(done, 50));
    if (at.away || name === at.cut) return route.abort();
    if (at.dead) return;
    if (name === at.hung) return void (at.keep = route);
    if (route.request().method() === "POST") {
      // The form of the AI asks for the names of the models. It changes nothing.
      if (name !== "model/list") at.posts.push(name);
      if (at.slow) await at.slow;
      if (at.fails[name]) return route.fulfill({ status: at.fails[name], json: { error: "The store is busy." } });
      if (name === "stop") at.stopped = true;
      if (name === "resume") at.stopped = false;
      if (/^(stop|resume)$/.test(name)) return route.fulfill({ json: { ...state(at), ...(name === "resume" && { resumed: true }) } });
    }
    if (at.fails[name]) return route.fulfill({ status: at.fails[name], json: { error: "The store is busy." } });
    if (name === "stop") return route.fulfill({ json: state(at) });
    if (name === "status" && at.folder) return route.fulfill({ json: { ...(await (await route.fetch()).json()), data: at.folder } });
    if (name === "outbox") return route.fulfill({ json: { sending: { on: true, since: NOW }, count: at.sends.length, sends: at.sends, next: null } });
    return route.continue();
  });
  await page.goto(`${base}${hash}`);
  await page.locator(".list h1").waitFor();
  return page;
}
const state = ({ stopped, live, busy }) => ({ stopped, since: stopped ? "2026-11-16T09:02:00Z" : null, live, busy });
const band = (page) => page.locator(".band:not(.ghost .band)");
// The count of the mails that leave comes with its own read.
const words = async (page) => (await page.still(), (await band(page).locator("p").innerText()).replace(/\s+/g, " "));
const press = (page, name) => band(page).getByRole("button", { name }).click();
/** Press Stop as another part of the page does. */
const stop = (page) => page.evaluate(async () => void (await import("/src/stop.svelte.ts")).act("stop"));
const says = (page, text) => band(page).filter({ hasText: text }).waitFor();
const end = async (page) => {
  assert.deepEqual(page.errors, []);
  await page.close();
};

test("a stop shows over each page with what it means, and Resume starts Iris again", async () => {
  const page = await start(DESKTOP, "#/brief/c-1", { stopped: true, sends: [mail("d-1"), mail("d-2", { bcc_check: "gmail" }), mail("d-3", { readable: false })] });
  await says(page, "After Resume");
  assert.equal(await words(page), "Iris is stopped since 9:02 AM. No job runs, no mail leaves and your mailbox does not change. After Resume, 1 mail leaves in one minute.");
  assert.equal((await band(page).boundingBox()).width, 1280);
  await page.evaluate(() => (location.hash = "#/settings"));
  await says(page, "Iris is stopped");
  await press(page, "Resume");
  await page.getByText("Iris runs again").waitFor();
  assert.equal(await page.locator(".notice .fine").innerText(), "1 mail leaves in one minute. Start a job again if the stop ended it.");
  assert.deepEqual([await band(page).count(), page.at.posts], [0, ["resume"]]);
  await end(page);
});

test("a stop at the terminal shows in 30 seconds, and a resume there takes the band away", async () => {
  const page = await start(PHONE);
  assert.equal(await band(page).count(), 0);
  // The band reads each page of the Outbox, so it reads it only for the words of a stop.
  await page.clock.runFor(60_000);
  assert.equal(page.at.asked.outbox, undefined);
  page.at.stopped = true;
  await page.clock.runFor(30_000);
  await says(page, "After Resume");
  assert.equal(await words(page), "Iris is stopped since 9:02 AM. After Resume, 1 mail leaves in one minute.");
  page.at.stopped = false;
  await page.clock.runFor(30_000);
  await band(page).waitFor({ state: "detached" });
  await end(page);
});

test("a stop with no answer is not a stop: the band says so until a read shows it", async () => {
  const page = await start(DESKTOP);
  let answer;
  page.at.slow = held(new Promise((done) => (answer = done)));
  page.at.fails = { stop: 500 };
  await stop(page);
  await says(page, "Iris stops now. This can take 20 seconds.");
  answer();
  await says(page, "Iris did not confirm the stop.");
  assert.equal(await words(page), "Iris did not confirm the stop. A job can still run, and 1 mail can leave.");
  // The engine goes away too. The stop is still the first thing that the person must know.
  page.at.away = true;
  await page.clock.runFor(5000);
  await says(page, "You can also type iris stop in Terminal");
  Object.assign(page.at, { away: false, fails: {}, slow: null });
  await press(page, "Stop again");
  await says(page, "Iris is stopped");
  await end(page);
});

test("a Resume with no answer: the band says neither that Iris is stopped, nor that it runs", async () => {
  const page = await start(DESKTOP, "#/brief", { stopped: true });
  await says(page, "No job runs");
  let answer;
  page.at.slow = held(new Promise((done) => (answer = done)));
  page.at.fails = { resume: 500 };
  await press(page, "Resume");
  await says(page, "Iris starts again now.");
  // The page asks the engine while the answer is open. It does not bring back the calm words.
  await page.clock.runFor(30_000);
  assert.equal(await words(page), "Iris starts again now.");
  answer();
  await says(page, "Iris did not confirm that it runs again.");
  page.at.away = true;
  await page.clock.runFor(5000);
  await says(page, "You can also type iris resume in Terminal");
  Object.assign(page.at, { away: false, fails: {}, slow: null });
  await press(page, "Resume again");
  await page.getByText("Iris runs again").waitFor();
  // A list that got no answer while the engine was away asks again after 5 seconds. Until then the band says it.
  await page.clock.runFor(5000);
  await band(page).waitFor({ state: "detached" });
  await end(page);
});

test("another part of the page reads the state while a Resume reads it: the note comes all the same", async () => {
  const page = await start(DESKTOP, "#/brief", { stopped: true });
  await says(page, "Iris is stopped");
  await page.evaluate(async () => {
    const { refresh } = await import("/src/stop.svelte.ts");
    const { fetch } = window;
    let more = 0;
    window.fetch = (path, init) => {
      if (path === "/api/resume") more = 2;
      // The read at the end of the Resume. Two others start after it, each one before the answer to the one before.
      // Only the answer to the newest one counts, and it comes last.
      else if (path === "/api/stop" && more) return (setTimeout(() => void refresh(), 20 * more--), fetch(path, init).then((a) => new Promise((done) => setTimeout(() => done(a), 60))));
      return fetch(path, init);
    };
  });
  await press(page, "Resume");
  await page.getByText("Iris runs again").waitFor();
  await end(page);
});

for (const [name, size, place] of [["phone", PHONE, "activity"], ["desktop", DESKTOP, "activity"], ["phone", PHONE, "settings/mode"], ["desktop", DESKTOP, "settings/mode"]])
  test(`${name}: Stop is in ${place}, also while a Resume waits for its answer`, async () => {
    const page = await start(size, `#/${place}`);
    // In the settings, it stands on the page "What Iris may do".
    const button = page.locator(place === "activity" ? ".list" : ".pane").getByRole("button", { name: "Stop Iris" });
    await button.click();
    await says(page, "Iris is stopped");
    assert.deepEqual([page.at.posts, await button.count()], [["stop"], 0]);
    let answer;
    page.at.slow = held(new Promise((done) => (answer = done)));
    await press(page, "Resume");
    await says(page, "Iris starts again now.");
    await button.waitFor();
    assert.deepEqual(await misfits(page), []);
    // The band has it too, for each other page.
    await press(page, "Stop Iris");
    await says(page, "Iris stops now.");
    assert.equal(await button.count(), 0);
    answer();
    await says(page, "Iris is stopped");
    assert.deepEqual(page.at.posts, ["stop", "resume", "stop"]);
    await end(page);
  });

test("the sign-in ends during a Stop or a Resume: the band says both, and has the way to sign in", async () => {
  for (const [kind, title] of [["stop", "Iris did not confirm the stop."], ["resume", "Iris did not confirm that it runs again."]]) {
    const page = await start(DESKTOP, "#/activity", { stopped: kind === "resume" });
    if (kind === "resume") await says(page, "Iris is stopped");
    page.at.fails = { stop: 401, resume: 401 };
    await page.getByRole("button", { name: kind === "stop" ? "Stop Iris" : "Resume" }).click();
    await says(page, title);
    assert.match(await words(page), /type iris open and press Enter/);
    assert.deepEqual(await band(page).getByRole("button").allInnerTexts(), ["Copy the command"]);
    await end(page);
  }
});

test("Iris is there again and still stopped: no other band comes in between", async () => {
  const page = await start(DESKTOP, "#/brief", { stopped: true });
  await says(page, "Iris is stopped");
  page.at.away = true;
  await page.clock.runFor(5000);
  await says(page, "Iris does not answer.");
  await page.evaluate(() => {
    window.seen = [];
    new MutationObserver(() => window.seen.push(document.querySelector(".band b")?.textContent)).observe(document.querySelector(".says"), { childList: true, characterData: true, subtree: true });
  });
  page.at.away = false;
  await page.clock.runFor(5000);
  await says(page, "Iris is stopped");
  assert.deepEqual([...new Set(await page.evaluate(() => window.seen))], ["Iris is stopped since 9:02 AM."]);
  await end(page);
});

test("a stop that is not complete says what still runs, and asks again by itself", async () => {
  const page = await start(PHONE, "#/brief", { stopped: true, live: 1, busy: true });
  await says(page, "The stop is not complete.");
  assert.equal(await words(page), "The stop is not complete. 1 job still runs. A change of your mailbox still runs.");
  assert.deepEqual(await band(page).getByRole("button").allInnerTexts(), ["Stop again", "Resume"]);
  Object.assign(page.at, { live: 0, busy: false });
  await page.clock.runFor(2000);
  await says(page, "Iris is stopped");
  await end(page);
});

test("while Iris does not answer, the page and the words of the person stay, and all is new when Iris is there again", async () => {
  const page = await start(DESKTOP, "#/brief/p-71");
  await page.locator("main h1").waitFor();
  const title = await page.locator("main h1").innerText();
  await page.locator(".list h1").filter({ hasText: "Nineteen" }).waitFor();
  const list = await page.locator(".list h1").innerText();
  page.at.away = true;
  await page.clock.runFor(60_000);
  await says(page, "Iris does not answer.");
  assert.equal(await words(page), "Iris does not answer. On the machine that runs Iris, type iris service install in Terminal to start it, or iris stop to stop its work. This page tries again by itself.");
  assert.deepEqual([await page.locator("main h1").innerText(), await page.locator(".list h1").innerText()], [title, list]);
  // It is there again: the band goes, and what the page shows is new.
  page.at.away = false;
  const before = page.at.asked.brief;
  await page.clock.runFor(5000);
  await band(page).waitFor({ state: "detached" });
  await page.waitForTimeout(100);
  assert.equal(page.at.asked.brief, before + 1, "The list reads again at once, and one time.");
  assert.equal(page.at.asked.outbox, undefined, "Iris was never stopped, so the band does not read the Outbox.");
  await end(page);
});

test("one read that never gets an answer: the band stays, and the page reads all again after 5 seconds and not at once", async () => {
  const thing = "items/r-2005";
  // Each other read works, so Iris is there again after each read that fails. The answer about the stop comes after the
  // failure, or before it. Or the read is open for 8 seconds before it fails.
  for (const more of [{ after: "stop" }, { after: thing }, { late: 8 }]) {
    const page = await start(DESKTOP, "#/find/records/r-2005", { cut: thing });
    const { at } = page;
    await says(page, "Iris does not answer.");
    await page.still();
    // After the read that comes each minute by itself, and before the next one.
    await page.clock.pauseAt(new Date(Date.parse(NOW) + 75_000));
    await page.still();
    Object.assign(at, more, more.late && { cut: "", hung: thing });
    const seconds = [];
    for (let second = 1, had = at.asked[thing]; second <= 40; second++) {
      await page.clock.runFor(1000);
      if (at.keep && second === seconds.at(-1) + more.late) at.keep = void (await at.keep.abort());
      await page.still();
      if (at.asked[thing] > had) seconds.push(second);
      had = at.asked[thing];
      assert.equal(await band(page).filter({ hasText: "Iris does not answer." }).count(), 1, `The band went away in second ${second}.`);
    }
    assert.ok(seconds.length >= 3, `The page still looks if the thing comes: ${seconds}.`);
    for (const [i, second] of seconds.entries()) if (i) assert.ok(second - seconds[i - 1] >= 5, `The page read the thing in the seconds ${seconds}.`);
    Object.assign(at, { cut: "", hung: "", after: "" });
    await at.keep?.abort();
    for (let second = 0; second < 11; second++) await page.clock.runFor(1000);
    await page.locator("article h1").waitFor();
    assert.equal(await band(page).count(), 0);
    await end(page);
  }
});

for (const thing of ["items/r-2005", "stop"])
  test(`${thing}: the read fails, and the next one has no end: the band stays until an answer comes, and the other things are read again`, async () => {
    const page = await start(DESKTOP, "#/find/records/r-2005", { cut: thing });
    await says(page, "Iris does not answer.");
    await page.clock.pauseAt(new Date(Date.parse(NOW) + 75_000));
    await page.still();
    Object.assign(page.at, { cut: "", hung: thing });
    const had = page.at.asked.records;
    for (let second = 1; second <= 25; second++) {
      await page.clock.runFor(1000);
      await page.still();
      assert.equal(await band(page).count(), 1, `The band went away in second ${second}.`);
    }
    assert.ok(page.at.asked.records >= had + 2, `The list was read ${page.at.asked.records - had} times.`);
    page.at.hung = "";
    await page.at.keep.abort();
    for (let second = 0; second < 11; second++) await page.clock.runFor(1000);
    await page.locator("article h1").waitFor();
    assert.equal(await band(page).count(), 0);
    await end(page);
  });

test("an engine that takes each request and never answers: the band comes after 20 seconds, and goes when Iris answers", async () => {
  const page = await start(DESKTOP, "#/brief/c-1");
  await page.locator("main article").waitFor();
  // The first part of the answer can come too, and then nothing.
  await page.evaluate(() => {
    const { fetch } = window;
    window.half = false;
    window.fetch = async (path, init) => {
      if (!window.half || path !== "/api/stop") return fetch(path, init);
      return new Response(new ReadableStream({ start: (body) => init.signal.addEventListener("abort", () => body.error(init.signal.reason)) }));
    };
  });
  for (const half of [false, true]) {
    await page.evaluate((half) => (window.half = half), half);
    page.at.dead = !half;
    await page.clock.runFor(19_000);
    assert.equal(await band(page).count(), 0, "The read can still be on its way.");
    // The band asks each 30 seconds, and the engine has 20.
    await page.clock.runFor(35_000);
    await says(page, "Iris does not answer.");
    page.at.dead = false;
    await page.evaluate(() => (window.half = false));
    await page.clock.runFor(30_000);
    await band(page).waitFor({ state: "detached" });
  }
  await end(page);
});

test("the band has the folder of this engine, also when the page loads while Iris does not answer", async () => {
  const page = await start(DESKTOP, "#/brief", { folder: "--data '/srv/my mail'" });
  page.at.away = true;
  await page.clock.runFor(30_000);
  const command = () => band(page).locator("code").first().innerText();
  await says(page, "Iris does not answer.");
  assert.equal(await command(), "iris --data '/srv/my mail' service install");
  await page.reload();
  await says(page, "Iris does not answer.");
  assert.equal(await command(), "iris --data '/srv/my mail' service install");
  await end(page);
});

test("a step that needs the engine is not violet while Iris does not answer, and a step that needs none is", async () => {
  const page = await open(DESKTOP, "#/brief/c-3", "dev/parts.html");
  const main = page.locator("main .answers .main .btn");
  await main.waitFor();
  const look = (problem) => page.evaluate(async (problem) => ((await import("/src/access.svelte.ts")).access.problem = problem), problem);
  const color = () => main.evaluate((e) => getComputedStyle(e).backgroundColor);
  assert.notEqual(await color(), "rgba(0, 0, 0, 0)");
  await look("Iris does not answer.");
  await page.locator("main .answers .main .btn.off").waitFor();
  assert.equal(await color(), "rgba(0, 0, 0, 0)");
  await main.click();
  // "Next" needs no engine.
  await page.locator("main .answers .main .btn:not(.off)").filter({ hasText: "Next" }).waitFor();
  assert.notEqual(await color(), "rgba(0, 0, 0, 0)");
  await end(page);
});

test("an engine that does not say if it is stopped: the band comes after the second read, not before", async () => {
  const page = await start(DESKTOP, "#/brief", { fails: { stop: 500 } });
  await page.waitForTimeout(100);
  assert.equal(await band(page).count(), 0);
  await page.clock.runFor(5000);
  await says(page, "Iris does not know if it is stopped.");
  await atPress(page, () => (page.at.fails = {}));
  await press(page, "Check again");
  await band(page).waitFor({ state: "detached" });
  await end(page);
});

test("the keyboard stays with the person when the band comes and goes", async () => {
  const page = await start(DESKTOP, "#/brief/c-1");
  await page.locator("main article").waitFor();
  const at = () => page.evaluate(() => document.activeElement.className.split(" ")[0] || document.activeElement.tagName);
  // The button that stops Iris goes away with the press. The next Tab is Resume.
  await page.evaluate(() => document.activeElement.blur());
  await stop(page);
  await says(page, "Iris is stopped");
  assert.equal(await at(), "band");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Resume");
  await page.keyboard.press("Enter");
  await band(page).waitFor({ state: "detached" });
  assert.notEqual(await at(), "BODY");
  // A stop at the terminal does not take the keyboard from the field.
  const row = page.locator(".list button").first();
  await row.focus();
  page.at.stopped = true;
  await page.clock.runFor(30_000);
  await says(page, "Iris is stopped");
  assert.ok(await row.evaluate((e) => e === document.activeElement));
  await end(page);
});

test("the command goes to the clipboard, or it is selected when the browser refuses", async () => {
  const page = await start(DESKTOP);
  page.at.away = true;
  await page.clock.runFor(30_000);
  await says(page, "Iris does not answer.");
  await page.evaluate(() => {
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => void window.copied.push(t) }, configurable: true });
  });
  await press(page, "Copy the command");
  await band(page).getByRole("button", { name: "Copied" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.copied), ["iris service install"]);
  await page.clock.runFor(2000);
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("No."));
    document.execCommand = () => false;
  });
  await press(page, "Copy the command");
  await page.getByText("Your browser did not copy it").waitFor();
  assert.equal(await page.evaluate(() => String(getSelection())), "iris service install");
  await end(page);
});

test("the band fits in each window, and the Mac app has room for its window buttons", async () => {
  for (const [state, size] of [
    [{ away: true }, [320, 300]], [{ stopped: true, live: 2, busy: true }, [320, 300]], [{ stopped: true }, [320, 300]], [{ stopped: true }, [390, 844]],
    [{ stopped: true, live: 2, busy: true }, [390, 844]], [{ away: true }, [881, 520]], [{ stopped: true, live: 2, busy: true }, [1440, 900]],
  ]) {
    const [width, height] = size;
    const page = await start({ ...(width < 881 ? PHONE : DESKTOP), viewport: { width, height } });
    Object.assign(page.at, state);
    await page.clock.runFor(30_000);
    await band(page).waitFor();
    const box = await band(page).boundingBox();
    assert.deepEqual([box.x, box.y, box.width], [0, 0, width]);
    assert.ok(box.height <= height / 2, `${box.height} px of ${size}`);
    assert.deepEqual(await misfits(page), [], `${size}`);
    await page.evaluate(() => (document.documentElement.dataset.shell = "mac"));
    if (width > 880) assert.ok((await band(page).locator("p").boundingBox()).x >= 80);
    await end(page);
  }
});

test("the band pushes the page down and gives the room back, with no jump", async () => {
  const page = await start({ ...DESKTOP, reducedMotion: "no-preference" }, "#/brief/c-1");
  await page.locator("main article").waitFor();
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    window.runs = [];
    Element.prototype.animate = function (...args) {
      const run = animate.apply(this, args);
      run.pause();
      window.runs.push(run);
      return run;
    };
    window.end = () => window.runs.splice(0).forEach((run) => run.finish());
  });
  const tops = () => page.evaluate(() => [".rail", ".list h1", ".list [data-k^='r:']", "main h1"].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().top)));
  const old = await tops();
  page.at.stopped = true;
  await page.evaluate(async () => (await import("/src/stop.svelte.ts")).refresh());
  await band(page).waitFor({ state: "attached" });
  assert.deepEqual(await tops(), old, "The first frame");
  await page.evaluate(() => window.end());
  const high = Math.round((await band(page).boundingBox()).height);
  assert.deepEqual(await tops(), old.map((y) => y + high), "The last frame");
  page.at.stopped = false;
  await page.evaluate(async () => (await import("/src/stop.svelte.ts")).refresh());
  await band(page).waitFor({ state: "detached" });
  assert.deepEqual(await tops(), old.map((y) => y + high), "The first frame of the way back");
  await page.evaluate(() => window.end());
  assert.deepEqual(await tops(), old);
  await page.waitForTimeout(50);
  assert.equal(await page.locator(".app > .ghost").count(), 0);
  await end(page);
});
