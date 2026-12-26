// The full lists of Find in the new look: what stands on each shelf, and the lists in headless
// Chromium (docs/specs/2026-12-25-new-look.md, "Find").
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, held, misfits, PHONE, serve } from "./ui-page.mjs";

const { FIRST, groups, grown, read } = await load("/src/ui/shelves.ts");
const { access } = await load("/src/access.svelte.ts");
access.zone = "Europe/London";
const NOW = new Date("2026-11-17T09:41:00Z");
const { start } = await serve("ui-shelves");

const dana = { kind: "sender", sender: "p-42", name: "Dana Whitfield", address: "dana@northwind.example" };
const src = (n) => [{ message: `m-${n}`, thread: `t-${n}`, role: "origin" }];
const base = (n, form, status, more) => ({ id: `${form[0]}-${n}`, form, status, title: `${form} ${n}`, sources: src(n), created: "2026-11-17T09:00:00Z", ...more });
const todo = (n, status = "open", more = {}) => ({ ...base(n, "commitment", status, { direction: "you_owe", counterparty: dana }), ...more });
const alert = (n, status = "active", more = {}) => ({ ...base(n, "signal", status, { kind: "security", issuer: { ...dana, name: "Example Bank" } }), ...more });

/** An engine with these items. It gives the newest mail first and says when each mail arrived, as the API does. `twin` of an item is the older thing that it can be the same as. `dates` has the day of a mail. `asked` has each path. `first` runs before an answer. */
function engine(items, dates = {}, brief = {}, first = () => {}) {
  const asked = [];
  const old = globalThis.fetch;
  globalThis.fetch = async (path) => {
    const url = new URL(String(path), "http://x");
    asked.push(url.pathname + url.search);
    const q = url.searchParams;
    first(url.search);
    if (url.pathname.endsWith("/brief")) return Response.json({ signals: { items: [], count: 0 }, ...brief });
    assert.equal(url.pathname, "/api/items");
    const came = (i) => dates[i.sources[0].message] ?? i.published ?? i.created;
    const by = q.get("sort") === "latest" ? (i) => i.latest.at : came;
    const all = items.filter((i) => i.form === q.get("form") && i.status === q.get("status")).sort((a, b) => by(b).localeCompare(by(a)));
    const from = q.get("before") ? all.findIndex((i) => i.id === q.get("before")) + 1 : 0;
    const page = all.slice(from, from + Number(q.get("limit")));
    const duplicates = {};
    for (const { id, twin } of page) if (twin) (duplicates[twin] ??= []).push(id);
    return Response.json({ items: page.map(({ twin, ...i }) => i), duplicates, mailed: Object.fromEntries(page.map((i) => [i.id, came(i)])), next: from + page.length < all.length ? page.at(-1).id : null });
  };
  return { asked, close: () => (globalThis.fetch = old) };
}
/** The list as text: each group, its rows, and "+" when there is more. */
async function seen(name, items, { rows = {}, dates, brief } = {}) {
  const { close } = engine(items, dates, brief);
  try {
    return Object.fromEntries(groups(await read(name, rows, NOW), NOW).map((g) => [g.title, g.things.map((t) => t.id).join(" ") + (g.more ? " +" : "")]));
  } finally {
    close();
  }
}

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
  const list = async (name, items) => {
    const { close } = engine(items);
    return groups(await read(name, {}, NOW).finally(close), NOW).flatMap((g) => g.things);
  };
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
    await page.route("**/api/items?*", async (r) => {
      const body = await (await r.fetch()).json();
      const [one, two] = body.items;
      if (two && new URL(r.request().url()).searchParams.get("status") === "open") {
        twin = two.id;
        body.duplicates = { [one.id]: [two.id] };
      }
      await r.fulfill({ json: body });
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

test("To do: the first date first, no date at the end, and what is over by its mail", async () => {
  const due = (date) => ({ due: { date, strict: false } });
  const items = [
    todo(1), todo(2, "open", due("2026-11-20")), todo(3, "open", due("2026-11-10")), todo(4, "open", { direction: "owed_to_you", ...due("2026-11-12") }), todo(5),
    todo(6, "deferred", { deferred_until: "2026-12-01" }), todo(7, "deferred", { deferred_until: "2026-11-18" }),
    todo(8, "done", due("2026-10-01")), todo(9, "declined"), todo(10, "cancelled"),
  ];
  const dates = { "m-8": "2026-10-01T08:00:00Z", "m-9": "2026-11-01T08:00:00Z", "m-10": "2026-09-01T08:00:00Z" };
  assert.deepEqual(await seen("todo", items, { dates }), { "For you": "c-3 c-2 c-1 c-5", "You wait for": "c-4", Later: "c-7 c-6", Done: "c-9 c-8 c-10" });
  const { close } = engine(items, dates);
  const all = groups(await read("todo", {}), NOW).flatMap((g) => g.things);
  close();
  const chip = (id) => all.find((t) => t.id === id).chip;
  assert.deepEqual(["c-3", "c-4", "c-7", "c-8", "c-9", "c-10"].map(chip), [{ text: "7 days late", tone: "late" }, { text: "5 days late" }, { text: "Tomorrow" }, undefined, { text: "You said no" }, { text: "Not needed" }]);
});

test("a shelf shows 12 rows and says that there is more, also when most things are on another shelf", async () => {
  // 230 open things on more than one page of the engine. Only the last 13 are for the person.
  const items = Array.from({ length: 230 }, (_, i) => todo(i + 1, "open", i < 217 ? { direction: "owed_to_you" } : {}));
  const first = await seen("todo", items);
  assert.equal(first["For you"].split(" ").length, FIRST + 1);
  assert.match(first["For you"], /^c-218 .* \+$/);
  const more = await seen("todo", items, { rows: { "For you": 48 } });
  assert.equal(more["For you"].split(" ").length, 13);
  assert.doesNotMatch(more["For you"], /\+/);
  // Exactly 12 have no button.
  assert.doesNotMatch((await seen("todo", items.slice(0, 229))) ["For you"], /\+/);
  // A long shelf reads no more than it needs.
  const over = Array.from({ length: 300 }, (_, i) => todo(i + 1, "done"));
  const { asked, close } = engine(over);
  await read("todo", {});
  close();
  assert.deepEqual([...new Set(asked.filter((a) => a.includes("status=done")))], ["/api/items?form=commitment&status=done&limit=100"]);
});

test("Conversations: your turn, then the quiet ones, and no conversation is lost", async () => {
  const talk = (n, status, turn, at) => base(n, "conversation", status, { your_turn: turn, participants: [{ kind: "self" }, dana], latest: { at, from: dana, snippet: "Hello" } });
  const items = [talk(1, "active", true, "2026-11-16T09:00:00Z"), talk(2, "active", false, "2026-11-15T09:00:00Z"), talk(3, "quiet", true, "2026-10-16T09:00:00Z"), talk(4, "quiet", false, "2026-10-15T09:00:00Z"), talk(5, "muted", true, "2026-11-16T09:00:00Z")];
  assert.deepEqual(await seen("conversations", items), { "Your turn": "c-1 c-3", Quiet: "c-2 c-4", Muted: "c-5" });
  // A conversation that began first and has the newest mail is the first of 120.
  const many = Array.from({ length: 120 }, (_, i) => talk(i + 1, "quiet", false, new Date(Date.UTC(2026, 5, 1 + (i === 119 ? 130 : 120 - i))).toISOString()));
  assert.match((await seen("conversations", many)).Quiet, /^c-120 c-1 c-2 .* c-11 \+$/);
  // The last one gets new mail between two pages. It goes before the first page, and it is not lost.
  for (const length of [101, 150]) {
    const moving = Array.from({ length }, (_, i) => talk(i + 1, "active", i === length - 1, new Date(Date.UTC(2026, 9, 1) - i * 3_600_000).toISOString()));
    const { close } = engine(moving, {}, {}, (url) => url.includes("before=") && (moving[length - 1].latest.at = "2026-11-17T08:00:00Z"));
    const got = groups(await read("conversations", {}, NOW).finally(close), NOW);
    assert.deepEqual(got[0].things.map((t) => t.id), [`c-${length}`]);
  }
});

test("a conversation that gets its turn while Iris reads the list is there one time", async () => {
  for (let at = 1; at <= 6; at += 1)
    for (const turn of [true, false]) {
      let n = 0;
      const items = [base(1, "conversation", "active", { your_turn: !turn, participants: [{ kind: "self" }, dana], latest: { at: "2026-11-16T09:00:00Z", from: dana, snippet: "Hello" } })];
      const { close } = engine(items, {}, {}, () => (n += 1) === at && (items[0] = { ...items[0], your_turn: turn }));
      const got = groups(await read("conversations", {}, NOW).finally(close), NOW);
      assert.deepEqual(got.map((g) => g.things.length), [1], `${turn}, answer ${at}`);
    }
});

test("a code whose time is over stands under Over, also while the engine still says active", async () => {
  const items = [alert(1, "active", { expires: "2026-11-17T09:41:00Z" }), alert(2, "active", { expires: "2026-11-17T09:42:00Z" }), alert(3, "used")];
  const dates = Object.fromEntries([1, 2, 3].map((n) => [`m-${n}`, "2026-11-17T09:30:00Z"]));
  assert.deepEqual(await seen("alerts", items, { dates }), { "This week": "s-2", Over: "s-3 s-1" });
});

test("Alerts: by the date of the mail, and a mail that is gone has the date of its alert", async () => {
  const dates = { "m-1": "2026-11-17T08:00:00Z", "m-2": "2026-11-11T08:00:00Z", "m-3": "2026-11-02T08:00:00Z", "m-5": "2026-11-16T08:00:00Z", "m-6": "2026-11-17T08:00:00Z" };
  const items = [alert(1), alert(2), alert(3), alert(4, "active", { created: "2026-10-01T08:00:00Z" }), alert(5, "used"), alert(6, "expired")];
  assert.deepEqual(await seen("alerts", items, { dates }), { "This week": "s-1 s-2", Earlier: "s-3 s-4", Over: "s-6 s-5" });
  // Each group has its own rows and its own button.
  assert.deepEqual(await seen("alerts", items, { dates, rows: { "This week": 1, Earlier: 1 } }), { "This week": "s-1 +", Earlier: "s-3 +", Over: "s-6 s-5" });
  // A mail that came today can say an old date.
  assert.deepEqual(await seen("alerts", items, { dates: { ...dates, "m-1": "2025-01-01T08:00:00Z" } }), { "This week": "s-2", Earlier: "s-3 s-4 s-1", Over: "s-6 s-5" });
  const many = Array.from({ length: 260 }, (_, i) => alert(i + 1));
  const day = Object.fromEntries(many.map((_, i) => [`m-${i + 1}`, new Date(NOW - (i < 130 ? i * 60_000 : (i - 100) * 86_400_000)).toISOString()]));
  const got = await seen("alerts", many, { dates: day });
  assert.match(got["This week"], /^s-1 .* s-12 \+$/);
  assert.match(got.Earlier, /^s-131 .* s-142 \+$/);
  // The oldest one of the engine says a date of today.
  assert.match((await seen("alerts", many, { dates: { ...day, "m-260": NOW.toISOString() } }))["This week"], /^s-(1 s-260|260 s-1) /);
});

test("To read: a letter that a rule put together is only in its group", async () => {
  const letter = (n, status, more = {}) => base(n, "feed", status, { publisher: { ...dana, name: "Mail Weekly" }, published: `2026-11-${10 + n}T08:00:00Z`, ...more });
  const items = [letter(4, "new"), letter(3, "new", { attention: { state: "bundled", rule: 3 } }), letter(2, "read"), letter(5, "skipped")];
  const brief = { bundles: [{ rule: 3, name: "Shops", count: 1, items: [items[1]] }, { rule: 4, name: "Empty", count: 0, items: [] }] };
  assert.deepEqual(await seen("reading", items, { brief }), { New: "f-4", Grouped: "bundle/3", "Read before": "f-5 f-2" });
  // The brief shows each group as reading, also one with alerts only. A letter whose rule has no group stays in "New".
  const alerts = { bundles: [{ rule: 5, name: "Alerts", count: 1, items: [alert(9)] }] };
  assert.deepEqual(await seen("reading", items, { brief: alerts }), { New: "f-4 f-3", Grouped: "bundle/5", "Read before": "f-5 f-2" });
  // The day when a mail arrived counts, and its row shows that day. The sender writes the other date.
  const lie = { ...letter(1, "new"), published: "2031-01-01T00:00:00Z" };
  assert.deepEqual(await seen("reading", [lie, letter(2, "new")], { dates: { "m-1": "2026-11-11T08:00:00Z" } }), { New: "f-2 f-1" });
  const { close: end } = engine([lie], { "m-1": "2026-11-11T08:00:00Z" });
  assert.match(groups(await read("reading", {}, NOW).finally(end), NOW)[0].things[0].sub, /Nov 11$/);
  assert.deepEqual(await seen("reading", [letter(1, "new"), letter(6, "new"), letter(2, "read"), letter(3, "read")], {}), { New: "f-6 f-1", "Read before": "f-3 f-2" });
  // The rule goes away while Iris reads the list. Its letter is there one time.
  for (let at = 1; at <= 6; at += 1) {
    let n = 0;
    const now = items.map((i) => ({ ...i }));
    const old = { bundles: [...brief.bundles] };
    const { close } = engine(now, {}, old, () => {
      if ((n += 1) === at) [old.bundles, now[1].attention] = [[], undefined];
    });
    const got = groups(await read("reading", {}, NOW).finally(close), NOW);
    assert.deepEqual(got.find((g) => g.title === "Grouped") ? 1 : 2, got[0].things.length, `answer ${at}`);
  }
  // The other pages of the alerts say nothing about this list.
  const { asked, close } = engine(items, {}, { ...brief, signals: { items: [], count: 500 } });
  await read("reading", {}, NOW).finally(close);
  assert.ok(!asked.some((a) => a.includes("brief/signals")), asked.join(" "));
  const rules = { bundles: Array.from({ length: 14 }, (_, i) => ({ ...brief.bundles[0], rule: i + 1 })) };
  assert.match((await seen("reading", items, { brief: rules })).Grouped, /^bundle\/1 .* bundle\/12 \+$/);
  assert.match((await seen("reading", items, { brief: rules, rows: { Grouped: 48 } })).Grouped, / bundle\/14$/);
});

test("a thing that changes between two answers is there one time", async () => {
  const one = todo(1);
  const { close } = engine([one, { ...one, status: "done" }]);
  const all = groups(await read("todo", {}), NOW);
  close();
  assert.deepEqual(all.map((g) => [g.title, g.things.length]), [["For you", 1]]);
  // 12 things are open in the first answer and done in the next one. The done thing after them has its row.
  const both = Array.from({ length: 12 }, (_, i) => todo(i + 1));
  const got = await seen("todo", [...both, ...both.map((i) => ({ ...i, status: "done" })), todo(13, "done")]);
  assert.equal(got["For you"].split(" ").length, 12);
  assert.equal(got.Done, "c-13");
});

test("a thing that changes its status while Iris reads the list is there one time", async () => {
  for (const [from, to, group] of [["open", "done", "Done"], ["done", "open", "For you"], ["deferred", "open", "For you"], ["open", "deferred", "Later"]])
    for (let at = 1; at <= 8; at += 1) {
      // The change comes before the answer with the number `at`.
      let n = 0;
      const items = [todo(1, from), todo(2), todo(3, "done")];
      const { close } = engine(items, {}, {}, () => (n += 1) === at && (items[0].status = to));
      const got = groups(await read("todo", {}, NOW).finally(close), NOW);
      const places = got.filter((g) => g.things.some((t) => t.id === "c-1")).map((g) => g.title);
      assert.equal(places.length, 1, `${from} to ${to}, answer ${at}`);
      if (at <= 4) assert.deepEqual(places, [group]);
    }
  // A mailbox that never stands still gives a list too.
  let [n, more] = [0, []];
  const { close } = engine([], {}, {}, () => (n += 1));
  const calm = globalThis.fetch;
  globalThis.fetch = async (path) => (await calm(path), more.unshift(todo(n)), Response.json({ items: String(path).includes("status=open") ? more : [], next: null }));
  const got = await read("todo", {}, NOW).finally(close);
  assert.equal(groups(got, NOW)[0].title, "For you");
  assert.equal(got.moving, true, "The list says that a thing can be missing.");
});

test("more rows on one shelf move no row that is there", async () => {
  const items = Array.from({ length: 40 }, (_, i) => todo(i + 1)).concat(todo(50, "done"), todo(51, "done"));
  const take = async (all, rows = {}) => {
    const { close } = engine(all);
    const answer = await read("todo", rows, NOW).finally(close);
    return answer;
  };
  const ids = (answer) => Object.fromEntries(groups(answer, NOW).map((g) => [g.title, g.things.map((t) => t.id).join(" ") + (g.more ? " +" : "")]));
  const old = await take(items);
  // Another tab: the first thing is done, a done thing is open again, and something new came.
  const now = [todo(60, "open", { due: { date: "2026-11-01", strict: false } }), ...items.slice(1, 40), { ...items[0], status: "done" }, items[40], { ...items[41], status: "open" }];
  const next = ids(grown(old, await take(now, { "For you": 24 }), "For you", NOW));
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
  await page.route("**/api/items?*", (route) => (broken ? route.fulfill({ status: 500, json: { error: "the store is busy" } }) : route.fulfill({ json: { items: route.request().url().includes("status=open") ? items : [], next: null } })));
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
  await page.route("**/api/items?*", async (route) => (await slow, route.fulfill({ json: { items: route.request().url().includes("status=open") ? items : [], next: null } })));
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
  const { close } = engine([alert(1, "active", { expires: "2026-11-17T09:42:00Z" }), ...used]);
  const answer = await read("alerts", {}, NOW).finally(close);
  const at = (now) => groups(answer, now).map((g) => [g.title, g.things.length, g.more]);
  assert.deepEqual(at(NOW), [["This week", 1, false], ["Over", 12, false]]);
  assert.deepEqual(at(new Date("2026-11-17T09:42:00Z")), [["Over", 12, true]]);
});

test("a code that ends while the list is open stands under Over by the date of its mail", async () => {
  const day = (n) => `2026-11-${10 + n}T08:00:00Z`;
  const code = (n) => alert(n, "active", { expires: "2026-11-17T09:42:00Z" });
  const items = [alert(5, "used"), code(4), alert(3, "used"), code(2), alert(1, "used")];
  const { close } = engine(items, Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`m-${n}`, day(n)])));
  const answer = await read("alerts", {}, NOW).finally(close);
  const over = (now) => groups(answer, now).find((g) => g.title === "Over").things.map((t) => t.id).join(" ");
  assert.equal(over(NOW), "s-5 s-3 s-1");
  assert.equal(over(new Date("2026-11-17T09:42:00Z")), "s-5 s-4 s-3 s-2 s-1");
});

test("a code after the first 12 rows goes to Over at its minute too", async () => {
  const items = Array.from({ length: 12 }, (_, i) => alert(i + 1)).concat(alert(13, "active", { expires: "2026-11-17T09:42:00Z" }));
  const { close } = engine(items);
  const answer = await read("alerts", {}, NOW).finally(close);
  const at = (now) => groups(answer, now).map((g) => [g.title, g.things.length, g.more]);
  assert.deepEqual(at(NOW), [["This week", 12, true]]);
  assert.deepEqual(at(new Date("2026-11-17T09:42:00Z")), [["This week", 12, false], ["Over", 1, false]]);
});

test("a mailbox of many years opens with few requests, and the list says what it leaves out", async () => {
  for (const [name, make] of [["alerts", alert], ["todo", todo], ["todo", (n) => todo(n, "done")]]) {
    const { asked, close } = engine(Array.from({ length: 3000 }, (_, i) => make(i + 1)));
    const got = await read(name, {}, NOW).finally(close);
    assert.ok(asked.length < 40, `${name}: ${asked.length} requests`);
    assert.equal(got.many, make(1).status !== "done");
    assert.deepEqual(groups(got, NOW).map((g) => [g.things.length, g.more]), [[12, true]]);
  }
  // Also when nearly nothing of a state belongs to a group.
  const { close } = engine(Array.from({ length: 3000 }, (_, i) => todo(i + 1)));
  assert.equal((await read("todo", { "You wait for": 48 }, NOW).finally(close)).many, true);
  // The 1,000 things that Iris reads have all rows, so nothing is missing. With one row less, the list says so.
  for (const [turns, said] of [[13, false], [12, true]]) {
    const talk = (n) => base(n, "conversation", "active", { your_turn: n > 1000 - turns && n <= 1000, participants: [dana], latest: { ...src(n)[0], at: new Date(Date.parse("2026-11-16T00:00:00Z") - n * 60_000).toISOString() } });
    const { close } = engine(Array.from({ length: 1001 }, (_, i) => talk(i + 1)));
    assert.equal((await read("conversations", {}, NOW).finally(close)).many, said, `${turns} rows`);
  }
  // Mail comes in all the time too. The list says both.
  const items = Array.from({ length: 3000 }, (_, i) => todo(i + 1));
  const { close: end } = engine(items, {}, {}, () => (items[0] = { ...items[0], title: `${items[0].title}!` }));
  const both = await read("todo", {}, NOW).finally(end);
  assert.deepEqual([both.moving, both.many], [true, true]);
});

test("a letter that a rule takes while the list is open is in one group, and never in none", async () => {
  const letter = (n, status, more) => base(n, "feed", status, { publisher: { ...dana, name: "Mail Weekly" }, published: `2026-10-01T08:${String(70 - n).padStart(2, "0")}:00Z`, ...more });
  const items = Array.from({ length: 60 }, (_, i) => letter(i + 11, i < 30 ? "new" : "read"));
  const take = async (all, brief, rows) => {
    const { close } = engine(all, {}, brief);
    return read("reading", rows, NOW).finally(close);
  };
  const rule = (all, at) => {
    const now = all.map((i, n) => (at.includes(n) ? { ...i, attention: { state: "bundled", rule: 3 } } : i));
    return [now, { bundles: at.length ? [{ rule: 3, name: "Shops", count: at.length, items: at.map((n) => now[n]) }] : [] }];
  };
  const count = (answer) => Object.fromEntries(groups(answer, NOW).map((g) => [g.title, g.things.length]));
  // The rule is new, or it has a letter already. Then it takes one that the person sees, and one of the next rows.
  for (const first of [[], [25]]) {
    const old = await take(...rule(items, first), {});
    const [now, brief] = rule(items, [...first, 0, 20]);
    const all = grown(old, await take(now, brief, { New: 48 }), "New", NOW);
    assert.deepEqual(count(all), { New: 28 - first.length, Grouped: 1, "Read before": 12 });
  }
  // Another tab read the only letter of the group: it is under "Read before", and the group is gone.
  const [before, brief] = rule(items, [25]);
  const old = await take(before, brief, {});
  const read25 = items.map((i, n) => (n === 25 ? { ...i, status: "read" } : i));
  assert.deepEqual(count(grown(old, await take(read25, { bundles: [] }, { "Read before": 48 }), "Read before", NOW)), { New: 12, "Read before": 31 });
  // The brief names 20 letters of a group at most. The rule can take one letter for another one, and the group still looks the same.
  const many = Array.from({ length: 24 }, (_, i) => i + 5);
  for (const [gone, came] of [[28, 0], [28, 4], [0, 28]]) {
    const swap = [came, ...many.filter((n) => n !== came && n !== gone)];
    const [was, group] = rule(items, [gone, ...swap.slice(1)].sort((a, b) => a - b));
    const [is] = rule(items, swap.sort((a, b) => a - b));
    const shown = { bundles: [{ ...group.bundles[0], items: group.bundles[0].items.filter((i) => was.indexOf(i) > 4).slice(0, 20) }] };
    const after = await take(is, shown, { "Read before": 48 });
    const next = grown(await take(was, shown, {}), after, "Read before", NOW);
    const names = groups(next, NOW)[0].things.map((t) => t.id);
    assert.deepEqual([names.includes(items[came].id), names.includes(items[gone].id)], [false, true], `${gone} for ${came}`);
  }
  // Also when many new letters came before the ones that the person sees.
  const fill = Array.from({ length: 130 }, (_, i) => ({ ...letter(i + 200, "new"), published: `2026-11-01T08:00:${String(i % 60).padStart(2, "0")}Z` }));
  const [was, group] = rule(items, many);
  const calm = { bundles: [{ ...group.bundles[0], items: [] }] };
  const [is] = rule(items, [0, ...many.slice(1)]);
  const first = await take(was, calm, {});
  const { close } = engine([...fill, ...is], {}, calm);
  const after = grown(first, await read("reading", { New: 48 }, NOW, first).finally(close), "New", NOW);
  assert.ok(!groups(after, NOW)[0].things.some((t) => t.id === items[0].id), "The rule has it.");
  // Another tab read a letter, and it is far down under "Read before". No rule did that, so no row moves.
  const past = Array.from({ length: 140 }, (_, i) => ({ ...letter(i + 400, "read"), published: `2026-11-02T08:00:${String(i % 60).padStart(2, "0")}Z` }));
  const [here, one] = rule([...items, ...past], [25]);
  const start = await take(here, one, {});
  const gone = here.map((i, n) => (n === 3 ? { ...i, status: "read" } : i));
  const kept = grown(start, await take(gone, one, { New: 48 }), "New", NOW);
  assert.deepEqual(groups(kept, NOW)[0].things.slice(0, 12), groups(start, NOW)[0].things);
  // Iris wrote a summary of a letter in the group. That is the same group.
  const told = { bundles: [{ ...one.bundles[0], items: one.bundles[0].items.map((i) => ({ ...i, title: "Another title" })) }] };
  const wrote = grown(start, await take([letter(9, "new"), ...here], told, { New: 48 }), "New", NOW);
  assert.deepEqual(groups(wrote, NOW)[0].things.slice(0, 12), groups(start, NOW)[0].things);
  // With the same groups, a press on "Read before" moves nothing above it.
  const same = grown(old, await take(before, brief, { "Read before": 48 }), "Read before", NOW);
  assert.deepEqual(count(same), { ...count(old), "Read before": 30 });
  assert.deepEqual(groups(same, NOW)[0].things, groups(old, NOW)[0].things);
});

test("a thing that goes to another shelf between two presses is there one time", async () => {
  const items = Array.from({ length: 30 }, (_, i) => alert(i + 1));
  const take = async (all, rows) => {
    const { close } = engine(all);
    return read("alerts", rows, NOW).finally(close);
  };
  const old = await take([...items, ...Array.from({ length: 14 }, (_, i) => alert(i + 40, "used"))], {});
  // The person used the code 20, which is not one of the 12 rows. It comes with the next rows of Over.
  const now = [...items.map((i) => (i.id === "s-20" ? { ...i, status: "used", expires: "2026-11-17T09:42:00Z" } : i)), ...Array.from({ length: 14 }, (_, i) => alert(i + 40, "used"))];
  const next = grown({ ...old, shelves: old.shelves.map((s) => ({ ...s, items: s.items.map((i) => (i.id === "s-20" ? { ...i, expires: "2026-11-17T09:42:00Z" } : i)) })) }, await take(now, { Over: 48 }), "Over", NOW);
  const all = groups(next, new Date("2026-11-17T09:42:00Z")).flatMap((g) => g.things.map((t) => t.id));
  assert.equal(all.filter((id) => id === "s-20").length, 1);
  assert.equal(new Set(all).size, all.length);
});

test("Show more while Iris reads the list again: the next rows come after the rows of that read", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  let [first, slow, free] = [1, null, () => {}];
  const answer = () => Array.from({ length: 60 }, (_, i) => todo(i + first, "open", { title: `Task ${i + first}` }));
  await page.route("**/api/items?*", async (route) => {
    await slow;
    await route.fulfill({ json: { items: route.request().url().includes("status=open") ? answer() : [], next: null } });
  });
  await page.reload();
  const side = list(page, "To do");
  const shown = () => side.locator(".row").allInnerTexts();
  await side.getByRole("button", { name: /Task 12/ }).waitFor();
  // Another tab did the first two things. Iris reads the list again, and the answer is slow.
  [first, slow] = [3, held(new Promise((done) => (free = done)))];
  const asked = page.waitForRequest("**/api/items?*");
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
  const take = async (all, rows) => {
    const { close } = engine(all);
    return read("conversations", rows, NOW).finally(close);
  };
  const old = await take([...quiet, ...mine], {});
  // It is the turn of the person in one of the quiet ones, and 50 newer ones came.
  const now = [{ ...quiet[0], your_turn: true }, ...quiet.slice(1), ...mine, ...Array.from({ length: 50 }, (_, i) => talk(i + 100, true, at("10", i)))];
  const next = grown(old, await take(now, { "Your turn": 48 }), "Your turn", NOW);
  const all = groups(next, NOW).flatMap((g) => g.things.map((t) => t.id));
  assert.equal(all.filter((id) => id === quiet[0].id).length, 1);
  assert.equal(new Set(all).size, all.length);
});

test("a list is read again when the person comes back to the window, and not before", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  const side = list(page, "To do");
  await side.locator(".row").first().waitFor();
  await page.route("**/api/items?*", (route) => route.fulfill({ json: { items: route.request().url().includes("status=open") ? [todo(1, "open", { title: "New task" })] : [], next: null } }));
  await page.waitForTimeout(300);
  assert.equal(await side.getByRole("button", { name: /New task/ }).count(), 0);
  // Another window lay over this one: the page was visible all the time.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await side.getByRole("button", { name: /New task/ }).waitFor();
  await page.close();
});

test("a list that Iris could not read in one piece says so", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  let [n, busy] = [0, true];
  await page.route("**/api/items?*", (route) => route.fulfill({ json: { items: route.request().url().includes("status=open") ? [todo(1, "open", { title: `Task ${busy ? (n += 1) : "last"}` })] : [], next: null } }));
  await page.reload();
  const side = list(page, "To do");
  await side.getByText("Much mail comes in now, so a row can be missing here.").waitFor();
  assert.equal(await side.locator(".row").count(), 1);
  busy = false;
  await side.getByRole("button", { name: "Read again" }).click();
  await side.getByRole("button", { name: /Task last/ }).waitFor();
  await side.getByText(/a row can be missing/).waitFor({ state: "detached" });
  await page.close();
});

test("an empty list and a list that fails say so", async () => {
  const page = await start(DESKTOP, "#/find/todo");
  let broken = true;
  await page.route("**/api/items?*", (route) => (broken ? route.fulfill({ status: 500, json: { error: "the store is busy" } }) : route.fulfill({ json: { items: [], next: null } })));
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
  await page.route("**/api/items?*", (route) => route.fulfill({ json: { items: route.request().url().includes("status=active") ? [code] : [], next: null } }));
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
