// Why Iris keeps a mail out, and what the person can do (src/ui/danger.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { danger, differs } = await load("/src/ui/danger.ts");
const mail = (more = {}) => ({ from: { name: "Example Bank", address: "help@bank.example" }, hostile: [], released: [], sender_kind: "stranger", near_copy: null, gone: false, ...more });

/** All parts of a list. */
const parts = (list) => list.reduce((all, x) => all.flatMap((part) => [part, [...part, x]]), [[]]);
const MARKS = ["dmarc", "spoof", "link", "spam", "phishing", "new_mark"];
const CAN = ["dmarc", "spoof", "link"];

test("the words and the step fit the marks, for each set of marks, releases and senders", () => {
  for (const hostile of parts(MARKS)) for (const released of parts(CAN)) for (const sender of ["stranger", "hostile", "copy"]) for (const gone of [false, true]) {
    const copy = sender === "copy";
    const d = danger(mail({ hostile, released, gone, sender_kind: sender === "stranger" ? "stranger" : "hostile", near_copy: copy ? { sender: "p-1", of: "bamk.example" } : null }));
    const left = hostile.filter((m) => !released.includes(m));
    const at = JSON.stringify({ hostile, released, sender, gone });
    assert.equal(d.held, left.length > 0 || sender !== "stranger", at);
    // Each reason has its sentence, and a mail that is not held keeps the sentences of what the person released.
    assert.equal(d.why.length, d.held ? left.length + (sender === "stranger" ? 0 : 1) : released.length, at);
    assert.equal(new Set(d.why).size, d.why.length, at);
    // A release changes something only when it takes the last reason away, and the engine refuses it for a gone mail.
    if (d.step === "release") assert.ok(!gone && sender === "stranger" && left.length && left.every((m) => CAN.includes(m)), at);
    else assert.ok(!d.held || gone || sender !== "stranger" || left.some((m) => !CAN.includes(m)), at);
    if (d.step === "trust") assert.ok(copy && !left.includes("phishing") && !left.includes("spam"), at);
    if (d.step) assert.ok(d.way, at);
    if (!d.held) assert.equal(d.way, "", at);
    assert.equal(!!d.near, copy, at);
  }
});

test("an old engine gives no releases and no kind of the sender", () => {
  const { released: _, sender_kind: __, near_copy: ___, ...old } = mail({ hostile: ["link"] });
  assert.equal(danger(old).step, "release");
  assert.equal(danger({ ...old, hostile: [] }).held, false);
});

test("the words name the domain that did not confirm the mail", () => {
  assert.deepEqual(danger(mail({ hostile: ["dmarc"] })).why, ["Its address can be false: bank.example did not confirm this mail."]);
  assert.deepEqual(danger(mail({ hostile: ["dmarc"], from: { name: "Bank", address: null } })).why, ["Its address can be false: its domain did not confirm this mail."]);
});

test("a look-alike domain says which letters are different", () => {
  assert.equal(differs("northwlnd.example", "northwind.example"), "with “l” in place of “i”");
  assert.equal(differs("rnail.example", "mail.example"), "with “rn” in place of “m”");
  assert.equal(differs("exammple.test", "example.test"), "with “m” added");
  assert.equal(differs("exmple.test", "example.test"), "without “a”");
  assert.equal(differs("shop-secure.example.net", "shop.example.com"), "", "Too much is different to say it in letters.");
  assert.equal(differs("xn--exmple-cua.test", "example.test"), "");
  assert.equal(danger(mail({ sender_kind: "hostile", from: { name: null, address: "pay@northwlnd.example" }, near_copy: { sender: "p-1", of: "northwind.example" } })).near, "You know northwind.example. This mail comes from northwlnd.example, with “l” in place of “i”.");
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
