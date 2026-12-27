-- Migration 86: the ways back of three answers of the person, and the time
-- of a withdraw (issues 1298 and 1299,
-- docs/specs/2026-12-27-ways-back.md).

-- 1. A "no" to a change goes back to the review. The trigger is the one of
--    migration 22, with one more move.
DROP TRIGGER IF EXISTS action_state;

CREATE TRIGGER action_state BEFORE UPDATE OF state ON changeset_action
WHEN coalesce(old.state, '') || '>' || coalesce(new.state, '') NOT IN (
    '>proposed', '>cancelled',
    'proposed>approved', 'proposed>in_review', 'proposed>denied', 'proposed>expired',
    'proposed>cancelled', 'proposed>replaced',
    'in_review>approved', 'in_review>denied', 'in_review>expired', 'in_review>cancelled',
    'in_review>replaced',
    'approved>in_review', 'approved>denied', 'approved>expired', 'approved>cancelled',
    'approved>applied', 'approved>failed', 'applied>undone', 'failed>undone',
    -- The held outbox (docs/specs/2026-11-17-held-outbox.md, section 1).
    'approved>held', 'held>applied', 'held>failed', 'held>denied', 'held>expired',
    'held>cancelled',
    -- The person takes back a "no" (migration 86).
    'denied>in_review')
  -- Only a "no" of the person comes back, and it waits for the person
  -- again: the engine sets the review, so no rule approves it. The cancel
  -- of a send does not come back (the draft is still there). The change
  -- must be the newest revision, and not expired (section 5.5).
  OR (old.state = 'denied'
      AND (old.decided_by IS NOT 'person' OR new.decided_by IS NOT 'engine'
           OR new.verb = 'send'
           OR new.decided_at IS NULL OR new.decided_at - old.submitted_at >= 1209600000
           OR NOT EXISTS (SELECT 1 FROM changeset WHERE id = new.changeset_id
                          AND revision = new.revision AND submitted_at IS NOT NULL)))
  -- Only a send waits in the held outbox.
  OR (new.state = 'held' AND new.verb <> 'send')
  -- A held send keeps the decision that approved it.
  OR (old.state = 'approved' AND new.state = 'held'
      AND (new.decided_by IS NOT old.decided_by OR new.rule IS NOT old.rule
           OR new.policy IS NOT old.policy OR new.reason IS NOT old.reason
           OR new.decided_at IS NOT old.decided_at))
  -- A held send is denied by the release (engine) or by the cancel of a
  -- person (the reason says so).
  OR (old.state = 'held' AND new.state = 'denied'
      AND new.decided_by NOT IN ('engine', 'person'))
  OR (new.state = 'denied' AND new.decided_by = 'person' AND new.verb = 'send'
      AND old.state IN ('approved', 'held') AND new.reason IS NOT 'Cancelled in the outbox.')
  -- An applied, failed or undone action has its ledger entry in the same
  -- state (section 7.1). The trigger ledger_state writes this move.
  OR (new.state IN ('applied', 'failed', 'undone')
      AND NOT EXISTS (SELECT 1 FROM ledger WHERE action_id = new.id AND state = new.state))
  -- An applied, failed or undone action keeps the decision that approved
  -- it (section 5.1): the apply is not a decision.
  OR (new.state IN ('applied', 'failed', 'undone')
      AND (new.decided_by IS NOT old.decided_by OR new.rule IS NOT old.rule
           OR new.policy IS NOT old.policy OR new.reason IS NOT old.reason
           OR new.decided_at IS NOT old.decided_at))
  -- An action in review waits for a person (section 5.2).
  OR (old.state = 'in_review' AND new.state IN ('approved', 'denied')
      AND new.decided_by IS NOT 'person')
  -- An action whose provider calls started ends as applied or failed.
  OR (old.state IN ('approved', 'held') AND new.state NOT IN ('applied', 'failed')
      AND EXISTS (SELECT 1 FROM ledger WHERE action_id = old.id AND state = 'writing'))
  -- A withdrawn changeset applies nothing more (section 5.5). An action
  -- with a ledger row ends as its row ends.
  OR (new.state IN ('in_review', 'approved', 'held')
      AND (SELECT state FROM changeset WHERE id = new.changeset_id) = 'withdrawn')
  OR (old.state IS NULL AND new.state <> 'cancelled'
      AND (new.hash IS NULL OR new.submitted_at IS NULL
           OR NOT EXISTS (SELECT 1 FROM changeset WHERE id = new.changeset_id
                          AND revision = new.revision
                          AND submitted_at IS new.submitted_at)))
  -- No approval while a new revision is a draft (section 5.5): its submit
  -- replaces the older actions with no decision.
  OR (new.state = 'approved'
      AND (SELECT submitted_at FROM changeset WHERE id = new.changeset_id) IS NULL)
  -- An action is cancelled only with a withdraw of its changeset.
  OR (new.state = 'cancelled'
      AND (SELECT state FROM changeset WHERE id = new.changeset_id) <> 'withdrawn')
  -- Replaced only in the submit of a newer revision (trigger
  -- changeset_submit). An older action that comes back to review after the
  -- submit stays for the person (section 5.5).
  OR (new.state = 'replaced'
      AND NOT EXISTS (SELECT 1 FROM changeset WHERE id = new.changeset_id
                      AND replacing = revision AND revision > new.revision
                      AND submitted_at IS new.decided_at))
  -- Expired only 14 days after its submit (section 5.5), and not at a time
  -- after the clock of the database.
  OR (new.state = 'expired'
      AND (new.decided_at IS NULL OR new.decided_at - old.submitted_at < 1209600000
           OR new.decided_at > unixepoch('subsec') * 1000))
  -- A rule decision names a rule ID of the active policy (section 6.3).
  OR (new.decided_by IS 'rule' AND new.state IN ('in_review', 'approved', 'denied')
      AND (new.policy IS NOT (SELECT max(version) FROM policy_version)
           OR NOT EXISTS (SELECT 1 FROM policy_rule_id
                          WHERE id = new.rule AND removed_at IS NULL)))
BEGIN
  SELECT RAISE(ABORT, 'iris: this state change of an action is not allowed');
END;

-- SQLite runs the newest trigger first. The limit of migration 25 for a flagged
-- draft or send stays before `action_state`, so its reason is the one that shows.
DROP TRIGGER IF EXISTS action_flagged_write;
CREATE TRIGGER action_flagged_write BEFORE UPDATE OF state, flags ON changeset_action
WHEN new.state = 'approved' AND new.verb IN ('draft', 'send')
  AND new.decided_by IS NOT 'person'
  AND EXISTS (SELECT 1 FROM json_each(new.flags)
              WHERE value IN ('new_recipient', 'outside_thread', 'money', 'date'))
BEGIN
  SELECT RAISE(ABORT, 'iris: only a person approves a draft or a send with a warning flag');
END;

-- The measure "proposed actions that you approve without an edit" does not
-- count a decision that the person took back.
DROP TRIGGER IF EXISTS person_decision_back;
CREATE TRIGGER person_decision_back AFTER UPDATE OF state ON changeset_action
WHEN old.state = 'denied' AND new.state = 'in_review'
BEGIN
  DELETE FROM person_decision WHERE action_id = new.id;
END;

-- 2. An answer to a topic that Iris or an agent proposed goes back to the
--    proposal. `matter_member` is the view `matter_live` of migration 57
--    with the members that the person did not keep.
DROP VIEW IF EXISTS matter_member;
CREATE VIEW matter_member AS
  SELECT mi.matter_id, mi.item_id, mi.kept, i.form, msg.thread_id
  FROM matter_item mi
  JOIN item i ON i.id = mi.item_id
  JOIN item_source s ON s.item_id = i.id AND s.role = 'origin'
  JOIN message msg ON msg.id = s.message_id
  WHERE i.form IN ('commitment', 'conversation', 'record', 'signal')
    AND i.status NOT IN ('gone', 'cancelled', 'declined')
    AND (i.form <> 'signal' OR i.status = 'active')
    AND (i.form <> 'signal'
         OR coalesce(unixepoch(json_extract(i.doc, '$.expires'), 'subsec')
                     > unixepoch('now', 'subsec'), 1))
    AND i.duplicate_of IS NULL
    AND coalesce(json_extract(i.doc, '$.attention.state'), 'shown') <> 'hidden'
    AND NOT (msg.hostile IS NOT NULL AND msg.hostile NOT IN ('', '[]'))
    AND NOT EXISTS (SELECT 1 FROM message_label hml JOIN label hl ON hl.id = hml.label_id
                    WHERE hml.message_id = msg.id AND hl.provider_id = 'SPAM')
    AND NOT EXISTS (SELECT 1 FROM header hh JOIN sender hs
                      ON hs.address = hh.from_addr COLLATE NOCASE
                    WHERE hh.message_id = msg.id AND hs.kind = 'hostile');

DROP VIEW IF EXISTS matter_live;
CREATE VIEW matter_live AS
  SELECT matter_id, item_id, form, thread_id FROM matter_member WHERE kept = 1;

-- The members of the proposal at each answer, by its `matter_decision` row. The
-- way back needs each of them: a member that the person left out is not pinned,
-- so a rebuild of its mail can delete it. An answer from before this migration
-- has no row, because the store cannot say which members it had.
CREATE TABLE IF NOT EXISTS matter_answer (
  decision INTEGER PRIMARY KEY REFERENCES matter_decision(id) ON DELETE CASCADE,
  -- A JSON array of item row IDs. No foreign key: a member can go.
  members TEXT NOT NULL CHECK (json_valid(members))
);

DROP TRIGGER IF EXISTS matter_answer_add;
CREATE TRIGGER matter_answer_add AFTER INSERT ON matter_decision
BEGIN
  INSERT INTO matter_answer(decision, members)
  SELECT new.id, json_group_array(item_id) FROM matter_item WHERE matter_id = new.matter_id;
END;

-- The answers that can go back now, with their `matter_decision` row: an
-- accept while the topic did not change since then, or a decline, while each
-- member of the proposal is there: it has its row, and its mail is not gone.
-- A confirmed topic that the person deleted
-- has the decision `accept`, so it is not here. The proposal must be free and
-- valid again: no member is in another open topic, and 2 or more live members
-- are from 2 or more threads.
DROP VIEW IF EXISTS matter_can_reopen;
CREATE VIEW matter_can_reopen AS
  SELECT m.id AS matter_id, d.id AS decision
  FROM matter m JOIN matter_decision d ON d.matter_id = m.id
    JOIN matter_answer w ON w.decision = d.id
  WHERE m.author IS NOT 'person'
    AND ((m.status = 'confirmed' AND d.decision = 'accept' AND m.updated_at = m.decided_at)
      OR (m.status = 'declined' AND d.decision = 'decline'))
    AND NOT EXISTS (SELECT 1 FROM json_each(w.members)
                    WHERE value NOT IN (SELECT mi.item_id FROM matter_item mi
                                        JOIN item i ON i.id = mi.item_id
                                        WHERE mi.matter_id = m.id AND i.status <> 'gone'))
    AND NOT EXISTS (SELECT 1 FROM matter_item mi
                    JOIN matter_item o ON o.item_id = mi.item_id AND o.matter_id <> m.id AND o.kept = 1
                    JOIN matter om ON om.id = o.matter_id AND om.status IN ('proposed', 'confirmed')
                    WHERE mi.matter_id = m.id)
    AND (SELECT count(*) FROM matter_member l WHERE l.matter_id = m.id) >= 2
    AND (SELECT count(DISTINCT l.thread_id) FROM matter_member l WHERE l.matter_id = m.id) >= 2;

DROP TRIGGER IF EXISTS matter_update;

CREATE TRIGGER matter_update BEFORE UPDATE ON matter
WHEN new.id IS NOT old.id OR new.author IS NOT old.author
  OR new.model IS NOT old.model OR new.prompt IS NOT old.prompt
  OR new.run_id IS NOT old.run_id OR new.created_at IS NOT old.created_at
  -- The way back of an answer changes nothing else (the trigger
  -- matter_reopen says when it can go).
  OR (new.status = 'proposed' AND old.status IS NOT 'proposed'
      AND (new.title IS NOT old.title OR new.sealed IS NOT old.sealed))
  OR (old.status = 'declined' AND new.status IS NOT 'proposed')
  OR (old.status = 'proposed' AND (
    -- The seal goes from 0 to 1 only, and a decision needs the seal.
    new.sealed < old.sealed
    OR (new.status IS NOT 'proposed' AND new.sealed IS NOT 1)))
  OR (old.status = 'confirmed' AND (
    new.sealed IS NOT old.sealed
    OR new.status NOT IN ('proposed', 'confirmed', 'declined')
    OR (new.status = 'confirmed' AND (new.keep IS NOT old.keep
                                      OR new.decided_at IS NOT old.decided_at))
    -- The delete sets its own time as the decision and the last change.
    -- A declined matter needs 2 member rows: one with fewer goes as a row.
    OR (new.status = 'declined' AND (new.decided_at IS NOT new.updated_at
                                     OR (SELECT count(*) FROM matter_item
                                         WHERE matter_id = old.id) < 2
                                     OR new.updated_at < old.updated_at
                                     OR new.decided_at IS old.decided_at))))
BEGIN
  SELECT RAISE(ABORT, 'iris: not a valid change of a matter');
END;

DROP TRIGGER IF EXISTS matter_reopen;
CREATE TRIGGER matter_reopen BEFORE UPDATE OF status ON matter
WHEN old.status IS NOT 'proposed' AND new.status = 'proposed'
  AND NOT EXISTS (SELECT 1 FROM matter_can_reopen WHERE matter_id = old.id)
BEGIN
  SELECT RAISE(ABORT, 'iris: this answer does not go back');
END;

-- The answer leaves the record, so the next answer to the proposal gets a
-- new row with a new number.
DROP TRIGGER IF EXISTS matter_decision_back;
CREATE TRIGGER matter_decision_back AFTER UPDATE OF status ON matter
WHEN old.status IS NOT 'proposed' AND new.status = 'proposed'
BEGIN
  DELETE FROM matter_decision WHERE matter_id = new.id;
END;

-- 3. A dismissed rule proposal can open again. An accepted one cannot: the
--    person removes its rule.
DROP TRIGGER IF EXISTS rule_proposal_state;

CREATE TRIGGER rule_proposal_state BEFORE UPDATE OF state ON rule_proposal
WHEN old.state <> 'open' AND new.state IS NOT old.state
  AND NOT (old.state = 'dismissed' AND new.state = 'open')
BEGIN
  SELECT RAISE(ABORT, 'iris: a decided proposal does not change');
END;

-- 4. The time of a withdraw. A withdraw cancels the open actions in the same
--    write, so an old withdraw has its time there. An old withdraw that
--    cancelled no action has no time, and no row.
CREATE TABLE IF NOT EXISTS changeset_withdrawal (
  changeset_id INTEGER PRIMARY KEY REFERENCES changeset(id) ON DELETE CASCADE,
  -- Milliseconds since 1970-01-01 UTC.
  at INTEGER NOT NULL CHECK (typeof(at) = 'integer')
);

INSERT OR IGNORE INTO changeset_withdrawal(changeset_id, at)
SELECT c.id, max(a.decided_at) FROM changeset c
  JOIN changeset_action a ON a.changeset_id = c.id AND a.state = 'cancelled'
 WHERE c.state = 'withdrawn' AND a.decided_at IS NOT NULL GROUP BY c.id;

DROP TRIGGER IF EXISTS changeset_withdrawal_add;
CREATE TRIGGER changeset_withdrawal_add AFTER UPDATE OF state ON changeset
WHEN new.state = 'withdrawn' AND old.state <> 'withdrawn'
BEGIN
  INSERT INTO changeset_withdrawal(changeset_id, at)
  VALUES (new.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- 5. A topic and a rule proposal can wait again now, so an answer ends their
--    row of Later, as migration 76 does for the other kinds.
DROP TRIGGER IF EXISTS later_matter;
CREATE TRIGGER later_matter AFTER UPDATE OF status ON matter
WHEN old.status IS NOT new.status
BEGIN
  UPDATE later SET ended_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
   WHERE kind = 'g' AND row_id = new.id AND ended_at IS NULL;
END;
DROP TRIGGER IF EXISTS later_rule_proposal;
CREATE TRIGGER later_rule_proposal AFTER UPDATE OF state ON rule_proposal
WHEN old.state IS NOT new.state
BEGIN
  UPDATE later SET ended_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
   WHERE kind = 'rp' AND row_id = new.id AND ended_at IS NULL;
END;
-- A row of a thing that the person answered before this migration.
UPDATE later SET ended_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
 WHERE ended_at IS NULL
   AND ((kind = 'g' AND row_id IN (SELECT id FROM matter WHERE status <> 'proposed'))
     OR (kind = 'rp' AND row_id IN (SELECT id FROM rule_proposal WHERE state <> 'open')));
