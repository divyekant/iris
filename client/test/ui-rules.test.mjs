// The rules in the new look: their words, the change of the file, and the steps with no way back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { load } from "./render.mjs";
import { DESKTOP, held, misfits, PHONE } from "./ui-page.mjs";
import { policy, row, settings } from "./ui-settings.mjs";
import * as fixtures from "../dev/fixtures.ts";

const words = await load("/src/ui/rules.ts");
const start = await settings("ui-rules");
const pane = (page, name) => page.locator(".pane").getByRole("button", { name, exact: true });
const path = (page) => new URL(page.url()).hash;
const rule = (more) => ({ id: 20, name: "A rule", effect: "allow", verbs: ["archive"], when: {}, by: "person", added: "2026-11-10", job: null, line: 0, ...more });

test("a rule is one sentence, and nothing of it is left out", () => {
  const says = (when, more) => words.sentence(rule({ when, ...more }));
  assert.equal(says({}), "Archive: mail.");
  assert.equal(says({ form: "feed", sender_kind: "service", older_than_days: 3 }, { verbs: ["archive", "read"] }), "Archive and mark as read: news from companies and services that is older than 3 days, if the mail has nothing else.");
  assert.equal(says({ form: "record", record_type: "receipt", older_than_days: 1 }), "Archive: receipts that are older than 1 day, if the mail has nothing else.");
  assert.equal(says({ commitment_kind: "invitation", form: "commitment" }, { verbs: ["decline"] }), "Say no: invitations, if the mail has nothing else.");
  assert.equal(says({ sender_kind: "hostile" }, { verbs: ["trash"] }), "Move to the trash: mail that looks dangerous.");
  assert.equal(says({ sender_kind: "hostile", form: "conversation" }), "Archive: conversations that look dangerous, if the mail has nothing else.");
  assert.equal(says({ label: "Bills", sender: "@bank.example" }), "Archive: mail from @bank.example with the label “Bills”.");
  assert.equal(says({ recipients: "thread", author: "agent" }, { verbs: ["draft"] }), "Write a draft: mail to you or to the people of the conversation when a job asks for it.");
  assert.equal(says({ form: "feed" }, { effect: "bundle", verbs: [] }), "Show news as one line.");
  assert.equal(says({ sender: "a@b.example" }, { effect: "hide", verbs: [] }), "Hide in the brief: mail from a@b.example.");
  assert.equal(says({ form: "signal" }, { effect: "notify", verbs: [] }), "Tell you at once about alerts.");
  // A mail can have news and a receipt. A rule that allows needs each part to fit, and one that forbids or asks needs only one part (spec 2 section 6.2).
  for (const when of [{ form: "feed" }, { record_type: "receipt" }, { commitment_kind: "task" }]) {
    const [allow, deny, review] = ["allow", "deny", "review"].map((effect) => says(when, { effect }));
    assert.deepEqual([allow, review], [deny.replace(/\.$/, ", if the mail has nothing else."), deny]);
  }
  // The engine checks each of these, so the sentence has each one that is not the same as another.
  assert.equal(says({ form: "commitment", commitment_kind: "task" }), says({ commitment_kind: "task" }));
  assert.equal(says({ form: "feed", record_type: "receipt" }), "Archive: receipts that are also news, if the mail has nothing else.");
  assert.equal(says({ record_type: "receipt", commitment_kind: "task" }), "Archive: receipts that are also tasks, if the mail has nothing else.");
  // What a later engine adds stays in view with its own name.
  assert.equal(says({ size: 5, form: "poll" }, { verbs: ["shred"] }), "Shred: poll (size: 5), if the mail has nothing else.");
});

test("each verb that a rule can have has words of its own", async () => {
  const source = await readFile(new URL("../../crates/iris-policy/src/lib.rs", import.meta.url), "utf8");
  const verbs = [...source.matchAll(/^ +Verb::\w+ => "(\w+)",$/gm)].map((m) => m[1]);
  assert.equal(verbs.length, Number(source.match(/ALL: \[Verb; (\d+)\]/)[1]));
  for (const verb of verbs) assert.ok(verb in words.VERBS, verb);
});

test("the group of a rule and what changes without it agree with the engine", () => {
  const says = (more) => [words.kindOf(rule(more)), words.without(rule(more), "apply")];
  assert.deepEqual(says({ effect: "deny" }), ["never", "Without this rule, Iris can do this if you say yes or if another rule allows it. Your other “Never” rules still count."]);
  assert.deepEqual(says({ effect: "review" }), ["ask", "Without this rule, another rule can allow this without a question to you."]);
  assert.deepEqual(says({}), ["allowed", "Without this rule, and with no other rule that covers this, Iris asks you first."]);
  assert.deepEqual(says({ job: "j-1" }), ["job", "Without this rule, and with no other rule that covers this, the job asks you before each of these changes."]);
  assert.deepEqual(says({ effect: "hide" }), ["brief", "Without this rule, and with no other rule that covers this, it comes to your brief."]);
  // While Iris only looks, a change waits also with the rule. The brief follows its rules already.
  assert.equal(words.without(rule(), "observe"), "Iris only looks now. After you let Iris follow your rules: without this rule, and with no other rule that covers this, Iris asks you first.");
  assert.equal(words.without(rule({ effect: "hide" }), "observe"), words.without(rule({ effect: "hide" }), "apply"));
  // A rule that forbids in one job still forbids.
  assert.equal(words.kindOf(rule({ effect: "deny", job: "j-1" })), "never");
  // A rule of one job says so in each group. The other jobs do not follow it.
  for (const effect of ["deny", "review", "allow"]) {
    const [one, each] = [rule({ effect, verbs: ["trash"], job: "j-1" }), rule({ effect, verbs: ["trash"] })];
    assert.equal(words.sentence(one), "Move to the trash: mail. Only in the job j-1.");
    assert.equal(words.sentence(each), "Move to the trash: mail.");
    assert.match(words.lineOf(one, "apply"), /only (in )?one job/i);
    assert.doesNotMatch(words.lineOf(each, "apply"), /job/);
  }
});

test("the change of the file shows each fact that changes", () => {
  const before = rule({ when: { form: "feed" } });
  const file = (more) => ({ state: "changed", sha256: "0", text: "", mode: "apply", added: [], removed: [], changed: [], ...more });
  const says = (more, mode = "apply") => words.changes(policy({ mode, file: file(more) }));
  assert.deepEqual(says({}), []);
  assert.deepEqual(says({}, "observe"), [{ tag: "Setting", title: "What Iris may do", text: "Iris follows your rules.", was: "Iris only looks." }]);
  assert.deepEqual(says({ added: [rule({ job: "j-3" })] }), [{ tag: "New", title: "A rule", text: "In one job. Archive: mail. Only in the job j-3." }]);
  assert.deepEqual(says({ removed: [rule({ name: "Bank rule", effect: "deny", verbs: ["trash"], when: { sender: "@bank.example" }, job: "j-1" })] })[0].text, "Without this rule, Iris can do this if you say yes or if another rule allows it. Your other “Never” rules still count. It said: Never. Move to the trash: mail from @bank.example. Only in the job j-1.");
  // No change is silent: the two texts always differ.
  for (const more of [{ name: "B" }, { effect: "deny" }, { verbs: ["read"] }, { when: {} }, { job: "j-9" }, { by: "proposal" }, { added: "2026-11-11" }]) {
    const [line] = says({ changed: [{ before, after: { ...before, ...more } }] });
    assert.notEqual(line.title + line.text, `${line.title}${line.was}`, JSON.stringify(more));
  }
  const receipt = (form) => rule({ when: { ...(form && { form }), record_type: "receipt" } });
  assert.deepEqual(says({ changed: [{ before: receipt("record"), after: receipt("feed") }] })[0], { tag: "Changed", title: "A rule", text: "Archive: receipts that are also news, if the mail has nothing else.", was: "Archive: receipts, if the mail has nothing else." });
  assert.deepEqual(says({ changed: [{ before: receipt("record"), after: receipt() }] })[0], { tag: "Changed", title: "A rule", text: "Archive: receipts, if the mail has nothing else. It does the same as before.", was: "Archive: receipts, if the mail has nothing else." });
  assert.deepEqual(says({ changed: [{ before, after: { ...before, effect: "deny" } }] })[0], { tag: "Changed", title: "A rule", text: "Never. Archive: news.", was: "Allowed. Archive: news, if the mail has nothing else." });
});

test("a line of what a rule did last says how the change stands now", () => {
  const says = (more) => { const { title, sub } = words.last({ ...fixtures.ledger.entries[0], rule: 5, messages: 18, changed: 18, state: "applied", ...more }); return [title, sub.split(". ")[0]]; };
  assert.equal(says({})[0], "Archived 18 mails");
  assert.doesNotMatch(says({})[1], /Undone|Failed|back|now/);
  assert.deepEqual(says({ returned: 3 }), ["Archived 18 mails", "3 of 18 mails went back"]);
  assert.equal(says({ state: "undone", returned: 18, undone_by: "l-9" })[1], "Undone");
  assert.equal(says({ state: "failed", changed: 0 })[1], "Failed");
  assert.equal(says({ state: "failed", unknown: 2 })[1], "Check it");
  assert.equal(says({ state: "writing", changed: 0 })[1], "Iris does this now");
  assert.equal(says({ undo_open: true })[1], "Iris undoes this now");
});

test("the page of a rule asks the engine for the last entries of this rule only", async () => {
  const did = (id) => ({ ...fixtures.ledger.entries[0], id, rule: 5 });
  const asked = [];
  const page = await start(DESKTOP, "#/settings/rule/5", { policy: policy({ rules: [rule({ id: 5 })] }), ledger: (_, url) => (asked.push(url.search), { entries: [did("l-3"), did("l-1")], next: null }) });
  await page.getByText("What it did last").waitFor();
  assert.equal(await page.locator(".pane .did button").count(), 2);
  assert.deepEqual(asked, ["?rule=5&limit=3"]);
  await page.close();
});

test("after an edit of a rule, its page shows no change of the text before the edit", async () => {
  const did = (id) => ({ ...fixtures.ledger.entries[0], id, rule: 5 });
  let now = policy({ rules: [rule({ id: 5 })] });
  let entries = [did("l-3"), did("l-1")];
  let wait;
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/rule/5", { policy: () => now, ledger: async () => (await wait, { entries, next: null }) });
  const rows = page.locator(".pane .did button");
  await page.getByText("What it did last").waitFor();
  // Iris follows the rule one more time.
  entries = [did("l-5"), ...entries];
  await page.clock.fastForward(31_000);
  await page.waitForFunction(() => document.querySelectorAll(".pane .did button").length === 3);
  entries = entries.slice(1);
  // A new name is the same rule.
  now = policy({ version: 4, rules: [rule({ id: 5, name: "Another name" })] });
  await page.clock.fastForward(31_000);
  await page.getByRole("heading", { name: "Another name" }).waitFor();
  await rows.nth(1).waitFor();
  // The edit comes, and the engine did not answer yet about the new text.
  let answer;
  wait = held(new Promise((done) => (answer = done)));
  now = policy({ version: 5, rules: [rule({ id: 5, verbs: ["read"] })] });
  entries = [did("l-4")];
  await page.clock.fastForward(31_000);
  await rows.first().waitFor({ state: "detached" });
  answer();
  await rows.first().waitFor();
  assert.equal(await rows.count(), 1);
  // Another window edits the rule two times between two reads. The text is the same as before, and its history is a new one.
  wait = held(new Promise((done) => (answer = done)));
  now = { ...now, version: 7 };
  entries = [];
  await page.clock.fastForward(31_000);
  await rows.first().waitFor({ state: "detached" });
  answer();
  entries = [did("l-6")];
  await page.clock.fastForward(31_000);
  await rows.first().waitFor();
  // The page opens again after one more edit: the answer that it still has is of the old text.
  wait = held(new Promise((done) => (answer = done)));
  await page.evaluate(() => (location.hash = "#/settings/rules"));
  await page.getByRole("heading", { name: "Your rules", exact: true }).waitFor();
  now = policy({ version: 8, rules: [rule({ id: 5, verbs: ["archive"] })] });
  entries = [];
  await page.evaluate(() => (location.hash = "#/settings/rule/5"));
  // Until the page reads the rules, it shows the text before the edit with its own history.
  await page.locator(".pane .lead", { hasText: "Archive:" }).waitFor();
  assert.equal(await rows.count(), 0);
  answer();
  await page.close();
});

test("no text says that a rule does more than the engine lets it do", () => {
  const says = (more, mode = "apply") => words.lineOf(rule(more), mode);
  // A limit of the engine is stricter than each rule that allows (spec 2 section 6.5).
  assert.equal(says({}), "Iris does this by itself, but not large or risky changes");
  assert.equal(says({ job: "j-1" }), "Only one job may do this by itself, but not large or risky changes");
  assert.equal(says({ effect: "review" }), "Iris asks you first");
  assert.equal(says({ effect: "deny" }), "Iris never does this");
  assert.equal(says({ effect: "hide", verbs: [] }), "It decides what your brief shows");
  // A dangerous mail gives no notice, and the brief does not follow this rule.
  assert.match(says({ effect: "notify", verbs: [] }), /a notice for each new mail like this, but not for a dangerous one$/);
  // While Iris only looks, it makes no change and asks about none. What is forbidden and what the brief shows stay.
  for (const more of [{}, { job: "j-1" }, { effect: "review" }]) assert.equal(says(more, "observe"), "Not now, because Iris only looks.");
  for (const effect of ["deny", "hide", "bundle", "notify"]) assert.equal(says({ effect }, "observe"), says({ effect }));

  const why = (kind, mode) => words.because({ id: 1, kind, approvals: 14, rule: rule() }, mode);
  assert.equal(why("approvals", "apply"), "You said yes to all 14 changes like this. With this rule, Iris does it by itself. It still asks about large or risky changes.");
  assert.equal(why("approvals", "observe"), "You said yes to all 14 changes like this. With this rule, Iris does it by itself after you let Iris follow your rules. It still asks about large or risky changes.");
  assert.equal(why("choices", "apply"), "You hid all 14 things like this. With this rule, they do not come to your brief. You still find them in Activity.");
});

test("each text about what a rule does now has its condition while Iris only looks, is stopped, or nobody knows it", () => {
  const says = { observe: /only looks|let Iris follow your rules/i, stopped: /Iris is stopped|after you press Resume/i, unknown: /does not know if it is stopped|while Iris is not stopped/i };
  for (const [now, condition] of Object.entries(says)) {
    for (const more of [{}, { job: "j-1" }, { effect: "review" }, { effect: "deny" }]) {
      const one = rule(more);
      for (const text of [words.without(one, now), words.starts(one, now), ...(one.effect === "deny" ? [] : [words.lineOf(one, now)])]) assert.match(text, condition);
    }
    assert.match(words.because({ kind: "approvals", approvals: 14 }, now), condition);
    assert.match(words.none(now), condition);
  }
});

test("a rule that forbids is not like one that allows the same", () => {
  assert.equal(words.alike(rule({ id: 1 }), rule({ id: 2, name: "Another", line: 9 })), true);
  for (const more of [{ effect: "deny" }, { verbs: ["read"] }, { job: "j-1" }, { when: { form: "feed" } }]) assert.equal(words.alike(rule(), rule(more)), false, JSON.stringify(more));
});

test("while Iris only looks, no text says that it does something by itself", async () => {
  // The first start: no rule, and Iris only looks.
  let page = await start(DESKTOP, "#/settings/rules", { policy: policy({ mode: "observe", rules: [], proposals: [] }) });
  await page.getByText("You have no rules yet, and Iris only looks now, so it changes nothing.").waitFor();
  assert.equal(await page.getByText("Iris follows them").count(), 0);
  await page.close();
  page = await start(DESKTOP, "#/settings/rules", { policy: policy({ mode: "observe", rules: [rule(), rule({ id: 6, job: "j-1" })], proposals: [] }) });
  await page.getByText("Not now, because Iris only looks.").first().waitFor();
  assert.equal(await page.getByText("Not now, because Iris only looks.").count(), 2);
  assert.equal(await page.getByText("Iris does this by itself").count(), 0);
  await page.close();
});

test("while Iris is stopped, or nobody knows it, no page says that it follows a rule now", async () => {
  const rules = [rule({ name: "Mine" }), rule({ id: 5, effect: "review" })];
  const one = { id: 1, kind: "approvals", approvals: 14, created_at: 1, rule: rule({ id: 7, name: "A new one", verbs: ["read"] }) };
  for (const [stop, says] of [[{ stopped: true, since: "2026-11-16T08:00:00Z", live: 0, busy: false }, "Not now, because Iris is stopped."], [[500, { error: "The store is busy." }], "Iris does not know if it is stopped now."]]) {
    let now = policy({ rules, proposals: [one] });
    const page = await start(DESKTOP, "#/settings/rules", { policy: () => now, stop, "POST policy/accept": () => (now = { ...now, version: now.version + 1, rules: [...rules, one.rule], proposals: [] }) });
    await page.locator(".pane").getByText(says).first().waitFor();
    assert.equal(await page.locator(".pane").getByText(says, { exact: true }).count(), 2);
    assert.equal(await page.locator(".pane").getByText(/Iris follows them|Iris does this by itself/).count(), 0);
    await page.evaluate(() => (location.hash = "#/settings/rule/20"));
    await page.getByRole("heading", { name: "Mine" }).waitFor();
    assert.equal(await page.locator(".pane").getByText(/Iris does this by itself/).count(), 0);
    await page.evaluate(() => (location.hash = "#/settings/suggested/1"));
    await page.getByText(/by itself (after you press Resume|while Iris is not stopped)\./).waitFor();
    await pane(page, "Add the rule").click();
    await page.getByText("You added this rule").waitFor();
    assert.equal(await page.getByText("Iris follows it from now on.").count(), 0);
    await page.close();
  }
});

test("a yes with a lost answer: the page finds the new rule, or says that it does not know", async () => {
  for (const added of [true, false]) {
    let now = policy();
    const { rule: mine } = now.proposals.find((p) => p.id === 1);
    const page = await start(DESKTOP, "#/settings/suggested/1", {
      policy: () => now,
      "POST policy/accept": () => ((now = { ...now, proposals: [], rules: added ? [...now.rules, { ...mine, id: 12 }] : now.rules }), "lost"),
    });
    await pane(page, "Add the rule").click();
    // The rule is there, but another window can have said yes too.
    if (added) await page.getByText("Iris has this rule now").waitFor();
    else await page.getByRole("alert").waitFor();
    assert.equal(await page.getByText("You added this rule").count(), 0);
    assert.equal(await page.locator(".pane").getByRole("alert").count(), added ? 0 : 1);
    await page.close();
  }
});

test("a removal, a no and a yes to the file with a lost answer: the page says only what the next read shows", async () => {
  const drop = (list, id) => list.filter((x) => x.id !== id);
  const ways = {
    // The rule is gone, but another window or the end of its job can have done it.
    "policy/remove": { hash: "rule/1", now: policy(), work: (now, { id }) => ({ ...now, version: now.version + 1, rules: drop(now.rules, id) }), end: "This rule is gone", act: async (page) => (await pane(page, "More").click(), await page.getByText("Remove this rule", { exact: true }).click(), await pane(page, "Remove it").click()) },
    // Iris can drop a suggestion for another reason than your no.
    "policy/dismiss": { hash: "suggested/1", now: policy(), work: (now, { id }) => ({ ...now, proposals: drop(now.proposals, id) }), end: "Iris does not suggest this any more", act: (page) => pane(page, "No").click() },
    "policy/confirm": { hash: "rules", now: policy({ file: fixtures.policy.file }), work: ({ file, ...now }) => ({ ...now, version: now.version + 1, sha256: file.sha256, mode: file.mode, rules: [...drop(now.rules, file.removed[0]?.id).map((r) => file.changed.find((c) => c.after.id === r.id)?.after ?? r), ...file.added], file: { state: "same" } }), end: "Iris uses the new rules now", act: (page) => pane(page, "Use the new rules").click() },
    "policy/discard": { hash: "rules", now: policy({ file: fixtures.policy.file }), work: (now) => ({ ...now, file: { state: "same" } }), end: "Iris keeps the old rules", act: (page) => pane(page, "Keep the old rules").click() },
    // Before the first yes, no text is active, and the engine takes the file away.
    "policy/discard ": { hash: "rules", now: policy({ version: null, sha256: null, rules: [], file: { ...fixtures.policy.file, removed: [], changed: [] } }), work: (now) => ({ ...now, file: { state: "missing" } }), end: "Iris keeps the old rules", act: (page) => pane(page, "Keep the old rules").click() },
  };
  for (const [post, way] of Object.entries(ways))
    for (const worked of [true, false]) {
      let { now } = way;
      let sent = false;
      let reads = 0;
      const page = await start({ ...DESKTOP, clock: true }, `#/settings/${way.hash}`, { policy: () => (sent && reads++, now), [`POST ${post.trim()}`]: (body) => ((sent = true), worked && (now = way.work(now, body)), "lost") });
      await way.act(page);
      await page.clock.fastForward(5000);
      while (!reads) await page.waitForTimeout(20);
      if (worked) await page.locator(".pane").getByText(way.end, { exact: true }).waitFor();
      else await page.locator(".pane").getByRole("alert").filter({ hasText: "Iris does not know if it" }).waitFor();
      await page.waitForTimeout(100);
      assert.equal(await page.locator(".pane").getByText(way.end, { exact: true }).count(), worked ? 1 : 0, `${post} ${worked}`);
      assert.equal(await page.locator(".pane").getByRole("alert").count(), worked ? 0 : 1, `${post} ${worked}`);
      assert.equal(await page.getByText(/You said no to this rule|You removed this rule/).count(), 0);
      assert.equal(page.sent.length, 1);
      await page.close();
    }
});

test("a yes with a lost answer does not count when another window dropped the file and changed the rules", async () => {
  // The second file changes only a comment, so its rules are the same as before.
  // Last, another window said yes to a third file with these rules and another comment.
  const comment = { ...fixtures.policy.file, mode: "apply", added: [], removed: [], changed: [] };
  for (const [file, next] of [
    [fixtures.policy.file, { version: 4, mode: "observe" }],
    [comment, {}],
    [comment, { version: 4, rules: fixtures.policy.rules.slice(1), sha256: "3".repeat(64) }],
    [comment, { version: 4, sha256: "3".repeat(64) }],
  ]) {
    let now = policy({ file });
    const page = await start(DESKTOP, "#/settings/rules", { policy: () => now, "POST policy/confirm": () => ((now = { ...now, file: { state: "same" }, ...next }), "lost") });
    await pane(page, "Use the new rules").click();
    await page.locator(".pane").getByRole("alert").filter({ hasText: "Iris does not know if it" }).waitFor();
    assert.equal(await page.getByText("Iris uses the new rules now").count(), 0);
    await page.close();
  }
});

test("a history of the rule that Iris could not read says so, and you can try again", async () => {
  let good = false;
  const page = await start(DESKTOP, "#/settings/rule/1", { ledger: () => (good ? { entries: [{ ...fixtures.ledger.entries[0], rule: 1 }], next: null } : [500, { error: "The store is busy." }]) });
  await page.locator(".pane").getByText("Iris could not read what it did last").waitFor();
  good = true;
  await pane(page, "Try again").click();
  await page.getByText("What it did last", { exact: true }).waitFor();
  assert.equal(await page.locator(".pane").getByRole("alert").count(), 0);
  await page.close();
});

test("No waits while Iris adds the rule", async () => {
  let give;
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/suggested/1", { "POST policy/accept": () => held(new Promise((done) => (give = () => done([409, { error: "The rules changed." }])))) });
  await pane(page, "Add the rule").click();
  while (!give) await page.waitForTimeout(20);
  await pane(page, "No").click({ force: true });
  await page.clock.fastForward(6000);
  give();
  await page.getByRole("alert").filter({ hasText: "The rules changed." }).waitFor();
  assert.deepEqual(page.sent.map(([path]) => path), ["policy/accept"]);
  await pane(page, "No").click();
  await page.getByText("You said no to this rule").waitFor();
  await page.close();
});

test("the page shows the strict rules first, and a row opens its rule", async () => {
  const page = await start(DESKTOP, "#/settings/rules", { policy: policy({ rules: [...fixtures.policy.rules, rule({ effect: "deny", name: "Never trash", verbs: ["trash"] })] }) });
  await page.locator(".pane h2").first().waitFor();
  assert.deepEqual(await page.locator(".pane h2").allTextContents(), ["Iris suggests", "Never", "Ask first", "Allowed", "In one job", "Brief"]);
  await page.locator(".pane").getByRole("button", { name: /^Archive newsletters after 3 days/ }).click();
  await page.getByRole("heading", { name: "Archive newsletters after 3 days" }).waitFor();
  assert.equal(path(page), "#/settings/rule/1");
  assert.equal(await row(page, /^Your rules/).getAttribute("aria-current"), "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a changed file counts only after your yes, and the yes is for the file that you saw", async () => {
  let now = policy({ mode: "observe", file: fixtures.policy.file });
  const page = await start(DESKTOP, "#/settings/rules", {
    policy: () => now,
    "POST policy/confirm": ({ sha256 }) => (sha256 === now.file.sha256 ? (now = policy({ version: 4, rules: [...fixtures.policy.rules, ...fixtures.policy.file.added] })) : [409, { error: "The policy file changed." }]),
  });
  const box = page.locator(".pane .box.look");
  await box.getByText("Before: Iris only looks.").waitFor();
  await box.getByText("Mark receipts as read", { exact: true }).waitFor();
  assert.equal(await box.getByText("# The rest of the file.").count(), 0);
  await box.getByRole("button", { name: "Show the file" }).click();
  await box.getByText("# The rest of the file.").waitFor();
  // The file changes again after the page showed it.
  now = { ...now, file: { ...now.file, sha256: "1".repeat(64) } };
  await pane(page, "Use the new rules").click();
  await page.getByRole("alert").filter({ hasText: "The policy file changed." }).waitFor();
  assert.deepEqual(page.sent, [["policy/confirm", { sha256: "0".repeat(64) }]]);
  // After the refusal, there is no yes before you look at the newest file. The next yes is for that one.
  await page.waitForFunction(() => !document.querySelector("[aria-busy=true]"));
  await page.getByText("The file changed again").waitFor();
  assert.equal(await pane(page, "Use the new rules").count(), 0);
  await pane(page, "Look at the new change").click();
  await pane(page, "Use the new rules").click();
  await page.getByText("Iris uses the new rules now").waitFor();
  assert.deepEqual(page.sent.at(-1), ["policy/confirm", { sha256: "1".repeat(64) }]);
  await row(page, /^Your rules 9 rules$/).waitFor();
  assert.equal(await box.count(), 0);
  await page.close();
});

test("a change behind your back never takes the place of what you looked at", async () => {
  // The file: the page keeps the change that you saw, until you ask for the new one.
  const { file } = fixtures.policy;
  let now = policy({ file });
  let page = await start({ ...DESKTOP, clock: true }, "#/settings/rules", { policy: () => now });
  await pane(page, "Use the new rules").waitFor();
  now = policy({ file: { ...file, sha256: "1".repeat(64), added: [{ ...file.added[0], name: "Put all in the trash", verbs: ["trash"] }] } });
  await page.clock.fastForward(11_000);
  await page.getByText("The file changed again").waitFor();
  assert.equal(await page.getByText("Put all in the trash").count(), 0);
  assert.equal(await pane(page, "Use the new rules").count() + (await pane(page, "Keep the old rules").count()), 0);
  await pane(page, "Look at the new change").click();
  await page.getByText("Put all in the trash").waitFor();
  await pane(page, "Use the new rules").waitFor();
  await page.close();
  // The page shows the last answer of the engine at once, and the first read after it brings another file.
  now = policy({ file });
  page = await start(DESKTOP, "#/settings", { policy: () => now });
  await row(page, "Your rules").filter({ hasText: "Changed outside Iris" }).waitFor();
  now = policy({ file: { ...file, sha256: "1".repeat(64), added: [{ ...file.added[0], name: "Put all in the trash", verbs: ["trash"] }] } });
  await page.evaluate(() => (location.hash = "#/settings/rules"));
  await page.getByText("The file changed again").waitFor();
  assert.equal(await page.getByText("Put all in the trash").count(), 0);
  assert.equal(await pane(page, "Use the new rules").count(), 0);
  await page.close();
  // A no is for the file that you saw too, and the page did not read the new one yet.
  for (const [seen, no] of [[file, "Keep the old rules"], [{ state: "invalid", error: { line: 14, message: "“archve” is not a verb" }, sha256: "2".repeat(64) }, "Drop my edit"], [{ state: "missing" }, "Write the file again"]]) {
    now = policy({ file: seen });
    // The engine drops only the file that the call names.
    page = await start(DESKTOP, "#/settings/rules", { policy: () => now, "POST policy/discard": ({ seen }) => (seen === (now.file.sha256 ?? "missing") ? (now = policy()) : [409, { error: "The policy file changed again. Look at the new change." }]) });
    await pane(page, no).waitFor();
    now = policy({ file: { ...file, sha256: "1".repeat(64) } });
    await pane(page, no).click();
    await page.getByRole("alert").filter({ hasText: "The policy file changed again." }).waitFor();
    await pane(page, "Look at the new change").waitFor();
    assert.deepEqual(page.sent, [["policy/discard", { seen: seen.sha256 ?? "missing" }]]);
    await page.close();
  }
  // The question before a removal: it goes away with the rule that it is about.
  now = policy({ rules: [rule({ id: 5 })] });
  page = await start({ ...DESKTOP, clock: true }, "#/settings/rule/5", { policy: () => now });
  const ask = async () => {
    await pane(page, "More").click();
    await page.getByText("Remove this rule", { exact: true }).click();
    await page.getByText("Remove this rule?").waitFor();
  };
  await ask();
  now = policy({ rules: [rule({ id: 5, effect: "deny" })] });
  await page.clock.fastForward(31_000);
  await page.getByText("Remove this rule?").waitFor({ state: "detached" });
  await ask();
  assert.deepEqual(page.sent, []);
  await page.close();
});

test("an edit of a rule around the read of its history shows no change of the other text", async () => {
  const did = { ...fixtures.ledger.entries[0], id: "l-1", rule: 5 };
  const [old, next] = [policy({ version: 1, rules: [rule({ id: 5 })] }), policy({ version: 2, rules: [rule({ id: 5, verbs: ["read"] })] })];
  // The engine has the old text until it gives the history, and the new one right after it. The next answer about the history does not come.
  let now = old;
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/rule/5", { policy: () => now, ledger: () => (now === old ? ((now = next), { entries: [did], next: null }) : held(new Promise(() => {}))) });
  await page.locator(".pane .lead").waitFor();
  await page.clock.fastForward(31_000);
  await page.locator(".pane .lead", { hasText: "Mark as read:" }).waitFor();
  assert.equal(await page.locator(".pane .did button").count(), 0);
  await page.close();
});

test("the old rules stay, and the page names the copy of your file", async () => {
  for (const [file, button, title] of [
    [fixtures.policy.file, "Keep the old rules", "Iris keeps the old rules"],
    [{ state: "invalid", error: { line: 14, message: "“archve” is not a verb" }, sha256: "2".repeat(64) }, "Drop my edit", "Iris keeps the old rules"],
    [{ state: "missing" }, "Write the file again", "The file is there again"],
  ]) {
    let now = policy({ file });
    const saved = file.state === "missing" ? null : "policy.toml.saved-1";
    const page = await start(DESKTOP, "#/settings/rules", { policy: () => now, "POST policy/discard": () => ({ ...(now = policy()), saved }) });
    if (file.error) await page.getByText("Line 14: “archve” is not a verb").waitFor();
    await pane(page, button).click();
    await page.locator(".pane").getByText(title, { exact: true }).waitFor();
    assert.equal(await page.getByText("with the name policy.toml.saved-1").count(), saved ? 1 : 0);
    assert.deepEqual(page.sent, [["policy/discard", { seen: file.sha256 ?? "missing" }]]);
    await page.close();
  }
});

test("a file that Iris cannot read has no button that takes it away", async () => {
  const page = await start(DESKTOP, "#/settings/rules", { policy: policy({ file: { state: "invalid", error: { line: 0, message: "cannot read the file" }, sha256: null } }) });
  await page.locator(".pane").getByText("cannot read the file").waitFor();
  assert.equal(await pane(page, "Drop my edit").count(), 0);
  assert.equal(await page.getByText("If you drop your edit").count(), 0);
  await page.close();
});

test("rules that Iris cannot use say what to correct", async () => {
  const error = { line: 3, message: "no such verb" };
  const page = await start(DESKTOP, "#/settings/rules", { policy: policy({ error, rules: [], proposals: [] }) });
  await page.getByText("Iris cannot use your rules, so it changes nothing").waitFor();
  await page.getByText("Line 3: no such verb.").waitFor();
  assert.equal(await page.getByText("You have no rules yet").count(), 0, "The rules exist. Iris cannot use them.");
  await page.close();
});

test("a removed rule waits 5 seconds: Undo sends nothing, and after it there is no way back", async () => {
  let now = policy();
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/rule/1", {
    policy: () => now,
    "POST policy/remove": ({ id }) => (now = { ...now, version: now.version + 1, rules: now.rules.filter((r) => r.id !== id) }),
  });
  const remove = async () => {
    await pane(page, "More").click();
    await page.getByRole("menuitem", { name: "Remove this rule" }).or(pane(page, "Remove this rule")).first().click();
  };
  await remove();
  await page.getByText("Without this rule, and with no other rule that covers this, Iris asks you first. To have it back, you write it again.").waitFor();
  await pane(page, "Keep it").click();
  await remove();
  await pane(page, "Remove it").click();
  // The rule still counts until the engine removed it.
  await page.getByText("Until then, the rule still counts.").waitFor();
  assert.equal(await page.getByText("You removed this rule").count(), 0);
  await pane(page, "Undo").click();
  await page.clock.fastForward(6000);
  await pane(page, "More").waitFor();
  assert.deepEqual(page.sent, []);
  await remove();
  await pane(page, "Remove it").click();
  // The step goes on when you open another page.
  await row(page, /^Time zone/).click();
  await page.clock.fastForward(5000);
  await row(page, /^Your rules 7 rules$/).waitFor();
  assert.deepEqual(page.sent, [["policy/remove", { version: 3, id: 1 }]]);
  await page.evaluate(() => (location.hash = "#/settings/rule/1"));
  await page.locator(".pane").getByText("You removed this rule", { exact: true }).waitFor();
  assert.equal(await pane(page, "Undo").count(), 0);
  // The file brings a rule with this number back: the page shows a rule again.
  now = policy({ version: 9 });
  await page.clock.fastForward(31_000);
  await pane(page, "More").waitFor();
  // You can remove that one too.
  await remove();
  await pane(page, "Remove it").click();
  await page.clock.fastForward(5000);
  await row(page, /^Your rules 7 rules$/).waitFor();
  assert.deepEqual(page.sent.at(-1), ["policy/remove", { version: 9, id: 1 }]);
  await page.close();
});

test("Iris does not remove another rule than the one that you saw", async () => {
  let now = policy();
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/rule/1", { policy: () => now });
  await pane(page, "More").click();
  await page.getByText("Remove this rule", { exact: true }).click();
  await pane(page, "Remove it").click();
  now = policy({ version: 4, rules: fixtures.policy.rules.map((r) => (r.id === 1 ? { ...r, effect: "deny" } : r)) });
  await page.clock.fastForward(5000);
  await page.getByRole("alert").filter({ hasText: "This rule changed a moment ago, so Iris did not remove it." }).waitFor();
  assert.deepEqual(page.sent, []);
  await page.close();
});

test("a yes to a suggestion adds the rule, and a no can be undone for 5 seconds", async () => {
  let now = policy();
  const drop = (id) => now.proposals.filter((p) => p.id !== id);
  const page = await start({ ...DESKTOP, clock: true }, "#/settings/suggested/1", {
    policy: () => now,
    // Another window adds a rule in the same moment.
    "POST policy/accept": ({ id }) => (now = { ...now, version: 5, proposals: drop(id), rules: [...now.rules, { ...now.proposals[0].rule, id: 12 }, rule({ id: 13 })] }),
    "POST policy/dismiss": ({ id }) => (now = { ...now, proposals: drop(id) }),
  });
  await page.getByText("You said yes to all 14 changes like this.").waitFor();
  await pane(page, "Add the rule").click();
  await pane(page, "Look at the rule").click();
  await page.getByText("Iris suggested it, and you said yes").waitFor();
  assert.equal(path(page), "#/settings/rule/12");
  // The page of the suggestion does not say that Iris follows a rule that is gone or that changed.
  const all = now.rules;
  for (const rules of [all.filter((r) => r.id !== 12), all.map((r) => (r.id === 12 ? { ...r, effect: "deny", verbs: ["trash"] } : r))]) {
    now = { ...now, rules };
    await page.clock.fastForward(31_000);
    await page.goto(page.url().replace(/#.*/, "#/settings/suggested/1"));
    await page.getByRole("heading", { name: "Iris does not suggest this any more" }).waitFor();
    assert.equal(await page.getByText("You added this rule").count(), 0);
    now = { ...now, rules: all };
    await page.goto(page.url().replace(/#.*/, "#/settings/rule/12"));
    await page.clock.fastForward(31_000);
    await page.getByText("Iris suggested it, and you said yes").waitFor();
  }
  await page.goto(page.url().replace("rule/12", "suggested/3"));
  await pane(page, "No").click();
  await pane(page, "Undo").click();
  await pane(page, "No").click();
  assert.deepEqual(page.sent, [["policy/accept", { version: 3, id: 1 }]]);
  await page.clock.fastForward(5000);
  await page.waitForFunction(() => ![...document.querySelectorAll(".pane button")].some((b) => b.textContent.trim() === "Undo"));
  assert.deepEqual(page.sent.slice(1), [["policy/dismiss", { id: 3 }]]);
  await page.getByText("You said no to this rule").waitFor();
  await page.close();
});

test("the brief knows a no to a suggestion at the press, and Undo brings the row back", async () => {
  let now = policy();
  const page = await start({ ...DESKTOP, clock: true }, "#/brief/suggested/1", { policy: () => now, "POST policy/dismiss": ({ id }) => (now = { ...now, proposals: now.proposals.filter((p) => p.id !== id) }) });
  const line = page.locator('.list [data-k="r:suggested/1"]');
  await line.waitFor();
  const away = async (to) => (await page.evaluate((hash) => (location.hash = hash), to), await page.getByRole("button", { name: "Undo" }).waitFor({ state: "detached" }));
  await pane(page, "No").click();
  await line.getByText("You said no").waitFor();
  await pane(page, "Undo").click();
  await line.getByText("You said no").waitFor({ state: "detached" });
  await pane(page, "No").click();
  await away("#/brief");
  await line.waitFor({ state: "detached" });
  assert.equal(page.sent.length, 0);
  await page.clock.fastForward(5000);
  await page.waitForTimeout(200);
  assert.deepEqual(page.sent.map(([path]) => path), ["policy/dismiss"]);
  assert.equal(await line.count(), 0);
  await page.close();
});

test("a rule that somebody else removed is not a rule that you removed", async () => {
  // Before the removal starts, and between its read and its request.
  for (const late of [false, true]) {
    let now = policy();
    const other = () => (now = { ...now, version: now.version + 1, rules: now.rules.filter((r) => r.id !== 1) });
    const page = await start({ ...DESKTOP, clock: true }, "#/settings/rule/1", { policy: () => now, "POST policy/remove": () => (other(), [409, { error: "Your rules changed." }]) });
    await pane(page, "More").click();
    await page.getByRole("menuitem", { name: "Remove this rule" }).or(pane(page, "Remove this rule")).first().click();
    await pane(page, "Remove it").click();
    await pane(page, "Undo").waitFor();
    // The job of the rule ends.
    if (!late) other();
    await page.clock.fastForward(5000);
    await page.getByRole("heading", { name: "This rule is not there any more" }).waitFor();
    assert.equal(await page.getByText("You removed this rule").count(), 0);
    assert.equal(page.sent.length, late ? 1 : 0);
    await page.close();
  }
});

test("a rule that is gone says so and has a way on", async () => {
  for (const [hash, title] of [["rule/99", "This rule is not there any more"], ["suggested/99", "Iris does not suggest this any more"]]) {
    const page = await start(DESKTOP, `#/settings/${hash}`);
    await page.getByRole("heading", { name: title }).waitFor();
    await pane(page, "Look at your rules").click();
    assert.equal(path(page), "#/settings/rules");
    await page.close();
  }
});

test("the pages of the rules fit a small phone", async () => {
  const long = "Archive-each-mail-of-a-company-with-a-very-long-name-that-has-no-space-in-it@example.example";
  const file = { ...fixtures.policy.file, added: [rule({ name: long, when: { sender: long } })] };
  const now = policy({ rules: [rule({ id: 1, name: long, when: { sender: long } }), ...fixtures.policy.rules.slice(1)] });
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }])
    for (const [hash, answer] of [["rules", { ...now, file }], ["rules", { ...now, file: { state: "invalid", error: { line: 1, message: long } } }], ["rule/1", now], ["suggested/1", now]]) {
      const page = await start({ ...PHONE, viewport }, `#/settings/${hash}`, { policy: answer });
      await page.locator(".pane h1, .pane .lead").first().waitFor();
      assert.deepEqual(await misfits(page), [], `${viewport.width} ${hash} ${answer.file.state}`);
      await page.close();
    }
});
