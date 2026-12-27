-- Migration 82: the agent of each revision of a changeset (issue 1329), and
-- the order of the jobs that ended (issue 1270).

-- The agent that submitted the revision. The author of the changeset is the
-- agent that made it, and a later session of the same job can submit a new
-- revision. A revision of the person or of a rule has no row. A revision
-- before this migration has none too: the store does not know its agent.
CREATE TABLE IF NOT EXISTS changeset_revision_agent (
  changeset_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  agent TEXT NOT NULL,
  PRIMARY KEY (changeset_id, revision),
  FOREIGN KEY (changeset_id, revision) REFERENCES changeset_revision(changeset_id, revision)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS changeset_revision_agent_update
BEFORE UPDATE ON changeset_revision_agent
BEGIN
  SELECT RAISE(ABORT, 'iris: a submitted revision does not change');
END;
CREATE TRIGGER IF NOT EXISTS changeset_revision_agent_delete
BEFORE DELETE ON changeset_revision_agent
BEGIN
  SELECT RAISE(ABORT, 'iris: a submitted revision does not change');
END;

-- The jobs that ended, by the time of their end.
CREATE INDEX IF NOT EXISTS job_ended ON job(updated_at, id) WHERE state = 'done';
