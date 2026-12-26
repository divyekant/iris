// The answer to a question (card R5-09, src/ask.svelte.ts): its marks, its cost and its sources.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, mount } from "./mount.mjs";

const fx = await load("/dev/fixtures.ts");
const { parts, cost, thread } = await load("/src/ask.svelte.ts");
const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
const src = (n, id) => ({ n, quote: null, message: { id, thread: "t-1", date: null, from: { name: "Ana" }, subject: "Hi", labels: [] } });

test("a mark with a source is a part, other marks stay as text", () => {
  const s = [src(1, "m-1"), src(2, "m-2")];
  assert.deepEqual(parts("Lunch at noon [1]. Room 4 [2][7] or [12] [1]", s), [
    { text: "Lunch at noon" },
    { source: s[0] },
    { text: ". Room 4" },
    { source: s[1] },
    { text: "[7] or [12]" },
    { source: s[0] },
  ]);
  assert.deepEqual(parts("No source [3].", s), [{ text: "No source [3]." }]);
  assert.deepEqual(parts("", s), []);
});

// A small xorshift generator with a fixed seed, so a failure repeats.
function rng(seed) {
  let x = seed;
  return (n) => {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x % n;
  };
}

test("for any answer, only a mark with a source becomes a link, and no other text changes", () => {
  const PIECES = ["[", "]", "1", "2", "9", "12", "[1]", "[2]", "[3]", "[0]", "[12]", "[999]", "[1000]", "[01]", "[ 1]", "[[1]]", " ", "  ", "\n", "x", ".", "é", "😀", "<b>", "&amp;"];
  const below = rng(0x9e3779b9);
  for (let i = 0; i < 20000; i++) {
    const answer = Array.from({ length: below(16) }, () => PIECES[below(PIECES.length)]).join("");
    const sources = [1, 2, 12].filter(() => below(2)).map((n) => src(n, `m-${n}`));
    const out = parts(answer, sources);
    // The text with each link part written back as its mark, and all white space out,
    // is the answer with all white space out: parts() only trims white space before a mark.
    const back = out.map((p) => ("source" in p ? `[${p.source.n}]` : p.text)).join("");
    assert.equal(back.replace(/\s/g, ""), answer.replace(/\s/g, ""), JSON.stringify(answer));
    for (const p of out) {
      if ("source" in p) assert.ok(sources.includes(p.source), JSON.stringify(answer));
      // No text part holds a mark of a source.
      else for (const m of p.text.matchAll(/\[([1-9]\d{0,2})\]/g)) {
        assert.ok(!sources.some((s) => s.n === Number(m[1])), `${JSON.stringify(answer)}: ${p.text}`);
      }
    }
  }
});

test("the cost is in cents, or in dollars from 1 dollar", () => {
  assert.equal(cost(null), "");
  assert.equal(cost(0), "", "a price of 0 costs nothing, so the view shows no cost");
  assert.equal(cost(1), "less than 0.1 cents");
  assert.equal(cost(4_180), "0.4 cents");
  assert.equal(cost(10_000), "1 cent");
  assert.equal(cost(994_999), "99.5 cents");
  assert.equal(cost(499), "less than 0.1 cents");
  assert.equal(cost(500), "0.1 cents");
  assert.equal(cost(999_499), "99.9 cents");
  assert.equal(cost(999_500), "$1.00");
  assert.equal(cost(12_340_000), "$12.34");
});

test("each item source with a fixed head has the thread and the quote of its mail", () => {
  for (const item of fx.items) {
    for (const source of item.sources) {
      const mail = fx.message(source.message);
      assert.equal(mail.thread, source.thread, `${item.id}: ${source.message}`);
      if (source.quote) assert.ok(mail.text.includes(source.quote), `${item.id}: ${source.quote}`);
    }
  }
  // The flight question gets the departure of the booking item.
  const flight = fx.askAnswer("When does my flight leave?");
  assert.match(flight.answer, /10 December at 11:05/);
  const booking = fx.items.find((i) => i.sources.some((s) => s.message === "m-53500"));
  assert.equal(booking.fields.start.slice(0, 16), "2026-12-10T11:05");
});

test("each source of a fixture answer opens its mail, with the same head and the quote", () => {
  for (const q of ["Q4 numbers?", "When does my flight leave?", "What is the weather?"]) {
    for (const source of fx.askAnswer(q).sources) {
      const mail = fx.answer(`messages/${source.message.id}`);
      assert.ok(mail, `${q}: ${source.message.id}`);
      for (const key of ["id", "thread", "date", "from", "subject", "labels"]) {
        assert.deepEqual(mail[key], source.message[key], `${q}: ${source.message.id} ${key}`);
      }
      if (source.quote) assert.ok(mail.text.includes(source.quote), `${q}: ${source.quote}`);
    }
  }
});
