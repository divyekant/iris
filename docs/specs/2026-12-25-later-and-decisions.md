# Spec: Later on each thing, and what you decided

- Date: 2026-12-25
- Card: R6-41 (from `docs/specs/2026-12-25-new-look.md`, "What the engine needs")
- Status: Agreed

## Problem

The new brief shows things from many sources as rows of one list. The person can
send only one kind of row away until a day: a commitment (`defer`). Each other row
stays until the person decides, so the list shows things for which the time is wrong.

The person also cannot see what they decided. The ledger has the state verbs, but a "no"
to a change, an answer to a new sender, an answer to a suggestion and a closed watch are
in different places, or have no record.

## Goal

- The person sets aside each thing of the table in [Things](#things) until a day. The
  brief leaves it out, and lists it under "Later".
- The thing comes back at the start of that day in the time zone of the owner, or at
  once when something new happens to it.
- One paged list gives the decisions of the person, newest first, each with the call that
  takes it back, or `null`.

## Not in scope

- A screen. The cards of the new look build the views.
- Later on a feed item, a bundle, a notice, a signal, or a mail that Iris suggests for a
  topic. Issues record these limits before the merge of the build. A security code is a
  signal, and "Iris is stopped" is no thing with an ID, so neither can go away.
- A way back from a "no" to a change or to a suggestion, and from an accepted topic.
  [The ways back](2026-12-27-ways-back.md) adds them, and it adds the withdraw to the list.
- A verb of `iris`, of a session or of a rule. Only the local API sets a thing aside.

## Design

### Things

Each kind has a condition "waits" (the brief shows it now) and a count or an ID "newest"
that grows with each new event.

| ID | Thing | Waits | Newest |
|---|---|---|---|
| `v-` | A conversation | It is in the section `conversations` of the brief | The largest row ID of a message of its thread that is no draft and no copy |
| `cs-` | A change | It is open, and has an action in `proposed` or `in_review` | Its revision |
| `j-` | A job | It is in `needs_you`, or it is in `working` and its newest session ended | The count of its events and its sessions |
| `p-` | A new sender | It has an item at the gate | The largest row ID of a message from its address |
| `g-` | A topic that Iris suggests | The matter is a valid proposal, and is not made by the person | 0 |
| `rp-` | A rule that Iris suggests | The proposal is open | 0 |
| `w-` | A watch | Its mail arrived and is safe (`safe_match!`) | The row ID of the mail |
| `c-` | A commitment | `defer` decides | Not used |

`rp-<n>` is a new ID form for the row `n` of `rule_proposal`. The brief of the card wrote
`p-`, but `p-` is a sender. `POST /api/policy/accept` and `/dismiss` keep the number.

A thing is **away** while four conditions hold: its row in `later` is not ended, `until` is
after today, "newest" is not larger than the stored `mark`, and the thing still waits. A
read computes them. No engine step and no writer of mail, jobs or changes must bring a
thing back, so none can forget it. For a watch, "newest" must be equal to the mark,
because a second match can have a smaller ID.

The marks 0 say that a topic and a rule have no event of their own. A higher count of a
rule proposal comes from the choices of the person, not from new mail, and it does not
change the rule. If it brought the proposal back, each choice of the same kind would end
Later. Another rule, or another group of mails, is another proposal with a new ID, and it
shows at once.

**A decision ends Later.** When the person decides a thing that is away, and then takes
that decision back, the thing waits again, and it shows. The mark cannot see this, because
no new event came. So a trigger of the store ends the row in the write of the decision:

| Kind | The trigger ends the row when |
|---|---|
| `v-` | the status of the conversation leaves `active` (a mute) |
| `p-` | `kind` or `declined_at` of the sender changes (accept, decline, trust, reopen) |
| `cs-` | an action starts or stops to wait for the person: a decision on one action, or an approval of a rule that goes back to review (specification 2, section 5.4) |
| `w-` | the person removes the watch |
| `g-` | the status of the topic changes: an answer, or its way back (migration 87) |
| `rp-` | the state of the proposal changes: an answer, or its way back (migration 87) |

**A thing that came back stays back.** "Newest" can fall: Iris deletes a mail or its
header, or a sync moves a mail to another thread. So the engine has one step, each minute,
that ends each row whose "newest" is after the mark (`settle_later`, issue 1243). It reads
the same "newest" as the lists, so it covers each kind and each path. The lists do not wait
for the step: it only makes the return final. If the mail goes in less than one minute, the
thing goes back to Later, as before that mail.

The other kinds need none: a topic and a rule proposal have no event, and each move of a job
adds one.

**A commitment** comes back with the step `reopen_deferred` of the engine, as each `defer`
does now. The engine runs it at its start and one time each minute, so a commitment comes
back at most about one minute after the start of the day. Until that step, Later has it and
the brief does not, so it is always in one place. The other kinds come back at the first
read of the day.

### The store

```sql
CREATE TABLE later (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,   -- 'v', 'cs', 'j', 'p', 'g', 'rp' or 'w'
  row_id INTEGER NOT NULL,
  until TEXT NOT NULL,  -- YYYY-MM-DD
  mark INTEGER NOT NULL,
  since INTEGER NOT NULL,
  ended_at INTEGER,     -- brought back, set aside again, or decided
  back INTEGER NOT NULL, -- 1: the person brought it back
  entry INTEGER         -- the ledger entry of the answer that it is a part of
);
CREATE UNIQUE INDEX later_now ON later(kind, row_id) WHERE ended_at IS NULL;
```

The rows stay as the record of the decisions. A row holds no text of a mail. There is no
foreign key: a row whose thing is gone does not wait, so no list of Later shows it.

**Done with a conversation.** A conversation has no verb that ends it: `mute` also hides
the next mail. So "Done" is a row of `later` with the day `9999-12-31`, which means "until
a new mail comes". The mark, the triggers and `settle_later` do the rest, so a mail that
comes after it brings the conversation back. The lists of Later, their counts and the brief
leave these rows out. `POST /api/later` refuses that day, so no person can set it.
`POST /api/items/{id}/done {"seen"}` adds the row. `seen` has each mail of the conversation
that the person saw. If the conversation has a mail of another person that is not in `seen`,
the answer is a 409 and nothing is written: a mail that the person did not see never goes
away. The check reads no date and no order of the mails, because a mail with an old date can
come late. A mail that Iris did not read yet counts too. The person did not see a mail with no text:
the page shows only who wrote it. So a page does not name it (`reading` in the answer of
`GET /api/threads/t-N/reply`), and the engine refuses the answer until the text is here, also when `seen` names it. After 3 tries that fail it does not
count: the brief itself says how many mails Iris could not read. Dangerous mail does not
count, because the conversation does not show it. A retry changes nothing.
The page of a conversation shows the newest 20 mails and the late ones, and says how many
others there are. A late mail came since the last Done or Later, and has a date before a mail
that was here already (`2026-11-17-write.md`, section 5: at most the 100 that came last).
The page names the others too, because the person knows that they are there. Each mail that comes after
the page read its mails shows on the page first, or the count of the older ones goes up.
The page takes the others from the sources of the conversation. A mail that Iris did not
read yet is no source. So such a mail that the page does not show stops the answer until Iris
read it.
`POST /api/later/remove` takes it back, and `GET /api/items/{id}/undo` says how the
conversation is away.

**A task and its conversation.** The brief shows a task that you owe and the conversation of
its mail as one row. So one answer ends both. `close`, `decline` and `defer` of a commitment
take the optional field `seen`: each mail of the conversation that the person saw. In the
transaction of the answer, the engine adds the row of "Done" for each conversation of a mail
of the commitment, with the ledger entry of the answer in `entry` (migration 80). The answer
of the verb has this ledger entry too. The rules are:

- The answer to the task never fails because of the conversation. A conversation stays in the
  brief if it has a mail of another person that is not in `seen`. It stays as it is if it is
  away or does not wait.
- A conversation with another task that waits stays: it is one row with that task now. The
  answer to the last of them ends it.
- With no `seen`, the conversation stays: an agent and an old client change the task only.
- The page of a task shows the conversation of the mail that made the task, and names its
  mails. A task can have a mail of a second conversation too. The page does not show that
  conversation, so it has a row of its own in the brief, and no answer to the task ends it.
- The trigger `later_entry_undone` ends the rows of an entry when the ledger marks the entry
  as undone. So each way to undo the answer brings back both: the undo of the item, the undo
  in the ledger, `/api/later/remove` for a deferred task, and `/api/later/remove` for the
  conversation. When the task changed after the answer, the answer stands, and
  `/api/later/remove` for the conversation brings back the conversation only.
- One press is one decision, so the list of decisions leaves out the rows with an `entry`.

A commitment has no row. Its status `deferred` and its field `deferred_until` are the one
source, as now.

### The endpoints of Later

`POST /api/later {"id", "until", "seen"}`. `seen` is optional, for a conversation and for a new
person. The rule: a mail that came after the page or the row of the person was read never goes
away with their answer. `seen` says what was there at that read. For a conversation it has
each mail, also one that the page folds or only counts. For a new person it has the mail that
came last (`newest` of the gate and of `GET /api/senders/{id}`), because the page shows the
newest 5 mails by date and says how many there are. When the thing has a later mail, the
answer is a 409, in the same write transaction, and nothing changes. Without `seen` there is
no such check: an agent and an old client set the thing aside as it is. `until` is a day
(`YYYY-MM-DD`) after today in the time zone of the owner. In one write transaction, the engine checks that the thing waits, reads
"newest" as the mark, ends the row that is not ended, and adds the new row. If the thing is
away already with the same day, nothing changes. The answer is the entry of the list below,
with `record`: the ID of the new row, or `null` when nothing changed. A client gives it to
`POST /api/later/remove`, so its undo takes back its own decision, and never a later one from
another window (409). A client that lost the answer reads the number again: it is in `away` of
`GET /api/items/{id}/undo` and `GET /api/senders/{id}`, and in the undo of the list of
decisions.

For `c-`, one write transaction holds the check of the day, the approval and the apply of
`defer`. If the commitment is deferred to the same day already, the engine adds no changeset
and no ledger entry, and gives the same answer. So a retry, and a second request at the same
time, change nothing. Specification 2, section 4, has this exception to its two steps, with
the behavior after a crash.

`POST /api/later/remove {"id"}` ends the row if the thing is away. If it is not away, also
because it came back by itself or because the person decided it, the request is a success
with no change. For a deferred commitment, the engine undoes the applied `defer` entries of
the item, the newest first, until the commitment is not deferred. All these undos and their
applies are one transaction: if one of them cannot put the commitment back, nothing changes.
A `defer` of an agent or a rule can hold more than one item, and its undo puts back all of
them. The engine refuses the remove for such an entry (409), and nothing changes: the person
can undo the full entry in the ledger.
The answer is `{"id"}`.

| Case | Status |
|---|---|
| `until` is no day or is not after today; an ID of another kind, or no ID; `seen` for another kind | 400 |
| No such thing | 404 |
| Set aside: the thing does not wait now, or the commitment is not open or deferred | 409 |
| Set aside with `seen`: a mail came after the person looked | 409 |
| Remove: the undo of a `defer` is refused | 409 |

`GET /api/later?limit=&after=` gives `{"count", "things", "next"}`, the first day first.
A thing is `{"id", "title", "until", "since"}`, and a commitment also has `direction`
(`you_owe` or `owed_to_you`). The title is the title of the item or the
topic, the reason of the change, the goal of the job, the name or the address of the sender,
the text of the watch, or the name of the rule. `since` is `null` for a commitment with no
`defer` entry in the ledger. The list has the deferred commitments too.

**Hostile mail**: an item whose mail is hostile is not in Later, not in `count` and not in
`away`, as for each read of an item (issue 112). For a commitment, set aside and remove give
404. The status and the row do not change, so if the mail is not hostile again, the thing is
in Later or in the brief as before.

### The brief

- `conversations`, `gate` and `review` leave out what is away: their lists, counts and pages
  (`/api/brief/conversations`, `/api/gate`).
- `later` is new: the first 20 things of `GET /api/later`, with `count` and `next`, and
  `away`: a map from the ID to the day of each `cs-`, `j-`, `p-`, `g-`, `rp-` and `w-` that
  is away. The client reads five of these kinds from endpoints that other places show too
  (`/api/changesets`, `/api/jobs`, `/api/matters`, `/api/policy`, `/api/watches`), so
  those answers keep each entry, and the client leaves the IDs of `away` out of the brief.
  Each of these answers also says itself what is away (issue 1345). The client uses that
  only while it has no brief.
- `gate` has the first 200 senders, and the client reads the senders and their count only
  there (issue 1348). One answer has the senders, their count and what is away, so they
  always agree.
- The section `strangers` lists items, not senders, and does not change. The new look
  reads `gate`.
- An answer to a sender checks the gate with the senders that are away. So the person can
  accept a sender from Later.

Each deadline stays. A change that is away expires after 14 days, and a job that is away
still has its due date: neither reads `later`.

### What you decided

`GET /api/decisions?limit=&after=` gives `{"decisions", "next"}`, newest first by time, then
by source and row ID.

A decision is `{"kind", "decision", "id", "title", "entry", "rule", "at", "count", "until",
"undone", "undo"}`. `entry` is the ledger entry of a state verb, and `rule` is the number of the
rule that an accept made, while the active policy has it. Both are `null` for the others, and
neither depends on `undo`, so a client can open the page of the thing with no way back. `count` is the count of the actions of a denied change, or of the items of a state verb, and
1 for the others. `until` is the day of a thing set aside or of a `defer`. `undo` is `null`, or `{"path", "body"}` of the POST
that takes the decision back now.

| `kind` | `decision` | Source and time | `undo` |
|---|---|---|---|
| `item` | the state verb | `ledger.at` of an applied or undone entry that the person decided | `/api/ledger/{id}/undo`, while `ledger_can_undo` has the entry |
| `sender` | `accept`, `decline`, `trust`, `reopen` | the new table `sender_decision` | `/api/senders/{id}/reopen?decision=<row>`, for the newest decision of a sender if it is not `reopen`. `<row>` is the row of `sender_decision`. If the newest decision has another row, the call changes nothing: it is a 409, or a 200 with `changed: false` when the sender waits already (a repeat of the same Undo) |
| `change` | `deny` | `changeset_action.decided_at` of the actions in `denied` with `decided_by = 'person'`, by change and time. An action that the engine denied is not in the list and not in `count` | `/api/changesets/{id}/reopen` ([the ways back](2026-12-27-ways-back.md)) |
| `change` | `withdraw` of the person | `changeset_withdrawal.at`. `count` is the count of the cancelled actions, 0 if each one was closed before | `null` |
| `topic` | `accept`, `decline` | the new table `matter_decision`: the answer to a matter that Iris or an agent proposed | `/api/matters/{id}/reopen` |
| `rule` | `accept`, `dismiss` | `rule_proposal.updated_at` | `/api/policy/remove` for an accepted rule that the active policy has, while `policy.toml` is the active policy. For a dismissed proposal, the way back of [the ways back](2026-12-27-ways-back.md) |
| `watch` | `close` | the new column `watch.removed_at` | `/api/watches/{id}/restore` |
| `later` | `later`, or `done` for a conversation that is done until a new mail comes (`until` is `null`) | `later.since` | `/api/later/remove` with the `record` of this decision, while it hides the thing |

- `sender_decision(id, sender_id, decision, at)` gets one row in the transaction of each
  answer that changes a sender. An answer that changes nothing adds no row. Its foreign key
  deletes the rows with the sender. The migration copies each accept, trust and decline
  that `sender` holds, with its stored time. An older reopen has no time, so it is not in
  the list.
- `matter_decision(id, matter_id, decision, at)` gets one row from a trigger when a proposal
  becomes `confirmed` or `declined`. `matter` cannot be the source: the delete of a
  confirmed topic replaces its time, or deletes the row. An accepted topic that the person
  deleted has `undone: true`, and `id` and `title` are `null` when its row is gone. The
  migration copies each decision that `matter` holds. For a topic deleted before the
  migration, that is a `decline` with the time of the delete: the store cannot tell the two.
- `POST /api/watches/{id}/remove` sets `removed_at` in place of the delete. Each read of
  a watch, the check for new mail and the limit of 100 leave a removed watch out. So a
  removed watch gets no match, and its place is free. `POST /api/watches/{id}/restore`
  sets it to NULL, and refuses (409) when 100 watches wait already and this one would
  wait too. The list then gives `undo: null`. A watch that waited finds the mail that
  came while it was removed, at the next check, because it searches from its start. A
  watch that the person removed before the migration has no record. The tool
  `watch_remove` and `iris watch remove` delete the row, as now: an agent can call them,
  and Iris cannot know who did. So the list has only the removals of the web client, and
  nobody can restore the others. A restored watch is not a closed watch, so it leaves
  the list.
- An item whose mail is hostile has the title `null` (issue 112), as in the ledger.
- A decision that the person took back stays in the list with `undone: true`. A watch, a
  "no" to a change, an answer to a topic and a dismissed rule leave the list.
- An approval is not in the list. The ledger shows what it did.

## Options not chosen

- A column on each table: seven migrations, and each writer must keep it.
- A trigger on each new event that ends the row: many tables write events, and a new one
  can miss it. A read of "newest" needs none. The triggers for decisions stay few: each one
  is on the one column that holds the decision.
- A step of the engine at the start of the day: the read of `until` is enough, and a
  stopped engine cannot make the thing late.
- One log table for each decision: it copies the sources that have a time already.
- A field `later` in each document of the five lists: it changes the schema of the
  changeset and the job.

## Failure list

Supported inputs: the IDs and the days of the tables above. Each other input gets 400, 404
or 409, and nothing changes.

| Case | Result | Test |
|---|---|---|
| A mail arrives between the look of the person and the POST, with `seen` | 409, nothing changes, and the page shows the mail | `later_refuses_what_the_person_did_not_see` |
| The same, without `seen` or for a thing of another kind | The mark covers the mail, so the thing stays away. The day still brings it back. A limit issue records it | `later_mark_is_of_the_write` |
| Two tabs set the same thing aside | The writes run one after the other. The last day wins, and one row is not ended | `later_twice_keeps_one_row` |
| A POST is sent again after a lost answer, or two come at the same time | No second row or ledger entry. The answer has the same thing, with `record: null`. For a `defer` of the page of a task, it has the same `entry` | `later_twice_keeps_one_row`, `the_same_request_at_the_same_time_is_one_decision`, `the_same_defer_again_is_one_decision` |
| A rule approved one action of a change that is away. Its policy changes, and the action goes back to review | The change shows, with no new revision | `an_action_that_goes_back_to_review_shows_the_change` |
| The person declines a sender that is away, then reopens it | The sender is at the gate again. The same for a mute and its undo | `a_decision_that_is_taken_back_shows_the_thing` |
| The answer to a task gets lost on the way back, or the undo comes from another window | The task and its conversation change in one transaction, so both have the new state or none has it. The undo needs only the ledger entry | `an_answer_to_a_task_ends_its_conversation_and_undo_brings_back_both` |
| A mail comes between the look of the person and the answer to the task | The task gets the answer. The conversation stays | `an_answer_to_a_task_leaves_a_conversation_with_news` |
| A mail comes after the answer to the task, and the person then takes the answer back | The conversation is back since the mail. The undo changes the task only | `a_new_mail_after_the_answer_brings_the_conversation_back` |
| A new mail brings a thing back, and Iris then deletes or moves the mail | The thing stays in the brief | `a_thing_that_came_back_stays_back` |
| One `defer` of an agent holds two commitments, and the person removes one from Later | 409, and both stay deferred | `an_undo_of_a_shared_defer_is_refused` |
| An agent removes a watch | The row is deleted, and the list of decisions does not have it | `only_the_person_removes_with_a_record` |
| A first sync adds old mail to the thread | The thing comes back early. A thing that shows too early is safe | `a_new_mail_brings_it_back` |
| The owner changes the time zone | The day counts in the new zone at the next read | `the_day_is_of_the_owner` |
| Understanding makes the item again with a new ID | The old ID does not wait. The new item shows in the brief | `a_gone_thing_is_not_in_later` |
| The person decides a thing that is away | It does not wait, so it leaves Later | `a_decided_thing_leaves_later` |
| A crash | Each POST is one transaction, also for a commitment: all of it stays, or nothing | `an_undo_of_defer_is_full_or_nothing` |
| An undo with `record` after another window set the thing aside again | 409, and the later decision stays | `a_step_is_taken_back_only_while_it_stands` |
| The undo of `defer` after the item changed | 409, and the commitment stays deferred until its day | `an_undo_of_defer_is_full_or_nothing` |
| Two decisions with the same time at the end of a page | The keys have the source and the row ID, so no decision is lost | `decisions_page_with_equal_times` |

## Impact

- `crates/iris-store`: three migrations, `watch.rs`.
- `crates/iris-senders/src/gate.rs`: the rows of `sender_decision`.
- `crates/iris-api`: `later.rs` and `decisions.rs` (new), `read.rs`, `gate.rs`, `review.rs`,
  `watch.rs`, the README.
- `docs/spec/01-mirror-store-forms.md`: the tables and the ID form `rp-`.
- `docs/spec/02-changeset-policy-ledger.md`, section 4: `defer` in one transaction (in this PR).
- `client/dev/fixtures.ts`: the new answers. No screen changes.

## Assumptions

- A message, a job event, a session and a matter never get a used row ID again.
  Evidence: `AUTOINCREMENT` in `schema_1.sql`, `schema_14.sql`, `schema_16.sql`,
  `schema_21.sql`.
- Job events are never deleted. Evidence: the trigger `job_event_delete`
  (`schema_14.sql`). No code deletes a session. Evidence:
  `grep -rn "DELETE FROM job_session" crates/*/src` gives nothing.
- Each move of a job adds an event. Evidence: the trigger `job_row` (`schema_14.sql`).
- An agent cannot call `/api/later`. Evidence: a session has its own socket with its own
  verbs (`crates/iris/src/sessions`), and its sandbox has no other network
  (`docs/specs/2026-11-17-session-sandbox.md`).
- A sender decision has only four writers. Evidence: `gate.rs` holds `accept`, `decline`,
  `trust` and `reopen`, and no other code writes `declined_at`.
- The cost of the reads is small. The rows of `later` that are not ended are few, and each
  "newest" is an index search. Evidence: a page of 200 decisions from 10,000 ledger
  entries takes 84 ms in a debug build, with no index on the time.

## External writes

None. Nothing here calls a provider. `defer` and its undo change the store only.

## Open questions

None.

## Acceptance criteria

1. For each kind of the table, a POST takes the thing out of the brief and puts it in Later.
   Red if a kind stays in its list, its count or `away`.
2. At the start of the day in the zone of the owner, the thing is in the brief again (a
   commitment after the next step of the engine). Red
   with a day in UTC.
3. A new mail, a new revision, or a new question brings the thing back before the day. Red
   without the mark.
4. A change that is away still expires. Red if the expiry reads `later`.
5. Each decision of the table is in the list with its stored time, and its `undo` call works
   when a test sends it. Red if an `undo` gives an error.

## Verify

```bash
cargo test -p iris-api --test later --test decisions
cargo test -p iris-store -p iris-senders
scripts/local-ci/run.sh
```

## Rollout

The migrations run at the first start. An older program refuses the newer store, as for each
migration.

To roll back, use the steps of `docs/DEPLOYMENT.md`: restore the backup that you made with
`iris backup` before the update, then start the older program. The decisions, days and
ledger entries after that backup are lost, and the next sync gets the mail again. If there
is no backup, go forward: a new version can stop the use of the tables, and they can stay.

## Risks

A thing that stays hidden by mistake is the main risk. The mark, the day and the condition
"waits" each show the thing when in doubt, and "Later" lists it all the time. "Rollout" has
the steps to roll back.

## Plan

1. R6-41: this spec.
2. R6-41: Later (`later`, three endpoints, the brief).
3. R6-41: the decisions list (`sender_decision`, `watch.removed_at`, two endpoints).

## Test plan

The tests of the failure list and of the acceptance criteria, on the synthetic store. A
property test sets random things aside with random days and events, and compares the brief and
Later with a simple model: each waiting thing is in exactly one of the two.

## Spec checks

- [x] Each assumption holds with a second caller, worker or tab: one write transaction, and
      the unique index `later_now`.
- [x] Each assumption holds when an outcome is unknown: a second POST gives the same state.
- [x] Each dropped mechanism (triggers, an engine step) is unnecessary, because a read
      computes the state.
- [x] Each "idempotent" step is not check-then-act: the check and the write are one
      transaction.
- [x] Each property that the design depends on has a test or a command that shows it.
- [x] The spec addresses the hardest problem: the return of a thing on each new event.
- [x] Each acceptance criterion can go red.
- [x] The assumptions do not contradict each other.
- [x] The failure list names the supported inputs and the safe result for all other input.
