// The grants inside one job (R4-10, src/start.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, mount } from "./mount.mjs";
const s = await load("/src/start.ts");
const grant = (id, verbs, job = "j-12") => ({ id, name: `g${id}`, effect: "allow", verbs, when: { author: "agent" }, by: "person", added: "2026-11-17", job, line: 1 });
const job = (state = "working") => ({ ...fx.jobs["j-12"], state });

test("grantView: a switch takes only its exact rule; each other grant of the job is its own line; general allows that reach an agent", () => {
  const rules = [
    grant(1, ["trash"]),
    grant(2, ["decline", "close", "defer"]),
    grant(3, ["trash"], "j-1"),
    { ...grant(4, ["archive"]), effect: "review" },
    { ...grant(5, ["trash"]), when: { author: "agent", sender: "@shop.example" } },
    grant(6, ["trash"]),
    { ...grant(7, ["archive"]), job: null, when: { sender_kind: "service" } },
    { ...grant(8, ["read"]), job: null },
    { ...grant(9, ["archive"]), job: null, when: { author: "person" } },
  ];
  assert.deepEqual(s.grantsOf(rules, "j-12").map((r) => r.id), [1, 2, 5, 6]);
  const v = s.grantView(rules, "j-12");
  assert.equal(v.switches.trash?.id, 1);
  assert.equal(v.switches.commitments?.id, 2);
  assert.equal(v.switches.tidy, undefined);
  assert.deepEqual(v.others.map((r) => r.id), [5, 6], "a conditioned grant and a second copy show as their own lines");
  assert.deepEqual(v.general.map((r) => r.id), [7, 8], "no job, and no author or the author agent");
  assert.ok(!s.isSwitch({ ...grant(1, ["trash"]), when: {} }, s.GRANTS[2]), "a rule with no author condition is not the rule of a switch");
  // Each verb of a group is a verb that a rule can allow, and no verb is in two groups.
  const all = s.GRANTS.flatMap((g) => g.verbs);
  assert.equal(new Set(all).size, all.length);
  assert.ok(!all.includes("send"), "no rule can allow a send");
  // A draft switch is a draft rule with recipients = "thread" (decision D3); a draft rule to each address is its own line.
  const replies = s.GRANTS.find((g) => g.key === "replies");
  const draft = { ...grant(30, ["draft"]), when: { author: "agent", recipients: "thread" } };
  assert.ok(s.isSwitch(draft, replies));
  assert.ok(!s.isSwitch(grant(31, ["draft"]), replies), "no recipients condition");
  assert.ok(!s.isSwitch({ ...draft, when: { ...draft.when, sender: "@x.example" } }, replies), "one more condition");
  assert.ok(!s.isSwitch({ ...draft, when: { author: "agent", recipients: "all" } }, replies));
});
