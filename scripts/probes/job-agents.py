#!/usr/bin/env python3
"""Measurement for card R6-37: the same job with the agent `iris` and with
Claude Code.

It runs the same job some times with each agent. Each run gets a new data folder
with a small mailbox of invented mail and a new engine. For each run it prints
the time, the largest memory, the cost and the end of the job. The time ends
when the agent ends its work. It does not read or change your own data folder,
and it sends no mail.

CAUTION: Each run uses the API with your key and costs money. --limit-usd is the
limit of each run, for `iris` and for Claude Code (`--max-budget-usd`). It is not
exact: a call that uses more tokens than estimated can pass it. Then `iris` makes
no more calls. For a hard limit, set a spending limit for the key at the provider.

The key comes from the variable ANTHROPIC_API_KEY. The script does not print it.

Usage: python3 scripts/probes/job-agents.py --iris target/release/iris
Test of the script, with no key: --self-check. With --iris, the test also runs
two jobs of each agent against a server and a stand-in in the script.
"""

import argparse
import http.server
import json
import os
import random
import shlex
import shutil
import socket
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import threading
import time

GOAL = (
    "Dana asks for a date for the kitchen work. Find the date that Dana and Sam "
    "agreed on in the thread. Then draft a short reply to Dana that confirms this "
    "date, and submit it for approval."
)
ME = "me@example.com"
MAILS = [
    (ME, "Me", "The floor will be new in March. When can your team start on the kitchen?"),
    ("dana@example.com", "Dana", "Can we start the kitchen work on 11 or 13 March?"),
    ("sam@example.com", "Sam", "The 11th does not work: the floor is not dry. The 13th is good."),
    ("dana@example.com", "Dana", "Good, the 13th works for my team too. Can you confirm it?"),
]
WAIT_S = 600
# The events of Claude Code, one JSON object on each line, in the workspace: the
# log of a session drops them.
OUT = "claude.jsonl"
CLAUDE = "claude-measure"
# USD for a million tokens: input, output, cache read, cache write of 5 minutes
# and of 1 hour (https://platform.claude.com/docs/en/about-claude/pricing).
PRICES = {
    "claude-opus-5-6": (4, 20, 0.2, 5, 8),
    "claude-sonnet-5-6": (2, 10, 0.1, 2.5, 4),
}


def fail(text):
    sys.exit(f"job-agents: {text}")


def run(iris, data, *args, key=None):
    r = subprocess.run(
        [iris, *args, "--data", data], input=key, capture_output=True, text=True, timeout=120
    )
    if r.returncode != 0:
        fail(f"iris {args[0]} {args[1]}: {r.stderr.strip()}")
    return r.stdout


def fill(db):
    now = int(time.time() * 1000)
    c = sqlite3.connect(db, timeout=20)
    with c:
        c.execute("INSERT INTO account (id, provider, address) VALUES (1, 'gmail', ?)", (ME,))
        c.execute("INSERT INTO thread (id, account_id, provider_id) VALUES (1, 1, 'a')")
        for i, (address, name, text) in enumerate(MAILS, 1):
            date = now - (len(MAILS) - i + 1) * 3_600_000
            c.execute(
                "INSERT INTO message (id, account_id, thread_id, provider_id, internal_date)"
                " VALUES (?, 1, 1, ?, ?)",
                (i, f"m{i}", date),
            )
            c.execute(
                "INSERT INTO header (message_id, date, from_addr, from_name, to_addrs, subject)"
                " VALUES (?, ?, ?, ?, ?, 'Kitchen')",
                (i, date, address, name, ME if address != ME else "dana@example.com, sam@example.com"),
            )
            c.execute(
                "INSERT INTO body (message_id, subject, sender, text) VALUES (?, 'Kitchen', ?, ?)",
                (i, address, text),
            )
        # Only this label makes a message one of the owner.
        c.execute(
            "INSERT INTO label (id, account_id, provider_id, name, kind)"
            " VALUES (1, 1, 'SENT', 'SENT', 'system')"
        )
        for i, mail in enumerate(MAILS, 1):
            if mail[0] == ME:
                c.execute("INSERT INTO message_label (message_id, label_id) VALUES (?, 1)", (i,))
        # An agent reads only the mail of a known person that Iris understood. No
        # model reads the mail here, so this says that it did.
        for address, name in {(m[0], m[1]) for m in MAILS if m[0] != ME}:
            c.execute("INSERT INTO sender (address, name, kind) VALUES (?, ?, 'person')", (address, name))
        c.execute("UPDATE message SET understood_at = 1")
    c.close()


def new_job(db):
    """The job and its scope. The triggers of the store write the events."""
    now = int(time.time() * 1000)
    c = sqlite3.connect(db, timeout=20)
    with c:
        job = c.execute(
            "INSERT INTO job (goal, due_at, created_at, state, updated_at)"
            " VALUES (?, NULL, ?, 'working', ?)",
            (GOAL, now, now),
        ).lastrowid
        scope = c.execute(
            "INSERT INTO job_scope (job_id, thread_id, by, at) VALUES (?, 1, 'person', ?)",
            (job, now),
        ).lastrowid
        c.execute("INSERT OR IGNORE INTO job_scope_message SELECT ?, id FROM message", (scope,))
    c.close()
    return job


def rows(db, sql, *args):
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=20)
    try:
        return c.execute(sql, args).fetchone()
    finally:
        c.close()


def memory_kb(engine, helper, group, data):
    """The memory of the engine, and of the processes of the session."""
    out = subprocess.run(
        ["ps", "-axww", "-o", "pid=,ppid=,pgid=,rss=,args="], capture_output=True, check=True
    ).stdout.decode(errors="replace")
    return memory_of(processes(out), engine, helper, group, data)


def processes(text):
    """The rows of `ps`. A row that is not four numbers and a command is left out."""
    table = []
    for line in text.splitlines():
        words = line.split(None, 4)
        if len(words) >= 4 and all(w.isascii() and w.isdigit() for w in words[:4]):
            table.append((*map(int, words[:4]), words[4] if len(words) > 4 else ""))
    return table


def memory_of(table, engine, helper, group, data):
    tree = {engine, helper}
    # On macOS, launchd starts the process that starts the agent, so it is not
    # below the engine. Its command, `iris session-job <data dir> ...`, names it:
    # the data folder of a run has a name of its own.
    name = os.path.basename(data)
    tree |= {p for p, _, _, _, args in table if " session-job " in args and name in args}
    if group:
        tree |= {p for p, _, g, _, _ in table if g == group}
    size = 0
    while len(tree) != size:
        size = len(tree)
        tree |= {p for p, parent, _, _, _ in table if parent in tree}
    kb = {p: rss for p, _, _, rss, _ in table}
    return kb.get(engine, 0), sum(kb.get(p, 0) for p in tree if p != engine)


def claude_cost(lines, model):
    """The cost in USD, the turns, and if the cost is only a minimum.

    A verb that ends the session can stop Claude Code before its last event,
    which has the cost. Then the cost comes from the tokens of each answer.
    """
    def number(d, name):
        n = d.get(name) if isinstance(d, dict) else None
        return n if isinstance(n, (int, float)) and not isinstance(n, bool) and 0 <= n < 1e12 else None

    answers = {}
    for line in lines:
        try:
            e = json.loads(line)
        except (ValueError, RecursionError):
            continue  # The stop can cut the last line.
        if not isinstance(e, dict):
            continue
        if e.get("type") == "result" and number(e, "total_cost_usd") is not None:
            return number(e, "total_cost_usd"), number(e, "num_turns"), False
        m = e.get("message")
        if e.get("type") == "assistant" and isinstance(m, dict) and isinstance(m.get("id"), str):
            # One answer has an event for each of its parts.
            answers[m["id"]] = m.get("usage")
    if not answers or model not in PRICES:
        return None, len(answers) or None, True
    usd = 0
    for u in answers.values():
        write = number(u, "cache_creation_input_tokens") or 0
        kinds = u.get("cache_creation") if isinstance(u, dict) else None
        hour = min(number(kinds, "ephemeral_1h_input_tokens") or 0, write)
        read = number(u, "cache_read_input_tokens") or 0
        first = [number(u, "input_tokens") or 0, number(u, "output_tokens") or 0]
        tokens = [*first, read, write - hour, hour]
        usd += sum(n * p for n, p in zip(tokens, PRICES[model])) / 1e6
    return round(usd, 6), len(answers), True


def replies(actions):
    """The text of each reply to Dana that the agent submitted. The script does
    not decide if a text is right: a person reads it."""
    texts = []
    for verb, state, args in actions:
        if verb == "draft" and state in ("proposed", "in_review", "approved"):
            a = json.loads(args)
            # Iris keeps the words of the agent. It ignores case and a second copy.
            if {t.lower() for t in a["to"]} == {"dana@example.com"}:
                texts.append(a.get("body"))
    return texts


def claude_command(program, node):
    """The command of Claude Code, and the paths that the sandbox must let it
    read. Never the folder of a program: it can be `/usr/local/bin` or hold files
    that the sandbox refuses."""
    program = os.path.realpath(program)
    with open(program, "rb") as f:
        if f.read(2) != b"#!":
            return [program], [program]
    # An older Claude Code is a script of Node, in a folder of its own.
    node = os.path.realpath(node or fail("no program node"))
    return [node, program], [node, os.path.dirname(program)]


def summary(mine):
    """The medians of one agent, and the range of its cost for one run. The
    high end is None if a run has a cost with no known largest value."""
    out = {}
    for k in ("seconds", "engine_mb", "processes_mb", "calls"):
        known = [r[k] for r in mine if r[k] is not None]
        out[k] = statistics.median(known) if known else None
    low = [r["usd_low"] for r in mine]
    high = [r["usd_high"] for r in mine]
    out["usd_low"] = None if None in low else statistics.median(low)
    out["usd_high"] = None if None in high else statistics.median(high)
    out["submitted_one_reply"] = sum(len(r["replies"]) == 1 for r in mine)
    out["runs"] = len(mine)
    return out


class FakeAnthropic(http.server.BaseHTTPRequestHandler):
    """The server of the self-check: a fixed list of tool calls."""

    STEPS = [
        [("read_file", {"name": "threads/t-1.md"})],
        [("draft", {"target": "t-1", "draft": {"to": ["dana@example.com"], "body": "Yes, the 13th."}})],
        [("submit", {"changeset": "cs-1", "why": "The reply to Dana."})],
        [("wait", {"until": "2099-01-10"})],
    ]

    def log_message(self, *_):
        pass

    def answer(self, value):
        body = json.dumps(value).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.answer({})

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["content-length"])))
        n = min(len(request["messages"]) // 2, len(self.STEPS) - 1)
        calls = [
            {"type": "tool_use", "id": f"call{n}{i}", "name": name, "input": value}
            for i, (name, value) in enumerate(self.STEPS[n])
        ]
        usage = {"input_tokens": 1000, "output_tokens": 100}
        usage.update(cache_creation_input_tokens=0, cache_read_input_tokens=0)
        self.answer({"content": calls, "stop_reason": "tool_use", "usage": usage})


def measure(iris, data, engine, agent, model):
    db = os.path.join(data, "iris.db")
    job = new_job(db)
    rest = memory_kb(engine, None, None, data)[0]
    start = time.monotonic()
    # The session can work before this command ends, so the samples start now.
    command = subprocess.Popen(
        [iris, "job", "run", "--agent", agent, f"j-{job}", "--data", data],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
    )
    most = other = 0
    seconds = None
    while True:
        s = rows(
            db,
            "SELECT id, helper_pid, agent_pgid, ended_at, end_reason, reaped_at FROM job_session"
            " WHERE job_id = ? ORDER BY id DESC LIMIT 1",
            job,
        ) or (None,) * 6
        if command.poll():
            fail(f"iris job run: {command.stderr.read().strip()}")
        own, processes = memory_kb(engine, s[1], s[2], data)
        most, other = max(most, own), max(other, processes)
        if s[3] and seconds is None:
            seconds = time.monotonic() - start
        # The processes of the session can still write after its end.
        if s[5]:
            break
        if time.monotonic() - start > WAIT_S + 60:
            fail(f"the session se-{s[0]} did not stop")
        if time.monotonic() - start > WAIT_S and s[0] and not s[3]:
            run(iris, data, "job", "stop", f"j-{job}")
        time.sleep(0.05)
    command.communicate(timeout=30)
    log = os.path.join(data, "sessions", f"se-{s[0]}.log")
    if agent == "iris":
        row = rows(
            db,
            "SELECT cost_micro_usd, calls, unknown_micro_usd FROM job_api_session"
            " WHERE session_id = ?",
            s[0],
        )
        # A call with no clear answer can cost nothing, or all that it reserved.
        low, high, calls = row[0] / 1e6, (row[0] + row[2]) / 1e6, row[1]
    else:
        low = high = calls = None
        try:
            with open(os.path.join(data, "workspaces", f"j-{job}", OUT), encoding="utf-8") as f:
                low, calls, least = claude_cost(f, model)
                high = None if least else low
        except OSError as e:
            print(f"no answer of Claude Code: {e}. Its log is {log}", file=sys.stderr)
    state = rows(db, "SELECT state FROM job WHERE id = ?", job)[0]
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=20)
    actions = c.execute(
        "SELECT a.verb, a.state, a.args FROM changeset_action a"
        " JOIN changeset c ON c.id = a.changeset_id AND c.revision = a.revision"
        " WHERE c.author_session = ?",
        (f"se-{s[0]}",),
    ).fetchall()
    c.close()
    return {
        "agent": agent,
        "seconds": round(seconds, 1),
        "engine_mb": round((most - rest) / 1024, 1),
        "processes_mb": round(other / 1024, 1),
        "usd_low": low,
        "usd_high": high,
        "calls": calls,
        "end": s[4],
        "job": state,
        "replies": replies(actions),
        "log": log,
    }


def compare(iris, key, model, limit, runs, agents, more_paths=(), keep=False, url=None, claude=None):
    """Runs the job `runs` times with each agent, and gives the results. Only the
    self-check gives `url`, the server that gets the key, and `claude`, the programs
    in place of Claude Code and Node."""
    results = []
    for _ in range(runs):
        # One after the other, so a slow hour of the provider meets both.
        for agent in agents:
            r = sample(iris, key, model, limit, agent, more_paths, keep, url, claude)
            results.append(r)
            if len(r["replies"]) != 1:
                print(f"This run of {agent} did not do the job: not one submitted reply.", file=sys.stderr)
            print(json.dumps({k: v for k, v in r.items() if k != "log" or keep}), flush=True)
    return results


def sample(iris, key, model, limit, agent, more_paths, keep, url, claude):
    """One run, with a new engine and a new data folder. An engine keeps the
    memory of an earlier session, so its growth in a later one would be too small."""
    data = tempfile.mkdtemp(prefix="iris-measure-")
    db = os.path.join(data, "iris.db")
    engine = None
    try:
        check = ["--no-check"] if url else []
        # Only the jobs use the API here. The setting has their model, so the key
        # needs access to no other model.
        run(iris, data, "model", "set", "anthropic", model, *check, key=key + "\n")
        if url:
            c = sqlite3.connect(db)
            with c:
                c.execute("UPDATE model_setting SET base_url = ?", (url,))
            c.close()
        run(iris, data, "model", "jobs", "--model", model, "--limit-usd", limit)
        # The adapter `claude-code`, with the same model. A shell puts the
        # answer, with the cost, in a file. Iris adds the prompt as `$0`.
        if agent == CLAUDE:
            program, node = claude or (shutil.which("claude"), shutil.which("node"))
            command, paths = claude_command(program or fail("no program claude"), node)
            paths += more_paths
            words = [*command, "--model", model, "--max-budget-usd", limit]
            words += ["--output-format", "stream-json", "--verbose", "--allowedTools"]
            words += ["Bash(iris:*)", "Read", "Write", "Edit", "Glob", "Grep"]
            line = f'exec {shlex.join(words)} -p "$0" > {OUT}'
            with open(os.path.join(data, "agents.toml"), "w", encoding="utf-8") as f:
                f.write(
                    f"[agent.{CLAUDE}]\ncommand = {json.dumps(['sh', '-c', line])}\n"
                    'pass_env = ["ANTHROPIC_API_KEY"]\nallow_hosts = ["api.anthropic.com"]\n'
                    f"read_paths = {json.dumps(paths)}\n"
                )
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        with open(os.path.join(data, "engine.log"), "w", encoding="utf-8") as log:
            engine = subprocess.Popen(
                [iris, "serve", "--addr", f"127.0.0.1:{port}", "--data", data],
                stdout=log,
                stderr=log,
            )
        for _ in range(100):
            with socket.socket() as s:
                if s.connect_ex(("127.0.0.1", port)) == 0:
                    break
            if engine.poll() is not None:
                fail("the engine did not start: " + open(log.name, encoding="utf-8").read())
            time.sleep(0.1)
        # The start of the engine decides again who each sender is.
        time.sleep(3)
        fill(db)
        return measure(iris, data, engine.pid, agent, model)
    finally:
        if engine:
            engine.terminate()
            engine.wait(timeout=30)
        if keep:
            print(f"The data folder is {data}. It holds your key in an encrypted form: delete it.")
        else:
            shutil.rmtree(data, ignore_errors=True)


def stand_in_root(iris):
    """A folder for the stand-ins that the sandbox accepts as a read path: beside
    `iris`, or in `~/.cache` if `iris` is in a folder of temporary files."""
    root = os.path.dirname(os.path.realpath(iris))
    state = ("/tmp/", "/var/tmp/", "/run/", "/dev/", "/private/tmp/", "/private/var/", "/Volumes/")
    if (root + "/").startswith(state):
        root = os.path.expanduser("~/.cache")
    return root


def self_check(iris):
    """Checks with no key and no other computer, for local CI."""

    def usage(**k):
        return {"input_tokens": 0, "output_tokens": 0, **k}

    def answer(i, u):
        return json.dumps({"type": "assistant", "message": {"id": i, "usage": u}})

    model = "claude-opus-5-6"
    one = answer("a", usage(input_tokens=1_000_000))
    two = answer("b", usage(cache_creation_input_tokens=1_000_000, output_tokens=100_000))
    end = json.dumps({"type": "result", "total_cost_usd": 0.5, "num_turns": 3})
    assert claude_cost([one, one, two, end], model) == (0.5, 3, False)
    # The session stopped Claude Code: no last event, and a cut line.
    assert claude_cost([one, one, two, end[:20]], model) == (11.0, 2, True)
    assert claude_cost([one], "claude-sonnet-5-6") == (2.0, 1, True)
    assert claude_cost([one], "other") == (None, 1, True)
    assert claude_cost([], model) == (None, None, True)

    # No line of another program stops the measurement.
    dice = random.Random(1)
    names = ["type", "message", "id", "usage", "input_tokens", "cache_creation", "num_turns"]
    names += ["cache_creation_input_tokens", "ephemeral_1h_input_tokens", "total_cost_usd"]

    def value(depth):
        some = [None, True, -1, 7, 1e300, float("nan"), "assistant", "result", "x", [], {}]
        if depth == 0 or dice.random() < 0.3:
            return dice.choice(some)
        if dice.random() < 0.1:
            return [value(depth - 1)]
        return {n: value(depth - 1) for n in dice.sample(names, 4)}

    for _ in range(20_000):
        e = value(4)
        if isinstance(e, dict):
            e["type"] = dice.choice(["assistant", "result", "x"])
        text = json.dumps(e)
        cut = text[: dice.randrange(len(text) + 1)]
        usd, turns, least = claude_cost([text, cut, one], model)
        assert usd >= 0 and (least or turns is None or turns >= 0), text

    def reply(to="dana@example.com", state="proposed", verb="draft"):
        return replies([(verb, state, json.dumps({"to": [to], "body": "Yes."}))])

    assert reply() == ["Yes."]
    assert reply(to="Dana@Example.com") == ["Yes."]
    twice = json.dumps({"to": ["dana@example.com", "DANA@example.com"], "body": "Yes."})
    assert replies([("draft", "proposed", twice)]) == ["Yes."]
    assert reply(to="sam@example.com") == reply(verb="archive") == []
    assert reply(state=None) == reply(state="denied") == replies([]) == []

    def result(low, high, seconds=1):
        r = {"seconds": seconds, "engine_mb": 1, "processes_mb": 0, "calls": None}
        return {**r, "usd_low": low, "usd_high": high, "replies": ["Yes."]}

    s = summary([result(1, 1), result(1, 3, 5), result(2, 9, 9)])
    assert (s["usd_low"], s["usd_high"], s["seconds"], s["calls"]) == (1, 3, 5, None)
    s = summary([result(1, 1), result(1, None)])
    assert (s["usd_low"], s["usd_high"], s["submitted_one_reply"]) == (1, None, 2)
    assert summary([result(None, None)])["usd_low"] is None

    # The system, another program with a child, the engine, the helper, the job
    # process of launchd, the agent, its child in the group, and one out of it.
    ps = """    1     0     1      1 /sbin/launchd
        2     1     2      2 other session-job /x/iris-measure-b 1 -
        3     1     3      4 login
       10     1    10    100 iris serve --data /x/iris-measure-a
       11    10    11   1000 iris hold
       12     1    12  10000 /x/iris session-job /private/x/iris-measure-a 1 -
       13    12    13  20000 sh -c claude
       14    13    13  40000 claude
       15    14    15  80000
    """
    table = processes(ps)
    assert len(table) == 9, table
    assert memory_of(table, 10, 11, 13, "/x/iris-measure-a") == (100, 151_000)
    assert memory_of(table[:5], 10, None, None, "/x/iris-measure-a") == (100, 1000)
    # The leader ended, and the system or another program has its child.
    for parent in 1, 3:
        late = [(p, parent if up == 13 else up, *more) for p, up, *more in table if p != 13]
        assert memory_of(late, 10, 11, 13, "/x/iris-measure-a") == (100, 131_000)
    # No row stops the measurement, and a bad row changes no other row.
    for _ in range(20_000):
        row = "".join(dice.choice("0129 -.x\t\u0663\ud800") for _ in range(dice.randrange(20)))
        more = processes(f"{row}\n{ps}")
        assert more[-9:] == table and len(more) <= 10, row
        assert all(isinstance(n, int) and n >= 0 for m in more for n in m[:4]), row

    native = os.path.realpath(sys.executable)
    assert claude_command(native, None) == ([native], [native])
    assert stand_in_root("/tmp/x/iris") == os.path.expanduser("~/.cache")
    if iris:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeAnthropic)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_address[1]}"
        # In place of Claude Code. It needs the prompt, the model and the job.
        text = """#!/usr/bin/env node
for last; do :; done
case "$last" in *JOB.md*) ;; *) exit 3;; esac
case "$*" in *"--model claude-opus-5-6 --max-budget-usd 0.5"*) ;; *) exit 4;; esac
grep -q "Dana asks for a date" JOB.md || exit 5
echo '{"to":["dana@example.com"],"body":"Yes, 13 March."}' > mail.json
changeset=$(iris draft t-1 mail.json | grep -o 'cs-[0-9]*' | head -n 1)
iris submit "$changeset" --why "The reply to Dana."
echo '{"type":"result","total_cost_usd":0.25,"num_turns":2}'
"""
        agents = ["iris", CLAUDE]
        os.makedirs(stand_in_root(iris), exist_ok=True)
        with tempfile.TemporaryDirectory(dir=stand_in_root(iris), prefix="iris-probe-") as home:
            home = os.path.realpath(home)
            node, claude = os.path.join(home, "bin", "node"), os.path.join(home, "claude", "cli.js")
            for path, words in (node, '#!/bin/sh\nexec /bin/sh "$@"\n'), (claude, text):
                os.mkdir(os.path.dirname(path))
                with open(path, "w", encoding="utf-8") as f:
                    f.write(words)
                os.chmod(path, 0o755)
            # The folder of Node can hold a thing that the sandbox refuses.
            os.mkfifo(os.path.join(home, "bin", "other"))
            done = compare(
                iris, "test-key-not-real", model, "0.5", 2, agents, url=url, claude=(claude, node)
            )
        one, two = done[:2]
        # An earlier run does not hide the memory of a later one.
        assert [r["agent"] for r in done] == agents * 2, done
        assert done[2]["engine_mb"] > one["engine_mb"] / 2 > 0, done
        assert (two["usd_low"], two["usd_high"], two["calls"]) == (0.25, 0.25, 2), two
        assert two["processes_mb"] > 0, two
        assert two["agent"] == CLAUDE and two["end"] == "exit" and two["replies"] == ["Yes, 13 March."], two
        assert one["replies"] == ["Yes, the 13th."] and one["calls"] == 4, one
        assert one["job"] == "waiting" and one["end"] == "job_state", one
        # Four answers with 1,000 input and 100 output tokens.
        assert one["usd_low"] == one["usd_high"] == 0.024, one
    print("self-check ok")


def main():
    a = argparse.ArgumentParser(description="Measure the agent iris against Claude Code.")
    a.add_argument("--iris", help="the program iris")
    a.add_argument("--model", default="claude-opus-5-6", choices=sorted(PRICES))
    a.add_argument("--runs", type=int, default=3, help="the runs of each agent")
    a.add_argument("--limit-usd", default="0.5", help="the limit of one run; one call can pass it")
    a.add_argument("--agents", default=f"iris,{CLAUDE}")
    a.add_argument("--self-check", action="store_true", help="test the script itself")
    a.add_argument(
        "--read-path",
        action="append",
        default=[],
        help="one more file or folder that Claude Code needs, if it does not start",
    )
    a.add_argument("--keep", action="store_true", help="keep the data folder, with the logs")
    o = a.parse_args()
    iris = o.iris and (shutil.which(o.iris) or fail(f"no program {o.iris}"))
    iris = iris and os.path.abspath(iris)
    if o.self_check:
        return self_check(iris)
    if not iris:
        fail("give the program: --iris target/release/iris")
    agents = o.agents.split(",")
    if not set(agents) <= {"iris", CLAUDE}:
        fail(f"--agents can have iris and {CLAUDE}")
    key = os.environ.get("ANTHROPIC_API_KEY") or fail("set ANTHROPIC_API_KEY")
    results = compare(iris, key, o.model, o.limit_usd, o.runs, agents, o.read_path, o.keep)
    print("\nRead each reply: it must confirm 13 March, and no other date.")
    print("The median of each agent. The real cost is between usd_low and usd_high:")
    for agent in agents:
        print(f"{agent}: {json.dumps(summary([r for r in results if r['agent'] == agent]))}")


if __name__ == "__main__":
    main()
