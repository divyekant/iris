//! The limit and the cost of the API sessions of a job
//! (docs/specs/2026-12-22-jobs-through-the-api.md).

use iris_job::cost::{
    api_model, change_setting, job_cost, register_api, register_api_limit, reserve, set_limit,
    setting, settle, Reserve, Spent, Used,
};
use iris_job::{end, reap, start, EndReason, Error};
use iris_store::Store;

struct Dir(std::path::PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn setup(name: &str) -> (Dir, Store, i64) {
    let dir = std::env::temp_dir().join(format!("iris-job-cost-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = Store::open(&dir).unwrap();
    let job = iris_job::create(&store, "a goal", None, 1).unwrap();
    (Dir(dir), store, job)
}

fn known(cost: u64) -> Spent {
    Spent::Known(Used {
        cost_micro_usd: cost,
        ..Used::default()
    })
}

fn close(store: &Store, session: i64) {
    end(store, session, EndReason::Exit, None, 3).unwrap();
    reap(store, session, 4).unwrap();
}

#[test]
fn a_job_keeps_the_limit_of_its_first_api_session() {
    let (_d, store, job) = setup("limit");
    let s = setting(&store).unwrap();
    assert_eq!(
        (s.model.as_str(), s.limit_micro_usd),
        ("claude-opus-5-6", 1_000_000)
    );
    assert_eq!(job_cost(&store, job).unwrap().limit_micro_usd, 1_000_000);

    let (se, model) = register_api(&store, job, "iris", 2).unwrap();
    assert_eq!(model, "claude-opus-5-6");
    assert_eq!(
        api_model(&store, se).unwrap().as_deref(),
        Some("claude-opus-5-6")
    );
    // A start that is refused does not change the limit.
    assert!(register_api_limit(&store, job, "iris", Some(20_000), false, 2).is_err());
    assert_eq!(job_cost(&store, job).unwrap().limit_micro_usd, 1_000_000);
    // One live session for each job, also through the API. No row is left.
    assert!(matches!(
        register_api(&store, job, "iris", 2),
        Err(Error::Refused(_))
    ));
    change_setting(&store, Some("claude-sonnet-5-6"), None, Some(5_000_000)).unwrap();
    assert_eq!(job_cost(&store, job).unwrap().limit_micro_usd, 1_000_000);
    close(&store, se);
    let (se2, model) = register_api(&store, job, "iris", 5).unwrap();
    assert_eq!(model, "claude-sonnet-5-6");
    let c = job_cost(&store, job).unwrap();
    assert_eq!((c.limit_micro_usd, c.sessions), (1_000_000, 2));
    close(&store, se2);

    // A limit outside the bounds changes nothing, and so does a missing job.
    for bad in [0, 9_999, 100_000_001, -1] {
        assert!(
            matches!(set_limit(&store, job, bad), Err(Error::Refused(_))),
            "{bad}"
        );
        assert!(matches!(
            change_setting(&store, None, None, Some(bad)),
            Err(Error::Refused(_))
        ));
    }
    assert!(matches!(
        set_limit(&store, 99, 10_000),
        Err(Error::NotFound)
    ));
    assert_eq!(setting(&store).unwrap().limit_micro_usd, 5_000_000);
    // A limit set before the first API session stays.
    let early = iris_job::create(&store, "another goal", None, 1).unwrap();
    set_limit(&store, early, 20_000).unwrap();
    register_api(&store, early, "iris", 6).unwrap();
    assert_eq!(job_cost(&store, early).unwrap().limit_micro_usd, 20_000);
    // A start can bring its limit. A bad one starts nothing.
    let own = iris_job::create(&store, "a third goal", None, 1).unwrap();
    assert!(register_api_limit(&store, own, "iris", Some(0), false, 6).is_err());
    assert_eq!(
        iris_job::open_session(&store, own).unwrap().map(|s| s.id),
        None
    );
    register_api_limit(&store, own, "iris", Some(30_000), false, 6).unwrap();
    assert_eq!(job_cost(&store, own).unwrap().limit_micro_usd, 30_000);
    // A session with a process has no model here.
    let p = iris_job::register(&store, job, "claude-code", 6).unwrap();
    assert_eq!(api_model(&store, p).unwrap(), None);
}

#[test]
fn a_reservation_needs_an_open_session_and_the_limit() {
    let (_d, store, job) = setup("reserve");
    set_limit(&store, job, 100_000).unwrap();
    let (se, _) = register_api(&store, job, "iris", 2).unwrap();
    assert!(start(&store, se, 2).unwrap());
    assert_eq!(reserve(&store, se, 100_001).unwrap(), Reserve::OverLimit);
    assert_eq!(reserve(&store, se, u64::MAX).unwrap(), Reserve::OverLimit);
    assert_eq!(reserve(&store, se, 60_000).unwrap(), Reserve::Done);
    assert_eq!(reserve(&store, se, 40_001).unwrap(), Reserve::OverLimit);
    let u = Used {
        input_tokens: 1,
        cache_write_tokens: 2,
        cache_read_tokens: 3,
        output_tokens: 4,
        cost_micro_usd: 30_000,
    };
    settle(&store, se, 60_000, Spent::Known(u)).unwrap();
    let c = job_cost(&store, job).unwrap();
    assert_eq!(
        (c.calls, c.cost_micro_usd, c.reserved_micro_usd),
        (1, 30_000, 0)
    );
    assert_eq!(c.left(), 70_000);
    // An unknown result keeps its worst case, and a rejection keeps nothing.
    assert_eq!(reserve(&store, se, 50_000).unwrap(), Reserve::Done);
    settle(&store, se, 50_000, Spent::Unknown).unwrap();
    assert_eq!(reserve(&store, se, 20_000).unwrap(), Reserve::Done);
    settle(&store, se, 20_000, Spent::Nothing).unwrap();
    assert_eq!(job_cost(&store, job).unwrap().left(), 20_000);
    // A larger limit counts at once. A smaller one stops each call.
    set_limit(&store, job, 200_000).unwrap();
    assert_eq!(reserve(&store, se, 120_000).unwrap(), Reserve::Done);
    set_limit(&store, job, 10_000).unwrap();
    assert_eq!(job_cost(&store, job).unwrap().left(), 0);
    assert_eq!(reserve(&store, se, 1).unwrap(), Reserve::OverLimit);
    // The settle also works after the end of the session; a reservation does
    // not.
    set_limit(&store, job, 1_000_000).unwrap();
    end(&store, se, EndReason::Stop, None, 3).unwrap();
    assert_eq!(reserve(&store, se, 1).unwrap(), Reserve::Ended);
    settle(&store, se, 120_000, known(1)).unwrap();
    assert_eq!(job_cost(&store, job).unwrap().reserved_micro_usd, 0);
}

/// Random calls, crashes and new sessions: what the provider can charge is
/// never above the limit, and the store counts all of it.
#[test]
fn property_the_limit_holds() {
    let (_d, store, job) = setup("property");
    let mut state = 0x9E37_79B9_7F4A_7C15_u64;
    let mut below = |n: u64| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state % n
    };
    let mut limit = 1_000_000;
    let (mut charged, mut refused, mut crashes, mut calls) = (0, 0, 0, 0);
    let (mut se, _) = register_api(&store, job, "iris", 2).unwrap();
    for _ in 0..600 {
        let worst = 1 + below(30_000);
        match reserve(&store, se, worst).unwrap() {
            Reserve::Done => {
                calls += 1;
                let real = below(worst + 1);
                match below(6) {
                    0 => {
                        // A crash during the call: no settle. The provider
                        // can charge the worst case.
                        charged += worst;
                        crashes += 1;
                        close(&store, se);
                        se = register_api(&store, job, "iris", 5).unwrap().0;
                    }
                    1 => {
                        charged += worst;
                        settle(&store, se, worst, Spent::Unknown).unwrap();
                    }
                    2 => settle(&store, se, worst, Spent::Nothing).unwrap(),
                    _ => {
                        charged += real;
                        settle(&store, se, worst, known(real)).unwrap();
                    }
                }
            }
            Reserve::OverLimit => {
                refused += 1;
                if limit < 5_000_000 && below(3) == 0 {
                    limit += 500_000;
                    set_limit(&store, job, limit).unwrap();
                }
            }
            Reserve::Ended => panic!("the session is open"),
        }
        let c = job_cost(&store, job).unwrap();
        assert!(charged <= limit as u64, "{charged} {limit}");
        assert_eq!((c.cost_micro_usd + c.unknown_micro_usd) as u64, charged);
        // A call that a crash cut is in the count too.
        assert_eq!((c.reserved_micro_usd, c.calls), (0, calls));
    }
    assert!(refused > 10 && crashes > 10, "{refused} {crashes}");
}
