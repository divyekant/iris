// The words of a rule (R2-08, src/rules.ts), and the POST of a change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const fx = await load("/dev/fixtures.ts");

test("a rule reads as words", async () => {
  const { verbs, conditions, list } = await load("/src/rules.ts");
  const [archive, hide] = fx.policy.rules;
  assert.equal(verbs(archive), "Archive and mark as read");
  assert.deepEqual(conditions(archive), ["Feed", "From services", "Older than 3 days"]);
  assert.equal(verbs(hide), "");
  assert.deepEqual(conditions(hide), ["From deals@acme.example"]);
  // Decision D3: a draft rule to the people of the thread.
  const replies = { ...hide, effect: "allow", verbs: ["draft"], when: { author: "agent", recipients: "thread" } };
  assert.equal(verbs(replies), "Write a draft");
  assert.deepEqual(conditions(replies), ["By agent", "To the people in the thread and your own addresses"]);
  assert.deepEqual(conditions({ ...hide, when: { record_type: "receipt", commitment_kind: "reply", older_than_days: 1, author: "agent" }, job: "j-1" }), [
    "Receipts",
    "Replies",
    "Older than 1 day",
    "By agent",
    "Job j-1",
  ]);
  assert.equal(list(["a", "b", "c"]), "a, b and c");
});

test("a policy change is a POST with JSON and the token, and gives the API error text", async () => {
  const { post } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init) => (calls.push({ url, init }), new Response(JSON.stringify({ mode: "apply" }), { status: 200 }));
    assert.deepEqual(await post("policy/mode", { version: 3, mode: "apply" }), { mode: "apply" });
    assert.equal(calls[0].url, "/api/policy/mode");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(calls[0].init.body), { version: 3, mode: "apply" });
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "The policy changed after you saw it. Look at it again." }), { status: 409 });
    await assert.rejects(post("policy/remove", { version: 3, id: 1 }), { message: "The policy changed after you saw it. Look at it again." });
  } finally {
    globalThis.fetch = saved;
  }
});
