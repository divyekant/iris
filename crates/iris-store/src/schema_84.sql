-- Migration 84: the mails that the person is done with (`docs/specs/2026-11-16-watch.md`).
-- "Done" is about a mail, and it ends each notice of this mail. The rule of a mail can come
-- after "Done", and then it gives no notice. A removed watch does not say this: the person can
-- also stop a search while its mail is hostile and no screen shows the mail.
CREATE TABLE IF NOT EXISTS mail_done (
  message_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
  -- The time of "Done". Undo takes back only the answer of this time.
  at INTEGER NOT NULL
);
