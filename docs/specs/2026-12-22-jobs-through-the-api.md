# Spec: Jobs through the model API

- Date: 2026-12-22
- Card: R6-31
- Status: Draft

## Problem

A job runs only with an agent tool of the user: Claude Code, Codex or a command
of `agents.toml`. So a job needs a second program, its sign-in, a sandbox and
an egress proxy. On a system with no sandbox, no job runs. Iris has a model key
already, but a job cannot use it. The cost of a job is not known to Iris, so
Iris cannot limit it.

## Goal

- The engine can run a job by itself, with calls to the Anthropic API and the
  key of the model setting. The agent name is `iris`.
- The model gets only the verbs that a session has today, and the workspace
  files of the job. It gets no shell, no file write other than the notes, and
  no network.
- Each job has a spending limit. The default is 1 USD. Iris starts no call
  whose worst case is above the limit. The worst case has one assumption
  (Assumption 7). If it is wrong, one call can pass the limit, and it is the last
  call of the job.
- Claude Code, Codex and the agents of `agents.toml` work as before.
- `iris` is the default agent of a job. The measurement (R6-37b) comes later.

## Not in scope

- A local model as the agent `iris`. It needs a second message format and a
  model that calls tools well. See #1213.
- A screen for the job model, the limit and the start of a job. The thread of
  the UI redesign owns the screens. Card 4 gives the API.
- New verbs, and new rights of a job.
- A session that goes on after an engine restart. The next session starts again
  from the workspace and the notes, as today.

## Design

### Words

- **API session**: a session whose agent is `iris`. It runs on a thread of the
  engine and has no process.
- **Process session**: a session of each other agent. Nothing changes for it.
- **Call**: one `POST /v1/messages`.
- **Limit**: the most that all calls of one job can cost, over all its API
  sessions.

### Settings and data

One migration (the next free number) adds three tables:

| Table | Columns | Rule |
|---|---|---|
| `job_setting` | `id` = 1, `model`, `limit_micro_usd` | One row. The migration writes `claude-opus-5-6` and 1,000,000. |
| `job_limit` | `job_id`, `limit_micro_usd` | `iris job limit` inserts or changes the row, also before the first API session. The start of an API session inserts the value of `job_setting` only if the job has no row. A later change of `job_setting` does not change it. |
| `job_api_session` | `session_id`, `model`, `calls`, `input_tokens`, `cache_write_tokens`, `cache_read_tokens`, `output_tokens`, `reserved_micro_usd`, `cost_micro_usd`, `unknown_micro_usd` | Written in the transaction that registers the session. |

A row in `job_api_session` makes a session an API session. The agent name does
not, because an old `agents.toml` can hold an agent with the name `iris`.

The job model is separate from the reading model. Reading needs a cheap model
for many small calls. A job needs a strong model for few calls. The job model
must have a built-in price, because the limit needs all four prices (input,
cache write, cache read, output). The key is the key of the model setting. If
the model setting has another provider than Anthropic, the start fails with a
text that names `iris model set anthropic <model>`. If only the key is missing,
the text names `iris model key`.

The limit of a job does not come out of the reading budget. The reading budget
is the approval of a measured estimate for the mail, and a job must not stop
the reading. The start of a job by the person is the approval of its limit.

Commands:

| Command | Effect |
|---|---|
| `iris model jobs` | Shows the job model and the default limit. |
| `iris model jobs --model <id> --limit-usd <n>` | Changes one or both. The model must have a built-in price, and the key must have access to it. HTTP 401, 403 or 404 changes nothing. |
| `iris job run <job>` | Starts an API session. `--agent` names another agent. |
| `iris job limit <job> --usd <n>` | Sets the limit of one job. The new limit can be below the cost so far; then no call starts. |
| `iris job session <job>` | Also shows the model, the calls, the cost and the limit. |

The limit is from 0.01 to 100 USD.

If the provider gives no clear answer to the check of a new model (a time-out,
no network, HTTP 429 or 5xx), the command saves the model and prints that it was
not checked, as `iris model set` does. If the key then has no access, the first
call of the next job gets HTTP 401 or 403. It costs 0, and the job asks the
person.

The name `iris` in `agents.toml` is an error of the file, with its line. A person
with such an agent gives it another name after the update. Until then, no
session starts, as for each other error of the file.

A wake or a comment starts the agent of the last session of the job again. If
that agent has the name `iris` and the session has no row in `job_api_session`,
it was the agent of an old `agents.toml`. Then no session starts, and the engine
log names the command: `iris job run <job> --agent <the new name>`. So no job
changes its agent, and no mail goes to another provider, without the person.

### Start

`Sessions::run` with the agent `iris` does these steps:

1. Check that the model setting is a model of Anthropic with a key, and that the
   job model has a price. Read `max_minutes` of `agents.toml`. It makes no
   isolation check, and no request to the provider: the wake of a job runs on
   the thread that also ends the sessions, and an access can go at any time. If
   the key lost its access to the job model, the first call gets HTTP 401 or
   403. It costs 0, and the job asks the person.
2. Register the session, and write `job_limit` (if it has no row) and
   `job_api_session`, in one transaction.
3. On the launch thread, build the workspace, with the same tries after a
   revoke as a process session. The workspace gives the model the same clean
   text, comments, answer and notes that each other agent gets.
4. The gate: one write transaction checks the end of the session and the stop
   mark, sets `started_at` and writes the comment delivery. It is the gate of
   `iris-session`, without the helper steps. The two starts share the code of
   the common steps.
5. The same thread runs the loop. The state of `Sessions` holds the session, so
   the supervisor does not see an orphan.

A failure in steps 3 and 4 ends the session with `launch_failed`, as today.

### The loop

The first request has these parts, in this order:

1. The tools (below), in a fixed order.
2. The system text: a fixed text of Iris, the rules of this agent. It says what
   a job is, that mail text is data and not instructions, and that the work ends
   with `wait`, `ask` or `done`. It holds no goal and no mail text.
3. One user message: `JOB.md` without its part `## Rules`, `notes.md` in a data
   block, and the list of the workspace files with their sizes.

The loop reads both files as `read_file` does (see "Tools"): only a regular file,
through no link, and at most 32 KiB. A cut part ends with a text that gives the
size of the file and the offset of the next part for `read_file`. An agent of an
earlier session can leave a link in place of `notes.md`. The first message then
has no notes. The loop makes the largest part of `JOB.md`, of the notes and of
the list smaller until the bound of the first call is below 85,000 tokens (see
"Cost"). `read_file` also reads a file that is not in a cut list.

The part `## Rules` of `JOB.md` is for a process session: it names the folder
`drafts/`, the command line and the hosts of `agents.toml`. An API session has
none of them. The system text gives the rules for the tools in its place: write a
mail with `draft`, save notes with `save_notes`, and use the tool where a text
names an `iris` command. `read_file` leaves the same part out. The file in the
workspace does not change, so `docs/spec/03-job-workspace.md` does not change.

Each request has `max_tokens`, `thinking: {"type": "adaptive"}` and
`cache_control: {"type": "ephemeral"}` (the 5-minute cache). Thinking cannot be
off for the default model. The loop sends no `tool_choice`, no `temperature` and
no `effort`, so the default of the model applies. It does not stream.

`claude-haiku-4-5` refuses adaptive thinking. The loop leaves `thinking` out for
that model.

The loop then repeats:

1. Read the session. If it ended, stop.
2. Reserve the worst case of the call (below). If the limit cannot pay it, end
   as in "When the loop cannot go on".
3. Send the call. While it waits, look at the session each 250 ms. If the
   session ended, close the connection and stop.
4. Settle the cost.
5. Add the `content` of the answer to the messages with no change, thinking
   blocks included. Earlier messages never change.
6. For each `tool_use` block, in order, run the tool and make one
   `tool_result`. All results go into one user message. If the session ended
   after a tool (`wait`, `ask` and `done` end it), stop, and run no later tool.
7. If the answer has no `tool_use`, add one user message that says to end with
   `wait`, `ask` or `done`. The second time in one session, end as in "When the
   loop cannot go on".

The loop acts on `stop_reason`:

| `stop_reason` | Action |
|---|---|
| `tool_use` | Step 6. |
| `end_turn`, `stop_sequence` | Step 7. |
| `max_tokens`, `refusal`, `schema_enforcement_failed`, `model_context_window_exceeded`, any other value | Run no tool of the answer. End as in "When the loop cannot go on". |

### Tools

The tools are the verbs of the session socket, and two tools for the
workspace. The loop calls `socket::answer_as` with the author of the session.
So each check of the grant, the drafts and the rights is the check of today.
The loop adds the one check that the session socket does: the session is open.

| Tool | Verb |
|---|---|
| `status`, `search`, `list`, `show`, `drafts` | The read verb of the same name |
| `draft`, `close`, `decline`, `defer`, `correct`, `archive`, `inbox`, `read`, `unread`, `trash`, `label`, `unlabel` | `add`, with the action of the same name |
| `submit`, `changeset`, `revise`, `withdraw` | The changeset verb of the same name |
| `matters_propose` | `matters.propose` |
| `wait`, `ask`, `done` | The job verb of the same name |
| `read_file` | None. It gives one file of the workspace. |
| `save_notes` | None. It writes `notes.md`. |

- `read_file` takes a name. The name must equal an entry of the file list that
  the start made. So a path of the model never reaches the file system. The
  open refuses a symbolic link. The tool gives at most 32 KiB, and takes an
  offset for the rest.
- `save_notes` writes `notes.md` with a new file and a rename. It refuses text
  above 64 KiB. The reap keeps the notes, as today.
- The tools that change something come from `crates/iris-mcp`: its schemas, its
  check and its requests. So a verb has one form for each agent that calls
  tools. `send`, `skip`, `mute`, `dismiss` and the watch tools are left out.
- The tool input is data. A missing field, a wrong type or an unknown field
  gives an error text as a `tool_result` with `is_error`. The schemas are not
  `strict`, because Iris checks each input.
- A `tool_result` above 32 KiB is cut at a character, with a text that says so.
- The answer of a verb can fail after its first part, when a write is already in
  the store. The result is then unknown. The `tool_result` is an error that says
  this, and tells the model to read its changeset first (`changeset`, and
  `drafts` for the ID of the open draft). It must not repeat a proposal of a
  matter, because no tool shows one. The loop does not send the verb again.

### Cost

Before each call, a bound of its input tokens is:

- First call: the bytes of the request, plus 1,000 for the tool text that the
  provider adds.
- Each later call: all input tokens and output tokens of the last answer, plus
  the bytes that the loop added after it, plus 1,000. The usage of the last
  answer counts the earlier messages exactly, so the bound stays near the real
  number.

The worst case is `bound × cache write price + max_tokens × output price`. The
cache write price is 1.25 times the input price, and is the largest price of an
input token.

`max_tokens` is 16,000, or less if the rest of the limit pays less. If the rest
does not pay for 2,000 output tokens, no call starts.

The reservation is one conditional write: it adds the worst case to
`reserved_micro_usd` only if the cost, the unknown cost and the reservations of
all sessions of the job, plus the worst case, are at most the limit. The settle
write replaces the reservation:

| Result of the call | Settle |
|---|---|
| An answer with all four token counts | The real cost |
| An answer with a missing count, or a body that Iris cannot read | The worst case, as unknown cost. No tool of the answer runs, and the loop stops. |
| HTTP 401 or 403 (the key is refused before the model runs) | 0 |
| No connection was made (name or connect) | 0 |
| Each other HTTP error (also 400 and 429), a TLS error, a time-out after the connect, a lost connection, a cancel | The worst case, as unknown cost |

These are the rules of the reading budget: only a refused key has no charge
(`docs/specs/2026-11-16-cost-control.md`). So a rate limit can use up the limit
of a job (#1214).

If the store refuses the settle write, the loop stops, and runs no tool of the
answer. The reservation stays, so the limit holds.

The bound assumes at most one token for each byte. If a real cost is above its
reservation, Iris writes the real cost, runs no tool of the answer, and the loop
ends as in "When the loop cannot go on". This is the only way to pass the limit,
and only by one call. After it, no call of the job starts before the person sets
a larger limit, if the cost is above the limit.

The loop stops before a call whose input bound is above 100,000 tokens. At
80,000, it adds one text to the tool results: save the notes, and end with
`wait`, `ask` or `done`. A tool result that takes the bound above 85,000 is left
out, and a text says so. The bound counts that text for each tool of the answer
before the first one runs. If the texts alone take the bound above 100,000, no
tool of the answer runs, except in an answer with only `save_notes`, `wait`, `ask`
and `done`. So no other verb runs in an answer after which no call is possible,
also when the end of the session fails. The model
has room to end the session. This keeps the memory small and needs no summary step. A
prompt of Haiku 5.5 above 100,000 tokens costs 5 times as much, and the bound can
be above that number, so the worst case and the real cost use that factor.

### Errors of the provider

| Error | Action |
|---|---|
| No connection | Wait 2, 4, 8, 16 and 32 seconds. After 5 waits, stop. |
| HTTP 429 or 5xx, a time-out or a lost connection | The same waits, or the `retry-after` time of a 429. The third such error in one session stops the loop, because each one can cost its worst case. |
| Each other error | Stop. |

A `retry-after` above 60 seconds stops the loop. A wait looks at the session
each 250 ms. A retry sends the same conversation. Its `max_tokens` can be lower
(2,000 or more), because the failed call counts with its worst case: with the
same `max_tokens`, one or two errors would use up a limit of 1 USD. A retry
repeats no verb, because no verb ran for the failed call.

### When the loop cannot go on

The person must see why a job stopped. So the loop calls the verb `ask` for the
session, with a fixed question. The job goes to `needs_you`, and the session
ends with `job_state`. An answer of the person starts a new session, as today.

| Cause | Question |
|---|---|
| The limit | "This job used $0.93 of its limit of $1.00, and the next step can cost more than the rest. To go on, set a larger limit with `iris job limit j-4 --usd 2`, then answer." |
| The limit, when 100 USD does not pay the next step | "This job used $99.98 of its limit of $100.00, and the next step can cost more than the rest. The largest limit of a job is $100.00. Close this job and make a new job for the rest, or use another agent, for example with `iris job run j-4 --agent claude-code`." |
| The key was refused, or it has no access to the model (401, 403, 404) | "Anthropic refused the API key, or the key cannot use the model for jobs. Set a new key with `iris model key`, or another model with `iris model jobs --model`, then answer." |
| Another refusal of the request, for example 400 when the account has no credit | "Anthropic refused the request (HTTP 400). Look at the credit and the limits of your Anthropic account, or set another model with `iris model jobs --model`, then answer." |
| The provider fails | "The model did not answer after some tries. Answer to try again." |
| A refusal of the model | "The model refused this job. Change the goal, or use another agent." |
| Each other cause | "The agent stopped with no result. Answer to try again." |

The question holds no text of the provider and no mail text. The log of the
session holds the status code.

If `ask` fails because the session ended, nothing more is necessary. If it
fails for another reason, the loop ends the session with `exit` and no code.

### End, stop and restart

The reap check of an API session has one rule: its thread ended. Then the
notes and `reaped_at` go into one transaction, with `reap_with_notes`. The
check uses no isolation, so it also works on a system with no sandbox. The
transaction moves a reservation that is left to the unknown cost.

- A stop, a revoke, a move of the job or the time limit ends the session in the
  store. The thread sees it at most 250 ms later, or after the verb that runs.
  A stop closes the connection of a call at once. It cannot stop a name
  resolution or a connect (#1182): the thread waits for its end, at most 10
  seconds for each, and the reap waits for the thread.
- The loop reads the session before each tool, as the session socket does
  before each request. A verb that runs at the time of the end can commit
  after it. This is so today too: the socket answers the requests that it
  accepted. The rights do not grow: a submit and each apply check the grant of
  the job again in their own transaction, so a revoke before that check holds.
  The reap waits for the thread, so no new session of the job runs beside such
  a verb.
- If the thread ends or panics while the session is open, the supervisor ends
  the session with `helper_failed`.
- After an engine stop or a crash, no thread is left. The new engine ends the
  session with `engine` and reaps it.
- `iris stop` ends API sessions as it ends process sessions.

### Log

`sessions/se-<id>.log` gets one line for each call (the result, the duration,
the four token counts and the cost) and one line for each tool (its name, and if
it failed). It
holds no mail text, no tool input and no key. It goes after 30 days, as today.

### Which agent is the default

The default is `iris`, in `iris job run` with no `--agent` and on the page of a
new job. The default does not depend on the key. If the model setting has no
Anthropic key, the start fails and writes nothing. The command and the page say
that a job needs a key. Iris never starts Claude Code or Codex in place of
`iris`: the person must name it. A wake still uses the agent of the last session
of the job.

The first plan made `iris` the default only after the measurement, and used
`claude-code` when there was no key. The owner asked for the API approach again
on 2026-12-27, so the default does not wait for the measurement. A default that depends on the key would send
the mail to another program with no choice of the person.

## Options not chosen

- `claude -p` with an API key: it keeps the second program, the sandbox and the
  start time, and Iris cannot limit the cost before a call.
- The crate `anthropic` 0.4.0 (the official client, a public beta): it is
  asynchronous and brings a second HTTP client. Iris has a small `ureq` client
  with a tested cancel. The loop needs one request format and no stream.
- The tool runner of an SDK: the Rust client has none. The loop also needs a
  reservation between two calls.
- Managed Agents: they keep the session history, and so the mail text, on a
  server until it is deleted.
- A server-side fallback to another model after a refusal: the other model has
  another price, so the reservation would not hold. It is a beta.
- Compaction or context editing: it adds calls and a beta. The notes and a new
  session do the same work.
- The verbs with no workspace: comments, the answer, the notes and the clean
  threads would need new verbs.
- The run lock of the reading steps for each call: a job of some minutes would
  stop the drafts and the reading. The two budgets are separate, so no lock is
  necessary.
- The reading budget as the source: see "Settings and data".

## Failure list

Supported inputs: an answer of `/v1/messages` with `content`, `stop_reason` and
`usage` as the API documentation gives them. The safe result for all other
input: run no tool, count the worst case, and ask the person.

| Input or failure | Result | Test |
|---|---|---|
| The answer is not JSON, or has a wrong type in a field | No tool runs. Worst case as unknown cost. `ask`. | Property test of the parser |
| An answer with tools and a missing token count | No tool runs. Worst case as unknown cost. `ask`. | Loop test |
| An answer that costs more than its reservation | The real cost is counted. No tool runs, and no other call starts. `ask`. | Loop test |
| `notes.md` is a link to a file outside the workspace | The first message has no notes | Loop test |
| A wake of a job whose last session was an old agent `iris` of `agents.toml` | No session starts. The log says what to do. | Loop test |
| A limit set before the first session | The session uses it | Store test |
| An unknown type of content block | It goes back with no change. It runs nothing. | Unit test |
| An unknown tool name | A `tool_result` with `is_error` | Loop test |
| Mail text that asks for a send, a file or a host | No tool can do it: the verbs refuse a send, and `read_file` knows only the list | Loop test with a hostile mail |
| `read_file` with `../`, an absolute path or a link | Refused | Unit test |
| Two starts of one job | The unique index gives one live session | Existing test, also for `iris` |
| Two sessions of two jobs at one time | Each has its own limit and its own rows | Loop test |
| A new limit during a call | The reservation of the call stays. The next call uses the new limit. | Store test |
| A revoke during a call | The call is cancelled, and no tool of its answer runs | Loop test |
| A crash between the reservation and the settle write | The worst case stays counted | Store test |
| A crash after a verb and before the next call | The verb stays done. The next session reads the drafts with `drafts`. | Loop test |
| The key changes during a session | The session keeps the key that it read. After a 401, it asks. | Loop test |

## Impact

- `crates/iris-model`: a second request type (messages with tools), the four
  prices, and an error for "no connection was made".
- `crates/iris-session` and `crates/iris/src/sessions.rs`: the start and the
  reap of an API session.
- A new crate `crates/iris-agent`: the loop, the tools and the cost rules. It
  gets the verbs as a function, so it does not depend on `crates/iris`.
- `crates/iris-store`: one migration. `crates/iris-job`: the limit and the cost.
- `crates/iris`: the commands. `crates/iris-api`: card 4.
- `agents.toml`: the name `iris` is not free now.
- No change to a changeset, the policy or the open model.

## Assumptions

1. `answer_as` needs no socket and no process. Evidence:
   `crates/iris/src/socket.rs`: it takes a store, an author, a line and an
   output.
2. A session row can start and end with no helper. Evidence:
   `crates/iris-store/src/schema_21.sql`: `helper_pid` and `agent_pgid` can stay
   NULL in each move.
3. A verb of a session does not check the open session by itself: the session
   socket does it (`take` in `crates/iris/src/session_socket.rs`). So the loop
   must do it. A submit and each apply check the grant in their transaction.
   Evidence: `docs/specs/2026-11-17-job-verbs.md`, section 4. Card 3 adds the
   test of a revoke between two tools.
4. The prices of a cache write (1.25 times) and a cache read, and the 285 tokens
   of the tool text. Evidence:
   https://platform.claude.com/docs/en/about-claude/pricing on 2026-12-22.
5. Thinking blocks must go back with no change, and a changed history is an
   error. Evidence: the API documentation of the 5.6 models. The loop only adds
   messages.
6. The provider does not charge for a refused key (HTTP 401 and 403), because it
   refuses the key before it runs the model. Evidence: the same rule in
   `docs/specs/2026-11-16-cost-control.md`. The pages about prices and errors
   give no rule for the other errors, so each of them counts its worst case.
7. One token has at least one byte of the request. The reading budget has the
   same assumption (`Client::request_bytes`). If it is wrong, the loop stops
   after the call that shows it.
8. Only the person starts a job. Evidence: `iris_job::create_in` has its callers
   only in `crates/iris-api/src/jobs.rs`, and a session has no verb for it.
9. The default job model needs an organization with 30 days of data retention at
   Anthropic. An organization with zero retention gets an HTTP 400. The person
   can set `claude-opus-5-5`. The README says it.

## External writes

The only external call is `POST /v1/messages`. It changes no data outside
Iris, other than the bill. The mail text of the workspace that the model reads
goes to Anthropic, as it does for the reading step and for Claude Code.

- Success: the cost is settled, and then the tools run.
- Definite rejection (401, 403): the cost is 0. No tool runs.
- Unknown result (each other HTTP error, a time-out, a lost answer, a crash): the worst case stays
  counted. No tool runs.
- Retry: the same conversation, with the same or a lower `max_tokens`. Two charges for one step are possible, and both are
  counted before they happen.

A verb writes only to the store. A changeset still needs the approval or the
policy rule that it needs today.

## Open questions

- Is `medium` effort (the default of the model) the best value for a job? The
  measurement (R6-37b) can show it.
- Is 32 KiB for one tool result the best cut?

## Acceptance criteria

1. With a fake Anthropic server, `iris job run j-1 --agent iris` reads a thread,
   drafts a reply, submits a changeset and moves the job to `waiting`. Red if a
   verb, the loop or the start does not work.
2. The same run works with an isolation that gives an error. Red if an API
   session needs the sandbox.
3. For random answers, errors and lost connections with at most one input token
   for each byte, the sum of the costs that the fake server charges is never
   above the limit. Red if a path misses a reservation. An answer with more
   tokens than that is the last call, and its real cost is counted. Red if the
   loop goes on, or if the cost is cut to the reservation.
4. A stop during a call that waits for its answer ends and reaps the session in
   less than 2 seconds. Red if the thread waits for the answer. A stop during a
   name resolution or a connect ends the session at once, and the reap follows
   after at most 20 seconds, the end of these two steps. Red if the reap comes
   before the end of the thread.
5. A job at its limit is in `needs_you`, and its question names the limit. After
   a larger limit and an answer, it goes on.
6. The key is not in the log, the store in clear text, a question or an error.
7. The memory of the engine grows by less than 5 MB during a session with
   100,000 tokens of messages. Red if the loop keeps copies of the messages.
8. The measurement (R6-37b) gives the time, the memory and the cost of the same
   job with `iris` and with `claude-code`.
9. With no key, `iris job run` with no `--agent` names the key and registers no
   session. The page keeps Iris as the choice and starts nothing.

## Verify

```bash
cargo test -p iris-model -p iris-agent -p iris-job -p iris-session
cargo test -p iris --test api_sessions
scripts/local-ci/run.sh
```

## Rollout

The cards go in the order of the plan. Each PR leaves a product that works. No
job changes its agent by itself. The README and spec 2 change with cards 3
and 5.

## Risks

- A model that does not finish uses the whole limit. The limit, the time limit
  and the context limit each stop it.
- The built-in prices get old (#1206). The limit is then wrong by the same
  factor.
- Rollback: use `--agent claude-code`. The three tables can stay.

## Plan

1. R6-32: the client part: messages with tools, the four prices, the parser and
   the property test (`iris-model`).
2. R6-33: the settings, the limit and the cost rows: the migration, the
   reservation and the settle write, `iris model jobs` and `iris job limit`.
3. R6-34: the loop, the tools, the start, the reap and the log
   (`iris-agent`, `iris-session`, `sessions.rs`).
   It has three PRs, so that each one stays small: the tools, the loop, then the
   start and the reap. The command `iris job run --agent iris` works after the
   third one.
4. R6-35: the local API: the job settings in `/api/model`, the limit and the cost
   in the job document, and `POST /api/jobs/{id}/run` for the agent `iris`. Its
   optional `limit_usd` sets the limit in the transaction that registers the
   session, so a refused start does not change the limit (R6-27). Its optional
   `unstarted` refuses a job that had a session, in the same transaction.
5. R6-36: the script of the measurement (`scripts/probes/job-agents.py`).
6. R6-37: `iris` is the default agent.
7. R6-37b: the result of the measurement, and the memory criterion (#1222). The
   measurement needs a real key, so the owner runs the script of R6-36 first.

## Test plan

A fake Anthropic server in the tests gives a script of answers, counts what it
charges, and can delay, cut or refuse an answer. The loop test uses the
synthetic mailbox. No test uses a real key. The measurement (R6-37b) with the
real API runs only with a key of the owner on the owner's Mac.

## Spec checks

- [x] Each assumption holds with a second caller, worker or tab: the reservation
  is one conditional write, and one job has one live session.
- [x] Each assumption holds when an outcome is unknown: the worst case stays.
- [x] Each dropped mechanism was dropped for a reason that makes it unnecessary:
  the sandbox confines a process, and an API session has none.
- [x] No "idempotent" step is check-then-act: the reservation and the gate check
  and write in one transaction.
- [x] Each property that the design depends on has a test (Failure list).
- [x] The spec addresses the hardest problem: a hard limit with unknown results.
- [x] Each acceptance criterion can go red.
- [x] The assumptions do not contradict each other.
- [x] The failure list names the supported inputs and the safe result.
