-- Migration 90: the address of a mail on the web (issue 1313). Microsoft Graph gives one
-- (`webLink`), and it changes when the mail moves. Gmail needs only the ID of the thread, and
-- IMAP has no such address: there it stays NULL.
ALTER TABLE message ADD COLUMN web_link TEXT;

-- A delta link of Graph keeps the fields of its first request, so an old one never gives the
-- address. With no link, the next sync lists each folder one time, with no new download
-- of a mail that the store has.
UPDATE account SET history_id = '{"v":1,"links":{}}'
 WHERE provider = 'outlook' AND history_id IS NOT NULL;
