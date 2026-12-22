-- Migration 74: jobs through the model API (card R6-33,
-- docs/specs/2026-12-22-jobs-through-the-api.md). All amounts are micro-USD.

-- The model of the agent `iris` and the default limit of a job: one row. The
-- limit is from 0.01 to 100 USD.
CREATE TABLE job_setting (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  model TEXT NOT NULL CHECK (typeof(model) = 'text' AND length(model) BETWEEN 1 AND 200),
  limit_micro_usd INTEGER NOT NULL CHECK (typeof(limit_micro_usd) = 'integer'
    AND limit_micro_usd BETWEEN 10000 AND 100000000)
);
INSERT INTO job_setting (id, model, limit_micro_usd) VALUES (1, 'claude-opus-5-6', 1000000);

-- The most that all API sessions of one job can cost. The first API session
-- of the job writes it from `job_setting`, or the person sets it before.
CREATE TABLE job_limit (
  job_id INTEGER PRIMARY KEY REFERENCES job(id),
  limit_micro_usd INTEGER NOT NULL CHECK (typeof(limit_micro_usd) = 'integer'
    AND limit_micro_usd BETWEEN 10000 AND 100000000)
);

-- A row makes the session an API session: it runs in the engine, with no
-- process. `reserved` is the worst case of the call that runs now. `unknown`
-- is the worst case of each call whose real cost is not known.
CREATE TABLE job_api_session (
  session_id INTEGER PRIMARY KEY REFERENCES job_session(id),
  model TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0 CHECK (calls >= 0),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cache_read_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  reserved_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (reserved_micro_usd >= 0),
  cost_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (cost_micro_usd >= 0),
  unknown_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (unknown_micro_usd >= 0)
);
