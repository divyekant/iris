-- Migration 82: a message is back after step 2 of the undo of a `trash` only
-- when there is evidence (docs/specs/2026-12-25-one-mail-undo-and-files.md,
-- section 1, issue 1251).

-- The messages that step 2 (`archive`) of an undo did not change and read at
-- the provider with no INBOX and no TRASH. A message in the trash has no INBOX
-- too, so it gets no row. The claim of the action and the recovery write the
-- rows.
CREATE TABLE IF NOT EXISTS ledger_undo_in_place (
  action_id INTEGER NOT NULL REFERENCES changeset_action(id),
  -- No foreign key to message, as in ledger_message.
  message_id INTEGER NOT NULL,
  PRIMARY KEY (action_id, message_id)
) WITHOUT ROWID;

-- An older step 2 did not save this, and its state alone is not evidence: it
-- read a message in the trash as "nothing to change" too. So a row needs the
-- labels of the mirror, which hold the last read at the provider: no INBOX
-- and no TRASH. A message with no such labels stays not back, and an entry that
-- is not `undone` keeps its undo. Also no row if a different entry changed
-- the message after the trash and before step 2: then step 2 did not read the
-- message.
INSERT OR IGNORE INTO ledger_undo_in_place(action_id, message_id)
  SELECT s.action_id, am.message_id FROM ledger_undo s
  JOIN changeset_action a ON a.id = s.action_id
  JOIN ledger sl ON sl.action_id = s.action_id
  JOIN action_message am ON am.action_id = s.action_id
  WHERE s.step = 2
    AND (a.state IN ('applied', 'undone')
         OR EXISTS (SELECT 1 FROM ledger_message sm
                    WHERE sm.ledger_id = sl.id AND sm.message_id = am.message_id
                      AND sm.listed = 'skipped'))
    AND NOT EXISTS (SELECT 1 FROM ledger_message sm
                    WHERE sm.ledger_id = sl.id AND sm.message_id = am.message_id
                      AND sm.listed IS NOT 'skipped')
    AND NOT EXISTS (SELECT 1 FROM ledger_message x JOIN ledger xl ON xl.id = x.ledger_id
                    WHERE x.message_id = am.message_id
                      AND x.ledger_id > s.ledger_id AND x.ledger_id < sl.id
                      AND (x.done = 1 OR x.listed = 'unknown')
                      AND NOT EXISTS (SELECT 1 FROM ledger_undo u
                                      WHERE u.action_id = xl.action_id AND u.ledger_id = s.ledger_id))
    AND NOT EXISTS (SELECT 1 FROM message_label ml JOIN label b ON b.id = ml.label_id
                    WHERE ml.message_id = am.message_id AND b.provider_id IN ('INBOX', 'TRASH'));

DROP VIEW ledger_message_back;

-- Each row of ledger_message, with `back`: 1 when the newest confirmed
-- change of the message in the chain of undos of the entry is an undo of the
-- entry. The chain follows step 1 links: each one reverses the entry before
-- it, so an odd depth is back. A `trash` of a message with no INBOX also
-- needs a later step 2 (`archive`) that confirmed the message, or that read the
-- message in place: its row is in ledger_undo_in_place.
--
-- `open` is 1 when an open undo of the entry has the message: a whole undo,
-- or a part with the message.
CREATE VIEW ledger_message_back AS
  SELECT lm.ledger_id, lm.message_id, lm.pre, lm.post, lm.done, lm.listed,
    (WITH RECURSIVE chain(id, action_id, target, depth) AS (
       SELECT lm.ledger_id, 0, 0, 0
       UNION ALL
       SELECT n.id, n.action_id, chain.id, chain.depth + 1
       FROM chain
       JOIN ledger_undo u ON u.ledger_id = chain.id AND u.step = 1
       JOIN ledger n ON n.action_id = u.action_id
       JOIN ledger_message x ON x.ledger_id = n.id AND x.message_id = lm.message_id AND x.done = 1)
     SELECT r.depth % 2 = 1
       AND (NOT EXISTS (SELECT 1 FROM ledger t JOIN changeset_action ta ON ta.id = t.action_id
                        JOIN ledger_message tm ON tm.ledger_id = t.id AND tm.message_id = lm.message_id
                        WHERE t.id = r.target AND ta.verb = 'trash'
                          AND NOT EXISTS (SELECT 1 FROM json_each(tm.pre) WHERE value = 'INBOX'))
            OR EXISTS (SELECT 1 FROM chain c
                       JOIN ledger_undo s ON s.ledger_id = c.id AND s.step = 2
                         AND s.action_id > r.action_id
                       WHERE EXISTS (SELECT 1 FROM ledger_undo_in_place p
                                     WHERE p.action_id = s.action_id AND p.message_id = lm.message_id)
                          OR EXISTS (SELECT 1 FROM ledger sl
                                     JOIN ledger_message sm ON sm.ledger_id = sl.id
                                       AND sm.message_id = lm.message_id
                                       AND sm.done = 1
                                     WHERE sl.action_id = s.action_id)))
     FROM chain r ORDER BY r.id DESC LIMIT 1) AS back,
    EXISTS (SELECT 1 FROM ledger_undo u JOIN changeset_action a ON a.id = u.action_id
            WHERE u.ledger_id = lm.ledger_id
              AND coalesce(a.state, 'proposed') IN ('proposed', 'in_review', 'approved')
              AND (NOT EXISTS (SELECT 1 FROM ledger_undo_part WHERE action_id = a.id)
                   OR EXISTS (SELECT 1 FROM ledger_undo_part p
                              WHERE p.action_id = a.id AND p.message_id = lm.message_id))) AS open
  FROM ledger_message lm;
