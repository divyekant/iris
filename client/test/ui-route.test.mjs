// The addresses of the new look, and the way from each address of the old look
// (docs/specs/2026-12-25-new-look.md, "Addresses").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./render.mjs";

const { address, NAMES, parse, PLACES } = await load("/src/ui/route.ts");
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
    ["#/settings/rule/3", "settings", "", "rule/3"],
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
    ["#/settings/rule/0", "#/settings"], ["#/settings/rule/new", "#/settings"], ["#code=abc", "#/brief"],
  ]) assert.equal(address(parse(hash)), to, hash);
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

test("each list and each page that an address can open has its view", async () => {
  const { LISTS, PAGES } = await load("/src/ui/places.ts");
  const source = readFileSync(new URL("../src/ui/route.ts", import.meta.url), "utf8");
  // Each word of the two patterns of route.ts, alone and with each kind of end that a page has.
  const words = new Set(source.split("const THING")[1].split("const isPlace")[0].match(/[a-z]+/g));
  const ends = ["", "-3", "/3", "/new", "/receipt", ...["t", "d", "c", "v", "j"].map((kind) => `/${kind}-3`)];
  const pages = [...words].flatMap((word) => ends.map((end) => word + end)).filter((page) => parse(`#/find/${page}`).page === page);
  assert.ok(pages.length > 40, String(pages.length));
  // The frame itself opens the first start (`App.svelte`), and `ui-start-page.test.mjs` tests it.
  assert.deepEqual(pages.filter((page) => !PAGES.some(([fits]) => fits.test(page))), ["setup"]);
  const lists = PLACES.flatMap((place) => ["", ...Object.keys(NAMES)].map((list) => parse(`#/${place}/${list}`)).filter((spot) => spot.place === place && !spot.page));
  assert.deepEqual(lists.map((spot) => (spot.list ? `${spot.place}/${spot.list}` : spot.place)).filter((name) => !LISTS[name]), []);
});
