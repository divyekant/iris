-- Migration 82: the order of the words of a draft (issue 1343), and the draft
-- whose words a new mail took (issue 1342). `docs/specs/2026-11-25-draft-change.md`,
-- sections 5 and 6.

-- The newest press on Send at the time of the last change of the draft in the
-- store. A press with a larger action ID has newer words. An action ID only
-- grows, and the clock of the computer can go back.
CREATE TABLE IF NOT EXISTS draft_press (
  draft_id INTEGER PRIMARY KEY REFERENCES draft(id),
  -- A row ID of `write_send`, or 0 when there was no press yet.
  action_id INTEGER NOT NULL CHECK (action_id >= 0)
);
-- An older store has only the times of the two.
INSERT OR IGNORE INTO draft_press(draft_id, action_id)
  SELECT d.id, coalesce((SELECT max(w.action_id) FROM write_send w
                         WHERE w.created_at < d.updated_at), 0)
  FROM draft d;
-- Triggers, so no writer of a draft can forget the row.
CREATE TRIGGER IF NOT EXISTS draft_press_add AFTER INSERT ON draft
BEGIN
  INSERT OR REPLACE INTO draft_press(draft_id, action_id)
    SELECT new.id, coalesce(max(action_id), 0) FROM write_send;
END;
CREATE TRIGGER IF NOT EXISTS draft_press_change
AFTER UPDATE OF content, foreign_at, sent_at ON draft
BEGIN
  INSERT OR REPLACE INTO draft_press(draft_id, action_id)
    SELECT new.id, coalesce(max(action_id), 0) FROM write_send;
END;

-- The draft whose words the mail of a press took, where Iris cannot change a
-- draft in place (Outlook and IMAP). The press makes a new draft, and the draft
-- of this row then has a newer one.
CREATE TABLE IF NOT EXISTS write_from (
  action_id INTEGER PRIMARY KEY REFERENCES write_send(action_id),
  draft_id INTEGER NOT NULL REFERENCES draft(id)
);
CREATE INDEX IF NOT EXISTS write_from_draft ON write_from(draft_id);
