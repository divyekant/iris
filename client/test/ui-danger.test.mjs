// Why Iris keeps a mail out, and what the person can do (src/ui/danger.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { danger, differs } = await load("/src/ui/danger.ts");
const mail = (more = {}) => ({ from: { name: "Example Bank", address: "help@bank.example" }, holds: [], released: [], near_copy: null, gone: false, ...more });

/** All parts of a list. */
const parts = (list) => list.reduce((all, x) => all.flatMap((part) => [part, [...part, x]]), [[]]);
const HOLDS = ["dmarc", "spoof", "link", "spam", "phishing", "check", "other", "new_mark"];
const CAN = ["dmarc", "spoof", "link"];

test("the words and the steps fit the reasons, for each set of reasons, senders and releases", () => {
  for (const marks of parts(HOLDS)) for (const sender of ["", "sender", "copy"]) for (const released of [[], ["link"]]) for (const [gone, reading] of [[false, false], [true, false], [false, true]]) {
    const copy = sender === "copy";
    const holds = [...marks, ...(sender ? ["sender"] : [])];
    const d = danger(mail({ holds, released, gone, reading, near_copy: copy ? { sender: "p-1", of: "bamk.example" } : null }));
    const at = JSON.stringify({ holds, released, sender, gone, reading });
    // The engine says if it holds the mail. Nothing here can make a held mail look safe.
    assert.equal(d.held, holds.length > 0, at);
    assert.equal(d.waits, holds.length === 1 && holds[0] === "check", at);
    // Each reason has its sentence. The reasons with no name share one. A free mail keeps the sentences of its releases.
    const nameless = holds.filter((h) => ["other", "new_mark"].includes(h)).length;
    assert.equal(d.why.length, d.held ? holds.length - Math.max(0, nameless - 1) : released.length, at);
    assert.equal(new Set(d.why).size, d.why.length, at);
    assert.equal(!!d.near, copy, at);
    // Each step that the engine takes now is there, and no other one: a release for each check, and trust for a look-alike.
    const steps = d.ways.filter((w) => w.step);
    const can = holds.filter((h) => CAN.includes(h));
    assert.deepEqual(steps.map((w) => w.step), [...(copy ? ["trust"] : []), ...(d.waits || (can.length && reading) ? ["look"] : can.length && !gone ? ["release"] : [])], at);
    for (const way of d.ways) assert.equal(!!way.step, !!way.label, at);
    // A step promises to let the mail in only when nothing else holds it.
    for (const way of steps.filter((w) => w.step !== "look")) {
      const rest = holds.some((h) => !(way.step === "trust" ? ["sender"] : CAN).includes(h));
      assert.equal(way.text.endsWith("This mail stays out for its other reasons."), rest, at);
      if (way.step === "release") assert.equal(way.label === "Let it in", !rest, at);
    }
  }
});

test("a release beside another reason names what the person says", () => {
  const says = (...holds) => danger(mail({ holds })).ways[0];
  assert.deepEqual(says("dmarc", "spam"), { text: "If you know that its sender is honest, you can say so. This mail stays out for its other reasons.", step: "release", label: "It is honest" });
  assert.deepEqual(says("spoof", "link", "phishing"), { text: "If you know that its sender and its links are honest, you can say so. This mail stays out for its other reasons.", step: "release", label: "They are honest" });
});

test("the words name the domain that did not confirm the mail", () => {
  assert.deepEqual(danger(mail({ holds: ["dmarc"] })).why, ["Its address can be false: bank.example did not confirm this mail."]);
  assert.deepEqual(danger(mail({ holds: ["dmarc"], from: { name: "Bank", address: null } })).why, ["Its address can be false: its domain did not confirm this mail."]);
});

test("a look-alike domain says which letters are different", () => {
  assert.equal(differs("northwlnd.example", "northwind.example"), "with “l” in place of “i”");
  assert.equal(differs("rnail.example", "mail.example"), "with “rn” in place of “m”");
  assert.equal(differs("exammple.test", "example.test"), "with “m” added");
  assert.equal(differs("exmple.test", "example.test"), "without “a”");
  assert.equal(differs("shop-secure.example.net", "shop.example.com"), "", "Too much is different to say it in letters.");
  assert.equal(differs("xn--exmple-cua.test", "example.test"), "");
  assert.equal(danger(mail({ holds: ["sender"], from: { name: null, address: "pay@northwlnd.example" }, near_copy: { sender: "p-1", of: "northwind.example" } })).near, "You know northwind.example. This mail comes from northwlnd.example, with “l” in place of “i”.");
});

test("the letters that it names turn the known domain into the other one, for 3,000 changed domains", () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const letters = "abil1mno0.é";
  const word = (n) => Array.from({ length: n }, () => [...letters][random([...letters].length)]).join("");
  for (let i = 0; i < 3000; i++) {
    const [head, tail] = [word(random(6)), word(random(6))];
    const [mine, theirs] = [head + word(random(3)) + tail, head + word(random(3)) + tail];
    const said = differs(mine, theirs);
    if (mine === theirs) { assert.equal(said, ""); continue; }
    const [, add] = /^with “(.*)” added$/u.exec(said) ?? [];
    const [, without] = /^without “(.*)”$/u.exec(said) ?? [];
    const [, to, of] = /^with “(.*)” in place of “(.*)”$/u.exec(said) ?? [];
    if (!said) { assert.fail(`${mine} and ${theirs} differ in at most 2 letters.`); }
    const [now, before] = add !== undefined ? [add, ""] : without !== undefined ? ["", without] : [to, of];
    const places = Array.from({ length: theirs.length + 1 }, (_, at) => at).filter((at) => theirs.startsWith(before, at));
    assert.ok(places.some((at) => theirs.slice(0, at) + now + theirs.slice(at + before.length) === mine), `${mine} and ${theirs}: ${said}`);
  }
});
