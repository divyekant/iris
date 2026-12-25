// The rules in the new look: their words, the change of the file, and the steps with no way back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { load } from "./render.mjs";
import { DESKTOP, misfits, PHONE } from "./ui-page.mjs";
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
  assert.equal(says({ form: "feed", sender_kind: "service", older_than_days: 3 }, { verbs: ["archive", "read"] }), "Archive and mark as read: news from companies and services that is older than 3 days.");
  assert.equal(says({ form: "record", record_type: "receipt", older_than_days: 1 }), "Archive: receipts that are older than 1 day.");
  assert.equal(says({ commitment_kind: "invitation", form: "commitment" }, { verbs: ["decline"] }), "Say no: invitations.");
  assert.equal(says({ sender_kind: "hostile" }, { verbs: ["trash"] }), "Move to the trash: mail that looks dangerous.");
  assert.equal(says({ sender_kind: "hostile", form: "conversation" }), "Archive: conversations that look dangerous.");
  assert.equal(says({ label: "Bills", sender: "@bank.example" }), "Archive: mail from @bank.example with the label “Bills”.");
  assert.equal(says({ recipients: "thread", author: "agent" }, { verbs: ["draft"] }), "Write a draft: mail to the people of the conversation when a job asks for it.");
  assert.equal(says({ form: "feed" }, { effect: "bundle", verbs: [] }), "Show news as one line.");
  assert.equal(says({ sender: "a@b.example" }, { effect: "hide", verbs: [] }), "Hide mail from a@b.example.");
  assert.equal(says({ form: "signal" }, { effect: "notify", verbs: [] }), "Tell you at once about alerts.");
  // What a later engine adds stays in view with its own name.
  assert.equal(says({ size: 5, form: "poll" }, { verbs: ["shred"] }), "Shred: poll (size: 5).");
});

test("each verb that a rule can have has words of its own", async () => {
  const source = await readFile(new URL("../../crates/iris-policy/src/lib.rs", import.meta.url), "utf8");
  const verbs = [...source.matchAll(/^ +Verb::\w+ => "(\w+)",$/gm)].map((m) => m[1]);
  assert.equal(verbs.length, Number(source.match(/ALL: \[Verb; (\d+)\]/)[1]));
  for (const verb of verbs) assert.ok(verb in words.VERBS, verb);
});

test("the group of a rule and what changes without it agree with the engine", () => {
  const says = (more) => [words.kindOf(rule(more)), words.without(rule(more))];
  assert.deepEqual(says({ effect: "deny" }), ["never", "Without this rule, Iris can do this if you say yes or if another rule allows it."]);
  assert.deepEqual(says({ effect: "review" }), ["ask", "Without this rule, another rule can allow this without a question to you."]);
  assert.deepEqual(says({}), ["allowed", "Without this rule, Iris asks you first."]);
  assert.deepEqual(says({ job: "j-1" }), ["job", "Without this rule, the job asks you before each of these changes."]);
  assert.deepEqual(says({ effect: "hide" }), ["brief", "Without this rule, this comes to your brief."]);
  // A rule that forbids in one job still forbids.
  assert.equal(words.kindOf(rule({ effect: "deny", job: "j-1" })), "never");
});

test("the change of the file shows each fact that changes", () => {
  const before = rule({ when: { form: "feed" } });
  const file = (more) => ({ state: "changed", sha256: "0", text: "", mode: "apply", added: [], removed: [], changed: [], ...more });
  const says = (more, mode = "apply") => words.changes(policy({ mode, file: file(more) }));
  assert.deepEqual(says({}), []);
  assert.deepEqual(says({}, "observe"), [{ tag: "Setting", title: "What Iris may do", text: "Iris follows your rules.", was: "Iris only looks." }]);
  assert.deepEqual(says({ added: [rule({ job: "j-3" })] }), [{ tag: "New", title: "A rule", text: "In one job. Archive: mail. Only in the job j-3." }]);
  assert.deepEqual(says({ removed: [rule({ effect: "deny" })] })[0].text, "Without this rule, Iris can do this if you say yes or if another rule allows it.");
  // No change is silent: the two texts always differ.
  for (const more of [{ name: "B" }, { effect: "deny" }, { verbs: ["read"] }, { when: {} }, { job: "j-9" }, { by: "proposal" }, { added: "2026-11-11" }]) {
    const [line] = says({ changed: [{ before, after: { ...before, ...more } }] });
    assert.notEqual(line.title + line.text, `${line.title}${line.was}`, JSON.stringify(more));
  }
  assert.deepEqual(says({ changed: [{ before, after: { ...before, effect: "deny" } }] })[0], { tag: "Changed", title: "A rule", text: "Never. Archive: news.", was: "Allowed. Archive: news." });
});

test("what a rule did last leaves out what you undid and what other rules did", () => {
  const did = (id, more) => ({ ...fixtures.ledger.entries[0], id, rule: 5, ...more });
  const list = [did("l-1", { undone_by: "l-9" }), did("l-2", { rule: 6 }), did("l-3", { decided_by: "person" }), did("l-4", { state: "failed" }), did("l-5"), did("l-6"), did("l-7"), did("l-8")];
  assert.deepEqual(words.last(list, 5).map((e) => e.id), ["l-5", "l-6", "l-7"]);
  assert.equal(words.done(did("l-5")), "Archived 18 mails");
  assert.equal(words.done(did("l-5", { messages: 1 })), "Archived 1 mail");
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
  // After the refusal, the page has the newest file, so the next yes is for that one.
  await page.waitForFunction(() => !document.querySelector("[aria-busy=true]"));
  await pane(page, "Use the new rules").click();
  await page.getByText("Iris uses the new rules now").waitFor();
  assert.deepEqual(page.sent.at(-1), ["policy/confirm", { sha256: "1".repeat(64) }]);
  await row(page, /^Your rules 9 rules$/).waitFor();
  assert.equal(await box.count(), 0);
  await page.close();
});

test("the old rules stay, and the page names the copy of your file", async () => {
  for (const [file, button, title] of [
    [fixtures.policy.file, "Keep the old rules", "Iris keeps the old rules"],
    [{ state: "invalid", error: { line: 14, message: "“archve” is not a verb" } }, "Drop my edit", "Iris keeps the old rules"],
    [{ state: "missing" }, "Write the file again", "The file is there again"],
  ]) {
    let now = policy({ file });
    const saved = file.state === "missing" ? null : "policy.toml.saved-1";
    const page = await start(DESKTOP, "#/settings/rules", { policy: () => now, "POST policy/discard": () => ({ ...(now = policy()), saved }) });
    if (file.error) await page.getByText("Line 14: “archve” is not a verb").waitFor();
    await pane(page, button).click();
    await page.locator(".pane").getByText(title, { exact: true }).waitFor();
    assert.equal(await page.getByText("with the name policy.toml.saved-1").count(), saved ? 1 : 0);
    assert.deepEqual(page.sent, [["policy/discard", {}]]);
    await page.close();
  }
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
  await page.getByText("Without this rule, Iris asks you first. To have it back, you write it again.").waitFor();
  await pane(page, "Keep it").click();
  await remove();
  await pane(page, "Remove it").click();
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
    "POST policy/accept": ({ id }) => (now = { ...now, version: 4, proposals: drop(id), rules: [...now.rules, { ...now.proposals[0].rule, id: 12 }] }),
    "POST policy/dismiss": ({ id }) => (now = { ...now, proposals: drop(id) }),
  });
  await page.getByText("You said yes to all 14 changes like this.").waitFor();
  await pane(page, "Add the rule").click();
  await pane(page, "Look at the rule").click();
  await page.getByText("Iris suggested it, and you said yes").waitFor();
  assert.equal(path(page), "#/settings/rule/12");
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
