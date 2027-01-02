// The full lists of Find: the rows of each shelf, and the lists in headless Chromium.
// What stands on which shelf is a test of the engine (`crates/iris-api/tests/api.rs`).
// See docs/specs/2026-12-25-new-look.md, "Find".
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, held, misfits, PHONE, serve } from "./ui-page.mjs";

const { FIRST, further, groups, grown, LISTS, read, short } = await load("/src/ui/shelves.ts");
const { access } = await load("/src/access.svelte.ts");
access.zone = "Europe/London";
const NOW = new Date("2026-11-17T09:41:00Z");
const { start } = await serve("ui-shelves");

const dana = { kind: "sender", sender: "p-42", name: "Dana Whitfield", address: "dana@northwind.example" };
const src = (n) => [{ message: `m-${n}`, thread: `t-${n}`, role: "origin" }];
const base = (n, form, status, more) => ({ id: `${form[0]}-${n}`, form, status, title: `${form} ${n}`, sources: src(n), created: "2026-11-17T09:00:00Z", ...more });
const todo = (n, status = "open", more = {}) => ({ ...base(n, "commitment", status, { direction: "you_owe", counterparty: dana }), ...more });
const alert = (n, status = "active", more = {}) => ({ ...base(n, "signal", status, { kind: "security", issuer: { ...dana, name: "Example Bank" } }), ...more });

/** The shelf of a thing. */
const SHELF = {
  todo: (i) => (i.status !== "open" ? { deferred: "later" }[i.status] ?? "done" : i.direction === "you_owe" ? "you_owe" : "owed_to_you"),
  conversations: (i) => (i.status === "muted" ? "muted" : i.your_turn ? "your_turn" : "quiet"),
  alerts: (i) => (i.status !== "active" || Date.parse(i.expires) <= NOW ? "over" : "week"),
  reading: (i) => (i.status !== "new" ? "read" : i.attention ? "" : "new"),
};
/** The answer of `GET /api/lists/{name}` with these things in this order. `twin` of an item is the older thing that it can be the same as. `dates` has the day of a mail. */
function full(name, items, url, { dates = {}, ...more } = {}) {
  const rows = new URL(url, "http://x").searchParams.get("rows").split(",").map(Number);
  const names = LISTS[name].shelves.map((s) => s.name).filter((n) => n !== "bundles");
  assert.equal(rows.length, names.length);
  const shelves = names.map((shelf, n) => ({ name: shelf, items: items.filter((i) => SHELF[name](i) === shelf).slice(0, rows[n]).map(({ twin, ...i }) => i) }));
  const duplicates = {};
  for (const { id, twin } of items) if (twin) (duplicates[twin] ??= []).push(id);
  return { shelves, mailed: Object.fromEntries(items.map((i) => [i.id, dates[i.sources[0].message] ?? i.published ?? i.created])), duplicates, ...more };
}
/** Read a list of an engine with these things. */
async function take(name, items, rows = {}, more = {}) {
  const old = globalThis.fetch;
  globalThis.fetch = async (path) => {
    assert.equal(new URL(path, "http://x").pathname, `/api/lists/${name}`);
    return Response.json(full(name, items, path, more));
  };
  return read(name, rows).finally(() => (globalThis.fetch = old));
}
/** The groups as text: the rows, and "+" when there is more. */
const ids = (answer, now = NOW) => Object.fromEntries(groups(answer, now).map((g) => [g.title, g.things.map((t) => t.id).join(" ") + (g.more ? " +" : "")]));
const seen = async (name, items, rows, more) => ids(await take(name, items, rows, more));
/** The page gets the things of now. */
const serves = (page, name, items, before) => page.route("**/api/lists/*", async (route) => (await before?.(), route.fulfill({ json: full(name, items(), route.request().url()) })));

test("a thing that can be the same as an older one says so, and its row keeps the rest. The older one says nothing", async () => {
  const letter = (n, more) => ({ ...base(n, "feed", "new", { publisher: dana, published: "2026-11-12T08:00:00Z" }), ...more });
  const due = { due: { date: "2026-11-20", strict: false } };
  // One pair for each kind of row: the person, the amount, the date, the day of the mail and the end of a code.
  const pairs = {
    todo: [["open", due], ["open", { direction: "owed_to_you", owner: dana, ...due }], ["open", { amount: { value: "12.50", currency: "EUR" } }], ["deferred", { deferred_until: "2026-12-01" }], ["done"], ["declined"], ["cancelled"]].map(([status, more]) => (n, twin) => todo(n, status, { ...more, twin })),
    conversations: [(n, twin) => ({ ...base(n, "conversation", "active", { participants: [dana], latest: { message: `m-${n}`, at: "2026-11-17T08:00:00Z", from: dana, snippet: "Is Friday fine?" } }), twin })],
    reading: [(n, twin) => letter(n, { twin }), (n, twin) => letter(n, { status: "read", twin })],
    alerts: [(n, twin) => alert(n, "active", { twin }), (n, twin) => alert(n, "active", { kind: "code", code: "482913", expires: "2026-11-17T09:50:00Z", twin })],
  };
  const list = async (name, items) => groups(await take(name, items), NOW).flatMap((g) => g.things);
  for (const [name, kinds] of Object.entries(pairs)) {
    const items = kinds.flatMap((make, k) => [make(2 * k + 1), make(2 * k + 2, make(2 * k + 1).id)]);
    const things = await list(name, items);
    assert.equal(things.length, items.length, name);
    assert.deepEqual(things.filter((t) => t.note === "Maybe the same thing again").map((t) => t.id).sort(), items.filter((i) => i.twin).map((i) => i.id).sort(), name);
    const bare = await list(name, items.map(({ twin, ...i }) => i));
    assert.deepEqual(bare.filter((t) => !t.sub || t.note), [], `${name}: each row has its second line`);
    assert.deepEqual(things.map(({ note, ...t }) => t), bare, `${name}: the mark takes nothing from the row`);
  }
});

test("the mark of a possible duplicate stands under the person or the day of its row", async () => {
  for (const view of [DESKTOP, PHONE, { ...PHONE, viewport: { width: 320, height: 640 } }]) {
    const page = await start(view, "#/find");
    let twin;
    // The engine names the second thing of each page as the same as the first one.
    await page.route("**/api/lists/*", async (r) => {
      const body = await (await r.fetch()).json();
      const [one, two] = body.shelves[0].items;
      twin = two.id;
      await r.fulfill({ json: { ...body, duplicates: { [one.id]: [two.id] } } });
    });
    await page.evaluate(() => (location.hash = "#/find/todo"));
    await page.getByText("Maybe the same thing again").first().waitFor();
    const row = page.locator(`[data-k="r:${twin}"]`);
    const [sub, note, ...more] = await row.locator("small").evaluateAll((all) => all.map((el) => [el.innerText, el.scrollWidth <= el.clientWidth]));
    assert.ok(sub[0] && sub[0] !== note[0] && !more.length, JSON.stringify(sub));
    assert.deepEqual(note, ["Maybe the same thing again", true]);
    assert.deepEqual(await misfits(page), []);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("the row of a thing says how late it is, when it comes back, or how it ended", async () => {
  const due = (date) => ({ due: { date, strict: false } });
  const items = [todo(3, "open", due("2026-11-10")), todo(4, "open", { direction: "owed_to_you", ...due("2026-11-12") }), todo(7, "deferred", { deferred_until: "2026-11-18" }), todo(8, "done", due("2026-10-01")), todo(9, "declined"), todo(10, "cancelled")];
  const all = groups(await take("todo", items), NOW);
  assert.deepEqual(all.map((g) => g.title), ["For you", "You wait for", "Later", "Done"]);
  assert.deepEqual(all.flatMap((g) => g.things).map((t) => t.chip), [{ text: "7 days late", tone: "late" }, { text: "5 days late" }, { text: "Tomorrow" }, undefined, { text: "You said no" }, { text: "Not needed" }]);
});

test("a shelf shows 12 rows and says that there is more. Each press shows more, with no last row before the end", async () => {
  const items = Array.from({ length: 3000 }, (_, i) => todo(i + 1, "open", i % 2 ? {} : { direction: "owed_to_you" }));
  let most = FIRST;
  for (let press = 0; press < 20; press += 1) {
    const got = groups(await take("todo", items, { "For you": most }), NOW);
    assert.deepEqual(got.map((g) => [g.things.length, g.more]), [[Math.min(most, 1500), most < 1500], [FIRST, true]]);
    assert.ok(further(most) > most && further(most) - most <= 200);
    most = further(most);
  }
  // Exactly 12 have no button.
  assert.doesNotMatch((await seen("todo", items.slice(0, 24)))["For you"], /\+/);
});

test("To read: what a rule put together is one row, before what is over", async () => {
  const letter = (n, status, more = {}) => base(n, "feed", status, { publisher: { ...dana, name: "Mail Weekly" }, published: `2026-11-${10 + n}T08:00:00Z`, ...more });
  const items = [letter(4, "new"), letter(5, "skipped"), letter(2, "read")];
  const rule = (n) => ({ rule: n, name: "Shops", count: 1, takes: `${n}`, items: [letter(3, "new")] });
  assert.deepEqual(await seen("reading", items, {}, { bundles: [rule(3)] }), { New: "f-4", Grouped: "bundle/3", "Read before": "f-5 f-2" });
  assert.deepEqual(await seen("reading", items), { New: "f-4", "Read before": "f-5 f-2" });
  // The day when a mail arrived counts. The sender writes the other date.
  const lie = { ...letter(1, "new"), published: "2031-01-01T00:00:00Z" };
  assert.match(groups(await take("reading", [lie], {}, { dates: { "m-1": "2026-11-11T08:00:00Z" } }), NOW)[0].things[0].sub, /Nov 11$/);
  const bundles = Array.from({ length: 14 }, (_, i) => rule(i + 1));
  assert.match((await seen("reading", items, {}, { bundles })).Grouped, /^bundle\/1 .* bundle\/12 \+$/);
  assert.match((await seen("reading", items, { Grouped: 48 }, { bundles })).Grouped, / bundle\/14$/);
});

test("more rows on one shelf move no row that is there", async () => {
  const items = Array.from({ length: 40 }, (_, i) => todo(i + 1)).concat(todo(50, "done"), todo(51, "done"));
  const old = await take("todo", items);
  // Another tab: the first thing is done, a done thing is open again, and something new came.
  const now = [todo(60, "open", { due: { date: "2026-11-01", strict: false } }), ...items.slice(1, 40), { ...items[0], status: "done" }, items[40], { ...items[41], status: "open" }];
  const next = ids(grown(old, await take("todo", now, { "For you": 24 }), ["For you"], NOW));
  const before = ids(old);
  assert.ok(next["For you"].startsWith(before["For you"].replace(" +", "")), `${before["For you"]} | ${next["For you"]}`);
  assert.match(next["For you"], / \+$/);
  assert.equal(next.Done, before.Done);
  const all = Object.values(next).join(" ").match(/c-\d+/g);
  assert.equal(new Set(all).size, all.length, "No thing is there two times.");
});

// ---- The view.
const list = (page, name) => page.getByRole("region", { name, exact: true });

test("each list opens from Find, and goes back to it", async () => {
  const page = await start(DESKTOP, "#/find");
  for (const [name, heads] of [["To do", ["For you", "You wait for", "Later", "Done"]], ["Conversations", ["Your turn", "Quiet"]], ["To read", ["New", "Grouped"]]]) {
    await list(page, "Find").getByRole("button", { name, exact: true }).click();
    await list(page, name).locator("h2").nth(heads.length - 1).waitFor();
    assert.deepEqual(await list(page, name).locator("h2").allInnerTexts(), heads);
    assert.deepEqual(await misfits(page), []);
    await list(page, name).getByRole("button", { name: "Find", exact: true }).click();
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a quiet group opens, and a row opens its page", async () => {
  const page = await start(DESKTOP, "#/find/conversations");
  const muted = list(page, "Conversations").getByRole("button", { name: /^Muted/ });
  await muted.click();
  await list(page, "Conversations").getByRole("button", { name: /Lunch menu/ }).click();
  await page.waitForFunction(() => location.hash === "#/find/conversations/v-162");
  await page.close();
});

test("Show more brings the next rows, and the keyboard goes to the first new one", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  const items = Array.from({ length: 60 }, (_, i) => todo(i + 1, "open", { title: `Task ${i + 1}` }));
  let broken = false;
  await page.route("**/api/lists/*", (route) => route.fulfill(broken ? { status: 500, json: { error: "the store is busy" } } : { json: full("todo", items, route.request().url()) }));
  await page.reload();
  const side = list(page, "To do");
  await side.getByRole("button", { name: "Show more" }).focus();
  const before = await side.locator(".row").allInnerTexts();
  assert.equal(before.length, 12);
  // The engine fails, and another tab does the first thing. "Try again" shows more, and moves no row.
  broken = true;
  await page.keyboard.press("Enter");
  await side.getByText("Iris could not read this list again, so it can be old. The store is busy").waitFor();
  assert.deepEqual(await side.locator(".row").allInnerTexts(), before);
  broken = false;
  items.shift();
  await side.getByRole("button", { name: "Try again" }).focus();
  await page.keyboard.press("Enter");
  await side.getByRole("button", { name: /Task 48/ }).waitFor();
  assert.match(await page.evaluate(() => document.activeElement.innerText), /Task 13/);
  assert.deepEqual((await side.locator(".row").allInnerTexts()).slice(0, 12), before);
  // The button stays while there are more.
  await side.getByRole("button", { name: "Show more" }).focus();
  await page.keyboard.press("Enter");
  await side.getByRole("button", { name: /Task 60/ }).waitFor();
  await page.waitForFunction(() => document.activeElement.innerText.includes("Task 49"));
  assert.equal(await side.getByRole("button", { name: "Show more" }).count(), 0);
  await page.close();
});

test("Show more on two groups, one after the other: each group gets its own rows", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  const mine = (n) => todo(n, "open", { title: `Task ${n}`, direction: n % 2 ? "you_owe" : "owed_to_you" });
  const items = Array.from({ length: 60 }, (_, i) => mine(i + 1));
  let slow = null;
  await serves(page, "todo", () => items, () => slow);
  await page.reload();
  const side = list(page, "To do");
  const buttons = side.getByRole("button", { name: /^Show more/ });
  await buttons.nth(1).waitFor();
  const seen = () => side.locator(".row").allInnerTexts();
  const before = await seen();
  let free;
  slow = held(new Promise((done) => (free = done)));
  for (const n of [1, 0]) await buttons.nth(n).click();
  free();
  await page.waitForFunction(() => document.querySelectorAll(".list .row").length === 60);
  const after = await seen();
  assert.equal(after.length, 60);
  assert.deepEqual([after.slice(0, 12), after.slice(30, 42)], [before.slice(0, 12), before.slice(12, 24)]);
  await page.close();
});

test("a code that ends while the list is open keeps 12 rows under Over", async () => {
  const used = Array.from({ length: 12 }, (_, i) => alert(i + 2, "used"));
  const answer = await take("alerts", [alert(1, "active", { expires: "2026-11-17T09:42:00Z" }), ...used]);
  const at = (now) => groups(answer, now).map((g) => [g.title, g.things.length, g.more]);
  assert.deepEqual(at(NOW), [["This week", 1, false], ["Over", 12, false]]);
  assert.deepEqual(at(new Date("2026-11-17T09:42:00Z")), [["Over", 12, true]]);
});

test("a code that ends while the list is open stands under Over by the date of its mail", async () => {
  const day = (n) => `2026-11-${10 + n}T08:00:00Z`;
  const code = (n) => alert(n, "active", { expires: "2026-11-17T09:42:00Z" });
  const items = [alert(5, "used"), code(4), alert(3, "used"), code(2), alert(1, "used")];
  const answer = await take("alerts", items, {}, { dates: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`m-${n}`, day(n)])) });
  const over = (now) => groups(answer, now).find((g) => g.title === "Over").things.map((t) => t.id).join(" ");
  assert.equal(over(NOW), "s-5 s-3 s-1");
  assert.equal(over(new Date("2026-11-17T09:42:00Z")), "s-5 s-4 s-3 s-2 s-1");
});

test("a code after the first 12 rows goes to Over at its minute too", async () => {
  const items = Array.from({ length: 12 }, (_, i) => alert(i + 1)).concat(alert(13, "active", { expires: "2026-11-17T09:42:00Z" }));
  const answer = await take("alerts", items);
  const at = (now) => groups(answer, now).map((g) => [g.title, g.things.length, g.more]);
  assert.deepEqual(at(NOW), [["This week", 12, true]]);
  assert.deepEqual(at(new Date("2026-11-17T09:42:00Z")), [["This week", 12, true], ["Over", 1, false]], "Iris does not know if there is one more, so the button stays.");
});

test("the next rows of a shelf that lost a code: no row moves, and Show more stands only where there is more", async () => {
  const end = "2026-11-17T09:42:00Z";
  const then = new Date(end);
  // When the clock of the engine is late, it still has the code on its first shelf. Then Iris does not know if there is one more.
  for (const [count, late, want] of [[13, 0, false], [14, 0, true], [30, 0, true], [13, 1, true], [30, 1, true]]) {
    const items = Array.from({ length: count }, (_, i) => alert(i + 1, "active", i === 4 ? { expires: end } : {}));
    const old = await take("alerts", items);
    assert.deepEqual([short(old, NOW), short(old, then)], [[], ["This week"]]);
    const used = items.map((i) => (i.id === "s-5" && !late ? { ...i, status: "used" } : i));
    const next = grown(old, await take("alerts", used), short(old, then), then);
    const [week, over] = groups(next, then);
    assert.deepEqual([week.things.length, week.more, over.things.map((t) => t.id), over.more], [12, want, ["s-5"], false], `${count} alerts, late: ${late}`);
    assert.deepEqual(week.things.slice(0, 11).map((t) => t.id), groups(old, then)[0].things.slice(0, 11).map((t) => t.id));
    assert.deepEqual(short(next, then), [], "It does not ask again.");
  }
  // With no more in the engine, there is nothing to read.
  assert.deepEqual(short(await take("alerts", [alert(1, "active", { expires: end }), alert(2)]), then), []);
});

test("a next row that went to another shelf takes Show more away", async () => {
  const items = Array.from({ length: 13 }, (_, i) => alert(i + 1));
  const old = await take("alerts", [...items, ...Array.from({ length: 13 }, (_, i) => alert(i + 40, "used"))]);
  const now = [...items.slice(0, 12), { ...items[12], status: "used" }, ...Array.from({ length: 13 }, (_, i) => alert(i + 40, "used"))];
  const next = grown(old, await take("alerts", now, { Over: 48 }), ["Over"], NOW);
  assert.deepEqual(groups(next, NOW).map((g) => [g.title, g.things.length, g.more]), [["This week", 12, false], ["Over", 14, false]]);
});

test("a letter that a rule takes while the list is open is in one group, and never in none", async () => {
  const letter = (n, status) => base(n, "feed", status, { publisher: { ...dana, name: "Mail Weekly" }, published: "2026-10-01T08:00:00Z" });
  const items = Array.from({ length: 60 }, (_, i) => letter(i + 11, i < 30 ? "new" : "read"));
  /** The list with the letters `at` in the group of a rule. The brief names 20 of them at most. */
  const rule = (at, rows, all = items, takes = (ids) => ids.join(",")) => {
    const now = all.map((i, n) => (at.includes(n) ? { ...i, attention: { state: "bundled", rule: 3 } } : i));
    const mine = at.map((n) => now[n]);
    return take("reading", now, rows, { bundles: at.length ? [{ rule: 3, name: "Shops", count: at.length, takes: takes(mine.map((i) => i.id.slice(2))), items: mine.slice(0, 20) }] : [], grouped: mine.map((i) => i.id).join() });
  };
  const count = (answer) => Object.fromEntries(groups(answer, NOW).map((g) => [g.title, g.things.length]));
  // The rule is new, or it has a letter already. Then it takes one that the person sees, and one of the next rows.
  for (const first of [[], [25]]) {
    const all = grown(await rule(first), await rule([...first, 0, 20], { New: 48 }), ["New"], NOW);
    assert.deepEqual(count(all), { New: 28 - first.length, Grouped: 1, "Read before": 12 });
  }
  // Another tab read the only letter of the group: it is under "Read before", and the group is gone.
  const old = await rule([25]);
  const read25 = items.map((i, n) => (n === 25 ? { ...i, status: "read" } : i));
  assert.deepEqual(count(grown(old, await rule([], { "Read before": 48 }, read25), ["Read before"], NOW)), { New: 12, "Read before": 31 });
  // The rule takes one letter for another one that the brief does not name.
  const many = Array.from({ length: 24 }, (_, i) => i + 5);
  const names = groups(grown(await rule(many), await rule([...many.slice(0, 23), 0], { "Read before": 48 }), ["Read before"], NOW), NOW)[0].things.map((t) => t.id);
  assert.deepEqual([names.includes(items[0].id), names.includes(items[28].id)], [false, true]);
  // The same in a group of more than 1,000 letters: `takes` names only the first ones (issue 1462).
  const first = (ids) => ids.slice(0, 20).join(",");
  const [was, is] = [await rule(many, {}, items, first), await rule([...many.slice(0, 23), 0], { "Read before": 48 }, items, first)];
  const now = groups(grown(was, is, ["Read before"], NOW), NOW)[0].things.map((t) => t.id);
  assert.deepEqual([now.includes(items[0].id), now.includes(items[28].id)], [false, true]);
  // Another tab read a letter that is no part of a group. No rule did that, so no row moves.
  const gone = items.map((i, n) => (n === 3 ? { ...i, status: "read" } : i));
  assert.deepEqual(groups(grown(old, await rule([25], { New: 48 }, gone), ["New"], NOW), NOW)[0].things.slice(0, 12), groups(old, NOW)[0].things);
  // Iris wrote a summary of a letter in the group. That is the same group.
  const told = [letter(9, "new"), ...items.map((i) => ({ ...i, title: "Another title" }))];
  assert.deepEqual(groups(grown(old, await rule([26], { New: 48 }, told), ["New"], NOW), NOW)[0].things.slice(0, 12), groups(old, NOW)[0].things);
  // With the same groups, a press on "Read before" moves nothing above it.
  const same = grown(old, await rule([25], { "Read before": 48 }), ["Read before"], NOW);
  assert.deepEqual(count(same), { ...count(old), "Read before": 30 });
  assert.deepEqual(groups(same, NOW)[0].things, groups(old, NOW)[0].things);
});

test("a thing that goes to another shelf between two presses is there one time", async () => {
  const items = Array.from({ length: 30 }, (_, i) => alert(i + 1));
  const old = await take("alerts", [...items, ...Array.from({ length: 14 }, (_, i) => alert(i + 40, "used"))]);
  // The person used the code 20, which is not one of the 12 rows. It comes with the next rows of Over.
  const now = [...items.map((i) => (i.id === "s-20" ? { ...i, status: "used", expires: "2026-11-17T09:42:00Z" } : i)), ...Array.from({ length: 14 }, (_, i) => alert(i + 40, "used"))];
  const next = grown({ ...old, shelves: old.shelves.map((s) => ({ ...s, items: s.items.map((i) => (i.id === "s-20" ? { ...i, expires: "2026-11-17T09:42:00Z" } : i)) })) }, await take("alerts", now, { Over: 48 }), ["Over"], NOW);
  const all = groups(next, new Date("2026-11-17T09:42:00Z")).flatMap((g) => g.things.map((t) => t.id));
  assert.equal(all.filter((id) => id === "s-20").length, 1);
  assert.equal(new Set(all).size, all.length);
});

test("Show more while Iris reads the list again: the next rows come after the rows of that read", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  let [first, slow, free] = [1, null, () => {}];
  const answer = () => Array.from({ length: 60 }, (_, i) => todo(i + first, "open", { title: `Task ${i + first}` }));
  await serves(page, "todo", answer, () => slow);
  await page.reload();
  const side = list(page, "To do");
  const shown = () => side.locator(".row").allInnerTexts();
  await side.getByRole("button", { name: /Task 12/ }).waitFor();
  // Another tab did the first two things. Iris reads the list again, and the answer is slow.
  [first, slow] = [3, held(new Promise((done) => (free = done)))];
  const asked = page.waitForRequest("**/api/lists/*");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await asked;
  await side.getByRole("button", { name: "Show more" }).focus();
  await page.keyboard.press("Enter");
  free();
  await side.getByRole("button", { name: /Task 50/ }).waitFor();
  await page.waitForFunction(() => document.activeElement.innerText.includes("Task 15"));
  assert.match((await shown())[0], /Task 3\b/);
  assert.equal((await shown()).length, 48);
  await page.close();
});

test("a row that goes to another shelf, below the rows of that shelf, stays where the person sees it", async () => {
  const talk = (n, turn, at) => base(n, "conversation", "active", { your_turn: turn, participants: [{ kind: "self" }, dana], latest: { at, from: dana, snippet: "Hello" } });
  const at = (day, n) => `2026-11-${day}T08:${String(n % 60).padStart(2, "0")}:00Z`;
  const quiet = Array.from({ length: 5 }, (_, i) => talk(i + 1, false, at("01", i)));
  const mine = Array.from({ length: 14 }, (_, i) => talk(i + 20, true, at("02", i)));
  const old = await take("conversations", [...quiet, ...mine]);
  // It is the turn of the person in one of the quiet ones, and 50 newer ones came.
  const now = [...Array.from({ length: 50 }, (_, i) => talk(i + 100, true, at("10", i))), ...mine, { ...quiet[0], your_turn: true }, ...quiet.slice(1)];
  const next = grown(old, await take("conversations", now, { "Your turn": 48 }), ["Your turn"], NOW);
  const all = groups(next, NOW).flatMap((g) => g.things.map((t) => t.id));
  assert.equal(all.filter((id) => id === quiet[0].id).length, 1);
  assert.equal(new Set(all).size, all.length);
});

test("a list is read again when the person comes back to the window, and not before", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  const side = list(page, "To do");
  await side.locator(".row").first().waitFor();
  await serves(page, "todo", () => [todo(1, "open", { title: "New task" })]);
  await page.waitForTimeout(300);
  assert.equal(await side.getByRole("button", { name: /New task/ }).count(), 0);
  // Another window lay over this one: the page was visible all the time.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await side.getByRole("button", { name: /New task/ }).waitFor();
  await page.close();
});

test("an empty list and a list that fails say so", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  let broken = true;
  await page.route("**/api/lists/*", (route) => route.fulfill(broken ? { status: 500, json: { error: "the store is busy" } } : { json: full("todo", [], route.request().url()) }));
  await page.reload();
  const side = list(page, "To do");
  await side.getByText(/^Iris could not read this list\./).waitFor();
  broken = false;
  await side.getByRole("button", { name: "Try again" }).click();
  await side.getByText("You have nothing to do, and you wait for nobody.").waitFor();
  // There is no row to pick, so the page at the right does not ask for it.
  const pick = page.getByRole("heading", { name: "Pick one on the left." });
  assert.equal(await pick.count(), 0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.reload();
  await pick.waitFor();
  await page.close();
});

test("a code has its copy button until its time is over", async () => {
  const page = await start(DESKTOP, "#/settings");
  await page.clock.install({ time: new Date("2026-11-16T09:05:00Z") });
  const code = alert(1, "active", { kind: "code", code: "482913", expires: "2026-11-16T09:06:00Z" });
  // The clock of the page is before `NOW`.
  await page.route("**/api/lists/*", (route) => route.fulfill({ json: { shelves: [{ name: "week", items: [code] }], mailed: {} } }));
  await page.goto(page.url().replace(/#.*/, "#/find/alerts"));
  const side = list(page, "Alerts");
  await page.evaluate(() => (navigator.clipboard.writeText = async (text) => void (window.copied = text)));
  await side.getByRole("button", { name: /482 913/ }).click();
  await side.getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(await page.evaluate(() => window.copied), "482913");
  assert.equal(await page.evaluate(() => location.hash), "#/find/alerts", "The copy opens no page.");
  await page.clock.runFor(61_000);
  await side.getByRole("button", { name: /482 913/ }).waitFor({ state: "detached" });
  assert.equal(await side.locator(".row").count(), 0);
  await side.getByRole("button", { name: /^Over/ }).click();
  assert.equal(await side.locator(".row").count(), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an alert ends while the list is open: the next one comes, and Show more goes when there is no more", async () => {
  const page = await start(DESKTOP, "#/settings");
  await page.clock.install({ time: new Date("2026-11-16T09:05:00Z") });
  const all = Array.from({ length: 13 }, (_, i) => alert(i + 1, "active", { title: `Alert ${i + 1}`, ...(i ? {} : { expires: "2026-11-16T09:06:00Z" }) }));
  let [over, fails, reads] = [false, false, 0];
  await page.route("**/api/lists/*", (route) => {
    reads += 1;
    const most = Number(new URL(route.request().url()).searchParams.get("rows").split(",")[0]);
    const shelves = [{ name: "week", items: all.slice(over ? 1 : 0).slice(0, most) }, { name: "over", items: over ? [all[0]] : [] }];
    return route.fulfill(fails ? { status: 500, json: { error: "the store is busy" } } : { json: { shelves, mailed: {} } });
  });
  await page.goto(page.url().replace(/#.*/, "#/find/alerts"));
  const side = list(page, "Alerts");
  const names = () => side.locator('[data-k^="r:"]').evaluateAll((rows) => rows.map((r) => r.dataset.k));
  await side.getByRole("button", { name: "Show more" }).waitFor();
  assert.deepEqual(await names(), all.slice(0, 12).map((i) => `r:${i.id}`));
  [over, fails, reads] = [true, true, 0];
  await page.clock.runFor(61_000);
  await side.getByText(/^Iris could not read this list again, so it can be old\./).waitFor();
  assert.deepEqual([await names(), reads], [all.slice(1).map((i) => `r:${i.id}`), 1]);
  assert.equal(await side.getByRole("button", { name: "Show more" }).count(), 1, "Iris does not know if there is one more.");
  fails = false;
  await side.getByRole("button", { name: "Try again" }).click();
  await side.getByRole("button", { name: "Show more" }).waitFor({ state: "detached" });
  assert.deepEqual(await names(), all.slice(1).map((i) => `r:${i.id}`));
  await page.close();
});

test("phone: the four lists fit, also on a very small one", async () => {
  for (const viewport of [PHONE.viewport, { width: 320, height: 300 }]) {
    const page = await start({ ...PHONE, viewport }, "#/find/todo");
    for (const [name, hash] of [["To do", "todo"], ["Conversations", "conversations"], ["Alerts", "alerts"], ["To read", "reading"]]) {
      await page.goto(page.url().replace(/#.*/, `#/find/${hash}`));
      await list(page, name).locator(".row").first().waitFor();
      assert.deepEqual(await misfits(page), [], `${name} at ${viewport.width} x ${viewport.height}`);
    }
    await page.close();
  }
});
