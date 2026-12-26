// The days of the owner: today, the days of Later, and the next midnight (src/act.ts, src/format.ts).
// The browser is west of UTC. The time zone of the owner comes from the engine.
process.env.TZ = "America/Los_Angeles";
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";

const act = await load("/src/act.ts");
const format = await load("/src/format.ts");
const NOW = new Date(2026, 10, 16, 9, 0);

test("the days of Later", () => {
  assert.equal(act.first(NOW), "2026-11-17");
  assert.equal(act.nextWeek(NOW), "2026-11-23", "on a Monday, the Monday a week later");
  assert.equal(act.nextWeek(new Date(2026, 10, 22)), "2026-11-23", "on a Sunday, the next day");
  assert.equal(act.first(new Date(2026, 11, 31)), "2027-01-01");
  // In the time zone of the owner (fixed offsets, so the test knows the day
  // without the code under test): the first day is tomorrow there, Next week
  // is the next Monday there.
  const zones = { "Asia/Tokyo": 9, "Pacific/Kiritimati": 14, "Etc/GMT+12": -12, UTC: 0 };
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  for (let h = 0; h < 24 * 14; h += 0.5) {
    const now = new Date(Date.UTC(2026, 10, 10) + h * 3_600_000);
    for (const [zone, offset] of Object.entries(zones)) {
      const local = now.getTime() + offset * 3_600_000;
      const today = iso(local);
      const at = `${zone} at ${now.toISOString()}`;
      assert.equal(act.today(now, zone), today, at);
      assert.equal(act.first(now, zone), iso(local + 86_400_000), at);
      const week = act.nextWeek(now, zone);
      const ahead = (Date.parse(week) - Date.parse(today)) / 86_400_000;
      assert.ok(new Date(`${week}T12:00:00Z`).getUTCDay() === 1 && ahead >= 1 && ahead <= 7, `${week}: ${at}`);
    }
  }
  // No zone, or a zone that the browser does not know: the zone of the browser.
  const evening = new Date(Date.UTC(2026, 10, 17, 5)); // 21:00 on 16 Nov in Los Angeles.
  assert.equal(act.today(evening), "2026-11-16");
  assert.equal(act.today(evening, "Mars/Olympus"), "2026-11-16");
  assert.equal(act.today(evening, "Asia/Tokyo"), "2026-11-17");
});

test("due words count days in the time zone of the owner", () => {
  // 17:00 UTC on 17 Nov: 18 Nov in Tokyo, 17 Nov in Los Angeles (the browser).
  const now = new Date(Date.UTC(2026, 10, 17, 17));
  assert.equal(format.daysFrom("2026-11-20", now, "Asia/Tokyo"), 2);
  assert.equal(format.daysFrom("2026-11-20", now, null), 3);
  // A due instant: its day in the zone of the owner (01:00 on 18 Nov in Tokyo).
  assert.equal(format.daysFrom("2026-11-17T16:00:00Z", now, "Asia/Tokyo"), 0);
  assert.equal(format.daysFrom("2026-11-17T16:00:00Z", now, "America/Los_Angeles"), 0);
  // The brief renders again at the first midnight: of the owner or of the browser.
  const noon = new Date(Date.UTC(2026, 10, 17, 12)); // 21:00 in Tokyo, 04:00 in Los Angeles.
  assert.equal(format.nextDay(noon, "Asia/Tokyo"), "2026-11-17T15:00:00.000Z");
  assert.equal(format.nextDay(noon, null), "2026-11-18T08:00:00.000Z");
  assert.equal(format.nextDay(now, "Asia/Tokyo"), "2026-11-18T08:00:00.000Z", "the midnight of the browser comes first");
});

test("the next day of the owner starts at its midnight, also on a day with a clock change (issue 890)", () => {
  // Berlin: the clock goes from 02:00 to 03:00 on 29 Mar 2026, and from 03:00 to 02:00 on 25 Oct 2026.
  assert.equal(act.startOfNextDay(new Date("2026-03-29T00:00:00Z"), "Europe/Berlin"), Date.parse("2026-03-29T22:00:00Z"));
  assert.equal(act.startOfNextDay(new Date("2026-10-24T23:00:00Z"), "Europe/Berlin"), Date.parse("2026-10-25T23:00:00Z"));
  assert.equal(act.startOfNextDay(new Date(), null), null);
  assert.equal(act.startOfNextDay(new Date(), "Not/AZone"), null);
  // The brief timer: the midnight of the owner when it comes before the midnight of the browser (Los Angeles).
  assert.equal(format.nextDay(new Date("2026-10-25T08:00:00Z"), "Europe/Berlin"), "2026-10-25T23:00:00.000Z");
  // Property: the result is the first instant of the next day of the owner. Havana and Santiago change the clock at midnight.
  const zones = ["Europe/Berlin", "America/New_York", "Australia/Lord_Howe", "America/St_Johns", "America/Havana", "America/Santiago", "Asia/Kolkata", "UTC"];
  for (const zone of zones) {
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 7_200_000 + 61_000) {
      const now = new Date(t);
      const at = act.startOfNextDay(now, zone);
      const day = act.today(now, zone);
      assert.ok(at > t, `${zone} ${now.toISOString()}`);
      assert.equal(act.today(new Date(at - 1), zone), day, `${zone} ${now.toISOString()}: the day before`);
      assert.notEqual(act.today(new Date(at), zone), day, `${zone} ${now.toISOString()}: the next day`);
    }
  }
});
