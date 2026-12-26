//! The session of a job (docs/specs/2026-11-17-session-launcher.md).
//!
//! [`config`] reads `agents.toml` and gives the adapter and the environment
//! of an agent. [`isolation`] is the interface that runs the agent in a
//! sandbox (R4-05 gives one for each system).
//!
//! [`hold`] is the hold helper: it starts the agent after the engine says
//! `start`, and stops and reaps the process group of the agent.
//!
//! [`launch`] registers a session, builds its workspace, binds its socket,
//! starts the held helper and runs the start gate. [`reap`] is the check
//! that each process of an ended session stopped.
//!
//! [`api`] is the launch of an API session: the agent `iris`, a loop on a
//! thread of the engine, with no process, no socket and no isolation.
//!
//! [`egress`] is the proxy that gives a session its one path out: a CONNECT
//! tunnel to the allowed hosts of its adapter, at public addresses only.

pub mod api;
pub mod config;
pub mod egress;
pub mod hold;
pub mod isolation;
pub mod launch;
pub mod macos_job;
pub mod peer;
pub mod read_paths;
pub mod reap;

/// The variable of a session with its local port (`allow_local` of
/// `agents.toml`).
pub const LOCAL_PORT_VAR: &str = "IRIS_LOCAL_PORT";
