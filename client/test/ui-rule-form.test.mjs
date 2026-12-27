// Add a rule and edit a rule in the page (docs/specs/2026-12-27-write-a-rule-in-the-page.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./render.mjs";
import { DESKTOP, held, misfits, PHONE } from "./ui-page.mjs";
import { policy, settings } from "./ui-settings.mjs";
import * as fixtures from "../dev/fixtures.ts";

const f = await load("/src/ui/rule-form.ts");
const words = await load("/src/ui/rules.ts");
const start = await settings("ui-rule-form");
const pane = (page, name) => page.locator(".pane").getByRole("button", { name, exact: true });
const path = (page) => new URL(page.url()).hash;
const rule = (more) => ({ id: 20, name: "A rule", effect: "allow", verbs: ["archive"], when: { sender: "a@b.example" }, by: "person", added: "2026-11-10", job: null, line: 0, ...more });
const form = (more) => ({ ...f.NEW, ...more });

const FORMS = { form: ["commitment", "conversation", "record", "feed", "signal", "poll"], record_type: ["receipt", "booking", "statement", "ticket", "contract", "event", "other", "coupon"], commitment_kind: ["task", "reply", "payment", "invitation", "decision", "dare"] };
const VALUES = { ...FORMS, sender: ["a@b.example", "@b.example"], sender_kind: ["self", "person", "service", "stranger", "hostile", "robot"], label: ["Bills", " Bills "], older_than_days: [0, 3, 400], author: ["person", "agent", "triage", "local", "ghost"], recipients: ["thread"], size: [5] };

test("the form keeps each fact of a rule that the person does not change", () => {
  // Each pair of conditions, with values of a later engine too.
  const all = Object.entries(VALUES).flatMap(([key, values]) => values.map((value) => [key, value]));
  const rules = all.flatMap(([a, x]) => all.map(([b, y]) => rule({ when: { [a]: x, [b]: y } })));
  for (const one of [...fixtures.policy.rules, ...rules]) {
    const fields = f.fill(one);
    assert.ok(f.has(one, f.body(fields, one)), JSON.stringify([one.when, f.body(fields, one).when]));
    // A new name changes only the name, and another verb only the verbs.
    assert.deepEqual(f.body({ ...fields, name: "Other" }, one), { ...f.body(fields, one), name: "Other" });
    if (one.effect === "allow") assert.deepEqual(f.body({ ...fields, name: "N", verbs: ["read"] }, one).when, f.body(fields, one).when);
  }
});

test("what the person changes goes, and nothing beside it", () => {
  const when = (more, base) => f.body({ ...f.fill(base), ...more }, base).when;
  const news = rule({ when: { sender_kind: "service", form: "record", record_type: "receipt", label: "Bills", author: "triage", older_than_days: 3, size: 5 } });
  const { form: _f, record_type: _r, ...rest } = news.when;
  assert.deepEqual(when({ what: "feed", type: "" }, news), { ...rest, form: "feed" });
  // The line `form` of the file is still true, so it stays (issue 1471).
  assert.deepEqual(when({ type: "ticket" }, news), { ...rest, form: "record", record_type: "ticket" });
  assert.deepEqual(when({ type: "ticket" }, rule({ when: { record_type: "receipt" } })), { record_type: "ticket" });
  assert.deepEqual(when({ what: "commitment", type: "task" }, news), { ...rest, commitment_kind: "task" });
  assert.deepEqual(when({ who: "one", sender: " Shop.Example " }, news), { sender: "@shop.example", form: "record", record_type: "receipt", label: "Bills", author: "triage", older_than_days: 3, size: 5 });
  assert.deepEqual(when({ who: "", label: " ", author: "", days: "" }, news), { form: "record", record_type: "receipt", size: 5 });
  // The engine refuses an author at a rule about the brief.
  assert.equal(when({ does: "hide" }, news).author, undefined);
  assert.equal("verbs" in f.body({ ...f.fill(news), does: "hide" }, news), false);
  // One sender and a kind: the kind stays while the rule is about one sender.
  const both = rule({ when: { sender: "a@b.example", sender_kind: "hostile" } });
  assert.deepEqual(when({ sender: "c@b.example" }, both), { sender: "c@b.example", sender_kind: "hostile" });
  assert.deepEqual(when({ who: "person" }, both), { sender_kind: "person" });
});

test("the form says what is missing, and lets nothing through that the engine refuses", () => {
  const says = (more, base) => f.lacks(form({ does: "hide", who: "person", ...more }), base)?.[0];
  assert.equal(says({}), undefined);
  assert.equal(says({ who: "" }), "who");
  assert.equal(says({ who: "", label: "x" }), undefined);
  // Who asks says nothing about the mail, so such a rule would be about each mail.
  assert.equal(says({ who: "", does: "allow", verbs: ["read"], author: "agent" }), "who");
  assert.equal(says({ does: "" }), "does");
  assert.equal(says({ does: "deny" }), "verbs");
  for (const sender of ["", "a b.example", "a@b@c.example", "example", "@", "a@", "https://b.example x"]) assert.equal(says({ who: "one", sender }), "sender", sender);
  for (const sender of ["b.example", "@b.example", "A@B.example "]) assert.equal(says({ who: "one", sender }), undefined, sender);
  for (const days of ["0", "-1", "1.5", "x", "123456"]) assert.equal(says({ days }), "days", days);
  // The permission of a job names only who asks.
  const grant = rule({ job: "j-1", when: { author: "agent" } });
  assert.deepEqual([f.lacks(f.fill(grant), grant), f.lacks({ ...f.fill(grant), author: "" }, grant)?.[0]], [undefined, "who"]);
  // What the file has already is right.
  const odd = rule({ when: { sender: "@localhost", older_than_days: 0 } });
  assert.equal(f.lacks(f.fill(odd), odd), undefined);
});

test("a rule with no name of its own has its sentence as the name, on one line", () => {
  assert.equal(f.shown(form({ does: "allow", verbs: ["archive"], what: "feed" })).name, "Archive: news");
  const one = rule({ name: "Hide in the brief: news", effect: "hide", verbs: [], when: { form: "feed" } });
  assert.equal(f.body({ ...f.fill(one), what: "signal" }, one).name, "Hide in the brief: alerts");
  assert.equal(f.body({ ...f.fill({ ...one, name: "Mine" }), what: "signal" }, one).name, "Mine");
  assert.doesNotMatch(f.shown(form({ does: "hide", label: "a\u0001\nb" })).name, /\p{Cc}/u);
});

/** An engine that keeps the rules. */
function engine(more = {}) {
  const it = { now: policy({ version: 3, next_id: 30, rules: [rule(), rule({ id: 21, name: "Another", when: { form: "feed" } })], proposals: [], ...more }) };
  const save = (rules) => (it.now = { ...it.now, version: it.now.version + 1, rules });
  it.add = ({ rule: r }) => save([...it.now.rules, rule({ id: 30, ...r, verbs: r.verbs ?? [] })]);
  it.edit = ({ id, rule: r }) => save(it.now.rules.map((x) => (x.id === id ? { ...x, ...r, verbs: r.verbs ?? [] } : x)));
  it.save = save;
  it.api = { policy: () => it.now, "POST policy/add": (b) => it.add(b), "POST policy/edit": (b) => it.edit(b) };
  return it;
}
const pickOf = (page, label, value) => page.getByLabel(label, { exact: true }).selectOption({ label: value });

test("a new rule: the sentence is the same before and after the press", async () => {
  const it = engine();
  const page = await start(DESKTOP, "#/settings/rules", it.api);
  await pane(page, "Add a rule").click();
  await page.getByRole("heading", { name: "Add a rule" }).waitFor();
  // A press with nothing in it says what is missing, and sends nothing.
  await pane(page, "Add the rule").click({ force: true });
  await page.getByRole("alert").getByText("Say which mail the rule is about.").waitFor();
  await pickOf(page, "Mail from", "One sender");
  await page.getByLabel("The sender").fill("Shop.example");
  await pickOf(page, "What it is", "Receipts and files");
  await pickOf(page, "Which ones", "Receipts");
  await page.getByLabel("Older than (days)").fill("7");
  await page.getByText("Do it by itself").click();
  await page.getByRole("checkbox", { name: "Archive" }).click();
  await page.getByRole("checkbox", { name: "Mark as read" }).click();
  const says = "Archive and mark as read: receipts from @shop.example that are older than 7 days, if the mail has nothing else.";
  await page.getByText(says).waitFor();
  assert.deepEqual(page.sent, []);
  // What you typed stays while you look at another page.
  await pane(page, "Your rules").click();
  await pane(page, "Add a rule").click();
  await page.getByText(says).waitFor();
  await pane(page, "Add the rule").click();
  await page.getByText("You added this rule").waitFor();
  await page.getByText("Iris follows it from now on.").waitFor();
  await page.getByText(says).waitFor();
  assert.equal(path(page), "#/settings/rule/30");
  assert.deepEqual(page.sent, [["policy/add", { version: 3, rule: { name: says.slice(0, says.indexOf(", if")), effect: "allow", verbs: ["archive", "read"], when: { sender: "@shop.example", record_type: "receipt", older_than_days: 7 } } }]]);
  // The way back goes to the rules, and a new form is empty.
  await pane(page, "Your rules").click();
  await pane(page, "Add a rule").click();
  await page.getByText("Say which mail the rule is about.").waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an edit sends the whole rule one time, and Cancel sends nothing", async () => {
  const it = engine();
  const answer = Promise.withResolvers();
  it.api["POST policy/edit"] = async (b) => (await held(answer.promise), it.edit(b));
  const page = await start(DESKTOP, "#/settings/rule/20", it.api);
  const edit = async () => (await pane(page, "More").click(), await page.getByRole("menuitem", { name: "Edit this rule" }).or(pane(page, "Edit this rule")).first().click());
  await edit();
  assert.equal(await page.getByLabel("The sender").inputValue(), "a@b.example");
  await page.getByText("Never do it").click();
  await pane(page, "Cancel").click();
  await page.getByText("Archive: mail from a@b.example.").waitFor();
  await edit();
  assert.equal(await page.getByRole("radio", { name: /Do it by itself/ }).isChecked(), true);
  await page.getByText("Never do it").click();
  await pane(page, "Save the rule").click();
  await pane(page, "Iris saves it").click({ force: true });
  assert.equal(await page.getByRole("radio", { name: /Hide it/ }).isDisabled(), true);
  for (const list of ["Mail from", "What it is"]) assert.equal(await page.getByLabel(list, { exact: true }).isDisabled(), true, list);
  answer.resolve();
  await page.getByText("You changed this rule").waitFor();
  assert.deepEqual(page.sent, [["policy/edit", { version: 3, id: 20, rule: { name: "A rule", effect: "deny", verbs: ["archive"], when: { sender: "a@b.example" } } }]]);
  assert.equal(path(page), "#/settings/rule/20");
  // A save with no change sends nothing.
  await edit();
  await pane(page, "Save the rule").click();
  await page.getByText("Iris never does this").waitFor();
  assert.equal(page.sent.length, 1);
  await page.close();
});

test("a rule that changed or went away: what you typed stays, and you decide", async () => {
  const it = engine();
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/rule/20/edit", it.api);
  await page.getByText("Never do it").click();
  const [first, second] = [rule({ name: "New name", when: { sender: "c@d.example" } }), it.now.rules[1]];
  it.api["POST policy/edit"] = () => [409, { error: "The policy changed after you saw it. Look at it again." }];
  it.save([first, second]);
  await pane(page, "Save the rule").click();
  await page.getByText("The policy changed after you saw it. Look at it again.").waitFor();
  await page.getByText("Now it has the name “New name”, and it says: Archive: mail from c@d.example.").waitFor();
  // No save over a rule that you did not look at.
  assert.equal(await pane(page, "Save the rule").count(), 0);
  await pane(page, "Keep what I wrote").click();
  it.api["POST policy/edit"] = (b) => it.edit(b);
  assert.equal(await page.getByRole("radio", { name: /Never do it/ }).isChecked(), true);
  // Somebody removed it: it can be a new rule.
  it.save([second]);
  await page.clock.fastForward(11_000);
  await page.getByText("This rule is not there any more").waitFor();
  await pane(page, "Add it as a new rule").click();
  await page.getByText("You added this rule").waitFor();
  assert.deepEqual(page.sent.at(-1), ["policy/add", { version: 5, rule: { name: "A rule", effect: "deny", verbs: ["archive"], when: { sender: "a@b.example" } } }]);
  await page.close();
});

test("a rule that changed takes the place of a form with nothing typed, and of no other form", async () => {
  // Each text means the same rule as before, so only the text says that the person typed.
  const typed = { "The sender": "A@B.example", "Older than (days)": "07", "Only with the label": "Bills ", Name: " A rule" };
  for (const [field, text] of [["", ""], ...Object.entries(typed)]) {
    const old = rule({ when: { sender: "a@b.example", older_than_days: 7, label: "Bills" } });
    const it = engine({ rules: [old] });
    const page = await start({ ...DESKTOP, clock: true }, "#/settings/rule/20/edit", it.api);
    await page.getByLabel("The sender").waitFor();
    if (field) await page.getByLabel(field, { exact: true }).fill(text);
    it.save([rule({ ...old, effect: "deny" })]);
    await page.clock.fastForward(11_000);
    if (field) await page.getByText("Somebody changed this rule a moment ago").waitFor();
    else await page.getByRole("radio", { name: /Never do it/, checked: true }).waitFor();
    if (field) assert.equal(await page.getByLabel(field, { exact: true }).inputValue(), text);
    else assert.equal(await page.getByText("Somebody changed this rule").count(), 0);
    await page.close();
  }
});

test("the permission of a job never becomes a rule for each job", async () => {
  const mine = rule({ job: "j-5", when: { author: "agent" }, verbs: ["archive"] });
  const it = engine({ rules: [mine] });
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/rule/20/edit", it.api);
  await page.getByText("Archive: mail when a job asks for it. Only in the job j-5.").waitFor();
  // A job has no part in the brief.
  assert.equal(await page.getByRole("radio").count(), 3);
  await pane(page, "More changes").click();
  assert.equal(await page.getByRole("checkbox", { name: "Write a draft" }).count(), 0, "Its own page allows drafts, and only to its conversation.");
  await page.getByRole("checkbox", { name: "Mark as read" }).click();
  it.save([]);
  await page.clock.fastForward(11_000);
  await page.getByText("This rule ended with its job").waitFor();
  assert.deepEqual([await pane(page, "Add it as a new rule").count(), await pane(page, "Save the rule").count(), await pane(page, "Cancel").count()], [0, 0, 1]);
  await page.close();
});

test("a rule that is there already has a way to it, and a refusal keeps the form", async () => {
  const it = engine();
  it.api["POST policy/add"] = () => [409, { error: "Rule 21 does the same already.", rule: 21 }];
  const page = await start(DESKTOP, "#/settings/rule/new", it.api);
  await pickOf(page, "What it is", "News");
  await page.getByText("Hide it in the brief").click();
  await pane(page, "Add the rule").click();
  await page.getByText("You have this rule already.").waitFor();
  it.api["POST policy/add"] = () => [400, { error: "the name must be one line of text" }];
  await pane(page, "Add the rule").click();
  await page.getByText("the name must be one line of text").waitFor();
  await page.getByText("Hide in the brief: news.").waitFor();
  it.api["POST policy/add"] = () => [409, { error: "Rule 21 does the same already.", rule: 21 }];
  await pane(page, "Add the rule").click();
  await page.getByText("Look at it", { exact: true }).click();
  await page.getByRole("heading", { name: "Another" }).waitFor();
  await page.close();
});

test("a lost answer: the page finds the rule, or says that it does not know", async () => {
  for (const hash of ["rule/new", "rule/20/edit"]) {
    const it = engine();
    const page = await start(DESKTOP, `#/settings/${hash}`, it.api);
    for (const call of ["add", "edit"]) it.api[`POST policy/${call}`] = () => "lost";
    await pickOf(page, "Mail from", "People that you know");
    await page.getByText("Ask first").click();
    if (hash === "rule/new") await page.getByRole("checkbox", { name: "Archive" }).click();
    const press = pane(page, hash === "rule/new" ? "Add the rule" : "Save the rule");
    await press.click();
    await page.getByText("Iris does not know if it saved the rule.").waitFor();
    // Now the engine has it, and only the answer goes away.
    for (const call of ["add", "edit"]) it.api[`POST policy/${call}`] = (b) => (it[call](b), "lost");
    await press.click();
    await page.getByText("Iris has this rule now").waitFor();
    assert.equal(path(page), `#/settings/rule/${hash === "rule/new" ? 30 : 20}`);
    await page.close();
  }
});

test("a rule about each mail says so, and no text says that a rule counts before it does", async () => {
  const it = engine({ mode: "observe" });
  const page = await start(DESKTOP, "#/settings/rule/new", it.api);
  await page.getByLabel("Older than (days)").fill("30");
  await page.getByText("Do it by itself").click();
  await page.getByRole("checkbox", { name: "Archive" }).click();
  await page.getByText("This rule is about all your mail").waitFor();
  await page.getByText("Iris follows it after you let Iris follow your rules.").waitFor();
  await pane(page, "Add the rule").click();
  await page.getByText("You added this rule").waitFor();
  await page.getByText("Iris follows it after you let Iris follow your rules.").waitFor();
  await page.close();
});

test("while the file waits for a yes, nobody can add or edit a rule", async () => {
  const it = engine({ file: { state: "missing" } });
  const page = await start(DESKTOP, "#/settings/rules", it.api);
  await pane(page, "Write the file again").waitFor();
  assert.equal(await pane(page, "Add a rule").count(), 0);
  await page.goto(page.url().replace(/#.*/, "#/settings/rule/new"));
  await pickOf(page, "What it is", "News");
  await page.getByText("Hide it in the brief").click();
  await pane(page, "Add the rule").click({ force: true });
  assert.deepEqual(page.sent, []);
  await page.close();
});

test("the form fits a small phone", async () => {
  const long = "a-very-long-name-that-has-no-space-in-it-and-goes-on-and-on@a-company-with-a-long-name.example";
  const it = engine({ rules: [rule({ name: long, when: { sender: long, label: long, author: "agent", record_type: "receipt" }, verbs: Object.keys(words.VERBS) })] });
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }])
    for (const hash of ["rule/new", "rule/20/edit"]) {
      const page = await start({ ...PHONE, viewport }, `#/settings/${hash}`, it.api);
      await page.getByLabel("Mail from").waitFor();
      assert.deepEqual(await misfits(page), [], `${viewport.width} ${hash}`);
      await page.close();
    }
});
