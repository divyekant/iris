// The accounts: how the copy goes, the commands of a sign-in, and the removal of an account.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { atPress, DESKTOP, held, misfits, PHONE } from "./ui-page.mjs";
import { row, settings } from "./ui-settings.mjs";
import * as fixtures from "../dev/fixtures.ts";

const words = await load("/src/ui/accounts.ts");
const start = await settings("ui-accounts");
const [mine, work] = fixtures.status.accounts;
const status = (...accounts) => ({ ...fixtures.status, accounts });
const pane = (page, name) => page.locator(".pane").getByRole("button", { name, exact: true });
const typed = (value, more) => words.WAYS.find((w) => w.value === value).command(more ?? {});

test("an account says how its copy goes, and never that it is up to date when it is not", () => {
  const says = (more) => words.lead({ ...mine, ...more });
  assert.equal(says({}), "Up to date. Iris looks for new mail each minute.");
  assert.equal(says({ sync: { kind: "full", step: 1 } }), "Iris copies this mailbox again now, to find each change.");
  assert.equal(says({ mirror_ready_at: null }), "Iris copies this mailbox now. Your brief has the mail that it copied so far.");
  const failed = { last_sync: { ...mine.last_sync, result: "error: 503" } };
  assert.equal(says(failed), "The last copy failed. Iris tries again each minute.");
  assert.equal(says({ ...failed, mirror_ready_at: null }), "The first copy failed. Iris tries again each minute.");
  assert.equal(says({ ...failed, sync: { kind: "full", step: 1 } }), "The last copy failed. Iris tries again each minute.");
  // A check of the copy that failed: the copy is still there.
  assert.equal(says({ last_sync: { ...mine.last_sync, kind: "verify", result: "3 differences, 0 skipped, then error: 503" } }), "Iris could not check its copy the last time. It tries again.");
  // The count of the engine says it, and not the last run: the copy after the bad one ends well (issue 1350).
  const missing = (n) => ({ messages: { ...mine.messages, missing: n } });
  assert.equal(says(missing(2)), "Iris could not get 2 mails of this mailbox. It tries again each hour.");
  assert.equal(says(missing(1)), "Iris could not get 1 mail of this mailbox. It tries again each hour.");
  // An older engine gives no count: then the result of the last run says it.
  const old = (result) => says({ messages: undefined, last_sync: { ...mine.last_sync, result } });
  assert.equal(old("ok: added 3, failed 1"), "Iris could not get each mail the last time.");
  assert.equal(old("message 7: bad content file, the new fetch failed"), "Iris could not get each mail the last time.");
  assert.equal(old("ok: added 3, failed 0"), "Up to date. Iris looks for new mail each minute.");
  // In a first copy, the missing mails are the ones to come.
  assert.equal(says({ ...missing(9), mirror_ready_at: null }), "Iris copies this mailbox now. Your brief has the mail that it copied so far.");
  assert.equal(words.host({ provider: "imap", address: "me@post.example" }), "post.example");
  assert.equal(words.line(mine, "work"), "Gmail account, “work” in your brief");
  assert.equal(words.line({ ...mine, provider: "imap" }), "Mail account");
});

test("the command that connects a mailbox is safe for a shell", () => {
  assert.equal(typed("gmail"), "iris account add client.json");
  // What is missing stays in view.
  assert.equal(typed("outlook"), "iris account add-outlook <client ID>");
  assert.equal(typed("imap"), "iris account add-imap --host <server> <address>");
  assert.equal(typed("outlook", { id: " 12-ab " }), "iris account add-outlook 12-ab");
  assert.equal(typed("outlook", { id: "12-ab", tenant: " 34-cd " }), "iris account add-outlook --tenant=34-cd 12-ab");
  assert.equal(typed("outlook", { id: "12-ab", tenant: "-a;b" }), "iris account add-outlook --tenant='-a;b' 12-ab");
  assert.equal(typed("imap", { address: "me@post.example", server: "imap.post.example" }), "iris account add-imap --host imap.post.example me@post.example");
  assert.equal(typed("imap", { address: "-me@post.example", server: "a b" }), "iris account add-imap --host 'a b' -- -me@post.example");
  const at = { address: "me@post.example", server: "imap.post.example" };
  assert.equal(typed("imap", { ...at, user: " me ", port: "1993" }), "iris account add-imap --host imap.post.example --port 1993 --user=me me@post.example");
  // `iris` takes a port from 1 to 65535.
  for (const [port, says] of [["1", "1"], ["65535", "65535"], ["0", "<port>"], ["65536", "<port>"], ["1993000", "<port>"]]) assert.ok(typed("imap", { ...at, port }).includes(`--port ${says} `), port);
  assert.equal(typed("imap", { ...at, user: "-a b", port: "1;id" }), "iris account add-imap --host imap.post.example --port <port> --user='-a b' me@post.example");
  for (const bad of ["$(id)", "a;id", "a`id`", "a\nid", "a'b"]) {
    const command = typed("outlook", { id: bad });
    assert.equal(command, `iris account add-outlook '${bad.replaceAll("'", "'\\''")}'`);
  }
});

test("the steps say what a fresh start and another machine need", () => {
  const say = (value) => { const way = words.WAYS.find((w) => w.value === value); return JSON.stringify([way.steps, way.last]); };
  // Google does not publish an app without the domain of its pages.
  assert.match(say("gmail"), /Authorized domains.*"the domain","divyekant\.github\.io"/);
  assert.match(say("gmail"), /Give the file the name client\.json/);
  // Microsoft compares the path of the address, and Iris asks for this one (docs/decisions/2026-11-microsoft-sign-in.md).
  assert.match(say("outlook"), /"the address","http:\/\/localhost\/oauth\/callback"/);
  for (const value of ["gmail", "outlook"]) assert.match(say(value), /another machine\? Then add --paste/);
  assert.doesNotMatch(say("imap"), /--paste/);
  // A personal account at Microsoft has no directory, and an app needs one (docs/decisions/2026-11-microsoft-sign-in.md).
  assert.match(say("outlook"), /A personal account has none: make a free Azure account.*Register an app/);
  // Microsoft compares the path of the address, and not the port. The path is `CALLBACK` of `crates/iris-auth`.
  assert.match(say("outlook"), /"the address","http:\/\/localhost\/oauth\/callback"/);
  const how = (provider, state) => words.todo({ ...mine, provider, state }).how;
  for (const text of [how("gmail", "needs_sign_in"), how("gmail", "read_only"), how("outlook", "needs_sign_in")]) assert.match(text, /--paste/);
  for (const state of ["needs_sign_in", "read_only"]) assert.match(how("gmail", state), /another name than client\.json/);
  assert.doesNotMatch(how("imap", "needs_sign_in"), /--paste|client\.json/);
});

const VIEW = { state: "waits", provider: "gmail", account: null, address: null, testing: false, why: null };
/** An engine with sign-ins: `s1`, `s2` and so on. `engine.now` is how the last one goes. */
function doors(more = {}) {
  const engine = { now: VIEW, n: 0 };
  const api = { ...more, "POST sign-ins": () => ({ id: `s${++engine.n}`, url: `https://provider.example/${engine.n}`, ends: "2026-11-16T10:05:00Z" }) };
  for (let i = 1; i < 6; i++) Object.assign(api, { [`sign-ins/s${i}`]: () => engine.now, [`POST sign-ins/s${i}/cancel`]: {} });
  return { engine, api };
}
const link = (page, name) => page.locator(".pane").getByRole("link", { name, exact: true });
const FILE = { name: "client_secret_1.json", mimeType: "application/json", buffer: Buffer.from('{"installed":{}}') };
const TICK = 2_100;

test("a stopped sign-in starts again in the page, and the page goes on by itself", async () => {
  let now = status({ ...mine, state: "needs_sign_in" }, work);
  const { engine, api } = doors({ status: () => now });
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", api);
  await page.getByText("Google stopped the sign-in").waitFor();
  // The link has its address before the press: a browser blocks a page that opens later.
  await link(page, "Sign in at Google").waitFor();
  assert.deepEqual(page.sent, [["sign-ins", { account: 1 }]]);
  assert.equal(await link(page, "Sign in at Google").getAttribute("href"), "https://provider.example/1");
  await row(page, /^you@example\.com No new mail until you sign in Needs you$/).waitFor();
  engine.now = { ...VIEW, account: 1, state: "failed", why: "Google says that you did not agree. Nothing changed." };
  await page.clock.fastForward(TICK);
  await page.getByText("Google says that you did not agree.").waitFor();
  engine.now = { ...VIEW, account: 1 };
  await pane(page, "Try again").click();
  await link(page, "Sign in at Google").waitFor();
  assert.deepEqual(page.sent[1], ["sign-ins", { again: "s1" }]);
  // Google gives 7 days to an app that is not published. The account is connected, and the page says it.
  engine.now = { ...VIEW, account: 1, address: "you@example.com", state: "done", testing: true };
  now = status(mine, work);
  await page.clock.fastForward(TICK);
  await page.getByText("Up to date. Iris looks for new mail each minute.").waitFor();
  assert.equal(await page.getByText("Google stopped the sign-in").count(), 0);
  await page.getByText("Google signs you out after 7 days").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a sign-in that the engine forgot starts again, and the command is one press away", async () => {
  const { engine, api } = doors({ status: status({ ...mine, state: "needs_sign_in" }, work) });
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", api);
  await link(page, "Sign in at Google").waitFor();
  engine.now = [404, { error: "this sign-in ended" }];
  await page.clock.fastForward(TICK);
  await page.getByText("This sign-in ended. Start it again.").waitFor();
  engine.now = VIEW;
  await pane(page, "Try again").click();
  await link(page, "Sign in at Google").waitFor();
  assert.deepEqual(page.sent, [["sign-ins", { account: 1 }], ["sign-ins", { account: 1 }]]);
  await pane(page, "Use a command instead").click();
  assert.equal(await page.locator(".pane code").textContent(), "iris account add client.json");
  await pane(page, "Do it in this page instead").click();
  await link(page, "Sign in at Google").waitFor();
  await page.close();
});

test("an account that Iris can only read asks for more only after a press", async () => {
  const { api } = doors({ status: status({ ...mine, state: "read_only" }, work) });
  const page = await start(DESKTOP, "#/settings/account/1", api);
  await page.getByRole("heading", { name: "Let Iris change it" }).waitFor();
  // It can be your choice, so it is not yellow, and nothing starts.
  assert.equal(await page.locator(".pane .box.look").count(), 0);
  assert.deepEqual(page.sent, []);
  await pane(page, "Let Iris change it").click();
  await link(page, "Sign in at Google").waitFor();
  assert.deepEqual(page.sent, [["sign-ins", { account: 1, write: true }]]);
  await page.getByText("select gmail.modify").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a new password of an IMAP account goes only to its call", async () => {
  let now = status(mine, { ...work, provider: "imap", state: "needs_sign_in" });
  let answer = [400, { error: "The server refused the password.", account: null }];
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/2", { status: () => now, "POST accounts/2/password": () => answer });
  const field = page.getByLabel("The password of you@northwind.example");
  await pane(page, "Sign in").click();
  await page.getByText("Type the password.").waitFor();
  assert.deepEqual(page.sent, []);
  assert.equal(await field.getAttribute("type"), "password");
  await field.fill("app-1");
  await pane(page, "Sign in").click();
  await page.getByText("The server refused the password.").waitFor();
  assert.equal(await field.inputValue(), "app-1", "You can correct what you typed.");
  now = status(mine, { ...work, provider: "imap" });
  answer = { account: 2, address: work.address };
  await pane(page, "Sign in").click();
  await page.getByText("Up to date. Iris looks").waitFor();
  assert.deepEqual(page.sent, Array(2).fill(["accounts/2/password", { password: "app-1" }]));
  // The answer is lost, and Iris has the password: the field forgets it too.
  const needs = async (state) => ((now = status(mine, { ...work, provider: "imap", state })), page.clock.fastForward(5_100));
  await needs("needs_sign_in");
  await field.fill("app-2");
  answer = "lost";
  now = status(mine, { ...work, provider: "imap" });
  await pane(page, "Sign in").click();
  await page.getByText("Up to date. Iris looks").waitFor();
  await needs("needs_sign_in");
  await field.waitFor();
  assert.equal(await field.inputValue(), "");
  await page.close();
});

test("a new Gmail account needs only the file, and a mailbox that is there says so", async () => {
  let now = status(mine);
  const { engine, api } = doors({ status: () => now });
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/new", api);
  const input = page.locator("input[type=file]");
  await pane(page, "Choose the file").waitFor();
  assert.equal(await link(page, "Sign in at Google").count(), 0);
  await input.setInputFiles({ ...FILE, buffer: Buffer.alloc(40_000) });
  await page.getByText("This is not the file from Google.").waitFor();
  assert.deepEqual(page.sent, []);
  await input.setInputFiles(FILE);
  await link(page, "Sign in at Google").waitFor();
  assert.deepEqual(page.sent, [["sign-ins", { provider: "gmail", client: '{"installed":{}}' }]]);
  await page.getByText("client_secret_1.json").waitFor();
  // Another file: nobody can open the first sign-in any more, so it ends.
  await input.setInputFiles({ ...FILE, name: "other.json" });
  await page.getByText("other.json").waitFor();
  await page.still();
  assert.deepEqual(page.sent.map(([path]) => path).sort(), ["sign-ins", "sign-ins", "sign-ins/s1/cancel"]);
  engine.now = { ...VIEW, state: "failed", account: 1, why: "Iris has the account you@example.com already." };
  await page.clock.fastForward(TICK);
  await page.getByText("Iris has the account you@example.com already.").waitFor();
  assert.equal(await pane(page, "Look at the account").count(), 1);
  engine.now = VIEW;
  await pane(page, "Try again").click();
  await link(page, "Sign in at Google").waitFor();
  engine.now = { ...VIEW, state: "done", account: 3, address: "new@example.com" };
  now = status(mine, { ...work, id: 3, address: "new@example.com", mirror_ready_at: null });
  await page.clock.fastForward(TICK);
  await page.getByText("new@example.com is connected").waitFor();
  const kept = await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].filter((v) => v.includes("installed")));
  assert.deepEqual(kept, []);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the address of a browser on another machine ends the sign-in too", async () => {
  let answer = [400, { error: "This address is not the answer of this sign-in.", account: null }];
  let now = status({ ...mine, state: "needs_sign_in" });
  const { api } = doors({ status: () => now, "POST sign-ins/s1/answer": () => answer });
  const page = await start(PHONE, "#/settings/account/1", api);
  await pane(page, "The last page does not open?").click();
  await page.getByLabel("The address of that page").fill(" http://127.0.0.1:4800/oauth/callback?code=1 ");
  await pane(page, "Go on").click();
  await page.getByText("This address is not the answer of this sign-in.").waitFor();
  assert.deepEqual(await misfits(page), []);
  answer = { ...VIEW, account: 1, address: "you@example.com", state: "done" };
  now = status(mine);
  await pane(page, "Go on").click();
  await page.getByText("Up to date. Iris looks").waitFor();
  assert.deepEqual(page.sent.at(-1), ["sign-ins/s1/answer", { address: "http://127.0.0.1:4800/oauth/callback?code=1" }]);
  await page.close();
});

test("a late answer changes no sign-in that ended, and no newer one", async () => {
  let giveLook, givePaste;
  const look = held(new Promise((done) => (giveLook = done)));
  let paste = held(new Promise((done) => (givePaste = done)));
  const { api } = doors({ status: status(mine), "POST sign-ins/s1/answer": () => paste });
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/new", { ...api, "sign-ins/s1": () => VIEW, "sign-ins/s2": () => look, "POST sign-ins/s2/answer": () => paste });
  const go = async () => {
    const more = pane(page, "The last page does not open?");
    if (await more.count()) await more.click();
    await page.getByLabel("The address of that page").fill("http://127.0.0.1:4800/oauth/callback?code=1");
    await pane(page, "Go on").click();
  };
  const input = page.locator("input[type=file]");
  await pane(page, "Choose the file").waitFor();
  await input.setInputFiles(FILE);
  await link(page, "Sign in at Google").waitFor();
  await go();
  await pane(page, "Iris checks it").waitFor();
  // Another file, while the address of the first sign-in is on its way: the new sign-in takes its own address.
  await input.setInputFiles({ ...FILE, name: "other.json" });
  await page.locator('.pane a[href="https://provider.example/2"]').waitFor();
  // The look at the new sign-in starts before its end, and its answer comes after it.
  await page.clock.fastForward(TICK);
  paste = { ...VIEW, state: "failed", account: 1, why: "Iris has the account you@example.com already." };
  await go();
  await page.getByText("Iris has the account you@example.com already.").waitFor();
  assert.deepEqual(page.sent.at(-1)[0], "sign-ins/s2/answer");
  givePaste([400, { error: "This address is not the answer of this sign-in." }]);
  giveLook(VIEW);
  await page.still();
  assert.equal(await page.getByText("Iris has the account you@example.com already.").count(), 1);
  assert.equal(await link(page, "Sign in at Google").count(), 0);
  assert.equal(await page.getByText("This address is not the answer").count(), 0);
  await page.close();
});

test("a sign-in that Iris forgot after it saved the account never says that it failed", async () => {
  let now = status(mine);
  const { engine, api } = doors({ status: () => now });
  const forgot = [404, { error: "this sign-in ended" }];
  // A new account. The page cannot read the status one time, so it says nothing yet.
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/new", api);
  await pane(page, "Choose the file").waitFor();
  await page.locator("input[type=file]").setInputFiles(FILE);
  await link(page, "Sign in at Google").waitFor();
  engine.now = forgot;
  now = [503, { error: "busy" }];
  await page.clock.fastForward(TICK);
  await page.still();
  assert.equal(await page.getByText("This sign-in ended.").count(), 0);
  now = status(mine, { ...work, id: 3, provider: "gmail", address: "new@example.com", mirror_ready_at: null });
  await page.clock.fastForward(TICK);
  await page.getByText("new@example.com is connected").waitFor();
  // The account can also be from a command, so the page does not say that this sign-in made it.
  await page.getByText("does not know if it is from this sign-in").waitFor();
  assert.equal(await page.getByText("You are signed in").count(), 0);
  assert.equal(await page.getByText("This sign-in ended.").count(), 0);
  await page.close();
  // An account that is there.
  now = status({ ...mine, state: "needs_sign_in" }, work);
  engine.now = VIEW;
  const other = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", api);
  await link(other, "Sign in at Google").waitFor();
  engine.now = forgot;
  now = status(mine, work);
  await other.clock.fastForward(TICK);
  await other.getByText("Up to date. Iris looks for new mail each minute.").waitFor();
  assert.equal(await other.getByText("This sign-in ended.").count(), 0);
  await other.close();
});

test("a sign-in that ended well starts again only when a newer status asks for it", async () => {
  let now = status({ ...mine, state: "needs_sign_in" }, work);
  const { engine, api } = doors({ status: () => now });
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", api);
  await link(page, "Sign in at Google").waitFor();
  engine.now = { ...VIEW, account: 1, address: "you@example.com", state: "done" };
  // The page cannot read the status now, so it still has the old one.
  const old = now;
  now = [503, { error: "busy" }];
  await page.clock.fastForward(TICK);
  await page.getByText("You are signed in").waitFor();
  await row(page, /^Time zone/).click();
  await row(page, /^you@example\.com/).click();
  await page.getByText("You are signed in").waitFor();
  await page.still();
  assert.deepEqual(page.sent, [["sign-ins", { account: 1 }]]);
  engine.now = VIEW;
  now = old;
  await page.clock.fastForward(5_100);
  await link(page, "Sign in at Google").waitFor();
  assert.deepEqual(page.sent, Array(2).fill(["sign-ins", { account: 1 }]));
  await page.close();
});

test("an Outlook sign-in that did not start, or that the engine forgot, starts again with the same ID", async () => {
  const { engine, api } = doors({ status: status(mine) });
  const works = api["POST sign-ins"];
  let down = [502, { error: "No connection to Microsoft." }];
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/new", { ...api, "POST sign-ins": () => down ?? works() });
  await page.getByText("Outlook", { exact: true }).click();
  await page.getByLabel("The ID from Microsoft").fill("11111111-2222-3333-4444-555555555555");
  await page.getByText("No connection to Microsoft.").waitFor();
  // An answer with a part missing is no sign-in. The page says so, and the person can try again.
  for (const cut of [null, { id: "s9" }]) {
    down = [200, cut];
    await pane(page, "Try again").click();
    await page.getByText("Iris got an answer that this page cannot read.").waitFor();
    assert.equal(await link(page, "Sign in at Microsoft").count(), 0);
    down = [502, { error: "No connection to Microsoft." }];
    await pane(page, "Try again").click();
    await page.getByText("No connection to Microsoft.").waitFor();
  }
  down = undefined;
  await pane(page, "Try again").click();
  await link(page, "Sign in at Microsoft").waitFor();
  engine.now = [404, { error: "this sign-in ended" }];
  await page.clock.fastForward(TICK);
  await page.getByText("This sign-in ended. Start it again.").waitFor();
  engine.now = VIEW;
  await pane(page, "Try again").click();
  await link(page, "Sign in at Microsoft").waitFor();
  // A mailbox that is there already has a way to it.
  engine.now = { ...VIEW, provider: "outlook", state: "failed", account: 1, why: "Iris has this account already." };
  await page.clock.fastForward(TICK);
  await pane(page, "Look at the account").waitFor();
  assert.equal(new Set(page.sent.map((s) => JSON.stringify(s))).size, 1, "Each try is the same.");
  await page.close();
});

test("an Outlook account starts when the ID is complete, and one directory has its own ID", async () => {
  const { api } = doors({ status: status(mine) });
  const page = await start(DESKTOP, "#/settings/account/new", api);
  await page.getByText("Outlook", { exact: true }).click();
  const [app, directory] = ["11111111-2222-3333-4444-555555555555", "99999999-2222-3333-4444-555555555555"];
  await page.getByLabel("The ID from Microsoft").fill(app.slice(0, -1));
  await page.getByText("The button comes when the ID is complete.").waitFor();
  assert.deepEqual(page.sent, []);
  await page.getByLabel("The ID from Microsoft").fill(` ${app}`);
  await link(page, "Sign in at Microsoft").waitFor();
  await pane(page, "Your app is for one directory only?").click();
  await page.getByLabel("The ID of the directory").fill("9");
  await page.getByText("The button comes when the ID is complete.").waitFor();
  await page.getByLabel("The ID of the directory").fill(directory);
  await link(page, "Sign in at Microsoft").waitFor();
  const all = [
    ["sign-ins", { provider: "outlook", client_id: app }],
    ["sign-ins/s1/cancel", {}],
    ["sign-ins", { provider: "outlook", client_id: app, tenant: directory }],
  ];
  assert.deepEqual(page.sent, all);
  // A look at another page starts nothing again.
  await row(page, /^Time zone/).click();
  await row(page, /^Add an account/).click();
  await link(page, "Sign in at Microsoft").waitFor();
  assert.deepEqual(page.sent, all);
  // The command has all that you typed. It has its own sign-in, so the one of the page ends, and none starts beside it.
  await pane(page, "Use a command instead").click();
  await page.getByText(`iris account add-outlook --tenant=${directory} ${app}`).waitFor();
  all.push(["sign-ins/s2/cancel", {}]);
  await page.getByLabel("The ID from Microsoft").fill(app.slice(0, -1));
  await page.getByLabel("The ID from Microsoft").fill(app);
  await page.still();
  assert.deepEqual(page.sent, all);
  await pane(page, "Do it in this page instead").click();
  await link(page, "Sign in at Microsoft").waitFor();
  assert.deepEqual(page.sent, [...all, all[2]]);
  await page.close();
});

test("only the last choice gets a sign-in, also when an older one is slow", async () => {
  const { engine, api } = doors({ status: status(mine) });
  const page = await start(DESKTOP, "#/settings/account/new", api);
  const input = page.locator("input[type=file]");
  await pane(page, "Choose the file").waitFor();
  // The browser reads the first file until `slow` ends.
  await page.evaluate(() => {
    const text = File.prototype.text;
    const wait = new Promise((done) => (window.slow = done));
    File.prototype.text = async function () {
      if (this.name === "old.json") await wait;
      return text.call(this);
    };
  });
  await input.setInputFiles({ ...FILE, name: "old.json", buffer: Buffer.from("old") });
  await page.getByText("old.json").waitFor();
  // Another page and back: the steps are new, and the older file is still on its way.
  await row(page, /^Time zone/).click();
  await row(page, /^Add an account/).click();
  await pane(page, "Choose the file").or(pane(page, "Choose another file")).waitFor();
  await input.setInputFiles({ ...FILE, name: "new.json", buffer: Buffer.from("new") });
  await link(page, "Sign in at Google").waitFor();
  await page.evaluate(() => new Promise((done) => (window.slow(), setTimeout(done))));
  await page.still();
  assert.deepEqual(page.sent, [["sign-ins", { provider: "gmail", client: "new" }]]);
  // The ID goes away while its sign-in starts: that sign-in ends, and it has no button.
  let give;
  const first = held(new Promise((done) => (give = () => done({ id: `s${++engine.n}`, url: "https://provider.example/old", ends: "2026-11-16T10:05:00Z" }))));
  api["POST sign-ins"] = () => first;
  await page.getByText("Outlook", { exact: true }).click();
  await page.getByLabel("The ID from Microsoft").fill("11111111-2222-3333-4444-555555555555");
  while (page.sent.length < 2) await page.evaluate(() => new Promise(requestAnimationFrame));
  await page.getByLabel("The ID from Microsoft").fill("1");
  await page.getByText("The button comes when the ID is complete.").waitFor();
  give();
  await page.still();
  assert.deepEqual(page.sent.at(-1), ["sign-ins/s2/cancel", {}]);
  assert.equal(await link(page, "Sign in at Microsoft").count(), 0);
  await page.close();
});

test("an IMAP account says what is missing, and forgets the password after it", async () => {
  const full = { address: "a@b.example", server: "imap.b.example", port: "", password: "x" };
  assert.equal(words.lacks(full), undefined);
  for (const [key, bad] of [["address", ""], ["address", "me"], ["server", ""], ["server", "https://b.example"], ["port", "0"], ["port", "99999"], ["port", "x"], ["password", ""]]) assert.equal(words.lacks({ ...full, [key]: bad })?.[0], key, `${key} ${bad}`);
  let now = status(mine);
  let answer = [409, { error: "Iris has the account me@post.example already.", account: 1 }];
  const page = await start(DESKTOP, "#/settings/account/new", { status: () => now, "POST accounts/imap": () => answer });
  await page.getByText("Other", { exact: true }).click();
  await pane(page, "Connect").click();
  await page.getByText("Write the address of the mailbox").waitFor();
  await page.getByLabel("Mail address").fill("me@post.example ");
  await page.getByLabel("IMAP server").fill("imap.post.example");
  await page.getByLabel("Port").fill("1993");
  await page.getByLabel("Password").fill("app-1");
  await pane(page, "Connect").click();
  await page.getByText("Iris has the account me@post.example already.").waitFor();
  assert.equal(await pane(page, "Look at the account").count(), 1);
  answer = "lost";
  await pane(page, "Connect").click();
  await page.getByText("Iris does not know if it connected this mailbox.").waitFor();
  now = status(mine, { ...work, id: 3, address: "me@post.example", provider: "imap", mirror_ready_at: null });
  answer = { account: 3, address: "me@post.example" };
  await pane(page, "Connect").click();
  await page.getByText("me@post.example is connected").waitFor();
  assert.equal(await page.getByLabel("Password").inputValue(), "");
  assert.deepEqual(page.sent, Array(3).fill(["accounts/imap", { address: "me@post.example", host: "imap.post.example", port: 1993, password: "app-1" }]));
  await page.close();
});

test("a request that never ends gives the person a way on, and the password goes when the account is there", async () => {
  const { FAR } = await load("/src/api.ts");
  let give;
  const never = held(new Promise((done) => (give = done)));
  let now = status(mine);
  const { api } = doors({ status: () => now });
  const works = api["POST sign-ins"];
  let answer = never;
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/new", { ...api, "POST sign-ins": () => answer, "POST accounts/imap": () => answer });
  await page.getByText("Outlook", { exact: true }).click();
  await page.getByLabel("The ID from Microsoft").fill("11111111-2222-3333-4444-555555555555");
  await page.getByText("Iris gets the sign-in ready…").waitFor();
  await page.clock.fastForward(FAR);
  await page.getByText("Iris could not start the sign-in.").waitFor();
  answer = works();
  await pane(page, "Try again").click();
  await link(page, "Sign in at Microsoft").waitFor();
  // The engine saves the account, and its answer never comes.
  answer = never;
  await page.getByText("Other", { exact: true }).click();
  await page.getByLabel("Mail address").fill("Me@post.example");
  await page.getByLabel("IMAP server").fill("imap.post.example");
  await page.getByLabel("Password").fill("app-1");
  await pane(page, "Connect").click();
  await pane(page, "Iris signs in").waitFor();
  await page.clock.fastForward(FAR);
  await page.getByText("Iris does not know if it connected this mailbox.").waitFor();
  assert.equal(await page.getByLabel("Password").inputValue(), "app-1");
  now = status(mine, { ...work, id: 3, address: "me@post.example", provider: "imap", mirror_ready_at: null });
  await page.clock.fastForward(5_100);
  await page.getByText("me@post.example is connected").waitFor();
  assert.equal(await page.getByLabel("Password").inputValue(), "");
  assert.equal(await page.getByText("Iris does not know").count(), 0);
  give({});
  await page.close();
});

test("one account of an older engine shows the number of all mails", async () => {
  const old = (a) => ({ ...a, messages: undefined });
  const shows = async (...accounts) => {
    const page = await start(DESKTOP, "#/settings/account/1", { status: status(...accounts.map(old)) });
    await page.getByText("Last copy").first().waitFor();
    const n = await page.getByText("Mails that Iris copied").count();
    await page.close();
    return n;
  };
  assert.deepEqual([await shows(mine), await shows(mine, work)], [1, 0]);
});

test("each account shows its own number of mails, and how far its own first copy is", async () => {
  const first = { ...work, mirror_ready_at: null, messages: { total: 400, fetched: 100, understood: 0, gone: 0, missing: 300 } };
  for (const [id, mails, bar] of [[1, "60,112", 0], [2, "100 of 400", 1]]) {
    const page = await start(DESKTOP, `#/settings/account/${id}`, { status: status(mine, first) });
    await page.locator(".pane").getByText(mails, { exact: true }).waitFor();
    assert.equal(await page.getByText("Mails that Iris copied").count(), 1);
    const track = page.locator(".pane").getByRole("progressbar");
    assert.equal(await track.count(), bar);
    if (bar) assert.equal(await track.getAttribute("aria-valuenow"), "25");
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

async function remove(page, address = "you@example.com") {
  await pane(page, "More").click();
  await page.locator(".pane").getByRole("button", { name: /^Remove this account/ }).click();
  await page.getByText(`Remove ${address}?`).waitFor();
  await page.getByText("drafts, the reasons of changes, the events and notes of jobs, and the titles of topics that you decided").waitFor();
  await pane(page, "Remove it").click();
}

test("a removal waits 5 seconds for Undo, and only the status says that the mail is gone", async () => {
  let now = status(mine, work);
  let answer;
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", {
    status: () => now,
    "POST accounts/1/remove": () => held(new Promise((done) => (answer = () => done(now)))),
  });
  await remove(page);
  await pane(page, "Undo").click();
  await page.clock.fastForward(6000);
  await pane(page, "More").waitFor();
  assert.deepEqual(page.sent, []);
  await remove(page);
  await page.clock.fastForward(5000);
  await page.getByText("Iris deletes the mail of this account from this machine now.").waitFor();
  assert.deepEqual(page.sent, [["accounts/1/remove", { address: "you@example.com" }]]);
  // The delete takes a long time. The other parts of the page go on to read the status.
  now = status({ ...mine, state: "removing" }, work);
  await page.clock.fastForward(30_000);
  await row(page, /^you@example\.com Iris removes it now$/).waitFor();
  assert.equal(await page.getByText("You removed this account").count(), 0);
  now = status(work);
  answer();
  await page.getByText("You removed this account").waitFor();
  assert.equal(await row(page, /^you@example\.com/).count(), 0);
  assert.equal(await pane(page, "More").count(), 0);
  // The engine gives the number to a new account. The page shows it, and you can remove it too.
  now = status({ ...mine, address: "new@example.com" }, work);
  await page.clock.fastForward(30_000);
  await page.getByRole("heading", { level: 1, name: "new@example.com" }).waitFor();
  assert.equal(await page.getByText("You removed this account").count(), 0);
  await remove(page, "new@example.com");
  await page.clock.fastForward(5000);
  await page.getByText("Iris deletes the mail of this account from this machine now.").waitFor();
  assert.deepEqual(page.sent.at(-1), ["accounts/1/remove", { address: "new@example.com" }]);
  assert.equal(page.sent.length, 2);
  await page.close();
});

test("a refused removal gives the reason, and a lost answer is not called removed", async () => {
  const why = "A job with mail of this account runs now. Stop the job, then try again.";
  let now = status(mine, work);
  let answer = [409, { error: why }];
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", { status: () => now, "POST accounts/1/remove": () => answer });
  await remove(page);
  await page.clock.fastForward(5000);
  await page.getByRole("alert").filter({ hasText: why }).waitFor();
  answer = "lost";
  await remove(page);
  await page.clock.fastForward(5000);
  await page.getByRole("alert").filter({ hasText: "Iris does not know if it removed this account" }).waitFor();
  await page.getByText("The removal can still run.").waitFor();
  // The request did not reach Iris: the account is still there after each look, so you can remove it again.
  await page.getByText("You can also remove the account again.").waitFor();
  await remove(page);
  await page.clock.fastForward(5000);
  await page.getByText("You can also remove the account again.").waitFor();
  assert.equal(page.sent.length, 3);
  assert.deepEqual(page.sent.at(-1), ["accounts/1/remove", { address: "you@example.com" }]);
  // The removal came through: the next status ends the doubt.
  await atPress(page, () => (now = status(work)));
  await pane(page, "Check again").click();
  await page.getByText("You removed this account").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.close();
});

test("a failure inside the engine leaves the removal in doubt until the next status", async () => {
  let now = status(mine, work);
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", { status: () => now, "POST accounts/1/remove": () => ((now = [500, { error: "The store is busy." }]), now) });
  await remove(page);
  await page.clock.fastForward(5000);
  // The engine can delete the mail now, and no status says so.
  await page.getByText("Iris does not know if it removed this account").waitFor();
  assert.equal(await pane(page, "More").count(), 0);
  now = status({ ...mine, state: "removing" }, work);
  await page.clock.fastForward(10_000);
  await page.getByText("Iris deletes the mail of this account from this machine now.").waitFor();
  // A status with the account as it was: the removal did not start, so the page gives the reason and offers it again.
  now = status(mine, work);
  await page.clock.fastForward(10_000);
  await page.getByRole("alert").filter({ hasText: "The store is busy." }).waitFor();
  await pane(page, "More").waitFor();
  await page.close();
});

test("the answer of a removal counts, also when each read after it fails", async () => {
  let bad = false;
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/1", { status: () => (bad ? [500, { error: "The store is busy." }] : status(mine, work)), "POST accounts/1/remove": () => ((bad = true), status(work)) });
  await remove(page);
  await page.clock.fastForward(5000);
  await page.getByText("You removed this account").waitFor();
  await page.clock.fastForward(30_000);
  await page.getByText("You removed this account").waitFor();
  // The other pages follow the answer too: with one account left, a file does not name its account.
  await page.evaluate(() => (location.hash = "#/find/records/r-1202"));
  await page.locator(".pane .facts, .pane dl").first().waitFor();
  assert.equal(await page.locator(".pane").getByText("Account", { exact: true }).count(), 0);
  await page.close();
});

test("an account that is not there has a way to the others", async () => {
  const page = await start(DESKTOP, "#/settings/account/9");
  await page.getByRole("heading", { name: "This account is not here any more" }).waitFor();
  await pane(page, "Look at your accounts").click();
  await page.locator(".pane").getByRole("button", { name: /^you@northwind\.example/ }).click();
  await page.locator(".pane").getByRole("heading", { name: "you@northwind.example" }).waitFor();
  await page.close();
});

test("the page to add an account fills the command, and says when the account is there", async () => {
  let now = status(mine);
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/account/new", { status: () => now });
  await page.getByText("Get the file").first().waitFor();
  // Each way out has a name of its own, and opens beside Iris.
  const links = await page.locator(".pane a").evaluateAll((all) => all.map((a) => [a.textContent, a.target]));
  assert.equal(new Set(links.map(([name]) => name)).size, 6);
  assert.ok(links.every(([, target]) => target === "_blank"));
  await page.getByText("Other", { exact: true }).click();
  await pane(page, "Use a command instead").click();
  // A command with an open part does not run, so nobody can copy it.
  assert.equal(await page.locator(".pane .command").getByRole("button").count(), 0);
  await page.getByLabel("Mail address").fill("me@post.example");
  await page.getByLabel("IMAP server").fill("imap.post.example");
  await page.getByText("iris account add-imap --host imap.post.example me@post.example").waitFor();
  assert.equal(await page.locator(".pane .command").getByRole("button").count(), 1);
  assert.equal(await page.locator(".pane .result").count(), 0);
  // What you typed stays when you look at another page.
  await row(page, /^Time zone/).click();
  await page.getByRole("heading", { name: "Time zone" }).waitFor();
  await row(page, /^Add an account/).click();
  await page.getByText("iris account add-imap --host imap.post.example me@post.example").waitFor();
  assert.equal(await page.getByLabel("Mail address").inputValue(), "me@post.example");
  now = status(mine, { ...work, id: 3, address: "me@post.example", provider: "imap", mirror_ready_at: null });
  await page.clock.fastForward(5000);
  await page.getByText("me@post.example is connected").waitFor();
  assert.deepEqual(page.sent, [], "What you type stays on the page.");
  await pane(page, "Look at the account").click();
  await page.getByText("Iris copies this mailbox now.").waitFor();
  // The next account starts with empty fields.
  await row(page, /^Add an account/).click();
  await page.getByText("iris account add-imap --host <server> <address>").waitFor();
  await page.close();
});

test("the steps to add an account come after the first answer, and a page with no answer says so", async () => {
  let answer = status(mine);
  const page = await start(DESKTOP, "#/settings/account/1", { status: () => answer });
  await page.getByText("Up to date. Iris looks").waitFor();
  // The page before has an answer, but it is not one of now.
  answer = [500, { error: "The store is busy." }];
  await row(page, /^Add an account/).click();
  await page.locator(".pane").getByText("Iris could not read your accounts").waitFor();
  assert.equal(await page.getByText("Get the file").count(), 0);
  // The next answer is slow, and no step shows before it.
  let give;
  answer = held(new Promise((done) => (give = done)));
  await pane(page, "Try again").click();
  while (!give) await page.waitForTimeout(20);
  assert.equal(await page.getByText("Get the file").count(), 0);
  answer = status(mine);
  give(answer);
  await page.getByText("Get the file").first().waitFor();
  assert.equal(await page.locator(".pane .result").count(), 0);
  await page.close();
});

test("the pages of the accounts fit a small phone", async () => {
  const address = "a-very-long-name-of-a-person@a-very-long-name-of-a-company.example";
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }])
    for (const hash of ["accounts", "account/1", "account/new"]) {
      const page = await start({ ...PHONE, viewport }, `#/settings/${hash}`, { status: status({ ...mine, provider: "imap", address, state: "needs_sign_in" }) });
      await page.locator(".pane h1, .pane .box").first().waitFor();
      if (hash === "account/new") await page.getByText("Outlook", { exact: true }).tap();
      assert.deepEqual(await misfits(page), [], `${viewport.width} ${hash}`);
      await page.close();
    }
});
