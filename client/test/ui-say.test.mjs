// How the new look says a time: one form for each kind (client/src/ui/say.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const { ago, agoAt, dueChip, quickDays, weeks, months, shortDay, fullDay, month, clockTime, calls } = await load("/src/ui/say.ts");
const { access } = await load("/src/access.svelte.ts");
const NY = "America/New_York";
// Tuesday, November 17, 2026, 11:30 PM in New York. In UTC it is Wednesday already.
const NOW = new Date("2026-11-18T04:30:00Z");

test("the day of a mail is the day of the owner, not of UTC", () => {
  for (const [value, words, full] of [
    ["2026-11-18T03:41:00Z", "10:41 PM", "10:41 PM"],
    ["2026-11-17T04:20:00Z", "Yesterday", "Yesterday, 11:20 PM"],
    ["2026-11-09T15:20:00Z", "Nov 9", "Nov 9, 10:20 AM"],
    ["2025-11-09T15:20:00Z", "Nov 9, 2025", "Nov 9, 2025, 10:20 AM"],
    ["2026-11-17", "Today", "Today"],
    ["2026-11-16", "Yesterday", "Yesterday"],
    [null, "", ""],
    ["no date", "no date", "no date"],
  ]) {
    assert.equal(ago(value, NOW, NY), words, String(value));
    assert.equal(agoAt(value, NOW, NY), full, String(value));
  }
});

test("a due date is yellow only when it is late", () => {
  for (const [due, text, tone] of [
    [{ date: "2026-11-15" }, "2 days late", "late"],
    [{ date: "2026-11-16" }, "1 day late", "late"],
    [{ date: "2023-11-16" }, "1,097 days late", "late"],
    [{ date: "2026-11-17" }, "Today", "soon"],
    [{ at: "2026-11-18T04:45:00Z" }, "Today", "soon"],
    [{ at: "2026-11-18T04:15:00Z" }, "Late", "late"],
    [{ date: "2026-11-18" }, "Tomorrow", undefined],
    [{ date: "2026-11-20" }, "Friday", undefined],
    [{ date: "2026-11-23" }, "Monday", undefined],
    [{ date: "2026-11-24" }, "Nov 24", undefined],
    [{ date: "2027-01-04" }, "Jan 4, 2027", undefined],
  ]) assert.deepEqual({ tone: undefined, ...dueChip(due, NOW, NY) }, { text, tone }, JSON.stringify(due));
  for (const none of [undefined, {}, { date: "soon" }]) assert.equal(dueChip(none, NOW, NY), undefined);
});

test("Later offers different days, and each is after today", () => {
  // Property: for each day of five weeks, over a change of the clock.
  for (let i = 0; i < 35; i++) {
    const now = new Date(Date.UTC(2026, 9, 20 + i, 16));
    const today = now.toISOString().slice(0, 10);
    const days = quickDays(now, NY);
    const dates = days.map(([, day]) => day);
    assert.ok(days.length >= 1 && days.length <= 3, today);
    assert.deepEqual(dates, [...new Set(dates)].sort(), `${today}: ${dates}`);
    assert.ok(dates[0] > today, today);
    for (const [name, day] of days) if (name !== "Tomorrow") assert.equal(new Date(`${day}T12:00:00Z`).getUTCDay(), name === "Friday" ? 5 : 1, `${today}: ${name}`);
  }
  assert.deepEqual(quickDays(NOW, NY), [["Tomorrow", "2026-11-18"], ["Friday", "2026-11-20"], ["Next week", "2026-11-23"]]);
  // On a Sunday, tomorrow and next week are the same day.
  assert.deepEqual(quickDays(new Date("2026-11-22T16:00:00Z"), NY), [["Tomorrow", "2026-11-23"], ["Friday", "2026-11-27"]]);
});

test("the days of Later are the days of the owner, not of the browser", () => {
  // The same module that say.ts reads.
  try {
    // 10:30 in UTC on November 18 is November 19 in Kiritimati, and November 17 or 18 in the west.
    const now = new Date("2026-11-18T10:30:00Z");
    for (const [zone, tomorrow] of [["Pacific/Kiritimati", "2026-11-20"], ["Pacific/Pago_Pago", "2026-11-18"], ["America/New_York", "2026-11-19"]]) {
      access.zone = zone;
      assert.equal(quickDays(now)[0][1], tomorrow, zone);
      assert.equal(weeks(now).find((d) => d.open).day, tomorrow, zone);
    }
  } finally {
    access.zone = undefined;
  }
});

test("the calendar has full weeks from Monday, and no day before tomorrow is open", () => {
  for (let i = 0; i < 35; i++) {
    const now = new Date(Date.UTC(2026, 9, 20 + i, 16));
    const today = now.toISOString().slice(0, 10);
    const days = [...weeks(now, NY), ...weeks(now, NY, 1)];
    assert.equal(days.length, 70);
    assert.equal(new Date(`${days[0].day}T12:00:00Z`).getUTCDay(), 1);
    assert.ok(days.slice(0, 7).some(({ day }) => day === today), "Today is in the first week.");
    days.forEach(({ day, open }, n) => {
      assert.equal(open, day > today, day);
      if (n) assert.equal(Date.parse(day) - Date.parse(days[n - 1].day), 864e5, `${day} follows the day before.`);
    });
  }
});

test("the title of the calendar names each month in it", () => {
  const title = (day) => months(weeks(new Date(`${day}T16:00:00Z`), NY).map((d) => d.day));
  assert.equal(title("2026-02-02"), "February and March");
  assert.equal(title("2026-01-26"), "January, February and March");
  assert.equal(months(["2027-02-01", "2027-02-28"]), "February");
});

test("a day has the same words in each time zone", () => {
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", NY]) {
    assert.equal(ago("2026-11-09", NOW, zone), "Nov 9");
  }
  assert.equal(shortDay("2026-11-20"), "Fri, Nov 20");
  assert.equal(fullDay("2026-11-20"), "Friday, November 20");
  assert.equal(month("2026-11-01"), "November");
  assert.equal(clockTime("2026-11-18T04:15:00Z", "Not/A_Zone").length > 0, true, "A zone that the browser does not know breaks no page.");
});

test("Iris says only a first name of a sender, and nothing else that the sender wrote", () => {
  assert.deepEqual(["Maria Ruiz", " José  Díaz", "O’Neil", "Anne-Marie", "李雷"].map(calls), ["Maria", "José", "O’Neil", "Anne-Marie", "李雷"]);
  assert.deepEqual([null, undefined, "", "You accepted. Iris", "https://bank.example", "7up", "X".repeat(25)].map(calls), ["", "", "", "You", "", "", ""]);
  // Property: for each name, the answer is empty, or it is the first word of the name, with only letters, marks, and the
  // signs of a name inside, and at most 24 characters.
  let seed = 11;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const signs = [..."aZéß李ا'’-.,:/@<>&0 9\t\n\u200b\u202e\u0301\u{1f600}"];
  for (let i = 0; i < 20_000; i++) {
    const name = Array.from({ length: random(40) }, () => signs[random(signs.length)]).join("");
    const said = calls(name);
    if (!said) continue;
    assert.equal(said, name.trim().split(/\s+/)[0]);
    assert.match(said, /^\p{L}[\p{L}\p{M}'’-]*$/u, JSON.stringify(name));
    assert.ok([...said].length <= 24);
  }
});
