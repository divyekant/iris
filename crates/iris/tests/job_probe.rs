//! The measurement script of card R6-36 runs a job of the agent `iris` against
//! its own server, so a change of the engine or the store that breaks it shows
//! here.

use std::process::Command;

#[test]
fn the_measurement_of_the_job_agents_runs_a_job() {
    let script = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../scripts/probes/job-agents.py"
    );
    let out = Command::new("python3")
        .args([script, "--self-check", "--iris", env!("CARGO_BIN_EXE_iris")])
        .output()
        .unwrap();
    let (stdout, stderr) = (
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr),
    );
    assert!(
        out.status.success() && stdout.contains("self-check ok"),
        "{stdout}{stderr}"
    );
}
