//! The agent `iris` of a job (docs/specs/2026-12-22-jobs-through-the-api.md).
//! Its tools are the verbs of a session and the workspace of the job, and
//! nothing else: no shell, no network and no path of the model. The loop of
//! calls to the model is not here yet (card R6-34).

pub mod tools;
