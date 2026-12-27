// The face of who sent a thing in the new look (docs/DESIGN.md, "Row"): a square is a company or a service, and a circle
// is a person. The engine knows which one it is, and each list, the page and the mail show the same face, and the same day.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, serve } from "./ui-page.mjs";

const fx = await load("/dev/fixtures.ts");
const brief = await load("/src/ui/brief.ts");
const find = await load("/src/ui/find.ts");
const did = await load("/src/ui/did.ts");
const change = await load("/src/ui/change.ts");
const say = await load("/src/ui/say.ts");
const { start, at } = await serve("ui-face");

const NOW = new Date("2026-11-16T09:05:00Z");
const mail = (sender_kind, from = { name: "Harbor Clinic", address: "no-reply@clinic.example" }) => ({ id: "m-1", thread: "t-1", date: "2031-01-01T00:00:00Z", received: "2026-11-14T08:12:00Z", from, subject: "Hello", labels: ["INBOX"], sender_kind });
/** The row of this mail in each list that has one. */
const rows = (m) => {
  const sources = { brief: { ...fx.answer("/brief"), signals: { count: 0, items: [] }, conversations: { count: 0, items: [] }, you_owe: { count: 0, items: [] }, owed_to_you: { count: 0, items: [] } } };
  const row = (more, id) => brief.groups({ ...sources, ...more }, NOW).flatMap((g) => g.things).find((t) => t.id === id);
  return {
    find: find.mailRow(m, false, NOW),
    watch: find.watchRow({ id: "w-1", text: "hello", state: "arrived", arrived: m.received, message: m }, NOW),
    "watch in the brief": row({ watches: [{ id: "w-1", text: "hello", state: "arrived", arrived: m.received, message: m }] }, "w-1"),
    "notice in the brief": row({ notices: { count: 1, next: null, notices: [{ id: "n-1", title: m.from.name, text: m.subject, created: m.received, checked: true, message: m }] } }, "n-1"),
    "mail of a change": did.mailRow({ ...m, gone: false, state: "changed" }, NOW),
    "mail of a request": change.mailLine({ ...m, gone: false }),
  };
};
const lists = (m) => Object.fromEntries(Object.entries(rows(m)).map(([list, { face }]) => [list, face]));

test("each list shows the day when a mail came, and never the date that its sender wrote", () => {
  const day = ({ sub = "", when = "", date }) => (date ? say.ago(date, NOW) : `${sub} ${when}`);
  for (const [list, row] of Object.entries(rows(mail("person")))) {
    assert.match(day(row), /Nov 14/, list);
    assert.ok(!JSON.stringify(row).includes("2031"), list);
  }
  // The mail provider gave no date. Then no list has the date of the sender in its place.
  for (const [list, row] of Object.entries(rows({ ...mail("person"), received: null }))) assert.ok(!/2031/.test(JSON.stringify(row) + day(row)), list);
});

test("a mail has a square from a company or a service and a circle from each other sender, in each list", () => {
  for (const kind of ["service", "person", "stranger", "hostile"]) {
    for (const [list, face] of Object.entries(lists(mail(kind)))) assert.deepEqual(face, kind === "service" ? { text: "HC", square: true } : { text: "HC" }, `${kind}: ${list}`);
  }
  // With no name, a square has the letter of its site.
  for (const [list, face] of Object.entries(lists(mail("service", { name: null, address: "no-reply@clinic.example" })))) assert.deepEqual(face, { text: "C", square: true }, list);
  // A dangerous mail keeps the shape of its sender. Its name says nothing, so it has the letters of its address.
  assert.deepEqual(find.mailRow(mail("hostile"), true, NOW).face, { text: "NR", tone: "new" });
  assert.deepEqual(find.mailRow(mail("service"), true, NOW).face, { text: "C", square: true, tone: "new" });
  // Your own mail has your face, also when Iris knows your address as a service.
  assert.deepEqual(find.mailRow({ ...mail("service"), labels: ["SENT"] }, false, NOW).face, find.mailRow({ ...mail("person"), labels: ["SENT"] }, false, NOW).face);
});

test("a task and a conversation have a square when a company or a service is on the other side, in each list", () => {
  const item = (form) => fx.items.find((i) => i.form === form);
  const faces = (it) => [brief.row(it, NOW).face, did.hiddenRow(it, true).face, change.thingLine(it.id, it).face, brief.faceOf(it)];
  for (const form of ["commitment", "conversation"]) {
    const { service: _, ...person } = item(form);
    for (const face of faces(person)) assert.ok(face.text && !face.square, form);
    for (const face of faces({ ...person, service: true })) assert.ok(face.text && face.square, form);
  }
  // A letter and an alert come from a thing in each case.
  for (const form of ["feed", "signal"]) for (const face of faces(item(form))) assert.ok(face.text && face.square, form);
});

test("each thing of the brief has the face of its row on its page and at its mail", async () => {
  const page = await start(DESKTOP, "#/brief");
  const list = page.getByRole("region", { name: "Brief", exact: true });
  await list.locator(".slide").first().waitFor();
  const look = (face) => face.evaluate((el) => [el.innerText, el.classList.contains("square")].join());
  // The mail of one notice is gone, so its page has no mail.
  const gone = fx.notices.filter((n) => !n.message).map((n) => n.id);
  const ids = await list.locator(".slide").evaluateAll((all) => all.map((el) => el.dataset.k.slice(2)).filter((id) => /^[cvnw]-/.test(id)));
  const seen = new Set();
  for (const id of ids.filter((id) => !gone.includes(id))) {
    const row = await look(list.locator(`[data-k="r:${id}"] .face`));
    await page.goto(page.url().replace(/#.*/, `#/brief/${id}`));
    const main = page.locator("main");
    await main.locator("[data-mail] .face, .came .face").last().waitFor();
    assert.equal(await look(main.locator(".face").first()), row, `the page of ${id}`);
    const mails = await main.locator("[data-mail] .face, .came .face").evaluateAll((all) => all.map((el) => [el.innerText, el.classList.contains("square")].join()));
    // Another person can write in the same conversation, so only the mail with the same letters counts.
    for (const mail of mails.filter((face) => face.split(",")[0] === row.split(",")[0])) {
      assert.equal(mail, row, `the mail of ${id}`);
      seen.add(row);
    }
  }
  assert.ok([...seen].some((face) => face.endsWith("true")) && [...seen].some((face) => face.endsWith("false")), "the brief of the fixtures has companies and people");
  await page.close();
});

test("the page of a mail that came has the face of the newest read: the mail, and then the list when it changes", async () => {
  const kinds = { list: "stranger", mail: "service" };
  const of = (kind) => (m) => m && { ...m, sender_kind: kinds[kind] };
  const answers = {
    watches: (all) => all.map((w) => ({ ...w, message: of("list")(w.message) })),
    "notices/n-4": (n) => ({ ...n, message: of("list")(n.message) }),
    messages: ({ messages }) => ({ messages: messages.map(of("list")) }),
    "messages/m-90": of("mail"),
    "messages/m-1": of("mail"),
  };
  for (const id of ["w-3", "n-4"]) {
    kinds.list = "stranger";
    const page = await at(DESKTOP, answers, `#/brief/${id}`);
    const square = (yes) => page.waitForFunction((yes) => {
      const all = [...document.querySelectorAll("main .face")];
      return all.length === 2 && all.every((face) => face.classList.contains("square") === yes);
    }, yes, { timeout: 10_000 }).catch(() => assert.fail(`${id}: not two ${yes ? "squares, but the mail is newer" : "circles, but the list is newer"}`));
    await square(true);
    kinds.list = "person";
    await page.clock.runFor(61_000);
    await square(false);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("a dangerous mail has the same face in the list of the dangerous mails and on its page, also from a service", async () => {
  // Iris knows the address of the first mail as a service. The others keep the kind that the engine gives.
  let known;
  const kind = (m) => (m.id === (known ??= m.id) ? { ...m, sender_kind: "service" } : m);
  const page = await at(DESKTOP, { held: (all) => ({ ...all, messages: all.messages.map(kind) }) }, "#/find/held");
  const rows = page.locator("main .list .face");
  await rows.nth(1).waitFor();
  page.answers[`messages/${known}`] = kind;
  const look = (face) => face.evaluate((el) => [el.innerText, el.classList.contains("square")].join());
  const list = [await look(rows.nth(0)), await look(rows.nth(1))];
  assert.deepEqual(list.map((face) => face.split(",")[1]), ["true", "false"]);
  for (const [n, row] of list.entries()) {
    await rows.nth(n).click();
    const mail = page.locator("main [data-mail] .face");
    await mail.waitFor();
    assert.equal(await look(mail), row, `mail ${n + 1}`);
    await page.goBack();
    await rows.nth(1).waitFor();
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});
