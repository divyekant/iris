// The fixture server of `pnpm dev --mode fixtures`: a write that no fixture route handles must not get a read as its answer.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { areMails, bodyOf, isDay, isTakes, laterOf } from "../dev/later.ts";

const vite = await createServer({
  root: new URL("..", import.meta.url).pathname,
  mode: "fixtures",
  // Its own cache: the other test files start Vite at the same time.
  cacheDir: "node_modules/.vite-fixtures",
  server: { port: 0, hmr: false },
  logLevel: "error",
});
after(() => vite.close());
await vite.listen();
const base = vite.resolvedUrls.local[0];

test("a comment POST is refused, and the GET gives the comments", async () => {
  const got = await fetch(`${base}api/changesets/cs-79/comments`);
  assert.equal(got.status, 200);
  assert.ok(Array.isArray((await got.json()).comments));
  const sent = await fetch(`${base}api/changesets/cs-79/comments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1, text: "Keep it.", key: "k-0123456789abcdef" }) });
  assert.equal(sent.status, 405);
  assert.match((await sent.json()).error, /do not save/);
});

test("the Ask route refuses a question over 500 characters, as the engine", async () => {
  const ask = (question) => fetch(`${base}api/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question }) });
  // The engine counts the characters (code points) of the trimmed question.
  const over = await ask("a".repeat(501));
  assert.equal(over.status, 400);
  assert.match((await over.json()).error, /1 to 500 characters/);
  // 500 emoji are 1,000 UTF-16 units but 500 characters, and spaces around them do not count.
  const most = await ask(`  ${"😀".repeat(500)}  `);
  assert.equal(most.status, 200);
  assert.equal((await ask("😀".repeat(501))).status, 400);
});

test("the delete of a draft refuses a body that is no object, and the server goes on", async () => {
  const send = (verb, body) => fetch(`${base}api/drafts/d-9/${verb}`, { method: "POST", headers: { "content-type": "application/json" }, body });
  for (const verb of ["delete", "restore"]) for (const bad of ["null", "[]", "1", '"x"', "{", '{"version":']) assert.equal((await send(verb, bad)).status, 400, bad);
  assert.equal((await send("delete", '{"version":7}')).status, 409);
});

test("an old Undo of a draft leaves a newer delete in place", async () => {
  const { version } = await get("drafts/d-12");
  const remove = async () => (await post("drafts/d-12/delete", { version }))[1].changeset;
  const restore = (changeset) => post("drafts/d-12/restore", { changeset });
  assert.equal((await restore(undefined))[0], 404);
  const first = await remove();
  assert.equal(await remove(), first);
  assert.deepEqual(await restore(first), [200, { draft: "d-12", changeset: first, back: false }]);
  const second = await remove();
  assert.notEqual(second, first);
  assert.equal((await restore(first))[0], 409);
  assert.equal((await get("drafts/d-12")).trashed, true);
  assert.equal((await restore(second))[0], 200);
  assert.ok((await get("drafts/d-12")).change);
});

test("the undo route refuses a wrong body as the engine, and changes nothing", async () => {
  const ledger = async () => (await fetch(`${base}api/ledger`)).json();
  const before = await ledger();
  const { id } = before.entries.find((e) => e.can_undo);
  const undo = (body) => fetch(`${base}api/ledger/${id}/undo`, { method: "POST", headers: { "content-type": "application/json" }, body });
  for (const body of ["null", "[]", "1", "{", '{"messages":null}', '{"messages":[]}', '{"messages":[1]}', '{"messages":["m-0"]}', '{"message":["m-1"]}']) {
    assert.equal((await undo(body)).status, 400, body);
  }
  assert.deepEqual(await ledger(), before);
  assert.equal((await undo(undefined)).status, 200);
});

const get = async (path) => (await fetch(`${base}api/${path}`)).json();
const send = (path, body) => fetch(`${base}api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body });
const post = async (path, body) => {
  const got = await send(path, body === undefined || body === null ? undefined : JSON.stringify(body));
  return [got.status, await got.json()];
};
const undoOf = ({ undo }) => post(undo.path.slice("/api/".length), undo.body);
// By kind: decisions of two kinds in one millisecond have the order of their kinds.
const newest = async (kind) => (await get("decisions")).decisions.find((d) => d.kind === kind);
const isAway = async (id) => (await get("later")).things.some((t) => t.id === id);
const until = "2099-01-05";

test("Later: each kind of thing goes away from the brief and comes back (R6-41)", async () => {
  const first = await get("brief");
  // The deferred commitment of the fixture data is in Later, as in the list of the items.
  assert.deepEqual(first.later.things.map((t) => t.id), (await get("items?status=deferred")).items.map((i) => i.id));
  assert.deepEqual(first.later.things.map((t) => [t.id, t.since]), [["c-301", null]]);
  const rule = (await get("policy")).proposals[0].id;
  // j-15 works, but its session ended.
  const ids = [first.you_owe.items[0].id, first.conversations.items[0].id, first.gate.senders[0].id, (await get("matters")).proposed[0].id, `rp-${rule}`, "cs-79", "cs-78", "j-14", "j-15", "w-3"];
  for (const id of ids) {
    const [code, thing] = await post("later", { id, until });
    assert.equal(code, 200, id);
    assert.equal(thing.until, until);
    assert.ok(thing.title && thing.since, id);
    assert.equal((await newest(id.startsWith("c-") ? "item" : "later")).id, id);
    // The same day again changes nothing.
    const before = await get("decisions");
    assert.equal(thing.record === null, id.startsWith("c-"), id);
    assert.deepEqual(await post("later", { id, until }), [200, { ...thing, record: null }]);
    assert.deepEqual(await get("decisions"), before);
  }
  const brief = await get("brief");
  assert.equal(brief.later.count, ids.length + 1);
  assert.deepEqual(brief.later.things.map((t) => t.id).sort(), ["c-301", ...ids].sort());
  assert.deepEqual(Object.keys(brief.later.away).sort(), ids.slice(2).sort());
  assert.equal(brief.gate.count, first.gate.count - 1);
  assert.deepEqual(await get("gate"), brief.gate);
  assert.equal(brief.conversations.items.some((i) => i.id === ids[1]), false);
  assert.equal(brief.you_owe.items.some((i) => i.id === ids[0]), false);
  // cs-77 stays: it has 3 actions that wait. cs-78 was the triage proposal.
  assert.deepEqual([first.review, brief.review], [{ changesets: 3, actions: 6 }, { changesets: 1, actions: 3 }]);
  assert.deepEqual([first.proposal, brief.proposal], [{ count: 612, verbs: { archive: 612 } }, { count: 0, verbs: {} }]);
  assert.equal((await get(`items/${ids[0]}`)).status, "deferred");
  for (const id of ids) assert.equal((await post("later/remove", { id }))[0], 200);
  assert.equal((await get(`items/${ids[0]}`)).status, "open");
  assert.deepEqual(await get("brief"), first);
  // Each of these decisions was taken back.
  assert.ok((await get("decisions")).decisions.slice(0, ids.length).every((d) => d.undone && d.undo === null));
});

test("an undo with its record takes back only its own decision, as in the engine (R6-26)", async () => {
  const id = "p-71";
  const set = async (day) => (await post("later", { id, until: day }))[1].record;
  const [one, two] = [await set("2099-01-05"), await set("2099-01-06")];
  const back = async (record) => (await post("later/remove", { id, record }))[0];
  assert.deepEqual([await back(one), await isAway(id)], [409, true]);
  assert.deepEqual([await back(9999), await back("x"), await isAway(id)], [400, 400, true]);
  assert.deepEqual([await back(two), await isAway(id), await back(two), await back(one)], [200, false, 200, 200]);
  // The undo in the list of decisions names its decision too, so an old list does not take back a newer day.
  const three = await set("2099-01-07");
  assert.deepEqual((await get("decisions")).decisions[0].undo, { path: "/api/later/remove", body: { id, record: three } });
  await back(three);
});

test("the undo of an item takes only an entry of this item, also when it is undone (R6-26)", async () => {
  await post("items/s-901/dismiss", {});
  const { entry } = await get("items/s-901/undo");
  const back = async (id) => (await post(`items/${id}/undo`, { entry }))[0];
  assert.deepEqual([await back("f-5001"), await back("s-901"), await back("s-901"), await back("f-5001")], [409, 200, 200, 409]);
});

test("Done on a conversation needs each mail that the person saw, as in the engine (R6-26)", async () => {
  const first = await get("brief");
  const { id, sources } = first.conversations.items[0];
  const seen = sources.map((s) => s.message);
  const path = `items/${id}/done`;
  for (const body of ["null", "[]", "{", "{}", '{"seen":"m-1"}', '{"seen":[1]}', '{"seen":["v-1"]}', `{"seen":${JSON.stringify(seen)},"extra":true}`, undefined]) assert.equal((await send(path, body)).status, 400, body);
  assert.equal((await post("items/v-999999/done", { seen }))[0], 404);
  assert.equal((await post("items/c-301/done", { seen }))[0], 400);
  for (const less of [[], ["m-999999"], seen.slice(1)]) assert.equal((await post(path, { seen: less }))[0], 409);
  assert.deepEqual(await get("brief"), first);
  const [, made] = await post(path, { seen });
  assert.deepEqual([made.done, typeof made.record], [true, "number"]);
  assert.deepEqual(await post(path, { seen }), [200, { id, done: false, record: null }]);
  const brief = await get("brief");
  assert.equal(brief.conversations.items.some((i) => i.id === id), false);
  // It has no day, so it is not in Later. The page of the conversation knows it.
  assert.deepEqual(brief.later, first.later);
  assert.equal((await get(`items/${id}/undo`)).away.until, null);
  assert.deepEqual([(await newest("later")).decision, (await newest("later")).until], ["done", null]);
  assert.equal((await undoOf(await newest("later")))[0], 200);
  assert.deepEqual(await get("brief"), first);
});

test("an answer to a task ends the conversation of its mail, and each undo brings back both (R6-26)", async () => {
  // Maria's task and her conversation come from one mail.
  await post("senders/p-71/accept");
  const waits = async () => {
    const { you_owe, conversations } = await get("brief");
    return [you_owe.items.some((i) => i.id === "c-401"), conversations.items.some((i) => i.id === "v-402")];
  };
  assert.deepEqual(await waits(), [true, true]);
  // A body can hold any JSON value. A wrong one is a 400, and changes nothing.
  const values = [null, true, 0, 1.5, "", "m-1x", "v-1", " m-1", "m-01", {}, { toString: null }, { valueOf: 1 }, [], ["m-1"], [null], { seen: ["m-1"] }];
  const wrong = [...values.slice(0, 11), ...values.map((v) => [v]), ...values.map((v) => ["m-1", v])];
  for (const seen of wrong) assert.equal((await post("items/c-401/close", { seen }))[0], 400, JSON.stringify(seen));
  for (const path of ["items/c-401/close", "items/c-401/undo", "brief/bundle-3/skip"]) for (const body of ["{", "null", "[]", "1", '"x"', "true"]) assert.equal((await send(path, body)).status, 400, `${path} ${body}`);
  assert.deepEqual(await waits(), [true, true]);
  for (const [verb, more, back] of [
    ["close", {}, async (entry) => post("items/c-401/undo", { entry })],
    ["decline", {}, async (entry) => post(`ledger/${entry}/undo`)],
    ["defer", { date: until }, async () => post("later/remove", { id: "c-401" })],
    ["close", {}, async () => post("later/remove", { id: "v-402", record: (await get("items/v-402/undo")).away.record })],
  ]) {
    const [code, { entry, changed: first }] = await post(`items/c-401/${verb}`, { ...more, seen: ["m-60101"] });
    assert.deepEqual([code, await waits()], [200, [false, false]], verb);
    // The same answer again changes nothing. The engine refuses it, except the same day.
    const [twice, again] = await post(`items/c-401/${verb}`, { ...more, seen: ["m-60101"] });
    assert.deepEqual([first, twice, again.changed, again.entry], verb === "defer" ? [true, 200, false, entry] : [true, 409, undefined, undefined]);
    // One press is one decision.
    assert.equal((await get("decisions")).decisions[0].id, "c-401");
    assert.equal((await back(entry))[0], 200);
    assert.deepEqual(await waits(), [true, true], verb);
  }
  // A newer answer to the task stands when its conversation comes back.
  await post("items/c-401/defer", { date: until, seen: ["m-60101"] });
  const second = new Date(Date.parse(until) + 86_400_000).toISOString().slice(0, 10);
  await post("items/c-401/defer", { date: second });
  assert.equal((await post("later/remove", { id: "v-402", record: (await get("items/v-402/undo")).away.record }))[0], 200);
  assert.deepEqual([await waits(), (await get("items/c-401")).deferred_until], [[false, true], second]);
  await post("later/remove", { id: "c-401" });
  assert.deepEqual(await waits(), [true, true]);
  // A mail that the person did not see, or a client that says nothing: the conversation stays.
  for (const body of [{ seen: [] }, {}]) {
    const [, { entry }] = await post("items/c-401/close", body);
    assert.deepEqual(await waits(), [false, true]);
    await post("items/c-401/undo", { entry });
  }
  await post("senders/p-71/reopen");
});

test("Later: a wrong body, day or ID is refused as in the engine (R6-41)", async () => {
  const before = [await get("later"), await get("decisions")];
  for (const path of ["later", "later/remove"]) {
    for (const body of ["null", "[]", "1", "{", '"v-88"', "{}", '{"id":1}', undefined]) assert.equal((await send(path, body)).status, 400, `${path} ${body}`);
    assert.equal((await post(path, { id: "f-1", until }))[0], 400);
    for (const id of ["v-999999", "c-999999", "p-999999", "cs-999999", "j-999999", "g-999999", "rp-999999", "w-999999"]) assert.equal((await post(path, { id, until }))[0], 404, `${path} ${id}`);
  }
  // No question and no ended session, a done job, a watch that waits, a decided matter and an ignored sender.
  for (const id of ["j-12", "j-9", "w-2", "g-4", "p-74"]) {
    assert.equal((await post("later", { id, until }))[0], 409, id);
    assert.equal((await post("later/remove", { id }))[0], 200, id);
  }
  // Only a day that exists, for each text of the form of a day.
  const days = new Set();
  for (let t = Date.UTC(2099, 0, 1); t < Date.UTC(2105, 0, 1); t += 86_400_000) days.add(new Date(t).toISOString().slice(0, 10));
  for (let y = 2099; y < 2105; y++) for (let m = 0; m < 14; m++) for (let d = 0; d < 33; d++) {
    const text = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    assert.equal(isDay(text), days.has(text), text);
  }
  for (const day of ["2099-02-30", "2099-1-5", "", " 2099-01-05", "2020-01-01", null, 5]) assert.equal((await post("later", { id: "g-5", until: day }))[0], 400, String(day));
  // Today of the owner is not a day after today, in the first and in the last time zone.
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    await post("zone", { zone });
    const day = (n) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(Date.now() + n * 86_400_000);
    assert.equal((await post("later", { id: "g-5", until: day(0) }))[0], 400, zone);
    assert.equal((await post("later", { id: "g-5", until: day(1) }))[0], 200, zone);
    await post("later/remove", { id: "g-5" });
  }
  await post("zone", { zone: null });
  assert.deepEqual(await get("later"), before[0]);
  assert.equal((await get("decisions")).decisions.length, before[1].decisions.length + 2);
});

test("Later: a thing comes back on its day, and when something new comes (R6-41)", () => {
  let [today, mark, waits] = ["2030-01-01", 1, true];
  const later = laterOf({ today: () => today, look: () => ({ title: "Pay", waits, mark }), deferred: () => [], defer: () => false, undefer: () => false }, []);
  const set = () => later.post("/later", '{"id":"j-1","until":"2030-01-03"}')[0];
  const shown = () => [later.isAway("j-1"), later.later()[1].count, later.decisions(new URLSearchParams())[1].decisions[0].undo !== null];
  const [away, back] = [[true, 1, true], [false, 0, false]];
  assert.equal(set(), 200);
  today = "2030-01-02";
  assert.deepEqual(shown(), away);
  today = "2030-01-03";
  assert.deepEqual(shown(), back);
  // The newest mail was deleted: that is no new event.
  today = "2030-01-02";
  mark = 0;
  assert.deepEqual(shown(), away);
  mark = 2;
  assert.deepEqual(shown(), back);
  assert.equal(set(), 200);
  assert.deepEqual(shown(), away);
  // The new mail was deleted: the thing does not go away again.
  mark = 3;
  assert.deepEqual(shown(), back);
  mark = 2;
  assert.deepEqual(shown(), back);
  assert.equal(set(), 200);
  waits = false;
  assert.deepEqual(shown(), back);
  assert.equal(set(), 409);
});

test("Later: a decision ends it, and the way back shows the thing again (R6-41)", async () => {
  const sender = (await get("brief")).gate.senders[0].id;
  const v = (await get("brief")).conversations.items[0].id;
  for (const [id, kind, ...calls] of [
    [sender, "sender", `senders/${sender}/decline`, `senders/${sender}/reopen`],
    [v, "item", `items/${v}/close`],
    ["w-3", "watch", "watches/w-3/remove"],
  ]) {
    assert.equal((await post("later", { id, until }))[0], 200, id);
    for (const call of calls) assert.equal((await post(call))[0], 200, call);
    assert.equal(await isAway(id), false, id);
    if (calls.length === 1) await undoOf(await newest(kind));
    assert.equal(await isAway(id), false, id);
  }
  const brief = await get("brief");
  assert.ok(brief.gate.senders.some((s) => s.id === sender) && brief.conversations.items.some((i) => i.id === v));
  // An accepted sender does not wait at the gate.
  await post(`senders/${sender}/accept`);
  assert.equal((await post("later", { id: sender, until }))[0], 409);
  await undoOf(await newest("sender"));
});

test("Decisions: each verb on an item has the undo of its ledger entry (R6-41)", async () => {
  const first = await get("brief");
  const { id } = first.you_owe.items[0];
  const item = await get(`items/${id}`);
  for (const verb of ["close", "decline", "defer"]) {
    await post(`items/${id}/${verb}`, { date: until });
    const d = await newest("item");
    assert.deepEqual([d.kind, d.decision, d.id, d.until, d.undone], ["item", verb, id, verb === "defer" ? until : null, false]);
    assert.match(d.undo.path, /^\/api\/ledger\/l-\d+\/undo$/);
    assert.equal((await get("brief")).you_owe.items.some((i) => i.id === id), false);
    if (verb !== "defer") assert.equal((await post("later", { id, until }))[0], 409);
    assert.equal((await undoOf(d))[0], 200);
    assert.deepEqual([(await newest("item")).undone, (await newest("item")).undo], [true, null]);
    assert.deepEqual(await get(`items/${id}`), item);
    assert.deepEqual(await get("brief"), first);
  }
  // A new day is a new verb. Only the newest has an undo, and the remove takes both back.
  await post("later", { id, until });
  await post("later", { id, until: "2099-02-01" });
  const [b, a] = (await get("decisions")).decisions;
  assert.deepEqual([b.until, !!b.undo, a.until, a.undo], ["2099-02-01", true, until, null]);
  await post("later/remove", { id });
  assert.deepEqual((await get("decisions")).decisions.slice(0, 2).map((d) => d.undone), [true, true]);
  assert.deepEqual(await get("brief"), first);
});

test("Decisions: a closed watch and a new sender come back with the call of `undo` (R6-41)", async () => {
  const watches = await get("watches");
  const sender = (await get("brief")).gate.senders[0].id;
  await post("watches/w-2/remove");
  await post(`senders/${sender}/decline`);
  const [answer, watch] = [await newest("sender"), await newest("watch")];
  assert.deepEqual([answer.kind, answer.id, watch.kind, watch.id], ["sender", sender, "watch", "w-2"]);
  for (const d of [answer, watch]) assert.equal((await undoOf(d))[0], 200);
  assert.deepEqual(await get("watches"), watches);
  assert.equal((await get("brief")).gate.senders[0].id, sender);
  const [reopen, declined] = (await get("decisions")).decisions.filter((d) => d.kind === "sender");
  assert.deepEqual([reopen.decision, reopen.undo, declined.undone, declined.undo], ["reopen", null, true, null]);
  assert.equal((await get("decisions")).decisions.some((d) => d.kind === "watch" && d.id === "w-2"), false);
  // Close, restore and close, with no read between: the list has one close.
  for (const verb of ["remove", "restore", "remove"]) await post(`watches/w-2/${verb}`);
  assert.equal((await get("decisions")).decisions.filter((d) => d.kind === "watch" && d.id === "w-2").length, 1);
  await post("watches/w-2/restore");
});

test("Decisions: a restore is refused while 100 watches wait (R6-41)", async () => {
  await post("watches/w-2/remove");
  const closed = async () => (await get("decisions")).decisions.find((d) => d.id === "w-2");
  const { undo } = await closed();
  let last;
  while ((await get("watches")).filter((w) => w.state === "waits").length < 100) last = (await post("watches", { text: `more ${last?.id}` }))[1];
  assert.equal((await post("watches", { text: "more" }))[0], 409);
  assert.equal((await closed()).undo, null);
  assert.equal((await post("watches/w-2/restore"))[0], 409);
  await post(`watches/${last.id}/remove`);
  assert.deepEqual((await closed()).undo, undo);
  assert.equal((await undoOf(await closed()))[0], 200);
});

test("Decisions: a denial of changes is one decision, and it ends Later (R6-41)", async () => {
  await post("later", { id: "cs-79", until });
  // A stale action number, alone or with a good one, changes nothing.
  const before = [await get("later"), await get("decisions"), await get("changesets/cs-79")];
  const stale = { revision: 9, n: 1, approve: false };
  for (const actions of [[stale], [{ revision: 1, n: 1, approve: false }, stale]]) assert.equal((await post("changesets/cs-79/decide", { actions }))[0], 409);
  assert.equal((await post("changesets/cs-79/decide", { actions: [] }))[0], 400);
  assert.deepEqual([await get("later"), await get("decisions"), await get("changesets/cs-79")], before);
  await post("changesets/cs-79/decide", { actions: [1, 2].map((n) => ({ revision: 1, n, approve: false })) });
  const d = await newest("change");
  assert.deepEqual([d.kind, d.decision, d.id, d.count, d.undo], ["change", "deny", "cs-79", 2, null]);
  assert.equal(await isAway("cs-79"), false);
  assert.equal((await post("later", { id: "cs-79", until }))[0], 409);
  // The action is decided: the same "no" again is refused, with no second decision.
  assert.equal((await post("changesets/cs-79/decide", { actions: [{ revision: 1, n: 1, approve: false }] }))[0], 409);
  assert.equal((await get("decisions")).decisions.filter((x) => x.id === "cs-79" && x.kind === "change").length, 1);
});

test("Later and decisions give pages, and refuse a wrong page (R6-41)", async () => {
  for (const id of ["g-5", "rp-1", "cs-77"]) await post("later", { id, until });
  for (const [path, list] of [["later", "things"], ["decisions", "decisions"]]) {
    const all = (await get(`${path}?limit=200`))[list];
    const seen = [];
    let after = "";
    do {
      const page = await get(`${path}?limit=1${after}`);
      assert.equal(page[list].length, 1);
      seen.push(...page[list]);
      after = page.next && `&after=${page.next}`;
    } while (after);
    assert.ok(all.length > 3);
    assert.deepEqual(seen, all);
    for (const q of ["limit=0", "limit=201", "limit=x", "after=", "after=zz", "after=5b5d"]) assert.equal((await fetch(`${base}api/${path}?${q}`)).status, 400, `${path}?${q}`);
  }
});

test("Later and decisions: one time gives the order of the kinds, and a page ends at any place (R6-41)", () => {
  const at = "2030-01-01T00:00:00Z";
  const seed = ["sender", "later", "item", "watch", "sender"].map((kind, n) => ({ kind, decision: "x", id: `p-${n}`, title: null, at, count: 1, until: null, undone: false, undo: null }));
  const things = Array.from({ length: 7 }, (_, n) => ({ id: `c-${n + 1}`, title: null, until: `2030-02-0${1 + (n % 3)}`, since: null }));
  const lists = laterOf({ today: () => "2030-01-01", look: () => undefined, deferred: () => things, defer: () => false, undefer: () => false }, seed);
  const kinds = lists.decisions(new URLSearchParams())[1].decisions.map((d) => d.kind);
  assert.deepEqual(kinds, ["later", "watch", "sender", "sender", "item"]);
  // Fuzz of the cursor, with a fixed start: a good one gives the rest of the list, and each other text is a 200 or a 400.
  let x = 20261225;
  const random = (n) => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) % n;
  for (const [read, key] of [[lists.later, "things"], [lists.decisions, "decisions"]]) {
    const page = (limit, after) => read(new URLSearchParams({ limit: String(limit), ...(after === undefined ? {} : { after }) }));
    const all = page(200)[1][key];
    for (let n = 1; n < all.length; n++) {
      const { next } = page(n)[1];
      assert.deepEqual(page(200, next)[1][key], all.slice(n));
      for (let i = 0; i < 500; i++) {
        const chars = [...next];
        for (let k = 0; k <= random(4); k++) chars.splice(random(chars.length), random(2), String.fromCharCode(random(i % 2 ? 128 : 6) + (i % 2 ? 0 : 97)));
        const [code, body] = page(200, chars.join(""));
        assert.ok(code === 400 ? body.error : code === 200 && body[key].every((v) => all.some((w) => w.id === v.id)), chars.join(""));
      }
    }
    for (const bad of ["null", "[]", "{}", "[1]", "[null,1,1]", "[[1],1,1]", '["a","b","c"]']) assert.equal(page(1, Buffer.from(bad).toString("hex"))[0], 400, bad);
  }
});

test("Later: new mail and the day bring a thing of the dev server back (R6-41)", async () => {
  const f = await vite.ssrLoadModule("/dev/fixtures.ts");
  const things = () => f.laterGet("/later")[1].things.map((t) => t.id);
  const sender = f.gate.senders[1];
  const talk = f.items.find((i) => i.form === "conversation");
  // The number of a mail grows with each new mail. Its date does not say that it is new (issue 1308).
  for (const [id, sources, older] of [
    [sender.id, sender.items[0].sources, () => (sender.latest = "2030-01-01T00:00:00Z")],
    [talk.id, talk.sources, () => (talk.latest = { ...talk.latest, at: "2030-01-01T00:00:00Z" })],
  ]) {
    assert.equal(f.laterPost("/later", JSON.stringify({ id, until }))[0], 200);
    older();
    assert.ok(things().includes(id), id);
    sources.push({ message: "m-99000000", thread: "t-99000000", role: "evidence" });
    assert.equal(things().includes(id), false, id);
    // The mail goes again: the thing came back, so it stays.
    sources.pop();
    assert.equal(things().includes(id), false, id);
  }
  const owed = f.brief.you_owe.items[0].id;
  f.laterPost("/later", JSON.stringify({ id: owed, until }));
  f.items.find((i) => i.id === owed).deferred_until = "2020-01-01";
  assert.equal(things().includes(owed), false);
  assert.ok(f.answer("/brief").you_owe.items.some((i) => i.id === owed));
});

test("the people of the preview come by the rule of the engine: the start of a word of the name or the address", async () => {
  const names = async (q) => (await (await fetch(`${base}api/people?q=${encodeURIComponent(q)}`)).json()).people.map((p) => p.name.split(" ")[0]);
  assert.deepEqual([await names("northwind"), await names("dana w"), await names("ana"), await names(" ")], [["Dana", "Sam", "Priya", "Lena"], ["Dana"], [], []]);
  assert.deepEqual((await (await fetch(`${base}api/people?q=northwind&without=${encodeURIComponent("Dana@northwind.example,sam@northwind.example")}`)).json()).people.map((p) => p.name), ["Priya Raman", "Lena Fischer"]);
});

test("the route of a file answers as the engine, and a request of any shape gets no file of another", async () => {
  const [now, old] = ["f".repeat(64), "e".repeat(64)];
  const get = (path) => fetch(`${base}api/messages/${path}`);
  const good = await get(`m-55210/files/0?version=${now}`);
  assert.deepEqual([good.status, (await good.text()).split("\n")[0]], [200, "Team,Q4"]);
  for (const [path, status] of [
    [`m-55210/files/0?version=${old}`, 409],
    // A mail that Iris keeps out gives no file, also with the version of now.
    [`m-9101/files/0?version=${now}`, 409],
    [`m-55210/files/2?version=${now}`, 404],
    [`m-404/files/0?version=${now}`, 404],
    [`constructor/files/0?version=${now}`, 404],
  ]) {
    const got = await get(path);
    assert.equal(got.status, status, path);
    assert.ok((await got.json()).error, path);
  }
  // Each mix of the parts: a file comes only for its own mail, its own number and the version of now. No text makes the route throw.
  const { file } = await vite.ssrLoadModule("/dev/fixtures.ts");
  const ids = ["m-55210", "m-9101", "m-404", "__proto__", "%", "%2e", "a b", ""];
  const numbers = ["0", "1", "2", "00", "-1", "1.0", "1e0", " 0", "9".repeat(40), "x", "%", ""];
  const queries = [`?version=${now}`, `?version=${old}`, `?x=1&version=${now}`, `?version=${now.toUpperCase()}`, `?version=${now}f`, `?version=${now}%0A`, `?version=${now.slice(1)}`, "?version=abc", "?version=", "?version", "?version=%", "?", "", `?version=${now}?`];
  for (const id of ids) for (const number of numbers) for (const [i, query] of queries.entries()) {
    const url = `/messages/${id}/files/${number}${query}`;
    const got = file(url);
    if (!id || !number) assert.equal(got, undefined, url);
    else if (!/^\d{1,9}$/.test(number) || ![0, 1, 2].includes(i)) assert.equal(got.status, 400, url);
    else assert.equal(got.status === 200, id === "m-55210" && Number(number) < 2 && i !== 1, url);
  }
});

test("Done on a notice again changes nothing, as in the engine", async () => {
  for (const changed of [true, false]) assert.deepEqual(await post("notices/n-1/done", {}), [200, { done: "n-1", changed, ended: changed ? ["n-1"] : [] }]);
  assert.equal((await post("notices/n-1/reopen", {}))[0], 200);
  assert.equal((await post("notices/n-999/done", {}))[0], 404);
});

test("an answer to a sender names the answer that the person saw, as in the engine (R6-26)", async () => {
  const verbs = { accept: "accepted", decline: "declined", reopen: "waiting" };
  const states = Object.values(verbs);
  for (const now of states) for (const was of states) for (const [verb, to] of Object.entries(verbs)) {
    await post("senders/p-72/reopen");
    for (const [first, gives] of Object.entries(verbs)) if (gives === now) await post(`senders/p-72/${first}`);
    const [code, row] = await post(`senders/p-72/${verb}?was=${was}`);
    const want = now === to ? [200, false] : now === was ? [200, true] : [409, undefined];
    assert.deepEqual([code, row.changed], want, `${now}, ${verb} from ${was}`);
    assert.equal((await get("senders/p-72")).answer, code === 200 ? to : now);
  }
  assert.equal((await post("senders/p-72/accept?was=yes"))[0], 400);
  await post("senders/p-72/reopen");
});

test("a way back names its answer to a sender, so it never takes back the same answer of another window (issue 1388)", async () => {
  for (const [id, verb] of [["p-72", "accept"], ["p-72", "decline"], ["p-9102", "trust"]]) {
    const [, mine] = await post(`senders/${id}/${verb}`);
    assert.equal((await get(`senders/${id}`)).decision, mine.decision);
    const old = await newest("sender");
    assert.deepEqual([old.decision, old.id, old.undo.path], [verb, id, `/api/senders/${id}/reopen?decision=${mine.decision}`]);
    // Another window.
    await post(`senders/${id}/reopen`);
    const [, other] = await post(`senders/${id}/${verb}`);
    const { answer } = await get(`senders/${id}`);
    assert.equal((await undoOf(old))[0], 409, id);
    assert.deepEqual([(await get(`senders/${id}`)).answer, (await get(`senders/${id}`)).decision], [answer, other.decision]);
    assert.equal((await undoOf(await newest("sender")))[0], 200, id);
  }
  assert.equal((await post("senders/p-72/reopen?decision=x"))[0], 400);
});

test("a trust of a sender that Iris holds is a decision, as in the engine (issue 1309)", async () => {
  assert.deepEqual([(await get("senders/p-9102")).answer, (await get("senders/p-9102")).kind], [null, "hostile"]);
  for (const [path, code] of [["p-9102/accept", 409], ["p-9102/decline", 409], ["p-9102/reopen", 200], ["p-72/trust", 409], ["p-1/trust", 404]]) assert.equal((await post(`senders/${path}`))[0], code, path);
  await post("senders/p-9102/trust");
  const d = await newest("sender");
  assert.deepEqual([d.decision, d.id, d.undone, (await get("messages/m-9102")).trusted_sender], ["trust", "p-9102", false, "p-9102"]);
  assert.equal((await undoOf(d))[0], 200);
  assert.deepEqual([(await newest("sender")).decision, (await get("messages/m-9102")).trusted_sender], ["reopen", null]);
});

test("Done with a bundle takes any text of numbers that the engine can have, and no other one (R6-26)", async () => {
  let seed = 11;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const high = 2n ** 63n;
  const seen = { yes: 0, no: 0 };
  for (let i = 0; i < 3000; i++) {
    // Numbers of the engine, and at times one part that is not such a number, or too many of them.
    const parts = Array.from({ length: [any(5) + 1, 1000, 1001][any(20) < 18 ? 0 : any(3)] }, () => String([BigInt(any(5000) + 1), high - 1n][any(9) ? 0 : 1]));
    const bad = any(2) ? [String(high), "9".repeat(20), "0", "-4", "", " 7", "7 ", "1.5", "1e3", "f-7", "é", "\n"][any(12)] : undefined;
    if (bad !== undefined) parts[any(parts.length)] = bad;
    const text = parts.join(",");
    const good = text === "" || (bad === undefined && parts.length <= 1000);
    assert.equal(isTakes(text), good, text.slice(0, 80));
    seen[good ? "yes" : "no"]++;
  }
  assert.ok(seen.yes > 500 && seen.no > 500, JSON.stringify(seen));
  for (const no of [undefined, null, 7, ["7"], {}]) assert.equal(isTakes(no), false);
  assert.equal((await post("brief/bundle-3/skip", { takes: "7,x" }))[0], 400);
  assert.equal((await post("brief/bundle-3/skip", {}))[0], 400);
});

test("the body of a request can be any text: only a JSON object goes on, with the values that it has (R6-26)", () => {
  let seed = 5;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const text = () => Array.from({ length: any(6) }, () => String.fromCharCode([any(128), any(65536)][any(2)])).join("");
  const mail = () => ["m-1", "m-103", "m-0", "m-", "M-1", "m-1 ", " m-1", `m-${"9".repeat(18)}`, `m-${2n ** 63n - 1n}`, `m-${2n ** 63n}`, `m-${"9".repeat(20)}`, text(), any(9), null, ["m-1"]][any(15)];
  const value = (deep) =>
    [() => null, () => any(2) === 1, () => any(2000) / 8 - 100, text, () => Array.from({ length: any(4) }, mail), () => Array.from({ length: any(4) }, () => value(deep + 1)), () => object(deep)][any(deep > 3 ? 5 : 7)]();
  const object = (deep) => Object.fromEntries(Array.from({ length: any(4) }, () => [["seen", "entry", "newest", "__proto__", text()][any(5)], value(deep + 1)]));
  const plain = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  const seen = { object: 0, other: 0, broken: 0, mails: 0 };
  for (let i = 0; i < 20_000; i++) {
    const given = value(0);
    const good = JSON.stringify(given);
    assert.deepEqual(bodyOf(good), plain(given) ? JSON.parse(good) : undefined, good);
    seen[plain(given) ? "object" : "other"]++;
    // One character goes away or is another one: the text can be broken now, and then nothing goes on.
    const at = any(good.length + 1);
    const cut = good.slice(0, at) + ["", text()][any(2)] + good.slice(at + 1);
    let whole;
    try {
      whole = JSON.parse(cut);
    } catch {
      seen.broken++;
    }
    assert.deepEqual(bodyOf(cut), plain(whole) ? whole : undefined, cut);
    // Each ID of a mail is `m-` and a number of the engine: 1 to the highest `i64`.
    const number = (m) => typeof m === "string" && m.startsWith("m-") && String(BigInt(/^\d+$/.test(m.slice(2)) ? m.slice(2) : 0)) === m.slice(2) && m !== "m-0" && BigInt(m.slice(2)) <= 9223372036854775807n;
    assert.equal(areMails(given), Array.isArray(given) && given.every(number), good);
    if (areMails(given) && given.length) seen.mails++;
  }
  assert.ok(Object.values(seen).every((n) => n > 200), JSON.stringify(seen));
});

test("a list has the time when the mail of each thing came, as the search has it, and not the time when Iris made the thing", async () => {
  const mails = new Map((await get("search?q=")).messages.map((m) => [m.id, m.received]));
  let other = 0;
  for (const form of ["commitment", "feed", "signal", "conversation", "record"]) {
    const { items, mailed } = await get(`items?form=${form}`);
    for (const item of items) {
      const came = mails.get(item.sources.find((s) => s.role === "origin")?.message);
      if (!came) continue;
      assert.equal(mailed[item.id], came, item.id);
      if (item.created !== came) other++;
    }
  }
  assert.ok(other > 0, "no thing of the fixtures is newer than its mail");
});

test("Decisions: a no to a change, an answer to a topic and a dismissed rule go back (issues 1298, 1306)", async () => {
  const states = async (id) => (await get(`changesets/${id}`)).actions.map((a) => a.decision?.state);
  const waiting = async () => (await get("changesets")).changesets;
  const all = await waiting();
  const c = all.find((x) => x.state === "open" && x.actions.every((a) => ["proposed", "in_review"].includes(a.decision?.state) && a.verb !== "send" && a.revision === x.revision));
  const no = { actions: c.actions.map(({ revision, n }) => ({ revision, n, approve: false })) };
  assert.equal((await post(`changesets/${c.id}/decide`, no))[0], 200);
  const denied = await newest("change");
  assert.deepEqual([denied.decision, denied.id, denied.undo.path], ["deny", c.id, `/api/changesets/${c.id}/reopen`]);
  assert.equal((await undoOf(denied))[0], 200);
  assert.ok((await states(c.id)).every((s) => s === "in_review"));
  assert.notEqual((await newest("change"))?.undo?.path, denied.undo.path);
  assert.equal((await undoOf(denied))[0], 409);

  const topic = (await get("matters")).proposed[0];
  for (const [verb, body, decision] of [["decline", {}, "decline"], ["confirm", { title: topic.title, items: topic.items.slice(0, 1) }, "accept"]]) {
    assert.equal((await post(`matters/${topic.id}/${verb}`, body))[0], 200);
    const d = await newest("topic");
    assert.deepEqual([d.decision, d.id, d.undo.path], [decision, topic.id, `/api/matters/${topic.id}/reopen`]);
    assert.equal((await undoOf(d))[0], 200);
    assert.deepEqual((await get("matters")).proposed.find((m) => m.id === topic.id).items.toSorted(), topic.items.toSorted());
    assert.equal((await undoOf(d))[0], 409);
  }
  // A topic that the person changed does not go back.
  await post(`matters/${topic.id}/confirm`, { title: topic.title, items: topic.items });
  await post(`matters/${topic.id}/edit`, { title: "Mine" });
  assert.deepEqual([(await newest("topic")).title, (await newest("topic")).undo], ["Mine", null]);

  const rules = await get("policy");
  const [first, second] = rules.proposals;
  await post("policy/dismiss", { id: first.id });
  const dismissed = await newest("rule");
  assert.deepEqual([dismissed.decision, dismissed.id], ["dismiss", `rp-${first.id}`]);
  assert.equal((await undoOf(dismissed))[0], 200);
  assert.equal((await undoOf(dismissed))[0], 409);
  assert.ok((await get("policy")).proposals.some((p) => p.id === first.id));
  await post("policy/accept", { version: rules.version, id: second.id });
  assert.deepEqual([(await newest("rule")).decision, (await newest("rule")).undone], ["accept", false]);
});

test("Decisions: a withdraw of the person is in the list (issue 1299)", async () => {
  const c = (await get("changesets")).changesets.find((x) => x.state === "open");
  assert.equal((await post(`changesets/${c.id}/withdraw`))[0], 200);
  const d = await newest("change");
  assert.deepEqual([d.decision, d.id, d.undo], ["withdraw", c.id, null]);
});
