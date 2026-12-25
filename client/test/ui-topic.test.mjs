// The words and the order of a topic (src/ui/topic.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { load } from "./mount.mjs";

const { about, clean, parts, place, wrongName } = await load("/src/ui/topic.ts");
const now = new Date("2026-11-17T10:00:00Z");
const dana = { kind: "person", name: "Dana Whitfield" };
const item = (more) => ({ id: "c-1", form: "commitment", status: "open", direction: "you_owe", title: "Review", sources: [], counterparty: dana, owner: dana, created: "2026-11-16T09:00:00Z", ...more });

test("the line under an item says who it is from and its day", () => {
  assert.equal(about(item({ due: { date: "2026-11-17" } }), now), "Dana Whitfield, due today");
  assert.equal(about(item({ due: { date: "2026-11-18" } }), now), "Dana Whitfield, due tomorrow");
  assert.equal(about(item({ due: { date: "2026-11-20" } }), now), "Dana Whitfield, due Friday");
  assert.equal(about(item({ due: { date: "2026-12-20" } }), now), "Dana Whitfield, due Dec 20");
  assert.equal(about(item({ due: { date: "2026-11-15" } }), now), "Dana Whitfield, 2 days late");
  assert.equal(about(item({}), now), "Dana Whitfield", "The day when Iris made the item is not the day of its mail.");
  assert.equal(about(item({ status: "done", due: { date: "2026-11-15" } }), now), "Dana Whitfield, done");
  assert.equal(about(item({ form: "record", type: "receipt", created: "2026-11-02T09:00:00Z" }), now), "Receipt");
  assert.equal(about(item({ form: "record", type: "other" }), now), "File");
  assert.equal(about(item({ form: "conversation", latest: { at: "2026-11-10T09:00:00Z", from: dana }, participants: [dana] }), now), "Dana Whitfield, Nov 10");
});

test("each status of the open model that is not the normal one has words under its item", async () => {
  const PLAIN = ["open", "active", "quiet", "kept", "corrected"];
  const said = {};
  for (const form of ["commitment", "conversation", "record", "signal"]) {
    const { properties } = JSON.parse(await readFile(new URL(`../../docs/spec/schema/${form}.schema.json`, import.meta.url), "utf8"));
    const line = (status) => about(item({ form, status, issuer: dana, participants: [dana], deferred_until: "2026-11-24" }), now);
    for (const status of properties.status.enum) if (!PLAIN.includes(status)) (assert.notEqual(line(status), line("open"), `${form} ${status}`), (said[status] = line(status).split(", ").slice(1).join(", ")));
  }
  assert.equal(new Set(Object.values(said)).size, Object.keys(said).length, "Each status has its own words.");
  assert.deepEqual([said.used, said.dismissed, said.deferred], ["used", "you dismissed it", "set aside until Tue, Nov 24"]);
});

test("a topic has its parts in one order, and no empty part", () => {
  const items = { commitment: [item({ id: "c-2", direction: "owed_to_you" }), item({})], conversation: [], record: [item({ id: "r-1", form: "record" })] };
  assert.deepEqual(parts({ items }).map((p) => [p.title, p.items.map((i) => i.id)]), [["To do", ["c-1"]], ["Receipts and files", ["r-1"]], ["You wait for", ["c-2"]]]);
});

test("a name has 1 to 80 letters, and the words say how many are too many", () => {
  assert.equal(wrongName("  "), "A topic needs a name.");
  assert.equal(wrongName(` ${"é".repeat(80)} `), "");
  assert.deepEqual([clean("\tTrip\tQ4\u0000\n"), wrongName("\t\n"), wrongName(`\t${"x".repeat(80)}\n`)], ["Trip Q4", "A topic needs a name.", ""]);
  assert.equal(wrongName("👋".repeat(80)), "", "The engine counts characters.");
  assert.equal(wrongName("x".repeat(82)), "This name is too long. Take away two letters or more.");
});

test("property: the fixtures answer a request of any shape, and refuse a wrong one", async () => {
  const { topicPost } = await load("/dev/topics.ts");
  const { matters, matterViews } = await load("/dev/fixtures.ts");
  const { answer: get } = await load("/dev/fixtures.ts");
  // The answer about a thing and the answer about its topic say the same.
  const agree = (at) => {
    const views = Object.values(matterViews);
    for (const thing of views.flatMap((view) => [...Object.values(view.items).flat(), ...(view.additions ?? [])])) {
      const has = views.filter((view) => view.matter.status === "confirmed" && view.matter.items.includes(thing.id)).map((view) => view.matter.id);
      assert.ok(has.length < 2, `${thing.id} is in ${has} after ${at}`);
      assert.equal(get(`items/${thing.id}`).matter ?? undefined, has[0], `${thing.id} after ${at}`);
      if (has.length) assert.equal(get(`items/${thing.id}/joinable`).joinable, false);
    }
    assert.deepEqual(matters.confirmed.map((m) => m.id).sort(), views.filter((view) => view.matter.status === "confirmed").map((view) => view.matter.id).sort());
  };
  agree("the start");
  const values = [undefined, null, 1, "", "x", "r-1", [], ["r-1"], [1], [null], {}, { map: 1 }, true, "é".repeat(99)];
  const texts = ["", "{", JSON.stringify({ title: "A\u0000B", items: ["c-311"] }), "null", "1", "[]", '"x"', "\u0000"];
  for (const a of values) for (const key of ["title", "items", "add", "remove"]) for (const b of values) texts.push(JSON.stringify({ title: "Fine", [key]: a, items: b }));
  for (const url of ["/matters", "/matters/g-404/edit", "/matters/g-4/edit", "/matters/g-4/confirm", "/matters/g-4/other"])
    for (const text of texts) {
      const before = JSON.stringify([matters, matterViews]);
      const [code, answer] = topicPost(url, text);
      assert.ok([200, 201, 400, 404, 409].includes(code) && answer, `${url} ${text}`);
      agree(`${url} ${text}`);
      if (code >= 400) assert.equal(JSON.stringify([matters, matterViews]), before, `A refusal changes nothing: ${url} ${text}`);
      else for (const topic of matters.confirmed) assert.ok(topic.title && topic.items.length, `${url} ${text}`);
    }
  for (const bad of ["{", "null", "1", "[]", "{}", '{"title":"Fine"}', '{"title":"Fine","items":[]}', '{"items":["r-1"]}', '{"items":1}', '{"items":[1]}', '{"title":2}', '{"title":"A\\u0000B","items":["r-1"]}', '{"title":"A\\tB","items":["r-1"]}']) assert.equal(topicPost("/matters", bad)[0], 400, bad);
  assert.equal(topicPost("/matters", '{"title":"Fine","items":["r-404"]}')[0], 409);
  // Each step of a topic, with its answers about the things.
  for (const [url, body, code] of [
    ["/matters", { title: "Taken", items: ["c-311"] }, 409],
    ["/matters/g-4/edit", { title: "A\nB" }, 400],
    ["/matters/g-5/confirm", { title: "A\u0085B", items: ["c-340"] }, 400],
    ["/matters/g-4/edit", { add: ["c-312"] }, 200],
    ["/matters/g-4/edit", { add: ["c-312"] }, 409],
    ["/matters/g-4/edit", { remove: ["c-312"] }, 200],
    ["/matters/g-5/confirm", { title: "Office", items: ["c-340", "c-311"] }, 400],
    ["/matters/g-5/confirm", { title: "Office", items: ["c-340"] }, 200],
    ["/matters/g-5/decline", {}, 409],
    ["/matters/g-9/delete", {}, 204],
    ["/matters/g-9/delete", {}, 404],
    ["/matters/g-4/delete", {}, 204],
    ["/matters/g-4/delete", {}, 409],
    ["/matters", { title: "Again", items: ["c-311", "c-207"] }, 201],
  ]) {
    assert.equal(topicPost(url, JSON.stringify(body))[0], code, `${url} ${JSON.stringify(body)}`);
    agree(url);
  }
  // The engine keeps a deleted topic that had two things or more, and forgets one that had one.
  assert.deepEqual([matterViews["g-4"]?.matter.status, matterViews["g-9"]], ["declined", undefined]);
});

test("no answer of the engine moves a topic on the open list", () => {
  let seed = 11;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const m = (n, title = "") => ({ id: `g-${n}`, title });
  for (let round = 0; round < 300; round++) {
    let board = { suggested: [], yours: [] };
    for (let step = 0; step < 6; step++) {
      const list = { proposed: [], confirmed: [] };
      for (const n of [1, 2, 3, 4, 5, 6, 7].sort(() => any(3) - 1)) if (any(3)) list[any(2) ? "proposed" : "confirmed"].push(m(n, `${step}`));
      const next = place(board, list);
      for (const part of ["suggested", "yours"]) assert.deepEqual(next[part].slice(0, board[part].length).map((x) => x.id), board[part].map((x) => x.id));
      const ids = [...next.suggested, ...next.yours].map((x) => x.id);
      assert.equal(new Set(ids).size, ids.length, "Each topic is there one time.");
      for (const x of [...list.proposed, ...list.confirmed]) assert.equal([...next.suggested, ...next.yours].find((y) => y.id === x.id)?.title, `${step}`, "It has its name of now.");
      board = next;
    }
  }
});
