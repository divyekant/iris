//! The launch of an API session, the agent `iris`
//! (docs/specs/2026-12-22-jobs-through-the-api.md): build and start gate. The
//! rules are the rules of [`crate::launch`], with no helper and no socket.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use iris_job::{cost, EndReason};
use iris_store::Store;

use crate::launch::{build, ended_during, open_gate, write_end, Gate, NoBuild, Outcome, Step};
use crate::reap::reap_api;

/// What the launch needs from the engine. Each field is the field of
/// [`crate::launch::Launcher`] with the same name.
pub struct ApiLauncher<'a> {
    pub store: &'a Store,
    pub data_dir: &'a Path,
    pub stop_marks: &'a Mutex<HashSet<i64>>,
    pub now: &'a dyn Fn() -> i64,
    pub after: &'a dyn Fn(Step, i64),
}

/// An API session after the gate: the loop can start.
pub struct Started {
    pub session: i64,
    pub model: String,
    /// The workspace of the job.
    pub dir: PathBuf,
    /// The engine log line when the build did not save the notes.
    pub notes: Option<String>,
}

impl ApiLauncher<'_> {
    /// The register, with the new limit of the job if there is one. `unstarted`:
    /// only if no agent had the job yet. Gives the session and its model. An
    /// error writes no row.
    pub fn begin(
        &self,
        job: i64,
        agent: &str,
        limit: Option<i64>,
        unstarted: bool,
    ) -> Result<(i64, String), String> {
        let now = (self.now)();
        let got = cost::register_api_limit(self.store, job, agent, limit, unstarted, now)
            .map_err(|e| e.to_string())?;
        (self.after)(Step::Registered, got.0);
        Ok(got)
    }

    /// The build and the gate. A revoke before the gate starts the launch
    /// again once, with a new register and a new build.
    pub fn finish(
        &self,
        job: i64,
        agent: &str,
        (mut session, mut model): (i64, String),
    ) -> Outcome<Started> {
        let dir = iris_workspace::default_dir(self.data_dir, job);
        let mut retried = false;
        loop {
            let (reason, why) = match self.attempt(job, session, &dir) {
                Ok(notes) => {
                    return Outcome::Running(Started {
                        session,
                        model,
                        dir,
                        notes,
                    })
                }
                Err(e) => e,
            };
            let end = match write_end(self.store, session, reason, self.now) {
                Ok(end) => end,
                Err(e) => {
                    let why = format!("{why}; cannot write the end of the session: {e}");
                    return Outcome::Open { session, why };
                }
            };
            let reaped = iris_job::session(self.store, session)
                .map_err(|e| e.to_string())
                .and_then(|s| reap_api(self.store, &s, (self.now)()));
            let why = match reaped {
                Ok(notes) => match notes.problem() {
                    Some(p) => format!("{why}; {p}"),
                    None => why,
                },
                Err(e) => format!("{why}; the session stays live: {e}"),
            };
            if end == EndReason::Revoke && !retried {
                retried = true;
                match self.begin(job, agent, None, false) {
                    Ok(next) => {
                        (session, model) = next;
                        continue;
                    }
                    Err(e) => {
                        let why = format!("{why}; the second register failed: {e}");
                        return Outcome::Ended { session, end, why };
                    }
                }
            }
            return Outcome::Ended { session, end, why };
        }
    }

    /// One build and one gate. An error gives the end to write and its text.
    fn attempt(
        &self,
        job: i64,
        session: i64,
        dir: &Path,
    ) -> Result<Option<String>, (EndReason, String)> {
        let failed = |why: String| (EndReason::LaunchFailed, why);
        let built = build(self.store, job, session, dir, self.after).map_err(|e| match e {
            NoBuild::Ended(end) => (end, ended_during(end)),
            NoBuild::Failed(why) => failed(why),
        })?;
        let now = (self.now)();
        let mut refused = None;
        // Held from the read of the mark to the end of the transaction.
        let mut marks: Option<MutexGuard<'_, HashSet<i64>>> = None;
        let written = self.store.write(|tx| {
            let start = (job, session, built.comment, now);
            open_gate(tx, self.stop_marks, &mut marks, start)?.map_err(|g| {
                refused = Some(g);
                // The Err rolls the transaction back. The launch acts on
                // `refused`.
                iris_store::Error::Query(String::new())
            })
        });
        drop(marks);
        match (written, refused) {
            (Ok(()), _) => Ok(built.notes),
            (_, Some(Gate::Ended(end))) => Err((end, ended_during(end))),
            (_, Some(Gate::Stopped)) => {
                Err((EndReason::Stop, "a stop came before the start".into()))
            }
            (_, Some(Gate::Failed(why))) => Err(failed(why)),
            (Err(e), None) => Err(failed(format!("the gate did not commit: {e}"))),
        }
    }
}
