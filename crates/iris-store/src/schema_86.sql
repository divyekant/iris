-- Migration 86: the search finds the things and the jobs of the person
-- (issue 1293, specification 1, section 5.6).
--
-- `thing_fts` has the title and the names of each commitment, record and
-- signal. A conversation and a letter are their mails, which `message_fts` has.
-- `job_fts` has the goal of each job. The tokenizer is the one of
-- `message_fts`, so the same words match. The tables keep the index only
-- (`content = ''`): the text is in `item.doc` and in `job.goal`.
--
-- The two indexes hold no data of their own, so this migration can always make
-- them again from the start.
DROP TRIGGER IF EXISTS thing_fts_insert;
DROP TRIGGER IF EXISTS thing_fts_update;
DROP TRIGGER IF EXISTS thing_fts_delete;
DROP TRIGGER IF EXISTS job_fts_insert;
DROP TRIGGER IF EXISTS job_fts_update;
DROP VIEW IF EXISTS thing_words;
DROP TABLE IF EXISTS thing_fts;
DROP TABLE IF EXISTS job_fts;

CREATE VIRTUAL TABLE thing_fts USING fts5(
  title, who,
  content = '',
  contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);

-- The words of each thing. The names are those of its document: the other side
-- of a commitment, the sender of a record or a signal, and each name in the
-- fields of a record. These are the shop and the things of a receipt, the bank
-- of a statement, a contract and its parties, an event and its place.
CREATE VIEW thing_words AS
  SELECT id, coalesce(json_extract(doc, '$.title'), '') AS title,
         concat_ws(' ', json_extract(doc, '$.counterparty.name'), json_extract(doc, '$.owner.name'),
                   json_extract(doc, '$.issuer.name'),
                   (SELECT group_concat(atom, ' ') FROM json_tree(item.doc, '$.fields')
                     WHERE type = 'text'
                       AND key IN ('name', 'vendor', 'issuer_name', 'event', 'venue', 'location'))) AS who
    FROM item WHERE form IN ('commitment', 'record', 'signal');

INSERT INTO thing_fts(rowid, title, who) SELECT id, title, who FROM thing_words;

CREATE TRIGGER thing_fts_insert AFTER INSERT ON item BEGIN
  INSERT INTO thing_fts(rowid, title, who) SELECT id, title, who FROM thing_words WHERE id = NEW.id;
END;

-- Most changes of a document are its attention or its state: no word changes.
-- All of `$.fields` counts, so that a new name in the view needs no change here.
CREATE TRIGGER thing_fts_update AFTER UPDATE OF form, doc ON item
  WHEN OLD.form IS NOT NEW.form
    OR json_extract(OLD.doc, '$.title', '$.counterparty.name', '$.owner.name', '$.issuer.name', '$.fields')
       IS NOT json_extract(NEW.doc, '$.title', '$.counterparty.name', '$.owner.name', '$.issuer.name', '$.fields')
BEGIN
  DELETE FROM thing_fts WHERE rowid = NEW.id;
  INSERT INTO thing_fts(rowid, title, who) SELECT id, title, who FROM thing_words WHERE id = NEW.id;
END;

CREATE TRIGGER thing_fts_delete AFTER DELETE ON item BEGIN
  DELETE FROM thing_fts WHERE rowid = OLD.id;
END;

-- The goal of each job, as the person last wrote it (`job_edit`). A job is
-- never deleted (migration 14).
CREATE VIRTUAL TABLE job_fts USING fts5(
  goal,
  content = '',
  contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);

INSERT INTO job_fts(rowid, goal) SELECT id, goal FROM job;

CREATE TRIGGER job_fts_insert AFTER INSERT ON job BEGIN
  INSERT INTO job_fts(rowid, goal) VALUES (NEW.id, NEW.goal);
END;

CREATE TRIGGER job_fts_update AFTER UPDATE OF goal ON job WHEN OLD.goal IS NOT NEW.goal BEGIN
  DELETE FROM job_fts WHERE rowid = NEW.id;
  INSERT INTO job_fts(rowid, goal) VALUES (NEW.id, NEW.goal);
END;
