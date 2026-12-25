-- Migration 79: the short answers that an agent offers with its question
-- (docs/specs/2026-11-16-job-store.md, card R6-27).
--
-- A JSON array of 1 or 2 texts, or NULL. The question of an event of an
-- agent only. Each text has 1 to 24 characters, as the open model says
-- (instr: length stops at a NUL). iris_job::check_options has the other rules.
ALTER TABLE job_event ADD COLUMN options TEXT CHECK (options IS NULL OR (
  question IS NOT NULL AND by = 'agent' AND typeof(options) = 'text'
  AND instr(options, char(0)) = 0 AND json_valid(options)
  AND json_type(options) = 'array' AND json_array_length(options) BETWEEN 1 AND 2
  AND json_type(options, '$[0]') = 'text' AND coalesce(json_type(options, '$[1]'), 'text') = 'text'
  AND instr(options, '\u0000') = 0
  AND length(json_extract(options, '$[0]')) BETWEEN 1 AND 24
  AND length(coalesce(json_extract(options, '$[1]'), 'none')) BETWEEN 1 AND 24));
