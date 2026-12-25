// The addresses of the new look, and the way from each address of the old look
// (docs/specs/2026-12-25-new-look.md, "Addresses").
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { address, former, parse } = await load("/src/ui/route.ts");
const oldRoute = await load("/src/route.ts");

test("an address of the new look says the place, the list and the page", () => {
  for (const [hash, place, list, page] of [
    ["#/brief", "brief", "", ""],
    ["#/brief/c-4", "brief", "", "c-4"],
    ["#/brief/give/c-4", "brief", "", "give/c-4"],
    ["#/brief/write/t-4", "brief", "", "write/t-4"],
    ["#/find", "find", "", ""],
    ["#/find/todo", "find", "todo", ""],
    ["#/find/todo/c-4", "find", "todo", "c-4"],
    ["#/find/c-4", "find", "", "c-4"],
    ["#/activity/outbox/s-7", "activity", "outbox", "s-7"],
    ["#/settings/rule/new", "settings", "", "rule/new"],
  ]) {
    assert.deepEqual(parse(hash), { place, list, page }, hash);
    assert.equal(address(parse(hash)), hash);
  }
});

test("each address of the old look opens the same thing", () => {
  for (const [from, to] of [
    ["", "#/brief"], ["#/", "#/brief"], ["#/item/c-4", "#/brief/c-4"], ["#/item/c-4/job", "#/brief/give/c-4"], ["#/mail/m-4", "#/brief/m-4"],
    ["#/brief/gate", "#/brief"], ["#/brief/strangers", "#/brief"], ["#/brief/declined", "#/brief/ignored"], ["#/brief/bundle/3", "#/brief/bundle/3"],
    ["#/brief/you_owe", "#/find/todo"], ["#/brief/owed_to_you", "#/find/todo"], ["#/brief/conversations", "#/find/conversations"],
    ["#/brief/signals", "#/find/alerts"], ["#/brief/feed", "#/find/reading"],
    ["#/matters", "#/find/topics"], ["#/matters/g-4", "#/find/topics/g-4"], ["#/ask", "#/find/ask"], ["#/review", "#/brief"],
    ["#/handled", "#/activity/handled"], ["#/history", "#/activity/history"], ["#/outbox", "#/activity/outbox"], ["#/jobs", "#/activity/jobs"], ["#/jobs/j-1", "#/activity/jobs/j-1"],
    ["#/commitments", "#/find/todo"], ["#/conversations", "#/find/conversations"], ["#/feed", "#/find/reading"], ["#/signals", "#/find/alerts"],
    ["#/records", "#/find/records"], ["#/records/receipt", "#/find/records/type/receipt"],
    ["#/rules", "#/settings/rules"], ["#/accounts", "#/settings/accounts"], ["#/measures", "#/settings/measures"], ["#/setup", "#/brief/setup"],
    ["#/write", "#/brief/write"], ["#/write/t-4", "#/brief/write/t-4"], ["#/write/d-9", "#/brief/write/d-9"],
  ]) assert.equal(address(parse(from)), to, from);
});

test("each view of the old look has an address in the new look", () => {
  // The menu of the old look names each of its views.
  const views = [...oldRoute.NAV, ...oldRoute.MORE.flatMap((g) => g.views)].map(([link]) => link);
  assert.ok(views.length > 12);
  for (const link of views) if (link !== "#/brief" && link !== "#/review") assert.notEqual(address(parse(link)), "#/brief", link);
});

test("a text that is no address opens the nearest list and never a page", () => {
  const long = `c-${"9".repeat(19)}`;
  for (const [hash, to] of [
    ["#/%", "#/brief"], ["#/nothing", "#/brief"], ["#/constructor", "#/brief"], ["#/__proto__/x", "#/brief"], ["#/brief/constructor", "#/brief"],
    ["#/find/toString", "#/find"], ["#/find/todo/%3Cscript%3E", "#/find/todo"], ["#/brief/c-0", "#/brief"], [`#/brief/${long}`, "#/brief"],
    ["#/item/c-4/job/x", "#/brief/give/c-4"], ["#/jobs/j-1/x", "#/activity/jobs"], ["#/brief/c-4/x", "#/brief"], ["#/brief/c-4%2Fx", "#/brief"],
    ["#/settings/rule/0", "#/settings"], ["#code=abc", "#/brief"],
  ]) assert.equal(address(parse(hash)), to, hash);
});

test("an address of one thing in the old look comes back to the same thing from the fallback", () => {
  for (const hash of ["#/item/c-4", "#/item/v-4", "#/item/f-4", "#/item/r-4", "#/item/s-4", "#/item/c-4/job", "#/mail/m-4", "#/matters/g-4", "#/jobs/j-4", "#/write/t-4", "#/write/d-4", "#/records/receipt", "#/brief/bundle/3"])
    assert.equal(former(parse(hash)), hash);
});

test("the address of a spot reads back as the same spot", () => {
  // Property: parse(address(parse(x))) === parse(x), for random parts.
  const parts = ["brief", "find", "activity", "settings", "todo", "jobs", "history", "c-4", "g-12", "write", "t-4", "give", "rule", "3", "new", "item", "mail", "", "%", "x/y", "é", "ignored", "records", "bundle", "job"];
  let seed = 7;
  const pick = () => parts[(seed = (seed * 48271) % 2147483647) % parts.length];
  for (let i = 0; i < 5000; i++) {
    const hash = `#/${[pick(), pick(), pick(), pick()].slice(0, 1 + (i % 4)).join("/")}`;
    const spot = parse(hash);
    assert.deepEqual(parse(address(spot)), spot, hash);
  }
});

test("a part that is not built yet leads to the same thing in the old look", () => {
  for (const [from, to] of [
    ["#/brief", "#/brief"], ["#/brief/c-4", "#/item/c-4"], ["#/brief/v-4", "#/item/v-4"], ["#/brief/m-4", "#/mail/m-4"], ["#/brief/give/c-4", "#/item/c-4/job"],
    ["#/find", "#/ask"], ["#/find/topics/g-4", "#/matters/g-4"], ["#/find/todo", "#/commitments"], ["#/activity/jobs/j-1", "#/jobs/j-1"], ["#/activity", "#/handled"],
    ["#/brief/write/t-4", "#/write/t-4"], ["#/brief/write", "#/write"], ["#/brief/ignored", "#/brief/declined"], ["#/settings/rule/new", "#/rules"], ["#/brief/cs-3", "#/review"],
    ["#/brief/r-3", "#/item/r-3"], ["#/brief/d-9", "#/write/d-9"], ["#/activity/history/l-4", "#/history"], ["#/brief/p-2", "#/brief/strangers"], ["#/brief/edit/j-2", "#/jobs/j-2"], ["#/brief/reads/j-2", "#/jobs/j-2"], ["#/brief/suggested/2", "#/rules"], ["#/brief/check", "#/history"], ["#/activity/history/hidden", "#/handled"], ["#/activity/outbox/d-9", "#/outbox"], ["#/activity/d-9", "#/outbox"], ["#/brief/slow", "#/brief"], ["#/activity/job/new", "#/jobs"],
    ["#/find/records/type/receipt", "#/records/receipt"], ["#/settings", "#/accounts"], ["#/brief/setup", "#/setup"], ["#/brief/bundle/3", "#/brief/bundle/3"],
  ]) {
    assert.equal(former(parse(from)), to, from);
    assert.notEqual(to === "#/brief" ? "brief" : oldRoute.parse(to).view, "home", to);
  }
});
