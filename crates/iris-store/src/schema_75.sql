-- Migration 75: undo for a part of a ledger entry
-- (docs/specs/2026-12-25-one-mail-undo-and-files.md, card R6-42).
--
-- 1. The table ledger_undo_part names the messages of an undo that takes
--    back only a part of its entry. An undo with no row takes back each one.
-- 2. The view ledger_message_back says if a message of an entry is back, and
--    if an open undo of the entry has it.
-- 3. The trigger ledger_undo_insert permits more than one open undo of an
--    entry, if each one is a part and no two parts share a message. Each
--    other rule of migration 60 stays.
-- 4. For an entry with messages, the view ledger_can_undo needs a message
--    that is not back and that no open undo has. Each other rule of
--    migration 60 stays.

CREATE TABLE IF NOT EXISTS ledger_undo_part (
  action_id INTEGER NOT NULL REFERENCES changeset_action(id),
  -- No foreign key to message, as in ledger_message.
  message_id INTEGER NOT NULL,
  PRIMARY KEY (action_id, message_id)
) WITHOUT ROWID;

-- The rows exist before the link of the action, so the trigger
-- ledger_undo_insert checks them. They do not change after it.
CREATE TRIGGER IF NOT EXISTS ledger_undo_part_insert BEFORE INSERT ON ledger_undo_part
WHEN EXISTS (SELECT 1 FROM ledger_undo WHERE action_id = new.action_id)
BEGIN
  SELECT RAISE(ABORT, 'iris: the part of an undo does not change');
END;

CREATE TRIGGER IF NOT EXISTS ledger_undo_part_change BEFORE UPDATE ON ledger_undo_part
BEGIN
  SELECT RAISE(ABORT, 'iris: the part of an undo does not change');
END;

CREATE TRIGGER IF NOT EXISTS ledger_undo_part_delete BEFORE DELETE ON ledger_undo_part
BEGIN
  SELECT RAISE(ABORT, 'iris: the part of an undo does not change');
END;

-- Each row of ledger_message, with `back`: 1 when the newest confirmed
-- change of the message in the chain of undos of the entry is an undo of the
-- entry. The chain follows step 1 links: each one reverses the entry before
-- it, so an odd depth is back. A `trash` of a message with no INBOX also
-- needs a later step 2 (`archive`) that confirmed the message, or that is
-- applied and found nothing to change.
--
-- `open` is 1 when an open undo of the entry has the message: a whole undo,
-- or a part with the message.
CREATE VIEW IF NOT EXISTS ledger_message_back AS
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
                       JOIN changeset_action b ON b.id = s.action_id
                       WHERE (b.state IN ('applied', 'undone')
                              AND EXISTS (SELECT 1 FROM action_message am
                                          WHERE am.action_id = b.id AND am.message_id = lm.message_id))
                          OR EXISTS (SELECT 1 FROM ledger sl
                                     JOIN ledger_message sm ON sm.ledger_id = sl.id
                                       AND sm.message_id = lm.message_id AND sm.done = 1
                                     WHERE sl.action_id = b.id)))
     FROM chain r ORDER BY r.id DESC LIMIT 1) AS back,
    EXISTS (SELECT 1 FROM ledger_undo u JOIN changeset_action a ON a.id = u.action_id
            WHERE u.ledger_id = lm.ledger_id
              AND coalesce(a.state, 'proposed') IN ('proposed', 'in_review', 'approved')
              AND (NOT EXISTS (SELECT 1 FROM ledger_undo_part WHERE action_id = a.id)
                   OR EXISTS (SELECT 1 FROM ledger_undo_part p
                              WHERE p.action_id = a.id AND p.message_id = lm.message_id))) AS open
  FROM ledger_message lm;

DROP TRIGGER ledger_undo_insert;

CREATE TRIGGER ledger_undo_insert BEFORE INSERT ON ledger_undo
WHEN NOT EXISTS (SELECT 1 FROM changeset_action a JOIN changeset c ON c.id = a.changeset_id
                 WHERE a.id = new.action_id AND a.state IS NULL AND c.author_kind = 'person')
  OR NOT EXISTS (SELECT 1 FROM ledger WHERE id = new.ledger_id
                   AND state IN ('applied', 'failed') AND undo = 'inverse')
  -- The target is the entry. Step 1 is the inverse of the verb of the
  -- entry, with the same arguments. Step 2 is the `archive` after the `untrash` of a `trash`.
  OR NOT EXISTS (SELECT 1 FROM changeset_action a, ledger l
                 JOIN changeset_action o ON o.id = l.action_id
                 WHERE a.id = new.action_id AND l.id = new.ledger_id
                   -- The target is the whole entry.
                   AND json(a.targets) = json_object('ledger', json_array('l-' || l.id))
                   AND ((new.step = 1 AND json(a.args) = json(o.args)
                         AND o.verb || '>' || a.verb IN (
                           'archive>inbox', 'inbox>archive', 'read>unread', 'unread>read',
                           'label>unlabel', 'unlabel>label', 'trash>untrash', 'untrash>trash'))
                        -- The undo of a state entry: `restore`, with no arguments.
                        -- An entry from before migration 26 has no IDs of its
                        -- correction rows, so it has no undo.
                        OR (new.step = 1 AND json(a.args) = '{}' AND a.verb = 'restore'
                            AND o.verb IN ('close', 'decline', 'defer', 'correct', 'skip', 'mute', 'dismiss')
                            AND json_type(l.ops, '$.corrections') = 'array')
                        -- The undo of a change of a draft: a `draft` action whose
                        -- arguments are the content before the change. A reply
                        -- takes no subject: the draft keeps its subject.
                        OR (new.step = 1 AND o.verb = 'draft' AND a.verb = 'draft'
                            AND json_extract(l.ops, '$.call') = 'drafts.update'
                            AND l.state = 'applied' AND l.call = 1
                            AND json(a.args) = CASE
                              WHEN json_extract(l.ops, '$.thread') IS NULL
                                THEN json(json_extract(l.pre, '$.draft.content'))
                              ELSE json_remove(json_extract(l.pre, '$.draft.content'), '$.subject') END)
                        OR (new.step = 2 AND o.verb = 'trash' AND a.verb = 'archive'
                            -- Step 1 of the same entry, in the same changeset.
                            AND EXISTS (SELECT 1 FROM ledger_undo u1
                                        JOIN changeset_action a1 ON a1.id = u1.action_id
                                        WHERE u1.ledger_id = new.ledger_id AND u1.step = 1
                                          AND a1.changeset_id = a.changeset_id))))
  -- A part names only mail that the entry changed, of a mailbox verb.
  OR EXISTS (SELECT 1 FROM ledger_undo_part p
             WHERE p.action_id = new.action_id
               AND NOT EXISTS (SELECT 1 FROM ledger_message lm JOIN ledger l ON l.id = lm.ledger_id
                               JOIN changeset_action o ON o.id = l.action_id
                               WHERE lm.ledger_id = new.ledger_id AND lm.message_id = p.message_id
                                 AND lm.done = 1
                                 AND o.verb IN ('archive', 'inbox', 'read', 'unread', 'label',
                                                'unlabel', 'trash', 'untrash')))
  -- One open undo of a mail: an open action of another undo changeset of
  -- the entry has a part, this action has a part, and they share no mail.
  -- A whole undo has each mail. One action of each step in a changeset.
  OR EXISTS (SELECT 1 FROM ledger_undo u JOIN changeset_action a ON a.id = u.action_id
             JOIN changeset_action na ON na.id = new.action_id
             WHERE u.ledger_id = new.ledger_id
               AND coalesce(a.state, 'proposed') IN ('proposed', 'in_review', 'approved')
               AND ((a.changeset_id = na.changeset_id AND u.step = new.step)
                    OR (a.changeset_id <> na.changeset_id
                        AND (NOT EXISTS (SELECT 1 FROM ledger_undo_part WHERE action_id = u.action_id)
                             OR NOT EXISTS (SELECT 1 FROM ledger_undo_part WHERE action_id = new.action_id)
                             OR EXISTS (SELECT 1 FROM ledger_undo_part p
                                        JOIN ledger_undo_part q ON q.message_id = p.message_id
                                        WHERE p.action_id = u.action_id AND q.action_id = new.action_id)))))
BEGIN
  SELECT RAISE(ABORT, 'iris: this undo link is not allowed');
END;

DROP VIEW ledger_can_undo;

CREATE VIEW ledger_can_undo AS
  SELECT l.id AS ledger_id FROM ledger l
  WHERE l.state IN ('applied', 'failed') AND l.undo = 'inverse'
    AND (EXISTS (SELECT 1 FROM ledger_message_back lm
                 JOIN message m ON m.id = lm.message_id AND m.gone_at IS NULL
                 WHERE lm.ledger_id = l.id AND lm.done = 1 AND lm.back = 0 AND lm.open = 0)
         -- An entry with no messages: one open undo at a time.
         OR (NOT EXISTS (SELECT 1 FROM ledger_undo u JOIN changeset_action a ON a.id = u.action_id
                         WHERE u.ledger_id = l.id
                           AND coalesce(a.state, 'proposed') IN ('proposed', 'in_review', 'approved'))
             AND (
         -- A state entry changed items, not messages: its `post` holds them.
         EXISTS (SELECT 1 FROM changeset_action o, json_each(l.post) p
                    WHERE o.id = l.action_id
                      AND o.verb IN ('close', 'decline', 'defer', 'correct', 'skip', 'mute', 'dismiss')
                      AND json_type(l.ops, '$.corrections') = 'array')
         OR (json_extract(l.ops, '$.call') = 'drafts.update' AND l.state = 'applied' AND l.call = 1
             -- Checks of section 1 that the store shows: the draft is not
             -- sent, is in a form that Iris writes, and has no claimed send.
             AND EXISTS (SELECT 1 FROM draft d JOIN account ac ON ac.id = d.account_id
                         WHERE d.id = json_extract(l.ops, '$.draft')
                           AND d.sent_at IS NULL AND d.foreign_at IS NULL
                           AND (ac.state IS NULL OR ac.state NOT IN ('removing', 'removed')))
             -- The checks of iris_changeset::change_denied, for no action:
             -- no claimed send, no open send action, no send mark of a
             -- press with no send yet (younger than MARK_MS, 24 hours),
             -- and no open change or undo of the draft.
             AND NOT EXISTS (SELECT 1 FROM ledger_send s
                             WHERE s.draft_id = json_extract(l.ops, '$.draft'))
             AND NOT EXISTS (SELECT 1 FROM action_draft o JOIN changeset_action b ON b.id = o.action_id
                             LEFT JOIN ledger bl ON bl.action_id = b.id
                             WHERE o.draft_id = json_extract(l.ops, '$.draft')
                               AND ((b.verb = 'send'
                                     AND b.state IN ('proposed', 'in_review', 'approved', 'held'))
                                    OR (b.verb = 'draft'
                                        AND (b.state IN ('approved', 'held') OR bl.state = 'writing'))))
             AND NOT EXISTS (SELECT 1 FROM write_send w
                             JOIN changeset_action b ON b.id = w.action_id
                             JOIN changeset c ON c.id = b.changeset_id
                             WHERE w.send_action_id IS NULL AND c.state <> 'withdrawn'
                               AND b.state IN ('approved', 'held', 'applied')
                               AND w.created_at > (julianday('now') - 2440587.5) * 86400000 - 86400000
                               AND (EXISTS (SELECT 1 FROM draft d
                                            WHERE d.id = json_extract(l.ops, '$.draft')
                                              AND d.action_id = b.id)
                                    OR EXISTS (SELECT 1 FROM action_draft o
                                               WHERE o.action_id = b.id
                                                 AND o.draft_id = json_extract(l.ops, '$.draft'))))
             -- The newest entry of the draft. A later change or undo
             -- counts after its call started, unless Gmail rejected it.
             AND NOT EXISTS (SELECT 1 FROM ledger n
                             WHERE n.id > l.id AND json_extract(n.ops, '$.call') = 'drafts.update'
                               AND json_extract(n.ops, '$.draft') = json_extract(l.ops, '$.draft')
                               AND (n.state = 'writing'
                                    OR (n.state IN ('applied', 'undone') AND n.call = 1)
                                    OR (n.state = 'failed' AND n.error IN (
                                      'Iris does not know if the draft changed. Look at it in Gmail.',
                                      'The draft changed at Gmail during the change. Look at it in Gmail.'))))))));
