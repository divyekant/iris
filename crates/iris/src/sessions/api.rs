//! The API sessions of the engine: the agent `iris`
//! (docs/specs/2026-12-22-jobs-through-the-api.md). Each one is a loop on its
//! own thread. It has no process, so it needs no isolation.

use std::fs::{DirBuilder, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use iris_agent::{Agent, AGENT};
use iris_job::{format_job_id, format_session_id, EndReason};
use iris_model::{ApiKey, Client, Config, TurnPrice};
use iris_session::api::{ApiLauncher, Started};
use iris_session::config::read_agents;
use iris_session::launch::Outcome;
use iris_store::Store;

use super::{author, Sessions};
use crate::engine::now_ms;

/// The server and the key of the API sessions: the ones of the model that
/// reads the mail.
struct Provider {
    base_url: String,
    key: ApiKey,
}

/// What a session needs from the settings, checked before its first row.
fn provider(store: &Store) -> Result<Provider, String> {
    let row = iris_setting::current(store)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| no_key("iris model set anthropic <model>"))?;
    if row.provider != "anthropic" {
        return Err(
            "the agent iris needs a model of Anthropic, and Iris uses a local model: \
             run `iris model set anthropic <model>`, or name another agent, for example \
             `--agent claude-code`"
                .into(),
        );
    }
    let key = iris_setting::stored_key(store, &row.base_url)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| no_key("iris model key"))?;
    // A model of a newer or older Iris can have no price here.
    let jobs = iris_job::cost::setting(store).map_err(|e| e.to_string())?;
    price(&jobs.model)?;
    Ok(Provider {
        base_url: row.base_url,
        key: ApiKey::new(&key.text),
    })
}

/// Iris starts no other agent in place of `iris`. Only the person can.
fn no_key(command: &str) -> String {
    format!(
        "a job needs an Anthropic API key: run `{command}`, or name another agent, \
         for example `--agent claude-code`"
    )
}

fn price(model: &str) -> Result<TurnPrice, String> {
    TurnPrice::known(model).ok_or_else(|| {
        format!(
            "Iris has no price for the model of jobs {model}: \
             run `iris model jobs --model <model>` with another model"
        )
    })
}

/// Takes the session out of the state when its loop ends, also after a
/// panic. A session that is still open then failed.
struct Loop<'a>(&'a Sessions, i64);

impl Drop for Loop<'_> {
    fn drop(&mut self) {
        // The first end stays.
        let _ = iris_job::end(
            &self.0.store,
            self.1,
            EndReason::HelperFailed,
            None,
            now_ms(),
        );
        self.0.state().api.remove(&self.1);
    }
}

impl Sessions {
    /// `job.run` with the agent `iris`: the register, then the other steps
    /// and the loop on a thread of the session. `unstarted`: only if no agent
    /// had the job yet.
    pub fn run_api(
        self: &Arc<Self>,
        job: i64,
        limit: Option<i64>,
        unstarted: bool,
    ) -> Result<i64, String> {
        let provider = provider(&self.store)?;
        let file = read_agents(self.data_dir()).map_err(|e| e.to_string())?;
        let limit_ms = i64::from(file.max_minutes) * 60_000;
        self.claim(job)?;
        let begun = self
            .api_launcher(&self.after_step(job))
            .begin(job, AGENT, limit, unstarted)
            .inspect_err(|_| {
                self.launch_over(job);
                // As for a process: no reap builds a job that is done.
                self.builds.queue(job);
            })?;
        let session = begun.0;
        let me = self.clone();
        std::thread::Builder::new()
            .name(format!("agent-{}", format_session_id(session)))
            .spawn(move || me.api_session(job, begun, provider, limit_ms))
            .map_err(|e| {
                // The next turn ends the open session.
                self.launch_over(job);
                format!("the thread of the session did not start: {e}")
            })?;
        Ok(session)
    }

    fn api_launcher<'a>(&'a self, after: &'a dyn Fn(super::Step, i64)) -> ApiLauncher<'a> {
        ApiLauncher {
            store: &self.store,
            data_dir: self.data_dir(),
            stop_marks: &self.stop_marks,
            now: &now_ms,
            after,
        }
    }

    /// The thread of one API session: the build, the gate and the loop.
    fn api_session(&self, job: i64, begun: (i64, String), provider: Provider, limit_ms: i64) {
        let after = self.after_step(job);
        let outcome = self.api_launcher(&after).finish(job, AGENT, begun);
        // One lock: no turn sees the launch over before the session is in
        // the state.
        let mut st = self.state();
        st.launching.remove(&job);
        self.marks().remove(&job);
        match outcome {
            Outcome::Running(s) => {
                st.api.insert(s.session, limit_ms);
                drop(st);
                let end = Loop(self, s.session);
                if let Some(p) = &s.notes {
                    say!("iris: {}: {p}", format_job_id(job));
                }
                if let Err(why) = self.api_loop(job, &s, provider) {
                    say!("iris: {}: {why}", format_session_id(s.session));
                }
                drop(end);
            }
            Outcome::Ended { session, why, .. } | Outcome::Open { session, why } => {
                drop(st);
                say!("iris: {}: {why}", format_session_id(session));
                if self.is_reaped(session) {
                    self.builds.queue(job);
                }
            }
        }
    }

    fn api_loop(&self, job: i64, s: &Started, provider: Provider) -> Result<(), String> {
        let price = price(&s.model)?;
        let log = self
            .session_log(s.session)
            .map_err(|e| format!("cannot make the session log: {e}"))?;
        let log = Mutex::new(log);
        let client = Client::new(Config {
            base_url: provider.base_url,
            ..Config::anthropic(&s.model, provider.key)
        });
        let me = author(s.session, job, AGENT);
        Agent {
            store: &self.store,
            client: &client,
            price,
            job,
            session: s.session,
            dir: &s.dir,
            verb: &|line, mut out| crate::socket::answer_as(&self.store, &me, line, &mut out),
            log: &|line| {
                let mut f = log.lock().unwrap_or_else(|e| e.into_inner());
                let _ = writeln!(f, "{line}");
            },
            second: Duration::from_secs(1),
        }
        .run();
        Ok(())
    }

    fn session_log(&self, session: i64) -> io::Result<File> {
        let dir = self.data_dir().join("sessions");
        DirBuilder::new().recursive(true).mode(0o700).create(&dir)?;
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(dir.join(format!("{}.log", format_session_id(session))))
    }
}
