// The words of a changeset (R2-06, src/review.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const r = await load("/src/review.ts");
const act = (a) => ({ n: 1, revision: 1, verb: "archive", targets: {}, resolved: { messages: [] }, args: {}, why: null, flags: [], hash: null, decision: { state: "in_review" }, ...a });

test("each verb reads as the start of a sentence, with its argument", () => {
  assert.equal(r.verb(act({ verb: "label", args: { label: "Finance" } })), "Add the label “Finance” to");
  assert.equal(r.verb(act({ verb: "unlabel", args: { label: "Old" } })), "Remove the label “Old” from");
  assert.equal(r.verb(act({ verb: "trash" })), "Move to the trash");
  // An argument that is not text shows nothing, never markup or an object.
  assert.equal(r.verb(act({ verb: "label", args: { label: { x: 1 } } })), "Add the label “” to");
});

test("the review shows the newest revision and the open actions of an older one, never a replaced or draft action", () => {
  const c = {
    revision: 2,
    actions: [
      act({ n: 1, decision: { state: "replaced", by: "author" } }),
      act({ n: 2, decision: { state: "denied", by: "engine", reason: "x" } }),
      act({ n: 3, decision: { state: "approved", by: "rule", rule: 1 } }),
      act({ n: 1, revision: 2 }),
      act({ n: 2, revision: 2, decision: { state: "denied", by: "limit", reason: "Too many." } }),
      act({ n: 3, revision: 2, decision: null }),
    ],
  };
  assert.deepEqual(r.shown(c).map((a) => `${a.revision}.${a.n}`), ["1.3", "2.1", "2.2"]);
  assert.deepEqual(r.shown(c).filter(r.waits).map((a) => `${a.revision}.${a.n}`), ["2.1"]);
});

test("a draft, a send and an undo have their verb, and the bulk flag names no count of the action", () => {
  assert.equal(r.verb(act({ verb: "send" })), "Send");
  assert.equal(r.verb(act({ verb: "draft" })), "Write the draft of");
  assert.equal(r.verb(act({ verb: "restore" })), "Undo");
  // Spec 2 section 5.3: the flag can come from the changeset or the author, so a small action can have it.
  assert.doesNotMatch(r.FLAGS.bulk, /^Changes/);
  assert.match(r.FLAGS.bulk, /Part of a change to more than 500 messages/);
});
