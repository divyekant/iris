// The fixture server of `pnpm dev --mode fixtures`: a write that no fixture route handles must not get a read as its answer.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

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

test("Later: each kind of thing goes away from the brief and comes back (R6-41)", async () => {
  const get = async (path) => (await fetch(`${base}api/${path}`)).json();
  const post = async (path, body) => {
    const got = await fetch(`${base}api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return [got.status, await got.json()];
  };
  const first = await get("brief");
  const rule = (await get("policy")).proposals[0].id;
  const ids = [first.you_owe.items[0].id, first.conversations.items[0].id, first.gate.senders[0].id, (await get("matters")).proposed[0].id, `rp-${rule}`, "cs-79"];
  const until = "2099-01-05";
  for (const id of ids) {
    const [code, thing] = await post("later", { id, until });
    assert.equal(code, 200, id);
    assert.equal(thing.until, until);
    assert.ok(thing.title, id);
  }
  const brief = await get("brief");
  assert.equal(brief.later.count, ids.length);
  assert.deepEqual(brief.later.things.map((t) => t.id).sort(), [...ids].sort());
  assert.deepEqual(Object.keys(brief.later.away).sort(), ids.slice(3).sort());
  assert.equal(brief.gate.count, first.gate.count - 1);
  assert.deepEqual(await get("gate"), brief.gate);
  assert.equal(brief.conversations.items.some((i) => i.id === ids[1]), false);
  assert.equal(brief.you_owe.items.some((i) => i.id === ids[0]), false);
  assert.equal((await get("later")).count, ids.length);
  assert.equal((await post("later", { id: "f-1", until }))[0], 400);
  assert.equal((await post("later", { id: "v-999999", until }))[0], 404);
  assert.equal((await post("later", { id: ids[1], until: "2020-01-01" }))[0], 400);
  assert.equal((await get(`items/${ids[0]}`)).status, "deferred");
  for (const id of ids) assert.equal((await post("later/remove", { id }))[0], 200);
  assert.equal((await get(`items/${ids[0]}`)).status, "open");
  // The route of the verb and Later have one state.
  await post(`items/${ids[0]}/defer`, { date: until });
  assert.deepEqual((await get("later")).things.map((t) => [t.id, t.until]), [[ids[0], until]]);
  const decided = async () => { const d = (await get("decisions")).decisions[0]; return [d.kind, d.decision, d.id, d.until, d.undone]; };
  assert.deepEqual(await decided(), ["item", "defer", ids[0], until, false]);
  await post("later/remove", { id: ids[0] });
  assert.deepEqual(await decided(), ["item", "defer", ids[0], until, true]);
  assert.deepEqual(await get("brief"), first);
});

test("Decisions: a closed watch and a new sender come back with the call of `undo` (R6-41)", async () => {
  const get = async (path) => (await fetch(`${base}api/${path}`)).json();
  const post = async (path, body) => (await fetch(`${base}${path.slice(1)}`, { method: "POST", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined })).status;
  const watches = await get("watches");
  const sender = (await get("brief")).gate.senders[0].id;
  assert.equal(await post("/api/watches/w-2/remove"), 200);
  assert.equal(await post(`/api/senders/${sender}/decline`), 200);
  const [answer, watch] = (await get("decisions")).decisions;
  assert.deepEqual([answer.kind, answer.id, watch.kind, watch.id], ["sender", sender, "watch", "w-2"]);
  for (const d of [answer, watch]) assert.equal(await post(d.undo.path, d.undo.body), 200);
  assert.deepEqual(await get("watches"), watches);
  assert.equal((await get("brief")).gate.senders[0].id, sender);
  assert.equal((await get("decisions")).decisions.some((d) => d.kind === "watch"), false);
});
