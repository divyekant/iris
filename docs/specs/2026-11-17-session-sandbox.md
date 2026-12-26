# Spec: the sandbox of a session on Linux

- Date: 2026-11-17
- Card: R4-05 (sandbox for sessions on macOS and Linux: no network and no
  credentials). This spec splits the card: R4-05 delivers Linux, and the
  new card R4-05m (todo, on the board) delivers macOS.
- Status: Draft

## Problem

The session launcher (`docs/specs/2026-11-17-session-launcher.md`, sections
"Isolation" and "Model egress") starts an agent only through an
`Isolation`. `iris_session::isolation::system()` gives none yet, so
`iris job run` is refused on each system. The launcher spec gives the rules
of an isolation. It leaves the mechanism of each system to this card.

The agent reads mail text that the product does not control. A message can
tell the agent to read the store key, to call the engine socket, or to send
the workspace to a host of the sender. The isolation is the only part that
stops these actions when the agent follows such a message.

## Goal

1. On Linux, `system(data_dir)` gives an isolation that passes its check
   on a supported system, and a reason for the person on a system that is
   not supported. On macOS and each other system it gives the reason (see
   [macOS](#macos)).
2. A process of a session cannot open a network connection, other than to
   the egress port of its own session, and to the local port that the
   person lists in `allow_local` of an `agents.toml` adapter
   (`docs/specs/2026-11-25-agents-read-paths-local-port.md`).
3. A process of a session cannot read or write the data folder, other than
   the workspace of its own job. So it cannot read the store key, the
   database, the engine socket `iris.sock` or the socket of another
   session.
4. A process of a session cannot write a file outside its workspace, its
   private home and its private `/tmp`. The private home and `/tmp` are
   empty `tmpfs` mounts of the session: no host file is in them, and they
   are gone when the session ends. So a process cannot change a host file,
   for example a settings file that a program outside the sandbox runs
   later (the hooks of an agent tool).
5. No process of a session outlives its helper (the lifetime rule).
6. `stop` and `ended` find the processes of a session after a restart of
   the engine.

## Not in scope

- A sandbox for macOS, Windows or another system. `system()` gives the
  reason. Card R4-05m designs and builds the macOS sandbox (see
  [macOS](#macos)).

### Change of the platform scope

Iris runs on macOS and on Linux (AGENTS.md, "Base decisions"). This spec
changes that rule for one flow only: until R4-05m is done, an agent
session (`iris job run`) runs only on Linux. On macOS each other part of
Iris runs, and `iris job run` stops with the reason of `system()`. No
agent runs on the Mac with a sandbox that can let a process of a session
outlive its reap. The owner decides on the decision card of this thread
whether the Mac gets a weaker sandbox earlier. The owner chose the macOS
design of `docs/specs/2026-11-17-session-sandbox-macos.md` (2026-11-17).
Its acceptance criteria are the `doneWhen` of R4-05m. They keep the file,
network and socket criteria of this spec, and replace the lifetime rule
with the exact `ended` and the reap rule of that spec.
- Limits of CPU, memory or disk for a session.
- A filter of the files that the agent sends to its own model host. The
  person chose that host (launcher spec, "Model egress").
- The settings files of the agent tool of the person (`~/.claude`,
  `~/.codex`). The session does not see them (see [Files](#files)).
- The wiring of the engine (R4-04e). This card changes only
  `crates/iris-session`.

## Design

### The interface

`crates/iris-session/src/isolation.rs` keeps the trait of the launcher
spec, with two changes:

- `system(data_dir: &Path)` takes the data folder. The isolation keeps one
  record for each session in `<data dir>/sessions/`, and it hides the data
  folder in each view (see [Files](#files)). The engine and the helper make the isolation
  with the same data folder: the engine gives the helper its resolved
  data folder as the first argument (`iris session-hold <data dir> ...`,
  launcher spec, "The hold helper"), never in the arguments or the
  environment of the agent.
- A new method `spawn(&self, session, command: &mut process::Command) ->
  io::Result<Child>` starts the command that `command()` gave. The hold
  helper calls it in place of `Command::spawn`. The default method calls
  `Command::spawn`, so the test isolation does not change. The Linux
  isolation does its setup work here, in the helper, before the agent runs
  (see [Linux](#linux)).

`spawn` runs only after the helper read `start` (launcher spec, "The hold
helper"). It returns when the agent can run, in at most 1.5 seconds, so
that the helper writes `started <pgid>` or `failed` inside the 2-second
start gate of the launcher. A sandbox that is slower fails the start
(`failed`), and the launch ends with `launch_failed` (fail closed). If `spawn` fails after a
process started, it kills that process and reaps it before it returns the
error, so the helper writes `failed` and no process of the session stays.
No code of the agent runs before `spawn` returns `Ok`.

### Linux

The Linux isolation uses bubblewrap (`bwrap`), the sandbox program of
Flatpak. It is a system package (`bubblewrap`). The isolation looks for
`bwrap` at `/usr/bin/bwrap`, then in the absolute folders of `PATH`.

`command()` gives `bwrap` with these options, then `--` and the program
and arguments of the adapter:

- `--unshare-all`: new user, mount, PID, network, IPC, UTS and cgroup
  namespaces. The network namespace has only the loopback interface.
- `--die-with-parent`, `--new-session`.
- `--info-fd 3` and `--block-fd 4`: `bwrap` writes the ID of its first
  process (the "init" of the PID namespace) to file descriptor 3, then
  waits for one byte on file descriptor 4 before it runs the program.
- The file view of [Files](#files).
- `--chdir <workspace>`.

`spawn()` in the helper does these steps:

1. Make two pipes, and start `bwrap` with their ends on file descriptors 3
   and 4. `bwrap` sets up the namespaces and waits.
2. Read the JSON line of file descriptor 3 (at most 4 KiB). Steps 2 to 5
   share one time limit of 1.5 seconds.
   It gives `child-pid`: the init, as a host process ID. The isolation
   reads no other field.
3. Get the identity of the init: open a `pidfd` of the process ID, read
   the start time of the process (field 22 of `/proc/<pid>/stat`, in clock
   ticks after the boot) and the inode of `/proc/<pid>/ns/pid`, then check
   that the `pidfd` is not readable (the init did not exit). The init is
   blocked on file descriptor 4, so it cannot exit by itself. A process ID
   stays with its process until the reap, so if the init still runs after
   the reads, the values are the ones of the init. Else `spawn` fails.
4. Publish the record `<data dir>/sessions/se-<id>.sandbox`: the boot ID
   (`/proc/sys/kernel/random/boot_id`), the init process ID, its start
   time and the namespace inode. Write the line to the temporary file
   `se-<id>.sandbox.tmp` (mode `0600`, truncated: only the helper of this
   session writes it), `fsync` it, then link it to the record name
   (`link`, which fails if the record exists), `fsync` the folder and
   remove the temporary file. So a record is complete or absent, also
   after a crash. A crash before the link leaves no record: the init waits
   on file descriptor 4 and ends with the helper (`--die-with-parent`), so
   the program of the adapter did not run, and `ended` is true. A crash
   can leave the temporary file: it holds four numbers and no secret.
5. If the session has an egress port: make the listener of the session in
   its network namespace (see [Egress on Linux](#egress-on-linux)).
6. Write one byte to file descriptor 4. `bwrap` runs the program of the
   adapter.

If a step fails, `spawn` sends `SIGKILL` to the init and to `bwrap`, reaps
`bwrap` and returns the error. The program of the adapter did not run.

#### Lifetime on Linux

The init of the PID namespace is a child of `bwrap`, and `bwrap` is the
child of the helper. With `--die-with-parent`, each of the two gets
`SIGKILL` from the kernel when its parent ends (`PR_SET_PDEATHSIG`). When
the init of a PID namespace ends, the kernel kills each process in the
namespace, also a process that called `setsid`, and the init becomes a
zombie only after each of them ended. So:

- The helper ends for any reason, also `SIGKILL`: `bwrap` ends, the init
  ends, and each process of the session ends. No call from the engine is
  necessary.
- The helper sends `SIGTERM`, then `SIGKILL`, to the process group of
  `bwrap` (the agent group of the launcher spec): `bwrap` ends, and the
  same chain ends each process of the session.

The identity of the init is the boot ID, the process ID and the start
time. Two processes of one boot cannot have the same process ID and the
same start time, because an ID goes to a new process only after the reap
of the old one, and the start time of the new process is then the same or
later; the namespace inode is a fourth check. The identity check: open a
`pidfd` of the process ID, read the start time and the namespace inode,
then check that the `pidfd` is not readable, so the reads were of the
process of the `pidfd`.

- The boot ID differs: the system started again, so each process of the
  record ended.
- No process has the ID, or the process has another start time or another
  namespace inode: the init of the record ended (its ID went to another
  process). Nothing gets a signal.
- The four values agree: this is the init of the record.

A tie is possible in one case only: the init ended, and in the same clock
tick (10 ms) a new process got the same process ID in a PID namespace
with the same inode. The process ID of Linux goes up to `pid_max` before
it wraps, so this case needs a full wrap of the process IDs inside one
tick. The design takes this risk.

`stop(session)` reads the record. If there is no record, `bwrap` did not
reach step 4, and its init cannot outlive `bwrap`: `stop` returns `Ok`.
Else it runs the identity check. Only if the four values agree, it sends
`SIGKILL` through the `pidfd` and waits at most 5 seconds until the
`pidfd` is readable (the init is a zombie, so the namespace is empty).

`ended(session)` is true if there is no record, if the identity check says
that the init of the record ended, or if the init is a zombie. Each other
result is false, and an error (for example a record that cannot be read)
is an error: a false "still runs", never a false "ended".

`name(session)` is `bwrap:<path of the record>`.

#### Egress on Linux

Changed on 2026-11-26 (issue 507). Before, the relay connected to a TCP
port of the proxy on the host. After an engine crash, that port was free,
and a host process that took it could get the bytes of the agent.

The network namespace of the session has no route to the host. The proxy
of the session has no port on the host: it takes its clients from a socket
pair, and the helper sends it each connection of the agent as a file
descriptor:

1. Before the launch starts the helper, the engine makes the proxy of the
   session on a new socket pair (`Proxy::start_channel`). The proxy keeps
   the engine end. The launch gives the helper end to the helper as file
   descriptor 3 (`EGRESS_FD`), and closes its own copy. A socket pair has
   no name in a file system or in the abstract namespace, so no other
   process can connect to either end or take the place of either end.
2. The agent gets `HTTPS_PROXY=http://127.0.0.1:<port>`. The port is the
   port in the namespace of the session (`sandbox_port`): `3128`, or
   `3129` if the local port of the adapter is `3128`. The namespace is
   private, so the port is free.
3. In step 5 of `spawn`, the helper takes descriptor 3 and sets
   close-on-exec on it, so no program of the session gets it. If
   descriptor 3 is not a socket, `spawn` fails with a reason. Then the
   helper forks one child process. The child opens `/proc/<init>/ns/net`,
   gets the user namespace that owns it (`ioctl NS_GET_USERNS`), and
   joins the user namespace, then the network namespace (`setns`). The
   helper is the owner of that user namespace, so the kernel permits the
   join. The child binds a TCP listener on `127.0.0.1:<port>` in the
   namespace of the session, sends its file descriptor to the helper
   (`SCM_RIGHTS`), and exits. The child runs only system calls between the
   fork and its exit.
4. The helper starts one handoff thread. It accepts one connection on the
   listener and sends its file descriptor on the helper end of the pair
   (`SCM_RIGHTS`). Then it waits for one receipt byte on the pair, for at
   most 5 seconds (`RECEIPT_WAIT`), and closes its own copy. The proxy
   writes the byte when it takes the descriptor. The wait is for macOS
   (see `2026-11-17-session-sandbox-macos.md`, "Egress on macOS"); both
   systems use the same handoff.
   - The thread accepts the next connection only after the receipt byte or
     the end of the 5 seconds. Until then, the next connections wait in the
     queue of the listener.
   - If no byte comes in 5 seconds, the thread closes its copy and
     continues. The descriptor in the pair stays valid on Linux.
   - The helper makes no connection on the host and copies no byte of the
     agent. The proxy reads the connection as from a TCP client, and
     applies the limit of 8 open connections (`too_many`).
5. If the engine ends, the kernel closes the engine end of the pair. The
   next send of the handoff thread fails (`EPIPE`), the thread ends, and
   the listener closes. The agent gets a refused connection. No process
   on the host gets a byte of the agent. This holds with no timing
   assumption.

The agent reaches only the listener of its own session. The listener
exists only in the namespace of that session, and its connections go only
to the pair of that session. A session with no egress port gets no
listener and no pair: its namespace has no listening socket and no route.

The local port of `agents.toml` (read paths spec) keeps its relay: the
server on that port is a program of the person, not an Iris proxy.

### macOS

This card gives no isolation on macOS. `system()` gives the reason:
"agent sessions need Linux: macOS has no sandbox that can stop each
process of a session for sure (R4-05)". So `iris job run` is refused on
the Mac, and no agent runs there with a weaker sandbox.

The reason: `sandbox-exec` can limit the files and the network of a
process, but macOS gives no public mechanism that finds each process of
one sandbox and stops it with no race:

- No PID namespace and no parent death signal, so the lifetime rule has
  no kernel support.
- A list of the processes (`proc_listallpids`) and a check of each one
  (`sandbox_check`) is not atomic. A process that forks and exits again
  and again can stay out of each list. Then `ended` is true while a child
  runs, the engine reaps the session, and the child can read the mail that
  the next session of the same job gets in the same workspace path.
- `kqueue` with `NOTE_TRACK` (follow each fork) is not supported on
  macOS. Endpoint Security needs an entitlement and root.

The macOS card looks for a sound design, for example a small Linux virtual
machine (macOS 26 has the Containerization framework) that runs this Linux
sandbox. This decision and the card get an issue.

### Files

The agent sees only these paths.

| Path | Access |
|---|---|
| The workspace of the job | Read and write |
| The private home of the session | Read and write |
| System programs and libraries: `/usr` without `/usr/local`, and `/bin`, `/sbin` and `/lib*` (a link to `/usr`, or the folder) | Read |
| The system files that programs read at the start, each one if present: in `/etc`, the files `ld.so.cache`, `ld.so.conf`, `passwd`, `group`, `nsswitch.conf`, `hosts`, `localtime`, `os-release`, and the folders `ld.so.conf.d` and `alternatives`; only the public certificate authority files: `ssl/certs`, `ssl/cert.pem`, `ssl/openssl.cnf`, `pki/tls/certs`, `pki/tls/cert.pem`, `pki/tls/openssl.cnf`, `pki/ca-trust/extracted` and `ca-certificates/extracted`. The folders of private keys (`ssl/private`, `pki/tls/private`) are not in the view | Read |
| The file of the adapter program (its real path) and the file of the `iris` program | Read |
| A new `/proc`, a minimal `/dev` | As `bwrap` makes them |
| The private `/tmp`: an empty `tmpfs` of the session, gone at its end | Read and write |
| The root of the view (a `tmpfs` of `bwrap`), the empty `/usr/local` and the empty data folder (both `tmpfs`), and each other folder that the view makes | Read only: `--remount-ro` of `/usr/local`, of the data folder and of `/` after the last mount. A remount is not recursive, so the workspace keeps its write access |

Each other path is not visible. This holds the data folder, the home
folder of the person, `/opt`, `/srv`, `/var`, `/run`, each other file of
`/etc`, `/usr/local`, and each socket outside the workspace (for example a Docker or SSH
agent socket, which a network namespace does not block). The view shows
no folder of local programs or settings that the system does not own: a
credential that a person or a program puts there stays out. The `/etc`
list holds public system data only (programs, certificate authorities,
names of users and hosts). `/usr` holds the files of the system
packages. `/usr/local` holds local programs and settings, so the view
mounts an empty `tmpfs` there; a program file in it is shown alone, as
each adapter program is.

- The private home: an empty `tmpfs` at the path of `HOME`. It has no
  file of the person, and it is gone when the session ends. So the agent tool of a session authenticates with its key
  variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or a `pass_env` of
  `agents.toml`). This card adds `CLAUDE_CODE_OAUTH_TOKEN` to the variables
  of the `claude-code` adapter, so a person with a Claude subscription can
  use a token from `claude setup-token`.
- The isolation shows the program file only, not its folder. A folder
  such as the home of the person, or `~/.local/bin`, can hold credentials
  and other files of the person. So an adapter program that needs other
  files outside the system folders (for example a Node.js program of
  `nvm` in the home folder) runs in a session only if the person lists
  its folders in `read_paths` of `agents.toml`
  (`docs/specs/2026-11-25-agents-read-paths-local-port.md`). Each read
  path is read only, and the checks of that spec keep the data folder,
  the home folders and the folders of system state out.
- Each mount point of the view is a real path. `bwrap` mounts at a path
  as it is given, and does not resolve a link in it. So `system()`
  resolves the data folder (`canonicalize`) and fails if it cannot, and
  `command()` resolves the workspace and `HOME`. The sandbox sets `HOME`
  to the real path of the private home (`/home/iris` if the engine has
  no usable `HOME`), and `TMPDIR` to the private `/tmp`. A data folder that is a link is
  hidden at its real path.
- The data folder is always empty in the view: the isolation mounts an
  empty `tmpfs` there after each read path and each program file, and
  only then gives the workspace. So a data folder inside `/usr` (for
  example `/usr/share/iris`) is supported, and the view does not show it.
- A program file inside the data folder (the adapter program or the
  `iris` program) is not in the view, because the empty mount hides it.
  The agent then does not start, and the session ends with the exit
  status of `bwrap`. Nothing of the data folder is read. Known limit, with
  an issue: install the programs outside the data folder.
- The workspace is mounted after the private home, so the view
  also holds when the data folder is inside `HOME`.

### Check

`bwrap` is found, and one probe run of `bwrap` with the options of
`command()` (the data folder in the place of the workspace, so each
mount of a real view happens) and the program `true` exits with 0 in 5
seconds. The kernel
gives a `pidfd` (`pidfd_open` exists, Linux 5.3). A system that refuses
user namespaces (for example an AppArmor rule) fails the probe; the reason
names the `bwrap` error.

The probe has no read path. A session with a read path folder also needs
the overlay step of the read paths spec (issue 996): the child of the
spawn makes a user and mount namespace before it runs `bwrap`. A system
that permits `bwrap` but not the `iris` program to make a user namespace
(the AppArmor rule of Ubuntu 24.04, with a profile for `bwrap` only)
passes the probe. Then a session with a read path folder does not start,
and the spawn error names the overlay (fail closed). A session with no
read path folder is not changed. `docs/DEPLOYMENT.md` gives the two
profiles (issue #518).

## Options not chosen

- Our own namespace code (`unshare`, `pivot_root`, mounts) on Linux in
  place of `bwrap`: more security code to write and to test, and Ubuntu
  24.04 lets only programs with an AppArmor profile, such as `bwrap`,
  make a user namespace. Changed on 2026-11-26 (issue 996): the read
  paths spec adds one small step of our own before `bwrap`, a user and
  mount namespace with a read-only overlay of each read path folder,
  because `bwrap` 0.9 has no overlay option. `bwrap` still makes the
  view. Only a session with a read path folder runs the step, so only
  such a session needs the `iris` program to have the AppArmor
  permission (issue #518).
- Landlock and seccomp with no network namespace (the Codex Linux sandbox):
  Landlock limits TCP connections by port only, not by address, and
  needs Linux 6.7. An agent could reach a remote host on the port number
  of the egress port.
- `slirp4netns` or `pasta` for the network: more programs to install, and
  they give a full network that a second filter must close.
- A relay program inside the sandbox (for example `socat`, or a hidden
  `iris` verb) that connects to a Unix socket: one more program in the
  sandbox, and one more verb in the engine.
- A cgroup for each session on Linux (`cgroup.kill`): needs cgroup v2
  and a delegated subtree, which a person who starts `iris` from a shell
  does not have.
- A file view that shows the whole disk read-only, minus a deny list
  (Anthropic `sandbox-runtime`): a deny list misses each secret and each
  socket that it does not name.
- On macOS, `sandbox-exec` with a process list (`proc_listallpids` and
  `sandbox_check`), and a watchdog process: the list is not atomic, so a
  process that forks and exits again and again can stay out of it (see
  [macOS](#macos)). The process group and the parent process ID do not
  help either: `setsid` and an exit of the parent remove both.

- A library for the descriptor handoff (`send_fd`, `recv_fd` and
  `hold_egress`), checked on 2026-12-22 (issue 1192). Iris keeps the direct
  `libc` calls: about 70 lines, with `libc` and `socket2` already in the
  crate.

  | Library | Result |
  |---|---|
  | `nix` 0.31.4 | `sendmsg` allocates its control buffer (`vec!`). The child of step 3 calls `send_fd` between a fork and its exit, where only system calls are safe. |
  | `rustix` 1.1.7 | Its `sendmsg` takes a buffer of the caller, so it can replace both functions. It is a new crate for two functions, and macOS still needs the `fcntl` call for close-on-exec. |
  | `socket2` 0.6.7 | It takes a raw control buffer, but has no type for `SCM_RIGHTS`. The unsafe code stays. |

  Use `rustix` if the crate needs a third message type or a second
  descriptor in one message.

## Failure list

Supported input: the session ID, the workspace, the egress port and the
adapter that the launch gives; a program that the agent runs inside the
sandbox. Each other condition fails closed: `check` fails, `spawn` fails
before the agent runs, or `ended` is false.

| Input or event | Result | Test |
|---|---|---|
| An adapter program in the home folder of the person (for example `/home/alice/my-tool`) | Only the file is in the view: `/home/alice/.ssh` is not | Linux sandbox test with a program in a folder that also holds a marker file |
| The init exits or its process ID is reused before the namespace read | The `pidfd` check fails: `spawn` fails, no record | Unit test of the identity read on a process that exited |
| `bwrap` is missing, or the system refuses a user namespace | `check` fails with the reason; `run` is refused | Linux test with a missing `bwrap` path |
| The agent connects to an address other than `127.0.0.1:<port>` (a public address, a host port, the port of another session) | No route, or connection refused; nothing is reached | Linux sandbox test |
| The agent sends UDP (for example DNS) | No route | Linux sandbox test |
| The agent connects to `127.0.0.1:<port>` | The connection arrives at the engine end of the pair of the session | Linux sandbox test with a test pair; Linux test of the real helper path (descriptor 3 and `HTTPS_PROXY`) |
| A session with no egress port | No listener and no route | Linux sandbox test |
| The agent reads the store key, `iris.sock`, another workspace or a file of the home of the person | The path does not exist in the view | Linux sandbox test |
| The agent writes outside the workspace and the private home | Refused (read-only or not present) | Linux sandbox test |
| The agent calls `setsid` and the helper ends with `SIGKILL` | The kernel ends the process | Linux lifetime test |
| The agent calls `setsid`, then the helper stops the group and calls `stop` | `stop` kills the init; `ended` is true | Linux lifetime test |
| The engine restarts while a session runs | `stop` and `ended` read the record | Linux test with a new isolation value |
| The init process ID is reused by another process | The start time or the namespace inode differs: no signal; `ended` is true | Unit test with a record of this test process with another start time, and one with another namespace inode |
| The system started again after the record | The boot ID differs: no signal; `ended` is true | Unit test with a record of another boot ID |
| The record cannot be written | `spawn` fails; the program did not run | Linux test with a read-only sessions folder |
| The info line or the listener does not come in 1.5 seconds, or the line is not JSON | `spawn` fails and kills `bwrap` | Unit test of the parser (property test) |
| A ninth open connection of the agent | The proxy answers `403` (`too_many`) | Proxy test |
| The engine crashes while the helper of a session runs | The engine end of the pair closes. The next handoff fails, the handoff thread ends and the listener closes: the agent gets a refused connection. The proxy has no host port, so no host process (Iris or not) can get the connection. A tunnel that the proxy opened before the crash ends with the engine. The helper stops the agent at the end of the pipe from the engine | Linux handoff test: after the end of the engine end, a new connection gets no byte and the listener closes. Proxy test: after the stop of the proxy, each send on the helper end fails |
| The helper crashes or ends first | `bwrap` ends the sandbox (`--die-with-parent`). The proxy reads the end of the pair, stops to poll it, and waits for its stop | Proxy test: the helper end closes, and the stop ends at once |
| A socket file left on disk after a crash | None: the pair has no name, so there is no file to remove or to take | Design: `UnixStream::pair` |
| The helper gets no socket at descriptor 3 (an engine of an older version, or a fault) | `spawn` fails with "the helper has no egress channel from the engine"; no agent runs | Linux test of the real helper path with no pair |
| A message on the pair holds a descriptor that is not a TCP connection, or no descriptor | The proxy closes the descriptor with no answer and no log line, and goes on | Proxy test with a Unix socket on the pair |
| A file view of a host with keys in `/etc/ssl/private` | That folder is not in the view | Linux sandbox test: `/etc/ssl` in the view holds no `private` |
| A session ends, and its agent connects to the egress port during the stop | The handoff reaches the proxy of its own session. That proxy is closed at `ended_at`: it ends each open tunnel and answers each new connection with a close (`ended reason=stopped`), and it keeps its end of the pair until the reap check | Proxy test: after `close`, an open tunnel ends and a new connection gets `stopped`. Engine test: the agent hands over a connection after the stop and the log gets `stopped` before the reap |
| A program file inside the data folder (the adapter program or the `iris` program) | The empty mount of the data folder comes after each program file, so it hides the program. The agent does not start, and the data folder stays empty in the view. Known limit (issue) | Linux sandbox test with the program file inside the data folder: the program does not run |
| A credential file or a Unix socket in a folder that is not in the view (for example `/etc/<file>` not in the list, or `/run`) | Not visible: no read and no connection | Linux sandbox test: a socket and a marker file outside the view, and `/etc/hostname` |
| `iris job run` on macOS or another system | `system()` gives the reason, and `run` is refused before a row is written | Unit test that runs on each system that is not Linux |

## Impact

- `crates/iris-session/src/isolation.rs`: `system(data_dir)`, the trait
  method `spawn`, and the selection of the system.
- New files beside it: `isolation_linux.rs` and its tests.
- `crates/iris-session/src/hold.rs`: the helper calls `Isolation::spawn`.
- `crates/iris-session/src/egress.rs`: `Proxy::start_channel` (the proxy
  of a Linux session on a socket pair), `sandbox_port` and `EGRESS_FD`
  (issue 507). The session addresses (`session_peer`, `SESSION_MAX`) are
  removed. `connect_from` stays for the relay of the local port. The
  engine starts each Linux proxy with `start_channel`, and the launch
  gives the helper end to the helper.
- The launcher spec, "Model egress": on Linux the proxy has no port, and
  takes its clients only from the pair of its session.
- `crates/iris-session/src/config.rs`: `CLAUDE_CODE_OAUTH_TOKEN` in the
  `claude-code` adapter, also in the adapter rule of the launcher spec.
- The launcher spec, "Model egress": at `ended_at` the engine closes the
  proxy of the session (`Proxy::close`, new in `egress.rs`: no tunnel and
  no new connection), and the proxy keeps its end of the pair (its port
  on macOS) until the reap check passes. R4-04e calls `close` and `stop`.
- The launcher spec, "The hold helper": the helper runs outside the
  sandbox, and the agent (`bwrap` on Linux) is its child.
- `docs/spec/03-job-workspace.md` and the fixed text of `JOB.md` in
  `crates/iris-workspace`: the session has no network other than the hosts
  and the local port that `agents.toml` allows for the agent tool (its
  model host), and the
  agent tool can send the folder to those hosts before `iris submit`
  (launcher spec, "Model egress").
- `starter.json`: `bubblewrap` in the system packages of the `engine` area,
  for the tests.
- The engine (R4-04e) calls `system(data_dir)` in the engine and in the
  helper.

Memory: the egress handoff uses one thread in the helper and copies no
byte, so the helper holds no buffer for egress (before issue 507, the
relay used up to 17 threads and about 300 KiB). The proxy in the engine is
the same as before. The relay of the local port uses one accept thread,
and two threads with one 16 KiB buffer each for each open connection, at
most 8 connections. The private home on Linux is a `tmpfs`, so
the files of the agent in it count as memory until the session ends.

## Assumptions

- An unprivileged process can join the user namespace that `bwrap` made,
  then its network namespace, and bind a listener there that the sandbox
  sees. Evidence: a probe as the user `nobody` on Linux 6.18 with
  `bwrap` 0.9.0 (six runs, each one passed; the sandbox reached the
  listener, and `1.1.1.1` gave "Network is unreachable").
- `bwrap --info-fd` writes a JSON object with `child-pid`. Evidence:
  `bwrap(1)`, and the probe output of `bwrap` 0.9.0:
  `{"child-pid": 2355, "cgroup-namespace": ..., "pid-namespace": ...}`.
  The design reads only `child-pid`, so an older `bwrap` with fewer fields
  works too.
- The user namespace of `/proc/<init>/ns/user` can change after the info
  line (`bwrap` makes a second user namespace), so the join uses the owner
  of the network namespace (`NS_GET_USERNS`). Evidence: the same probe
  failed one time in four with `EPERM` when it joined `/proc/<init>/ns/user`.
- `--die-with-parent` gives `PR_SET_PDEATHSIG` to `bwrap` and to the init.
  Evidence: `bwrap(1)`. The Linux lifetime test proves it.
- The init of a PID namespace becomes a zombie only after each process of
  the namespace ended. Evidence: `pid_namespaces(7)`. The Linux lifetime
  test proves it.
- `bwrap` of Ubuntu 24.04 cannot make a user namespace with capabilities
  under the AppArmor rule of that release until a profile permits it: then
  `check` fails with the reason and no agent runs (fail closed). Evidence
  (issue #518, GitHub runners of 2026-12-22, the rule on, the tests of
  `iris-session`):

  | Profiles | Ubuntu 24.04.5, `bwrap` 0.9.0 | Ubuntu 26.04.1, `bwrap` 0.11.1 |
  |---|---|---|
  | None | `bwrap` fails, no session runs | `bwrap` fails, no session runs |
  | The Ubuntu profile `bwrap-userns-restrict` | Only the tests of read path folders fail | The same. This is the default state |
  | That profile and one for `iris` | All pass | All pass |
- `claude -p` runs with an empty home and `ANTHROPIC_API_KEY` or
  `CLAUDE_CODE_OAUTH_TOKEN`. Evidence: pending, the check of the
  launcher spec (issue #404). If not, the session ends with the error of
  the tool, and no mail leaves.

## External writes

None. The isolation writes only files in the data folder and sends
signals to processes of the session.

## Open questions

1. Does `codex exec --sandbox workspace-write` run inside the sandbox?
   Codex makes its own sandbox, and a nested sandbox can fail. If not, the
   `codex` adapter changes its flag in its own PR.
2. How much memory does the helper use with the relay (measure on Linux)?

## Acceptance criteria

1. On Linux with `bwrap`, a session reaches its egress port and no other
   address. Red if the sandbox test reaches a test listener on another
   host port or another address.
2. A session cannot read a file of the data folder outside its workspace.
   Red if the test reads the content of a marker file of the data folder.
3. A process that called `setsid` ends when the helper ends with
   `SIGKILL`. Red if the test finds the process alive 5 seconds later.
4. `ended` is false while a process of the session runs, and true after
   `stop`. Red on any other answer.
5. With no `bwrap`, `check` fails and names `bubblewrap`.
6. On macOS, `system()` gives the reason. Red if it gives an isolation.

## Verify

```bash
cargo test -p iris-session --lib isolation
scripts/local-ci/run.sh
```


## Rollout

None. `iris job run` starts to work when R4-04e and this card are merged.
A Linux server needs the package `bubblewrap`. The Linux code PR of R4-05 adds this step to `docs/DEPLOYMENT.md`, with the command of each package manager.

## Risks

- A sandbox escape in `bwrap` or in the kernel. Both are maintained by
  their owners. Rollback: make `system()` return the error again; no
  agent runs.
- The view can miss a file that an agent tool needs. The tool then fails,
  and no data leaves. The check of issue #404 finds such a file.

## Plan

1. R4-05 spec: this file.
2. R4-05 Linux: the interface change, the Linux isolation, the relay and
   the tests.
3. A new card: the design of a macOS sandbox (issue).

## Spec checks

- [x] Each assumption holds with a second caller, worker or tab: each
  session has its own record, namespace and listener.
- [x] Each assumption holds when an outcome is unknown: a crash between
  the record and the start leaves a record of an init that dies with
  `bwrap`; `ended` reads the process, not the record alone.
- [x] Each dropped mechanism was dropped for a reason (Options not chosen).
- [x] No step is check-then-act: the signal goes through a `pidfd` after
  the namespace check, so a reused process ID is never signaled.
- [x] Each property has a test.
- [x] The spec addresses the hardest problem: the lifetime rule and the one
  network path.
- [x] Each acceptance criterion can go red.
- [x] The assumptions do not contradict each other.
- [x] The failure list names the supported inputs and the safe result.
