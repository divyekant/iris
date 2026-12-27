# Spec: add and edit a rule in the page

- Date: 2026-12-27
- Card: R6-73
- Status: Agreed

## Problem

A person can add a rule only when Iris suggests it, and cannot change one. For each
other rule, the person edits `policy.toml` in a text editor, with the names of
specification 2, and then confirms the file in the page (issue #1357). The page
"Your rules" shows the rules in plain words, but it has no way to write one.

## Goal

1. A person adds a rule and edits a rule in the page, in plain words.
2. The file keeps each other rule, each comment and its order.
3. No rule of the page is wider than its sentence on the page. The person sees the
   sentence before the press.
4. A file that changed on disk, or a policy that changed since the person looked,
   is never overwritten.

## Not in scope

- A new condition or a new effect. The language of the rules stays (specification 2,
  section 6.2).
- A choice of the label that a rule adds. A rule cannot name it.
- A preview of the mails that a rule fits.
- A rule for one job. The person gives it on the page of the job. The page can edit
  such a rule, and the job of it stays.
  The form never makes a rule without a job out of a rule with a job. To give an open
  job a permission, the person uses the page of that job.
  An edit never lets a job write drafts to people outside its conversation: the engine
  refuses it with 400, as the page of the job does.
- A verb of the `iris` command that changes the policy. Only the person changes it.

## Design

### 1. The calls

Both calls need the bearer token, as `POST /api/policy/remove`. They answer with the
new policy, as that call does.

| Call | Body |
|---|---|
| `POST /api/policy/add` | `{"version", "rule"}` |
| `POST /api/policy/edit` | `{"version", "id", "rule"}` |

`version` is the version of the policy that the person saw, or null for the policy of
the first start. `rule` is the whole rule as the person wants it: `name`, `effect`,
`verbs` (only for `allow`, `review` and `deny`) and `when`, with the names of the
file. The engine sets `id`, `by`, `added` and `job`. A body with one of these four,
or with a field that specification 2 does not name, gets a 400.

The checks of a rule are those of the file: one function (`check_rule`) reads both.
So the page cannot make a rule that the file refuses, and no second list of checks
can go another way.

| Answer | When |
|---|---|
| 200 | The new policy. It is active, and the file has it. |
| 400 | The rule is not valid. The text is the one of the file check. |
| 409 | The policy changed since `version`, the file on disk is not the active policy, the ID names no rule, the rule is for a job that ended, another rule does the same, or the file would be too large. |

### 2. Add

`Change::Add` puts the rule at the end of the file with the next rule ID, `by =
"person"`, the date of today and no comment. It uses the text of an accepted
suggestion (`add_rule`), with no line above it.

### 3. Edit

`Change::Edit` changes the values of one rule in its place:

- It compares the rule of the active policy with the new one, field by field. It
  writes only the fields that differ: `name`, `effect`, `verbs`, and each condition of
  `when`. A field that does not differ keeps its text, also when the person wrote it
  in another way (such as `"Shop@Example.com"`).
- A value that changes keeps its place and the comment at the end of its line. A new
  field goes after the last one of its table. In `verbs`, a verb that stays keeps its
  place and its comment.
- A field that goes away takes with it the comment directly above it and the one at
  the end of its line, as the removal of a rule does today. The copy of the old file
  (`policy.toml.saved-<seconds>`) has them.
- `id`, `added` and `job` stay. `by` becomes `person` when the effect, a verb or a
  condition changed, because Iris did not suggest this rule. With only a new name,
  `by` stays.
- An edit that changes nothing writes nothing, and gives no new version.

The rule can be a `[[rule]]` table or an inline table in an array, and `when` can be
an inline table, a table `[rule.when]` or keys with a dot. `toml_edit` gives one
interface for them (`TableLike`).

### 4. The check after the change

For `Add` and `Edit`, the engine makes the policy that it expects: the active one with
this rule added or replaced. Then it reads the new text with `parse`, and compares.
If one rule, the mode or the order differs, it writes nothing and answers with an
error. So a defect in the edit of the text can never make a rule that the person did
not see.

The rest is the change of today (`change_locked`): the write lock, the check of
`version`, the check that the file is the active policy, the write that checks the
file again, and the new version in one transaction. A decision by a rule names the
version and the ID, so an old entry of the ledger points to the old text.

### 5. The same rule two times

If another rule does the same (`Rule::does_the_same`), the engine refuses, and the
answer has the ID of that rule. The page says "You have this rule already", with a way
to it.

A file of the person can have the same rule two times already. An edit that changes only
the name of such a rule makes no new twin, so the engine takes it. To refuse it would
stop a harmless edit, and it would not remove the twin.

### 6. The page

"Your rules" has the button "Add a rule" in its bar. The page of a rule has "Edit this
rule" beside "Remove this rule". Neither shows while the file on disk waits for a yes,
as for the removal today.

The form is one page, and the same for both:

| Part | Content |
|---|---|
| Mail from | One choice: everybody, one sender, people that you know, companies and services, senders that you do not know. "One sender" opens a field for an address or a domain. "acme.example" becomes "@acme.example". |
| What it is | One choice: any mail, to-dos, conversations, news, alerts, receipts and files. A second choice for the types of to-dos and of receipts. |
| Older than | A number of days, or empty. |
| What Iris does | Choices: Show it as one line. Hide it in the brief. Tell you at once. Do it by itself. Ask first. Never do it. |
| Which changes | For the last three: the verbs, in the words of the page (archive, mark as read, and so on). |
| More | The label, who asks for the change, the name of the rule. |

Under the form, the page shows the sentence of the rule, with the function that all
pages of the rules use. So the person reads the same words before and after.

- The name comes from the sentence, until the person types one.
- A condition that the form has no field for stays as it is, and it is in the
  sentence. With "to the people of the conversation" (`recipients`), the page offers
  only the change "write a draft".
- "Do it by itself" says what is true: the rule allows a change that Iris or a job
  proposes, and it starts none by itself. Iris itself proposes only to archive.
- For a rule that allows a change and names no sender, no kind and no label, the page
  says "This rule is about all your mail" below the sentence, before the press.
- A new rule must say which mail it is about. "Who asks for the change" alone is not
  enough. The permission of a job has only that, and the person can edit it.
- While Iris only looks or is stopped, the page says when the rule starts to count, as
  the page of a suggestion does.
- What the person typed stays when the engine refuses. When the policy changed
  meanwhile, the page takes the new version and asks the person to look at the rule
  again. If the rule itself changed, the form shows what is different, and keeps the
  text of the person.
- After the save, the page of the rule opens and says when Iris follows it. It uses the
  words of an accepted suggestion (`starts` in `rules.ts`): "Iris follows it from now
  on", or, for a rule about a change while Iris only looks or is stopped, "Iris follows
  it after you let Iris follow your rules" or "after you press Resume". A rule about the
  brief counts at once in each case.

## Options not chosen

- The page writes TOML, and the person confirms it: two steps, and the file language
  is in the page.
- An edit as a removal and a new rule: the ID, the place, the comments and the history
  of the rule go away.
- The engine writes the whole file again from its data: each comment goes away.
- A body with only the changed fields: a lost field and a field that the person
  cleared look the same.
- Free text that a model makes into a rule: a wrong rule can be wider than the words.
  It can come later on top of the form.
- Libraries: `toml_edit` is in use. No new parser.

## Failure list

Supported input: a JSON body of at most the limit of the API, with a rule that
specification 2, section 6.2 allows. All other input gets a 400, and nothing changes.

| Input or event | Result | Test |
|---|---|---|
| A field with a typo, `id` or `job` in the body, `send` as a verb, no condition, a null in place of a value | 400 | API test |
| A name with a line break, `"""`, `#` or `]]` | Refused (line break), or written as a TOML text that reads back the same. | property test |
| A label or a sender with quotes or other alphabets | As above. | property test |
| Each form of the file: `[[rule]]`, inline array, `[rule.when]`, dotted keys, comments at each place | The new policy is the expected one. Each comment outside the changed fields stays, in order. | property test on edits |
| The text edit has a defect | Section 4: nothing is written. | test with a file that the edit cannot change |
| The policy changed in another window | 409. The page keeps the text. | API test, page test |
| The person saves the file in an editor before or during the write | 409. The file of the person stays. | test of today, one for each new change |
| A rule for all mail was removed in the meantime | 409. The page offers to add it as a new rule. | API test, page test |
| A rule for one job was removed, or its job ended | 409. The page says that the permission ended with the job. It makes no offer to add it: without its job, the rule would count for every job. | API test, page test |
| The same rule is there | 409 with its ID. | API test |
| 1,000 rules, or a file of 256 KiB | 409 with the limit. Nothing is written. | engine test |
| The active text is not valid any more after an update of Iris | 409, as today. | test of today |
| The answer is lost | The page reads the policy: for an edit, the rule has the new values; for an add, a new ID has them. Then it is saved. A second press with the old version gets a 409. | page test |
| A crash during the write | As in specification 2, section 6.3: the old or the new policy, never a mix. | test of today |
| Two presses | The button waits for the answer. | page test |
| Iris only looks, is stopped, or does not know it | No text before or after the save says that a rule about a change counts now. | page test for each state |

## Impact

- `crates/iris-policy`: `Change::Add`, `Change::Edit`, the text edit, and a type for
  the rule of a body.
- `crates/iris-api`: the two calls.
- `client/`: `Rules.svelte`, `Rule.svelte`, a new page for the form, and `rules.ts`.
- Documents: specification 2 section 6.3, `crates/iris-api/README.md`,
  `docs/specs/2026-12-25-new-look.md`, and `docs/DESIGN.md` if a part is new.
- No migration. No change of the file format.

## Assumptions

- A1. `toml_edit` keeps the text and the decor of each value that the code does not
  touch. Evidence: the tests of `Change::Remove` and `Change::Mode` in
  `crates/iris-policy/src/edit.rs`. The property test proves it for the edit.
- A2. A rule can change and keep its ID. Evidence: specification 2, section 6.3, and
  `rule_since` in `crates/iris-policy/src/active.rs`, which looks for the version since
  which a rule does what it does now.
- A3. Iris itself proposes only `archive`. Evidence: `crates/iris-observe/src/lib.rs`.
  If this changes, the text of the page changes with it.
- A4. A domain rule fits only that domain, not one below it. Evidence:
  `sender_matches` in `crates/iris-policy/src/eval.rs`. The page says so at the field.

## External writes

None. `policy.toml` is a file of Iris in the data folder.

## Open questions

- Which of the 15 verbs come first in the form, and which stay behind "More"? Answer of
  the build: archive, mark as read, move to the trash, add a label and write a draft come
  first. The other ones are one press away ("More changes"). A verb that the rule has
  already is always in view.

## Acceptance criteria

1. A test adds and edits a rule through the API, and the file has the same comments and
   the same other rules. Red if the engine writes the file from its data.
2. The property test edits random files. Red if the new policy is not the expected one
   or if a comment outside the changed fields goes away.
3. Each row of the failure list has its test.
4. The sentence in the form and on the page of the saved rule are the same. Red if the
   form has its own words.

## Verify

```bash
cargo test -p iris-policy -p iris-api --locked
cd client && npm run lint && npm test
```

## Rollout

None. An older engine has no such calls, and the client is in the same program.

## Risks

- A person makes a wide `allow` rule by mistake. The sentence, the limits of
  specification 2 section 6.5 (many changes, dangerous mail) and the undo of the ledger
  reduce the effect. To undo a rule, the person removes it.

## Plan

1. R6-73, engine: the two changes and the two calls.
2. R6-73, client: the form.

## Test plan

Unit and property tests in `iris-policy`, API tests with a real store, and page tests
with the fixtures of `client/test/ui-page.mjs`.

## Spec checks

- [x] Each assumption holds with a second caller, worker or tab: the check of `version`
      in the write transaction.
- [x] Each assumption holds when an outcome is unknown: the lost answer in the failure
      list.
- [x] Each dropped mechanism was dropped for a reason that makes it unnecessary: none
      was dropped.
- [x] Each "idempotent" step is not check-then-act: the check and the write are in one
      transaction, and the write of the file checks the file again.
- [x] Each property that the design depends on has a test: the failure list.
- [x] The spec addresses the hardest problem of the change: the edit of a text that a
      person wrote (sections 3 and 4).
- [x] Each acceptance criterion can go red.
- [x] The assumptions do not contradict each other.
- [x] The failure list names the supported inputs and the safe result for all other
      input.
