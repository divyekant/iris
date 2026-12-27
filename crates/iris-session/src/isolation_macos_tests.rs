//! Tests of the macOS sandbox logic with a fake [`Sys`]. They run on each
//! system. The real process facts run in the Mac acceptance.

use super::*;
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

/// A process of the fake system.
#[derive(Clone, Copy, Debug)]
struct P {
    coalition: u64,
    stopped: bool,
    version: i32,
    /// A running process with `fork` makes one child at each scan.
    fork: bool,
}

#[derive(Default)]
struct World {
    boot: String,
    procs: BTreeMap<i32, P>,
    /// (started, exited) of each coalition. A coalition that is not here is
    /// gone.
    counts: BTreeMap<u64, (u64, u64)>,
    counts_fail: bool,
    /// This macOS has no signal to one exact process.
    no_signal: bool,
    signals: Vec<(i32, i32)>,
    bootouts: Vec<String>,
    /// Just before a signal of the given number, this process ID goes to a new
    /// process of the given coalition.
    reuse_on: BTreeMap<(i32, i32), u64>,
    /// A `SIGCONT` leaves these process IDs stopped.
    stay_stopped: BTreeSet<i32>,
    /// A read of these process IDs fails.
    read_fails: BTreeSet<i32>,
    /// The exit code of each program for `run`, or an error if absent.
    exits: BTreeMap<String, i32>,
    next_pid: i32,
    next_version: i32,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<World>>);

impl Fake {
    fn w(&self) -> std::sync::MutexGuard<'_, World> {
        self.0.lock().unwrap()
    }

    fn add(&self, coalition: u64, fork: bool) -> i32 {
        let mut w = self.w();
        w.next_pid += 1;
        w.next_version += 1;
        let (pid, version) = (w.next_pid + 100, w.next_version);
        w.procs.insert(
            pid,
            P {
                coalition,
                stopped: false,
                version,
                fork,
            },
        );
        w.counts.entry(coalition).or_default().0 += 1;
        pid
    }

    fn live(&self, cid: u64) -> usize {
        self.w()
            .procs
            .values()
            .filter(|p| p.coalition == cid)
            .count()
    }
}

impl Sys for Fake {
    fn boot_time(&self) -> io::Result<String> {
        Ok(self.w().boot.clone())
    }

    fn pids(&self) -> io::Result<Vec<i32>> {
        // Each running forker makes a child of its coalition.
        let forkers: Vec<u64> = self
            .w()
            .procs
            .values()
            .filter(|p| p.fork && !p.stopped)
            .map(|p| p.coalition)
            .collect();
        for c in forkers {
            self.add(c, true);
        }
        Ok(self.w().procs.keys().copied().collect())
    }

    fn proc(&self, pid: i32) -> io::Result<Option<Proc>> {
        if pid == std::process::id() as i32 {
            return Ok(Some(Proc {
                coalition: 1,
                stopped: false,
                version: 1,
            }));
        }
        let w = self.w();
        if w.read_fails.contains(&pid) {
            return Err(io::Error::other("fake"));
        }
        Ok(w.procs.get(&pid).map(|p| Proc {
            coalition: p.coalition,
            stopped: p.stopped,
            version: p.version,
        }))
    }

    fn counts(&self, cid: u64) -> io::Result<Option<(u64, u64)>> {
        let w = self.w();
        if w.counts_fail {
            return Err(io::Error::other("fake"));
        }
        Ok(w.counts.get(&cid).copied())
    }

    fn signal(&self, pid: i32, version: i32, sig: i32) -> io::Result<()> {
        // As the kernel: the call has no signal 0.
        if sig <= 0 {
            return Err(io::Error::from_raw_os_error(libc::EINVAL));
        }
        assert!(pid > 0, "a signal to a group: {pid}");
        if pid == std::process::id() as i32 {
            assert_eq!(
                (version, sig),
                (1, libc::SIGCONT),
                "a signal to this process"
            );
            return match self.w().no_signal {
                true => Err(io::ErrorKind::Unsupported.into()),
                false => Ok(()),
            };
        }
        let mut w = self.w();
        let stay = w.stay_stopped.contains(&pid);
        if let Some(coalition) = w.reuse_on.remove(&(pid, sig)) {
            let old = w.procs[&pid].coalition;
            w.counts.get_mut(&old).unwrap().1 += 1;
            w.counts.entry(coalition).or_default().0 += 1;
            w.next_version += 1;
            let version = w.next_version;
            let new = P {
                coalition,
                stopped: false,
                version,
                fork: false,
            };
            w.procs.insert(pid, new);
        }
        let Some(p) = w.procs.get_mut(&pid).filter(|p| p.version == version) else {
            return Err(io::Error::from_raw_os_error(libc::ESRCH));
        };
        match sig {
            libc::SIGSTOP => p.stopped = true,
            libc::SIGCONT => p.stopped = stay,
            libc::SIGKILL => {
                let c = p.coalition;
                w.procs.remove(&pid);
                if let Some(n) = w.counts.get_mut(&c) {
                    n.1 += 1;
                }
            }
            _ => panic!("signal {sig}"),
        }
        w.signals.push((pid, sig));
        Ok(())
    }

    fn run(&self, argv: &[OsString], _wait: Duration) -> io::Result<i32> {
        let program = argv[0].to_string_lossy().into_owned();
        if argv.get(1).is_some_and(|a| a == "bootout") {
            self.w()
                .bootouts
                .push(argv[2].to_string_lossy().into_owned());
            return Ok(3);
        }
        self.w()
            .exits
            .get(&program)
            .copied()
            .ok_or_else(|| io::Error::other("fake: no such program"))
    }

    fn uid(&self) -> u32 {
        501
    }
}

/// A data folder that the test removes at the end.
struct Dir(PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn setup(name: &str) -> (Dir, Seatbelt, Fake) {
    let d = std::env::temp_dir().join(format!("iris-macos-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    let fake = Fake::default();
    fake.w().boot = "100.000001".into();
    let s = Seatbelt::with(&d, Box::new(fake.clone())).unwrap();
    (Dir(d), s, fake)
}

fn rec(cid: u64) -> Record {
    Record {
        boot: "100.000001".into(),
        coalition: cid,
        port: Some(4000),
    }
}

#[test]
fn a_record_reads_back_and_a_bad_record_is_an_error() {
    let (_d, s, _f) = setup("record");
    assert_eq!(s.record(1).unwrap(), None);
    s.write_record(1, &rec(77)).unwrap();
    assert_eq!(s.record(1).unwrap(), Some(rec(77)));
    // The link refuses a second record of the same session.
    assert!(s.write_record(1, &rec(78)).is_err());
    let none = Record {
        port: None,
        ..rec(5)
    };
    s.write_record(2, &none).unwrap();
    assert_eq!(s.record(2).unwrap(), Some(none));
    for bad in [
        "",
        "1 2",
        "1.000001 0 -\n",
        "bad 50 4000\n",
        "1.0001 50 -\n",
        "1.000001 3 0\n",
        "1.000001 3 70000\n",
        "1.000001 3 -",
        "1.000001  3 -\n",
    ] {
        fs::write(s.file(3, "sandbox"), bad).unwrap();
        assert!(s.record(3).is_err(), "{bad:?}");
    }
}

#[test]
fn ended_is_true_only_with_no_live_process() {
    let (_d, s, f) = setup("ended");
    // No record: no agent ran.
    assert!(s.ended(1).unwrap());
    s.write_record(1, &rec(50)).unwrap();
    // The coalition is gone (ESRCH).
    assert!(s.ended(1).unwrap());
    let pid = f.add(50, false);
    assert!(!s.ended(1).unwrap());
    // An error of the counters is not an end.
    f.w().counts_fail = true;
    assert!(!s.ended(1).unwrap());
    f.w().counts_fail = false;
    let version = f.w().procs[&pid].version;
    f.signal(pid, version, libc::SIGKILL).unwrap();
    assert!(s.ended(1).unwrap());
    // Another boot: the system started again.
    f.add(50, false);
    assert!(!s.ended(1).unwrap());
    f.w().boot = "200.0".into();
    assert!(s.ended(1).unwrap());
}

#[test]
fn stop_freezes_a_fork_loop_then_kills_only_the_session() {
    let (_d, s, f) = setup("loop");
    s.write_record(1, &rec(50)).unwrap();
    for _ in 0..3 {
        f.add(50, true);
    }
    // A stop that a crash of the engine cut left this member stopped.
    let cut = f.add(50, false);
    f.w().procs.get_mut(&cut).unwrap().stopped = true;
    let other = f.add(60, true);
    s.stop(1).unwrap();
    assert!(s.ended(1).unwrap());
    assert_eq!(f.live(50), 0);
    assert_eq!(f.w().bootouts, [format!("gui/501/{}", s.name(1))]);
    // No signal reached a process outside the coalition.
    let w = f.w();
    assert!(
        w.signals.iter().all(|(p, _)| *p != other),
        "{:?}",
        w.signals
    );
    assert!(!w.procs[&other].stopped);
}

/// Issue #600: a process ID that goes to a process of the person, before a
/// `SIGSTOP` or before a `SIGKILL`, gives that process no signal.
#[test]
fn a_reused_process_id_gets_no_signal() {
    for sig in [libc::SIGSTOP, libc::SIGKILL] {
        let (_d, s, f) = setup("reuse");
        s.write_record(1, &rec(50)).unwrap();
        let pid = f.add(50, false);
        let q = f.add(50, false);
        f.w().reuse_on.insert((pid, sig), 60);
        s.stop(1).unwrap();
        let w = f.w();
        assert!(w.reuse_on.is_empty(), "the ID did not change hands");
        assert_eq!(w.procs[&pid].coalition, 60);
        assert!(!w.procs[&pid].stopped, "the other process is stopped");
        let to_pid: Vec<_> = w.signals.iter().filter(|(p, _)| *p == pid).collect();
        // Only the process of the session got the SIGSTOP before.
        assert_eq!(to_pid.len(), usize::from(sig == libc::SIGKILL));
        assert!(!w.procs.contains_key(&q));
    }
}

/// An upgrade after a crash of an earlier version: its journal names a
/// process of the person that it stopped.
#[test]
fn a_stop_resumes_the_processes_of_an_old_journal() {
    let (_d, s, f) = setup("old-journal");
    s.write_record(1, &rec(50)).unwrap();
    let a = f.add(60, false);
    let cut = f.add(60, false);
    for p in [a, cut] {
        f.w().procs.get_mut(&p).unwrap().stopped = true;
    }
    // One entry of a process that is gone, and a cut last line.
    fs::write(s.file(1, "stops"), format!("{a}\n99999\n{cut}")).unwrap();
    // While the entry cannot be read, the stop fails and keeps the journal.
    f.w().read_fails.insert(a);
    s.stop(1).unwrap_err();
    assert!(s.file(1, "stops").exists());
    f.w().read_fails.clear();
    // The same while the process stays stopped after the signal.
    f.w().stay_stopped.insert(a);
    s.stop(1).unwrap_err();
    assert!(s.file(1, "stops").exists());
    f.w().stay_stopped.clear();
    s.stop(1).unwrap();
    assert!(!f.w().procs[&a].stopped);
    assert!(f.w().procs[&cut].stopped);
    assert!(!s.file(1, "stops").exists());
}

/// Random text: the journal parses only as one positive process ID on each
/// whole line.
#[test]
fn no_random_text_is_a_journal_but_the_valid_form() {
    let mut seed = 5u64;
    let mut next = |n: u64| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) % n
    };
    let alphabet = b"0123456789\n -x";
    for _ in 0..50_000 {
        let t: String = if next(2) == 0 {
            let len = next(20);
            (0..len)
                .map(|_| alphabet[next(alphabet.len() as u64) as usize] as char)
                .collect()
        } else {
            (0..next(4))
                .map(|_| format!("{}\n", next(1 << 31)))
                .collect()
        };
        let lines: Option<Vec<i32>> = match t.rfind('\n') {
            None => Some(Vec::new()),
            Some(i) => Some(&t[..i]).and_then(|b| {
                b.split('\n')
                    .map(|l| {
                        (!l.is_empty() && l.bytes().all(|c| c.is_ascii_digit()))
                            .then(|| l.parse::<i32>().ok().filter(|p| *p > 0))
                            .flatten()
                    })
                    .collect()
            }),
        };
        assert_eq!(parse_journal(&t), lines, "{t:?}");
        if let Some(p) = &lines {
            let back: String = p.iter().map(|x| format!("{x}\n")).collect();
            assert_eq!(parse_journal(&back).as_ref(), Some(p));
        }
    }
}

#[test]
fn stop_from_inside_the_coalition_sends_no_signal() {
    let (_d, s, f) = setup("inside");
    // The fake puts this process in coalition 1.
    s.write_record(1, &rec(1)).unwrap();
    f.add(1, false);
    s.stop(1).unwrap();
    let w = f.w();
    assert!(w.signals.is_empty() && w.bootouts.is_empty());
}

#[test]
fn stop_that_cannot_end_the_session_is_an_error() {
    let (_d, s, f) = setup("live");
    s.write_record(1, &rec(50)).unwrap();
    f.add(50, false);
    // The counters say one more task than the scan finds: no freeze settles.
    f.w().counts.get_mut(&50).unwrap().0 += 1;
    let e = s.stop_with(1, Duration::from_millis(50)).unwrap_err();
    assert!(e.to_string().contains("2 live processes"), "{e}");
    assert!(!s.ended(1).unwrap());
}

#[test]
fn the_label_holds_the_full_hash_of_the_real_data_folder() {
    let (d, s, _f) = setup("label");
    let link = d.0.with_extension("link");
    let _ = fs::remove_file(&link);
    std::os::unix::fs::symlink(&d.0, &link).unwrap();
    let t = Seatbelt::with(&link, Box::new(Fake::default())).unwrap();
    let _ = fs::remove_file(&link);
    let name = s.name(42);
    assert_eq!(name, t.name(42));
    let hash = name
        .strip_prefix("com.iris.session.")
        .and_then(|r| r.strip_suffix(".42"))
        .unwrap();
    assert_eq!(hash.len(), 64);
    assert!(hash.bytes().all(|b| b.is_ascii_hexdigit()));
}

fn paths(work: &str) -> Paths {
    Paths {
        workspace: PathBuf::from(work),
        home: "/data/sessions/se-1.home".into(),
        tmp: "/data/sessions/se-1.tmp".into(),
        programs: vec!["/Users/a/.local/bin/claude".into(), "/opt/iris/iris".into()],
        reads: vec![],
        data_dir: "/data".into(),
    }
}

#[test]
fn the_profile_denies_by_default_and_allows_only_the_session() {
    let (text, params) = profile(&paths("/data/jobs/1/work"), &[4000]);
    assert!(text.starts_with("(version 1)\n(deny default)\n"));
    assert!(text.contains("(remote tcp \"localhost:4000\")"));
    assert!(!text.contains("remote ip"), "UDP must stay refused");
    assert!(!text.contains("kern.proc"));
    assert!(!text.contains("mach-lookup") && !text.contains("iokit-open"));
    // dyld reads `/` to start each program; only the literal, not below it.
    let reads = text
        .lines()
        .find(|l| l.starts_with("(allow file-read* "))
        .unwrap();
    assert!(reads.contains("(literal \"/\")"));
    assert!(!text.contains("(subpath \"/\")"));
    assert!(reads.contains("(literal \"/etc\")"));
    assert!(!text.contains("(subpath \"/System\")") && !text.contains("(subpath \"/usr\")"));
    // The deny of the user volume comes after each allow but the folders
    // of the session.
    let deny = text
        .find("(deny file-read* file-write* (subpath \"/System/Volumes/Data\"))")
        .unwrap();
    let last = text.rfind("(allow ").unwrap();
    assert!(deny < last && text[last..].starts_with("(allow file-read* file-write*"));
    let p = |v: &str| {
        params
            .iter()
            .find(|(_, x)| x == Path::new(v))
            .unwrap()
            .0
            .clone()
    };
    assert!(text[last..].contains(&format!("(param \"{}\")", p("/data/jobs/1/work"))));
    assert!(text.contains(&format!(
        "(path-literal (param \"{}\"))",
        p("/data/jobs/1/work/.iris/socket")
    )));
    // The folder of a program only for its metadata, not its files.
    assert!(text.contains(&format!(
        "(literal (param \"{}\"))",
        p("/Users/a/.local/bin")
    )));
    assert!(!text.contains(&format!(
        "(subpath (param \"{}\"))",
        p("/Users/a/.local/bin")
    )));
    // No egress port: no TCP rule.
    let (text, _) = profile(&paths("/w"), &[]);
    assert!(!text.contains("remote tcp"));
}

/// The profile text with each parameter reference taken out.
fn strip_params(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(i) = rest.find(" (literal (param \"P") {
        out.push_str(&rest[..i]);
        let end = rest[i..].find("\"))").unwrap();
        rest = &rest[i + end + 3..];
    }
    out.push_str(rest);
    let mut s = String::new();
    let mut rest = out.as_str();
    while let Some(i) = rest.find("(param \"P") {
        s.push_str(&rest[..i]);
        let end = rest[i..].find("\")").unwrap();
        let key = &rest[i + 8..i + end];
        assert!(
            key.len() > 1 && key[1..].bytes().all(|b| b.is_ascii_digit()),
            "{key}"
        );
        s.push_str("(param)");
        rest = &rest[i + end + 2..];
    }
    s.push_str(rest);
    s
}

/// No path can change the profile text: each path goes in a parameter.
#[test]
fn no_path_reaches_the_profile_text() {
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let chars: Vec<char> = "a/\")( \n\\;#|.".chars().collect();
    let (base, _) = profile(&paths("/w"), &[1]);
    let base = strip_params(&base);
    for _ in 0..300 {
        let mut w = String::from("/");
        for _ in 0..12 {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            w.push(chars[(seed >> 33) as usize % chars.len()]);
        }
        let (text, params) = profile(&paths(&w), &[1]);
        assert_eq!(strip_params(&text), base, "{w:?}");
        assert!(params.iter().any(|(_, v)| v == Path::new(&w)));
    }
}

#[test]
fn check_needs_the_sandbox_the_gui_domain_and_the_counters() {
    let (_d, s, f) = setup("check");
    let ok = |f: &Fake| {
        let mut w = f.w();
        w.exits.insert(SANDBOX_EXEC.into(), 0);
        w.exits.insert("/bin/launchctl".into(), 0);
        w.counts.insert(1, (3, 1));
        w.counts_fail = false;
    };
    ok(&f);
    s.check().unwrap();
    f.w().no_signal = true;
    assert!(s.check().unwrap_err().contains("one exact process"));
    f.w().no_signal = false;
    f.w().exits.insert(SANDBOX_EXEC.into(), 65);
    assert!(s.check().unwrap_err().contains("sandbox-exec"));
    f.w().exits.remove(SANDBOX_EXEC);
    assert!(s.check().unwrap_err().contains("sandbox-exec"));
    ok(&f);
    f.w().exits.insert("/bin/launchctl".into(), 113);
    assert!(s.check().unwrap_err().contains("GUI domain"));
    ok(&f);
    f.w().counts.remove(&1);
    assert!(s.check().unwrap_err().contains("gone"));
    ok(&f);
    f.w().counts_fail = true;
    assert!(s.check().unwrap_err().contains("counters"));
}

/// Random text: a record parses only as the oracle says, and each valid
/// record reads back the same.
#[test]
fn no_random_text_is_a_record_but_the_valid_form() {
    fn oracle(t: &str) -> bool {
        let Some(line) = t.strip_suffix('\n') else {
            return false;
        };
        let p: Vec<&str> = line.split(' ').collect();
        let num = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        p.len() == 3
            && p[0]
                .split_once('.')
                .is_some_and(|(a, b)| num(a) && num(b) && b.len() == 6)
            && num(p[1])
            && p[1].parse::<u64>().is_ok_and(|c| c > 0)
            && (p[2] == "-" || (num(p[2]) && p[2].parse::<u16>().is_ok_and(|x| x > 0)))
    }
    let mut seed = 11u64;
    let mut next = |n: u64| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) % n
    };
    let alphabet = b"0123456789. -\nx";
    let mut valid = 0;
    for _ in 0..50_000 {
        let t: String = if next(2) == 0 {
            let len = next(24);
            (0..len)
                .map(|_| alphabet[next(alphabet.len() as u64) as usize] as char)
                .collect()
        } else {
            let mut t = Record {
                boot: format!("{}.{:06}", next(1 << 40), next(1_000_000)),
                coalition: next(1 << 20),
                port: (next(3) > 0).then(|| next(70_000) as u16),
            }
            .to_line();
            // Cut or change one byte.
            if next(3) == 0 {
                let i = next(t.len() as u64) as usize;
                t.replace_range(
                    i..i + 1,
                    &(alphabet[next(alphabet.len() as u64) as usize] as char).to_string(),
                );
            }
            t
        };
        let got = Record::parse(&t);
        assert_eq!(got.is_some(), oracle(&t), "{t:?}");
        if let Some(r) = got {
            valid += 1;
            assert_eq!(Record::parse(&r.to_line()), Some(r));
        }
    }
    assert!(valid > 5000, "{valid}");
}

#[test]
fn a_stop_after_a_restart_of_the_system_sends_no_signal() {
    let (_d, s, f) = setup("reboot");
    s.write_record(1, &rec(50)).unwrap();
    // The coalition ID belongs to other processes now.
    f.add(50, false);
    f.w().boot = "200.000000".into();
    s.stop(1).unwrap();
    let w = f.w();
    assert!(w.signals.is_empty(), "{:?}", w.signals);
    assert_eq!(w.bootouts, [format!("gui/501/{}", s.name(1))]);
}

#[test]
fn the_command_runs_the_program_in_the_profile_with_the_private_folders() {
    let (d, s, _f) = setup("command");
    let work = d.0.join("work");
    fs::create_dir_all(&work).unwrap();
    let program = d.0.join("tool");
    fs::write(&program, "").unwrap();
    let c = s.command(
        1,
        &work,
        Some(4100),
        &program,
        &["--task".to_string(), "a b".to_string()],
        &[],
        Some(11434),
    );
    assert_eq!(c.program, PathBuf::from(SANDBOX_EXEC));
    let a: Vec<String> = c
        .args
        .iter()
        .map(|x| x.to_string_lossy().into_owned())
        .collect();
    let env = a.iter().position(|x| x == "/usr/bin/env").unwrap();
    // The options of sandbox-exec: the parameters, then the profile.
    let p = a.iter().position(|x| x == "-p").unwrap();
    assert_eq!(p + 2, env);
    assert!(a[p + 1].starts_with("(version 1)\n(deny default)"));
    assert!(a[p + 1].contains("localhost:4100"));
    // The local port of the adapter, and no other TCP rule.
    assert!(a[p + 1].contains("(remote tcp \"localhost:11434\")"));
    assert_eq!(a[p + 1].matches("(remote tcp ").count(), 2);
    assert!(
        a[env..].contains(&"IRIS_LOCAL_PORT=11434".to_string()),
        "{a:?}"
    );
    assert!(a[..p]
        .chunks(2)
        .all(|o| o[0] == "-D" && o[1].starts_with('P')));
    let real = |x: &Path| fs::canonicalize(x).unwrap().to_string_lossy().into_owned();
    let work_param = a[..p]
        .iter()
        .any(|o| o.ends_with(&format!("={}", real(&work))));
    assert!(work_param, "{a:?}");
    // env: the private home and /tmp, the folder of iris first in PATH,
    // then the program and its arguments.
    let home = s.home(1).to_string_lossy().into_owned();
    let tmp = s.tmp(1).to_string_lossy().into_owned();
    assert_eq!(a[env + 1], format!("HOME={home}"));
    assert_eq!(a[env + 2], format!("TMPDIR={tmp}"));
    let exe = fs::canonicalize(std::env::current_exe().unwrap()).unwrap();
    let dir = exe.parent().unwrap().to_string_lossy().into_owned();
    assert!(
        a[env + 3].starts_with(&format!("PATH={dir}")),
        "{}",
        a[env + 3]
    );
    assert_eq!(
        a[env + 4..],
        [
            "IRIS_LOCAL_PORT=11434".into(),
            real(&program),
            "--task".into(),
            "a b".into()
        ]
    );
}

#[test]
fn remove_files_takes_each_file_of_the_session_and_only_those() {
    let (_d, s, _f) = setup("remove");
    s.write_record(1, &rec(50)).unwrap();
    s.write_record(2, &rec(51)).unwrap();
    for dir in [s.home(1), s.tmp(1)] {
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("sub/f"), "x").unwrap();
    }
    for ext in ["stops", "stop.lock", "plist", "hold"] {
        fs::write(s.file(1, ext), "").unwrap();
    }
    s.remove_files(1).unwrap();
    for p in [s.home(1), s.tmp(1)] {
        assert!(!p.exists(), "{}", p.display());
    }
    for ext in ["sandbox", "stops", "stop.lock", "plist", "hold"] {
        assert!(!s.file(1, ext).exists(), "{ext}");
    }
    assert_eq!(s.record(2).unwrap(), Some(rec(51)));
    // A second call finds nothing to remove.
    s.remove_files(1).unwrap();
}

#[test]
fn stop_with_no_record_boots_out_a_job_that_a_crash_left() {
    let (_d, s, f) = setup("norecord");
    s.stop(1).unwrap();
    let w = f.w();
    assert!(w.signals.is_empty());
    assert_eq!(w.bootouts, [format!("gui/501/{}", s.name(1))]);
}

/// The real profile on the Mac: a program starts, the workspace works, a
/// file outside is refused, and `launchctl` gets no answer from launchd.
/// The unit tests above use a fake system, so only this test runs the real
/// profile. Run it on a Mac: `cargo test -p iris-session --lib --
/// --include-ignored`.
#[cfg(target_os = "macos")]
#[test]
#[ignore = "runs the real sandbox-exec; run on a Mac with --include-ignored"]
fn the_real_profile_starts_programs_and_hides_launchd() {
    use std::os::unix::process::CommandExt;
    let d = std::env::temp_dir().join(format!("iris-sbx-{}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    for sub in ["work", "home", "tmp"] {
        fs::create_dir_all(d.join(sub)).unwrap();
    }
    let d = fs::canonicalize(&d).unwrap();
    let paths = Paths {
        workspace: d.join("work"),
        home: d.join("home"),
        tmp: d.join("tmp"),
        programs: vec![],
        reads: vec![],
        data_dir: d.clone(),
    };
    let run = |script: &str| {
        let mut c = std::process::Command::new("/usr/bin/sandbox-exec");
        c.args(sandbox_args(&paths, &[]))
            .args(["/bin/sh", "-c", script])
            .current_dir(&paths.workspace);
        // SAFETY: the hook makes one Mach call and allocates nothing.
        unsafe {
            c.pre_exec(crate::isolation::macos_sys::drop_bootstrap);
        }
        c.output().unwrap()
    };
    let out = run("/usr/bin/true");
    assert!(out.status.success(), "{out:?}");
    let out = run("echo ok > f && cat f");
    assert_eq!(out.stdout, b"ok\n", "{out:?}");
    assert!(!run("cat /private/etc/master.passwd").status.success());
    // The public files open by their `/etc` path too.
    let out = run("head -c 1 /etc/ssl/cert.pem && head -c 1 /etc/hosts");
    assert!(out.status.success(), "{out:?}");
    assert!(!run("cat /etc/master.passwd").status.success());
    assert!(!run("ls ~/.ssh /Users").status.success());
    // The `sysctl` command gives the listed names, and no other value.
    let out = run("sysctl -n hw.ncpu kern.osrelease");
    assert_eq!(
        out.stdout.iter().filter(|b| **b == b'\n').count(),
        2,
        "{out:?}"
    );
    for hidden in ["kern.bootargs", "kern.procargs2", "kern.proc.all"] {
        let out = run(&format!("sysctl -n {hidden}"));
        assert!(out.stdout.is_empty(), "{hidden}: {out:?}");
    }
    let out = run("launchctl print gui/$(id -u)");
    assert!(!out.status.success(), "{out:?}");
    let out = run("launchctl list");
    assert!(!out.status.success() || out.stdout.is_empty(), "{out:?}");
    let _ = fs::remove_dir_all(&d);
}

#[test]
fn a_read_path_is_readable_and_the_data_folder_stays_denied() {
    let mut p = paths("/data/workspaces/j-1");
    let (no_reads, _) = profile(&p, &[]);
    assert!(!no_reads.contains("(deny file-read* file-write* (subpath (param"));
    p.reads = vec!["/Users/a/.nvm/v22".into()];
    let (text, params) = profile(&p, &[]);
    let k = |v: &str| {
        let k = &params.iter().find(|(_, x)| x == Path::new(v)).unwrap().0;
        format!("(param \"{k}\")")
    };
    let reads = text
        .lines()
        .find(|l| l.starts_with("(allow file-read* "))
        .unwrap();
    assert!(reads.contains(&format!("(subpath {})", k("/Users/a/.nvm/v22"))));
    // A read path is never writable.
    let ro = k("/Users/a/.nvm/v22");
    assert!(text
        .lines()
        .filter(|l| l.contains("file-write*") && l.starts_with("(allow"))
        .all(|l| !l.contains(&ro)));
    // The data folder is denied after the read paths and before the
    // folders of the session come back.
    let line = text
        .lines()
        .find(|l| l.starts_with("(deny file-read* file-write* (subpath (param"))
        .unwrap();
    let key = line.split('"').nth(1).unwrap();
    assert_eq!(
        params.iter().find(|(x, _)| x == key).unwrap().1,
        Path::new("/data")
    );
    let deny = text.find(line).unwrap();
    assert!(text.find(reads).unwrap() < deny);
    assert!(deny < text.rfind("(allow file-read* file-write*").unwrap());
    // The folders above the workspace in the data folder stay resolvable.
    let after = &text[deny..];
    let meta = after
        .lines()
        .find(|l| l.starts_with("(allow file-read-metadata"))
        .unwrap();
    assert!(meta.contains("(literal (param"), "{meta}");
}

/// The kernel side of issue #600, with a real child process.
#[cfg(target_os = "macos")]
#[test]
fn a_real_signal_reaches_only_the_exact_version() {
    use crate::isolation::macos_sys::MacSys;
    let mut child = std::process::Command::new("/bin/sleep")
        .arg("30")
        .spawn()
        .unwrap();
    let pid = child.id() as i32;
    let p = MacSys.proc(pid).unwrap().unwrap();
    let e = MacSys
        .signal(pid, p.version + 1, libc::SIGKILL)
        .unwrap_err();
    assert_eq!(e.raw_os_error(), Some(libc::ESRCH));
    assert!(child.try_wait().unwrap().is_none());
    MacSys.signal(pid, p.version, libc::SIGSTOP).unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    while !MacSys.proc(pid).unwrap().unwrap().stopped {
        assert!(Instant::now() < end, "not stopped");
        std::thread::sleep(SCAN_PAUSE);
    }
    MacSys.signal(pid, p.version, libc::SIGKILL).unwrap();
    use std::os::unix::process::ExitStatusExt;
    assert_eq!(child.wait().unwrap().signal(), Some(libc::SIGKILL));
}

/// The real check of a start. Each earlier test ran it with a fake system,
/// so a call that this macOS refuses did not show.
#[cfg(target_os = "macos")]
#[test]
fn the_real_check_passes_on_a_mac_with_a_signed_in_person() {
    use crate::isolation::macos_sys::MacSys;
    let d = Dir(std::env::temp_dir().join(format!("iris-real-check-{}", std::process::id())));
    fs::create_dir_all(&d.0).unwrap();
    let s = Seatbelt::with(&d.0, Box::new(MacSys)).unwrap();
    if let Err(e) = s.check() {
        assert!(e.contains("signed in"), "{e}");
    }
}

/// A real launchd job with processes in other process groups: `stop` ends
/// each one. It needs a person signed in to the Mac.
#[cfg(target_os = "macos")]
#[test]
#[ignore = "loads a launchd job: run it on a Mac"]
fn a_real_job_ends_at_the_stop() {
    use crate::isolation::macos_sys::{MacLaunchd, MacSys};
    use crate::macos_job::Launchd;
    let d = Dir(std::env::temp_dir().join(format!("iris-real-stop-{}", std::process::id())));
    fs::create_dir_all(&d.0).unwrap();
    let s = Seatbelt::with(&d.0, Box::new(MacSys)).unwrap();
    s.sessions_dir().unwrap();
    let ready = d.0.join("ready");
    let script = format!(
        "set -m; for i in 1 2 3; do sleep 60 & done; echo $$ > '{0}.tmp'; mv '{0}.tmp' '{0}'; wait",
        ready.display()
    );
    let plist = d.0.join("job.plist");
    fs::write(
        &plist,
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict>\
             <key>Label</key><string>{}</string><key>RunAtLoad</key><true/>\
             <key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string>\
             <string>{}</string></array></dict></plist>",
            s.name(1),
            script.replace('&', "&amp;").replace('>', "&gt;")
        ),
    )
    .unwrap();
    MacLaunchd.bootstrap(&plist).unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    while !ready.exists() && Instant::now() < end {
        std::thread::sleep(SCAN_PAUSE);
    }
    let pid = fs::read_to_string(&ready).unwrap().trim().parse().unwrap();
    let rec = Record {
        boot: MacSys.boot_time().unwrap(),
        coalition: s.coalition_of(pid).unwrap().unwrap(),
        port: None,
    };
    s.write_record(1, &rec).unwrap();
    assert!(!s.ended(1).unwrap());
    // The freeze and the kill alone, with no help of `launchctl bootout`.
    let end = Instant::now() + Duration::from_secs(5);
    while !s.ended(1).unwrap() && Instant::now() < end {
        if let Some(frozen) = s.freeze(rec.coalition).unwrap() {
            assert_eq!(frozen.len(), 4, "{frozen:?}");
            s.kill(&frozen);
        }
        std::thread::sleep(SCAN_PAUSE);
    }
    let ended = s.ended(1).unwrap();
    s.stop(1).unwrap();
    assert!(ended);
}
