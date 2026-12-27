# iris-api

The local API of Iris (tracker item R1-17). The API gives the web client
and the read verbs of the `iris` program their data from the store. The API
reads only, except the policy changes of the web client (see
[Policy](#policy)), the review of the person: decisions, withdraws and comments
(see [Review](#review)), the state verbs of the person (see
[State verbs](#state-verbs)), the cancel of a send in the outbox (see
[Outbox](#outbox)), the days of use of the measures page (see
[Measures](#measures)), the press of Send in the write view (see
[Write](#write)), and the model setting (see [Model](#model)).

## Use

```rust
let auth = Arc::new(iris_api::Auth::new(addr)?);
// Print (and open) the one-time sign-in address.
println!("{}", auth.sign_in_url().unwrap());
let app = iris_api::router(Arc::new(store), auth).merge(iris_web::router());
```

Merge the API routes before the fallback of `iris_web::router()`. The read
verbs call the same functions as the routes: `status`, `search`, `message`,
`raw`, `brief`, `items` and `item`. So the verbs and the client get the same
data.

## Endpoints

All endpoints in this table use `GET` and give JSON, except `/raw` and the download of a file. Times are RFC 3339 in
UTC. IDs have the format of specification 1, section 5.7 (`m-42`).

| Endpoint | Gives |
|---|---|
| `/api/status` | `{"mode": "observe", "accounts": [...], "messages": {"total", "fetched", "understood", "gone", "missing"}, "model": false, "waits_model": 0}`. `model` is `true` when a model is set (`iris model set`). `waits_model` counts the live messages that the understanding step marked as waiting for a model or a budget. A draft, a copy, gone mail and understood mail never count. `model_retry_at` is the end of the wait after model errors, or null when no wait runs. `model_fails` is `true` from a failed model call until a call works, or until a new key or a new model, so it stays `true` after the wait and after "Try now". `false` does not prove that a call worked. Each account has `id`, `address`, `provider`, `state`, `mirror_ready_at`, `sync` (`{"kind", "step"}` of an unfinished first sync or resync, or `null`) and `last_sync` (`{"kind", "started", "ended", "result", "after_failure"}` or `null`). `after_failure` is `true` when the sync before this one failed or stopped. Each account also has its own `messages`, with the same counts, and `messages` beside `accounts` counts all accounts together. `missing` counts the live messages that Iris does not have: in a first sync the ones to come, and after it the ones that Iris could not get. The sync tries these again each hour (specification 1, section 4.7). With no account, `accounts` is `[]`. `time_zone` is the IANA name of the time zone of the owner (decision D1), or null when the time zone of the computer has no IANA name. `time_zone_set` is `true` when the owner set it (`iris zone <name>` or `POST /api/zone`), and `false` when it is the time zone of the computer. `data` is the part of a command that names the data folder of this engine, for example `--data '/srv/my mail'`, as text for a shell. It is null for the folder that a command in a new terminal uses, and for a path that a command line cannot name (not Unicode, or with a control character). |
| `POST /api/zone` | Body `{"zone"}`: the person sets the time zone of the owner, as `iris zone` does (issue 891). `zone` is an IANA name (`Europe/Berlin`), or null for the time zone of the computer. The answer is `{"time_zone", "time_zone_set"}`, as in the status. A name that the computer does not know, a missing `zone` or another key is a 400, and nothing is written. |
| `/api/brief` | The first brief of specification 1, section 8. See [Brief](#brief). The first brief with content writes the time of the first brief (see [Measures](#measures)). |
| `/api/brief/{section}?limit=&after=` | One page of a list section of the brief (`you_owe`, `owed_to_you`, `conversations`, `feed`, `signals` or `strangers`), of the bundle of rule N (`bundle-N`, newest first), or of the items that a `hide` rule leaves out (`hidden`, newest first; each item has the rule and the reason in `attention`): `{"count", "items", "next"}`, in the same order and with the same filter as the brief. The page has `duplicates` only when an item of the page has a duplicate, and `mailed` only when an item is a signal, as in the brief. `limit` is 1 to 200, default 50. `after` is the `next` value of the page before. With no `after`, the page starts at the first item. `next` is a text value that holds the section name and the sort keys of the last item of the page. Do not make or change it. The API does not sign it, so a made cursor gives the items after its keys. The next page starts after these keys in the order of the section. An item that leaves the section, or that changes its sort key behind these keys, moves no other item. An item whose sort key moves across these keys between two pages can show twice or not show. For a new view, read the section again from the start. An empty `after`, or an `after` that is not a cursor of the same section, is a 400. An unknown section is a 404. `bundle-N` is a 404 when the active policy has no `bundle` rule N and no item of the brief is in its bundle. A page of a bundle also has `"bundle": {"name", "undo", "takes"}`: the name of the rule, `takes` as in `bundles` of the brief, and the changeset (`cs-3`) of the last skip of the bundle (`POST /api/brief/bundle-N/skip`) while it can go back, or null. |
| `/api/handled?limit=&after=` | `{"count", "actions": [...], "next"}`: each action that a rule decided without the person, in its state now (`approved`, `held`, `applied`, `failed`, `undone` or `denied`; not `in_review`, which the review lists), the newest decision first. A `failed` action can have changed some of its messages. `count` is the count of all such actions. Each action is `{"changeset", "revision", "n", "verb", "args", "messages", "items", "title", "state", "rule", "policy", "why", "reason", "at", "ledger"}`. `items` is the count of the items of a state verb (0 for each other verb), and `title` is the title of the first item, or null. `ledger` is the entry of the ledger (`l-12`) after the apply started, or null. `messages` is the count of its messages. `why` is the reason of the author, and `reason` is the reason of the decision. `limit` is 1 to 200, default 50. `after` is the `next` value of the page before. An `after` that is not such a value is a 400. |
| `/api/decisions?limit=&after=` | What the person decided, newest first. See [Decisions](#decisions). |
| `/api/later?limit=&after=` | What the person set aside until a day. See [Later](#later). |
| `/api/gate?limit=&after=` | The senders that wait at the stranger gate. See [Stranger gate](#stranger-gate). |
| `/api/gate/declined?limit=&after=` | The senders that the person declined at the gate, with their items that would wait there. See [Stranger gate](#stranger-gate). |
| `/api/changesets` | `{"changesets": [...], "away": {...}}`: each open changeset (specification 2, section 5.1), the newest changeset first. A changeset is open while one or more of its actions is `proposed`, `in_review`, `approved` or `held`. `away` is in [Later](#later). The answer streams in parts of 64 KiB. |
| `/api/changesets/{id}` | One changeset (`cs-77`) in each state, as the document of specification 2, section 5.1. The answer streams. An ID that no changeset has is a 404. |
| `/api/messages?ids=` | `{"messages": [...]}`: the summary of each message of `ids` (`m-1,m-2`, 1 to 200 IDs), in the order of `ids`, with `"gone": false` and `hostile`. `hostile` is true for a message with a hostile mark, the label `SPAM` or a hostile sender: its name and its subject can mislead the person. A message that is gone, or that is not in the mirror, is `{"id", "gone": true}`. A text that is not a message ID is a 400. The review shows the real messages of each action with it. |
| `/api/items?form=&status=&type=&before=&sort=&limit=` | `{"items": [...], "next", "mailed", "duplicates"}`. Items newest first, by the date of the origin message. `mailed` has that date for the ID of each item of the page: the date of the mail provider, because the sender chooses the date of the header. A mail that left the mailbox keeps its date. When the store does not have the message any more, it is the time when Iris made the item. `duplicates` has the possible duplicates of the page (specification 1, section 7.5), or is not there: for an item, the IDs of the newer items of the page whose `duplicate_of` is that item. Each of them is in the list too. The older item can be on another page. With `sort=latest` (only with `form=conversation`), by the date of the latest message. `form` is one of the five forms. `type` is a record type, and needs `form=record`. `before` is the `next` value of the page before: an item ID of the form of the filter. `limit` is 1 to 200, default 50. Items with the status `gone` are not in the list, unless `status=gone`. A `status` must be a status of the form (of any form, with no `form`). A `type` must be a record type of the schema. An item has `ready` as in the brief (issue 478). |
| `/api/lists/{name}?rows=` | A full list of the web client: `{"shelves": [{"name", "items": [...]}], "mailed", "duplicates", "bundles", "grouped"}`. All shelves come from one state of the store, and a thing stands on one shelf only. `todo` has the shelves `you_owe`, `owed_to_you` (open commitments, the first due date first, then those with no date), `later` (deferred, the first day first) and `done` (`done`, `declined`, `cancelled`). `conversations` has `your_turn`, `quiet` (`active` and `quiet` conversations, with and without your turn) and `muted`, by the date of the latest message. `alerts` has `week` (active, the mail arrived in the last 7 days), `earlier` and `over` (`used`, `dismissed`, `expired`, and an active signal after its `expires`). `reading` has `new` and `read` (`read`, `skipped`) and gives `bundles` as the brief does: an item of one of these bundles is not in `new`. `grouped` is a text that changes when a thing goes into one of these bundles, leaves it or goes to another one: compare two answers with it, because `takes` has at most 1,000 letters. With no other order, the newest mail comes first. `rows` is necessary: the most things of each shelf, in this order, such as `13,13,13,13`: a number from 0 to 4294967295 for each shelf, in digits, with a comma between two. Other text, or another count of numbers, is a 400. There is no other upper limit: the answer streams, with at most 500 items or one bundle in memory. Ask for one more than you show, to know if there are more. `mailed`, `duplicates` and the items are as in `/api/items`. Another `name` is a 404. |
| `/api/records` | The count of each record type that is not gone, for example `{"receipt": 3}`, also of the records that a rule hides or bundles. It counts what `/api/items?form=record&type=` gives, so each record of a possible duplicate pair counts. |
| `/api/items/{id}` | One item (`c-`, `v-`, `r-`, `f-` or `s-`), also when it is gone. |
| `/api/people?q=` | `{"people": [{"address", "name"}]}`: at most 6 people that you know (sender kind `person`) whose name or address has a word that starts with `q`, for the line To of a mail. Capital letters and accents do not count: `oberg` finds `Öberg`. A letter that is not a letter with a mark in Unicode (`ø`, `ł`) is another letter, as in the mail search. The person that you wrote to last is first. `name` can be `null`. An empty `q` gives nobody. `without` (addresses with a comma between them, optional) leaves out the people that are in the mail now. |
| `/api/search?q=&limit=&open=&things=` | `{"messages": [summary], "hostile": ["m-…"], "watch": "w-…", "said": {"m-…": "…"}, "things": {…}, "jobs": {…}}`, newest first. `q` is the search text of specification 1, section 5.6. `limit` is 1 to 200, default 50. `open=true` is for a text that the person still types: the last word can be the start of a word. `hostile` has the ID of each hit that is hostile mail (a hostile mark, the label `SPAM` or a `hostile` sender). A screen shows such a hit with its address, not with the name that the sender gives itself. `watch` is the watch that waits for the same search, or null: `POST /api/watches` with this text gives that watch and makes no new one. `said` has the sentence with the words for each mail whose text has them: plain text on one line, at most 120 characters, with a `…` where it is cut. A mail with the words only in its subject, its sender or the target of a link has none, and a hostile mail never has one. `things` (0 to 200, default 0) is the most things and the most jobs of the answer. `things` is a page as `/api/items` gives it: the commitments in each state (also the ones that are done), the records, and the alerts that are not over, with the words in the title or in a name, and no thing of hostile mail. `jobs` is a page as `/api/jobs` gives it: the jobs with the words in the goal, in each state. A `next` that is not null only says that there are more: ask again with a larger `things`. A text with a filter finds no thing and no job. |
| `/api/held?limit=&after=` | `{"count", "messages": [summary], "next"}`: the hostile mail that is not gone (a hostile mark, the label of spam, or a `hostile` sender), of any age, without the mail that the person released from each reason. Newest first by `received`. `count` is the count of all of it. `limit` is 1 to 200, default 50. `after` is the `next` value of the page before (an `m-` ID). Another `after` is a 400. |
| `/api/messages/{id}` | One message: the summary, and `account` (the account that has the message, for example `a-1`), `to`, `cc`, `text` (the clean text, or `null`), `gone`, `reading` (Iris reads the message now, for the first time or again, so its marks can be of an older content and a release is not possible), `hostile` (the hostile marks, for example `["dmarc"]`), `holds` (the reasons that hold the message now, or an empty list: each mark of `hostile` that the person did not release, `spam` for the label of spam, also before Iris sets the mark, `sender` for a `hostile` sender, `check` while the message waits for its link check, and `other` for a reason with no name), `released` (the hostile marks that the person released, below) and `items` (the IDs of the items that are not gone and that have the message as a source). |
| `/api/messages/{id}/raw` | The raw source (RFC 5322) of the message, as a download (`message/rfc822`, `Content-Disposition: attachment`). |
| `/api/messages/{id}/files` | `{"version", "files": [{"index", "name", "type", "size"}], "cut", "blocked"}`: the files of the message (card R6-42). See [Files of a mail](#files-of-a-mail). |
| `/api/messages/{id}/files/{index}?version=` | The bytes of one file, as a download. See [Files of a mail](#files-of-a-mail). |
| `/api/jobs?state=&limit=&after=` | `{"jobs": [...], "next", "sessions", "away"}`: the jobs of the agents (card R4-09), newest first. With `state=done`, the job that ended last is first (issue #1270). `sessions` maps the ID of each `working` job of the page to its newest session, in the form of `session` of `/api/jobs/{id}`, or to null when the job has no session (issue 791). A job in another state has no entry. `away` is in [Later](#later). `state` is `open` (the default: `working`, `waiting` and `needs_you`) or one state: `working`, `waiting`, `needs_you` or `done`. Each job is the job document of `docs/spec/schema/job.schema.json` without `events`. `limit` is 1 to 200, default 50. `after` is the `next` value of the page before, for the same `state`: a job ID (`j-12`), or for `done` the time of the end in ms and the number of the job (`1794787200000-12`). The page holds the jobs behind that place. Another `state`, or another form of `after`, is a 400. |
| `/api/items/{id}/summary` | `{"text", "based_on", "created", "model"}`: the summary of the thread of the origin message of the item (issue 478). `based_on` is the newest message that the summary read. The conditions are those of `"summary"` in `ready`: the item needs the person, and the summary is not stale. Else the answer is a 404. An ID that is not an item ID is a 400. Iris makes the summary in the background. This route only reads it. |
| `/api/items/{id}/joinable` | `{"joinable": bool}`: true when the item (`c-`, `v-`, `r-` or `s-`) can join a matter now. The item is live (the rule of `matter_live`) and in no open matter. Another kind of ID is a 400. |
| `/api/items/{id}/job` | The mail that a start of a job from the commitment or conversation `id` grants now: `{"messages": [...]}`. Each entry is the summary of a message with `readable`: true when the message can go into a workspace now. The list holds each source message of the item and each message of the thread of each source, in the order of the thread and then the date. The checks and the error codes are those of `POST /api/jobs`. |
| `POST /api/jobs` | Body `{"item", "goal", "due", "messages", "request"?}`: starts a job from one commitment (`c-4`) or conversation (`v-2`) for the person ("Handle this", `docs/specs/2026-11-17-start-job.md`). `goal` is 1 to 2,000 characters after the trim. `due` is an RFC 3339 time, or null. `messages` is the list of message IDs of `/api/items/{id}/job` that the person saw; if it is not the grant of now as a set, the answer is a 409 and no job starts. The scope of the job is the item and the thread of each source message of the item. The answer is 201 with the job document. Another kind of ID, a goal or a due date that is not valid, or another field is a 400. An ID that no item of that form has is a 404. A gone item, an item with no source, or a source that an agent cannot read (hostile mail, a draft, gone, not understood, the source of a signal) is a 409. If a job that is not done has the item in its scope, the answer is a 409 `{"error", "job", "same"}` with that job ID, and no job starts. `request` is the random ID of the start form (1 to 64 characters). If it has a job, the answer is the same 409, also when the item closed, and `same` is true. Only then this form made the job. |
| `/api/jobs/{id}` | One job (`j-12`): `{"job", "changesets", "threads", "scope", "session", "agents", "cost"}`. `job` is the job document with its events. `changesets` holds each submitted changeset whose author names the job, the first submit first: `{"id", "at", "agent", "state", "why", "actions"}`, where `at` is the first submit, `agent` is the agent that submitted the newest revision (null for another author, and when the store does not know it: the revision is a draft or older than schema 82, and more than one agent worked on the job) and `actions` counts the actions of the newest revision in each state (`{"applied": 2}`). A changeset that was never submitted is not in the list. `threads` has one entry for each thread of a wait of the job: the summary of the newest message of the thread that the agent of the job can read now, with `"gone": false` and with the name of the thread as `subject`. If the agent can read none, the entry names no message: `{"id": "t-1", "gone": false, "subject": null}`, or `{"id": "t-1", "gone": true}` if the thread has no message any more. `scope` is the mail that the agent of the job can read: `[{"id", "kind", "label", "messages", "newest"}]`. `kind` is `thread` or `item`, `label` is the name of the thread or the title of the item. The page counts, names and opens only the messages that the agent of the job can read now: of the scope, understood, not hostile, not gone and not the mail of a signal. For a done job, the same rules apply. The name of a thread is the subject of the first of these messages. `label` is null when there is none, when the mail that made the item is not one of them, or when the item is gone, `messages` is the count of these messages, and `newest` is the ID of the newest one, or null. `session` is the newest session of the job, or null: `{"id", "agent", "state", "end", "exit", "ended"}`. `state` is `starting`, `running`, `ending` (ended, with its processes not reaped yet) or `ended`. `end` is the end reason (`exit`, `stop`, `revoke`, `job_state`, `time_limit`, `engine`, `launch_failed` or `helper_failed`) or null, `exit` is the exit code of an `exit` end or null, and `ended` is the end time or null. `agents` says which agent took each step that an agent took: `[{"at", "agent"}]`, the oldest first, where `at` is the time of the step in the events of `job`. No two of these entries have one time. A step from before schema 79 has no entry if two agents took a step at that time. `cost` is the cost of the sessions of the agent `iris` on the job, in USD as text: `{"limit_usd", "cost_usd", "unknown_usd", "left_usd", "calls", "sessions"}`. `unknown_usd` is the worst case of the calls whose cost is not known, also of a call that runs now. `sessions` is 0 for a job that only other agents worked on. The answer streams. If a row of the job does not parse, the answer is a 500 with no part of the job. An ID that no job has is a 404. |
| `/api/watches` | `[watch]`, newest first. A watch is `{"id", "text", "created", "state", "arrived", "message"}`. `state` is `waits`, or `arrived` after its one notice. `message` is the summary of the first new message that matched, or `null` while the watch waits or when the message is gone. A watch that the person set aside has `away`, its day ([Later](#later)). See [Watches](#watches). |
| `/api/notices?limit=&after=` | `{"count", "notices": [notice], "next"}`, newest first: the notices that are not done (cards R5-08 and R6-41). `count` is the count of all of them. `limit` is 1 to 200, default 50. `after` is the `next` value of the page before (an `n-` ID); the page holds the notices with a lower ID. Another `after` is a 400. A notice is `{"id", "rule", "rule_name", "title", "text", "created", "checked", "message"}`. `checked` is false when a model is set and it did not read the mail: `title` and `text` are then words of Iris, and the mail can still be phishing. `title` is the sender and `text` the subject, one line each. `rule` and `rule_name` are the `notify` rule at the time of the notice. `message` is the summary of the mail, or `null` when the mail is gone. The notice of a job has `asks`, the job document as `/api/jobs` gives it, with the question of now, and `away`, the day, when the person set the job aside ([Later](#later)). |
| `/api/notices/{id}` | One notice, also when it is done: a notice as above, with `done` (true or false). A 404 for an ID that no notice has, for a notice of hostile mail, for a question of a job that is over, and for a done notice whose mail Iris does not have any more. An ID of another kind is a 400. |
| `POST /api/notices/{id}/reopen` | No body or `{}`. Takes back "done", also for each watch that ended in the same step. The answer is the notice, as `/api/notices/{id}` gives it. A notice that is open stays as it is. When more than 100 watches would wait then, a 409, and nothing changes. The 404 and the 400 are the same as there. |

A message summary is `{"id", "thread", "date", "received", "from": {"name", "address"},
"subject", "labels", "sender_kind"}`. `date` is the date of the header. The sender chooses
it, so a screen shows `received`: the date of the mail provider, or null. `sender_kind` is the kind of the sender
row of the `From` address: `person`, `service` (a company or a service),
`stranger` or `hostile`. A sender with no row or no kind is a `stranger`. If
two rows have the address in a different case, the first kind of `hostile`,
`stranger`, `service`, `person` is used, and a row with no kind counts as
`stranger`.

An item is the form document of `docs/spec/schema/`. The store row gives the
`id` and the `status` of the document. A commitment and a conversation have
`"service": true` when the other side is a company or a service now
(specification 1, section 6.1).

The text of a message is data. Show it as text, never as markup.

## Brief

| Field | Content |
|---|---|
| `you_owe` | Open commitments with the direction `you_owe`, where the counterparty is a `person` or a `service`. Order: by `due`, an item with no `due` last, then by created. |
| `owed_to_you` | Open commitments with the direction `owed_to_you`, where the owner is a `person` or a `service`. Oldest first. |
| `conversations` | Active conversations with `new` greater than 0 or `your_turn` true, that the person did not set aside, and with no stranger participant and no declined participant. A conversation with a stranger is only in `strangers`. A conversation with a declined stranger and no other stranger is in no section. Newest `latest.at` first. |
| `records` | The count of each record type that is not gone, for example `{"receipt": 3}`. A possible duplicate pair counts once. |
| `feed` | Feed items with the status `new`, in the order of the publisher address, then newest first. |
| `signals` | Active signals whose `expires` time is later than now. The time that expires first comes first. `mailed` gives the date of the mail of each signal. |
| `strangers` | Open commitments whose counterparty or owner is a stranger, and active conversations with a stranger participant. A stranger that the person declined at the gate does not count here. Newest first. |
| `gate` | The first 200 senders of `/api/gate`: `{"count", "senders", "next"}`. |
| `waits` | The count of the rows that `you_owe`, `gate`, `conversations`, the open notices with a mail and the arrived watches make together. No thing about the thread of another row counts again. Each item of `you_owe` and each sender is a row. A conversation, a notice or a watch is a row only when its thread has none: the thread is not the origin of an item of `you_owe` or of an item that `gate` gives for a sender, and, for a notice or a watch, it has no conversation. Then each mail with a notice or a watch is one row, so two mails of one thread are two rows. Of a mail that is gone, each notice and each watch is a row, because `/api/notices` and `/api/watches` do not name that mail. What is away is not in it. A client that reads only a part of each list gets the number for the others from it. |
| `declined` | The count of senders of `/api/gate/declined`. |
| `hostile` | The count of hostile mail of the last 7 days. |
| `not_understood` | The count of messages that the model failed 3 times. |
| `proposal` | The triage proposal: `{"count", "verbs": {"archive": 412}}`, the count of messages of the actions of the open triage changesets that are `proposed` or `in_review` (specification 2, section 5.4). A changeset that the person set aside does not count. The engine stores these changesets (`iris-triage`), and `/api/changesets` lists them. |
| `handled` | What Iris did without the person: `{"count", "verbs", "today"}`. `verbs` counts the messages of the actions that a rule decided, for each verb (`/api/handled` lists them). `count` is `hidden` and these messages together. Both also count the actions that wait, that a rule refused and that failed. `today` is the count of the mails that the changes of today changed. A change belongs to the day of its `at` in `/api/ledger`, in the time zone of the owner, so a change that starts before midnight and ends after it is of the day before. Each mail counts one time, and only while no undo brought it back. |
| `later` | What the person set aside: `{"count", "things", "next", "away"}`. The first 20 things of `/api/later`. `away` holds the day of each change, job, sender, matter, rule proposal and watch that is away, by ID. See [Later](#later). |
| `review` | `{"changesets", "actions"}`: the count of the actions that wait for a person (`proposed` or `in_review`, specification 2, section 5.5) in the open changesets of `/api/changesets`, and of those changesets. A changeset whose new revision is a draft is not open, so it is not counted. A changeset that the person set aside is not counted. |
| `oldest_fetched` | The date of the oldest fetched message that is not gone, or `null`. While the first sync continues, the brief covers only the mail from this date (specification 1, section 4.2). |
| `bundles` | One entry for each `bundle` rule that bundles one or more items of the brief, in the order of the rule ID: `{"rule", "name", "takes", "count", "items"}`. `takes` is a text for `POST /api/brief/bundle-N/skip`: what Done takes of the bundle as it is now. These are its newest 1,000 letters (`feed`), each with its possible duplicates. Do not make or change it. `name` is the name of the rule in the active policy, or `Rule <id>` if the active policy has no such rule. `items` holds the newest 20 items. `/api/brief/bundle-<rule>` gives all. |
| `hidden` | The count of items of the brief that a `hide` rule leaves out. `/api/brief/hidden` lists them. |

Each list field is `{"count", "items"}`. `count` is the full count. `items`
holds at most 200 items. Times sort as instants, not as text, so a time
offset does not change the order. A list field can also have `duplicates`:
for an item in `items`, the IDs of the newer items whose `duplicate_of` is that
item or one of these (specification 1, section 7.5). The brief shows them once, so a
newer item is not in `items` and not in `count`. A list with signals has `mailed`:
for each signal in `items`, the date of the mail that made it (`{"s-4": "2026-11-16T09:00:00Z"}`),
also when the mail left the mailbox, or the time when Iris made the signal if Iris does not
have the mail any more. The `created` time of a signal does not give the order of the mails,
because Iris reads the newest thread first.

An item of a list field, of a bundle or of a page of `/api/brief/{section}`
has `"ready": ["draft"]` when Iris prepared a reply for it (card R3-09): the
thread of the mail that made the item has a reply draft of `iris write`, and
the draft is not stale. A draft is stale when the thread has a newer message
than the one that the draft answers, when its newest message is gone, or when
a message of the thread is hostile or waits for understanding. `ready` holds
`"summary"` when the item needs the person (You owe, Owed to you or
Conversations) and the thread of the mail that made the item has a summary
that is not stale (issue 478). A summary is stale for the same reasons as a
draft, and also when a message that it read gets a new text, label or date,
or goes away. An item at the stranger gate never has `"summary"`. With
nothing ready, the item has no `ready` field.

The attention of an item (specification 2, section 6.4) decides where it
shows. Each item that a list field or `records` would have is in exactly one
place: its list field or `records` when its `attention.state` is `shown` or
missing, the bundle of its rule when it is `bundled`, and only the count
`hidden` when it is `hidden`. The feed sorts by the address of
the sender row of the publisher, so the items of one publisher stay together. A sender with no sender row, or with no kind yet, is
a stranger.

## Model

The model setting (card R6-30, `docs/specs/2026-11-16-cost-control.md`). The
crate `iris-setting` holds the rules, and `iris model` uses the same rules.
No answer holds the key. An amount is USD as decimal text (`"1.25"`). A price
is for one million tokens.

| Endpoint | Does |
|---|---|
| `GET /api/model` | `{"model": {"provider", "base_url", "model", "version", "has_key", "price_in", "price_out", "budget_left", "retry_at"}}`, or `{"model": null}` with no model. Both also have `jobs`: `{"model", "limit_usd"}`, the model of the agent `iris` and the limit of each new job. `provider` is `anthropic` or `local`. The prices are null for a local model. `budget_left` is null with no approved budget, and can be below zero. `retry_at` is the end of the wait after a model error, or null. |
| `POST /api/model` | Body `{"provider", "model", "base_url", "key", "price_in", "price_out"}`. Saves the model and clears the budget. `base_url` is only for `local`, and must be on this computer. `key` is only for `anthropic`; with no `key`, the stored key stays. Give both prices or none: with none, Iris uses the price that it knows. Before the save, Iris asks the provider about the key and the model. The answer is that of `GET /api/model` with `unchecked`: why the server did not confirm the setting, or null. The setting is saved in both cases. |
| `POST /api/model/key` | Body `{"key"}`. Checks and changes only the key. The model and the budget stay. The answer is that of `POST /api/model`. |
| `POST /api/model/jobs` | Body `{"model", "limit_usd"}`, one or both. Changes the model of the agent `iris` and the limit of the next jobs (USD as text, 0.01 to 100). The model must have a price that Iris knows, and the stored key must have access to it. The answer is that of `POST /api/model`. |
| `POST /api/jobs/{id}/limit` | Body `{"limit_usd", "unstarted"?}`. Sets the limit of one job. With `"unstarted": true`, a job that is not `working` or had a session gives a 409, and nothing changes. The answer is that of `GET /api/jobs/{id}`. |
| `POST /api/jobs/{id}/run` | Body `{"agent": "iris"}`, or with `limit_usd`, the new limit of the job in USD as text (0.01 to 100). Starts a session of the agent `iris` on the job. The limit and the session are one write, so a start that is refused does not change the limit. No other agent starts from the web client. The answer is that of `GET /api/jobs/{id}`. 409 with the reason if no session can start: no key, a local model, a job that is not `working`, or a live session. With `"unstarted": true`, a job that had a session is a 409 too, so the start of a new job starts at most one session. |
| `POST /api/model/list` | Body `{"provider", "base_url", "key"}`, as in `POST /api/model`. Saves nothing. Gives `{"models": [{"id", "name", "price_in", "price_out"}], "prices_from"}`. The prices are null for a model whose price Iris does not know. `prices_from` is the date of the prices. |
| `POST /api/model/estimate` | Body `{}`. Gives `{"messages", "recent", "input_tokens", "output_tokens", "cost", "code"}` for the mail that waits. `cost` and `code` are null when no budget is necessary. The code approves one budget for this model version, for 24 hours. |
| `POST /api/model/budget` | Body `{"code", "budget"}`. The budget replaces what is left. The answer is that of `GET /api/model`. |

An input that is not valid, or that the provider refused, is a 400
`{"error", "field"}`. `field` is the name of the field of the body that is
wrong or missing. It is `price` for `price_in` and `price_out`, and null when
the body is not a JSON object. An HTTP 403 of the provider at a save is not
definite, because a proxy can give it: it goes into `unchecked`. No model, a code that approves nothing, or a run that did not end in
60 seconds is a 409. A server that gives no list is a 502. After an error,
nothing changed.

## Policy

The policy view of the web client (specification 2, section 6.3). Each
endpoint gives the policy object below. `POST` endpoints take a JSON body. The `mode`, `remove`, `grant` and `accept` endpoints need the field `version`: the active version that the person saw, or `null` for the policy of the first start. A body with no `version` field gets 400, and nothing changes. A route with no body (the sender answers, the withdraw of a changeset, the notice done, the watch remove and restore, and the matter decline) takes zero bytes or the JSON object `{}`, and gives 400 for any other body (a body of only spaces too) before it changes anything. The route keeps at most 64 bytes of the body for the check: a longer body gets 400. The read stops at the first transport frame past the limit, so one received frame can be larger.

| Endpoint | Does |
|---|---|
| `GET /api/policy` | Gives the policy object. Changes nothing. |
| `POST /api/policy/confirm` | Body `{"sha256"}`: the `file.sha256` that the person saw. Makes the file on disk the active policy. |
| `POST /api/policy/discard` | Body `{"seen"}`: the file that the person saw, as its `file.sha256`, or `missing` for no file. For another file on disk it gives 409, and that file stays. Keeps the file on disk as a copy, then writes the text of the active policy to `policy.toml`. With no active version, no new file is written. The answer has `saved`: the name of the copy in the data folder (`policy.toml.saved-<seconds>`), or `null` when there was no file. |
| `POST /api/policy/mode` | Body `{"version", "mode"}`. Writes the new mode to the file and makes it active. |
| `POST /api/policy/add` | Body `{"version", "rule"}`. `rule` is `{"name", "effect", "verbs", "when"}`, with the names and the checks of the policy file (specification 2, section 6.2). Adds the rule at the end of the file, with the next ID, and makes the file active. A rule that is not valid gives a 400. A rule that does the same as an active one gives a 409 with the ID of that one in `rule`. |
| `POST /api/policy/edit` | Body `{"version", "id", "rule"}`, with the whole rule as in `add`. Changes only the fields that differ, in their place. The ID, the date, the job and the other text of the file stay. An edit with no difference makes no new version. |
| `POST /api/policy/remove` | Body `{"version", "id"}`. Removes the rule from the file and makes the file active. The ID is never used again. |
| `POST /api/policy/grant` | Body `{"version", "job", "verbs"}`: a grant inside one job (`docs/specs/2026-11-17-start-job.md`). Adds one rule at the end of the file: `effect = "allow"`, the `verbs`, `when = { author = "agent" }`, `by = "person"`, `job`, the next rule ID and the date of today, and makes the file active. `verbs` has 1 to 11 verb names of spec 2 section 4 (not `draft` or `send`), each one time; else a 400. A job ID that no job has is a 404. A job in the state `done` is a 409. |
| `POST /api/policy/accept` | Body `{"version", "id"}`: the ID of an open proposal. Adds its rule at the end of the file, with `by = "proposal"`, the next rule ID and the date of today, and makes the file active. A proposal that is not open is a 409. |
| `POST /api/policy/dismiss` | Body `{"id"}`. Dismisses an open proposal and changes no file. Iris does not propose the same rule again. A proposal that is not open is a 409. |

`version` is the active version that the person saw, `null` for the policy
of the first start. If it is not the active version, or if the file on disk
is not the active policy (also no file after a confirmation), the change is a
409. A file that the person saves during a change or a discard is never
replaced. A change keeps the other text
and the comments of the file. A comment directly above a removed rule goes
with the rule. A comment that a blank line separates from the rule stays.

The policy object:

| Field | Content |
|---|---|
| `mode` | The mode of the active policy: `observe` or `apply`. |
| `version` | The active version, or `null` at the first start. |
| `sha256` | The hash of the active text, or `null` at the first start. After a confirmation, it is the `file.sha256` of the confirmed file. |
| `next_id` | One more than the highest rule ID that a rule had. A new rule can use it, because the ID of a removed rule is never used again. |
| `rules` | The rules of the active policy, in the order of the file. |
| `proposals` | The open rules that Iris proposes from your approvals (spec 2, section 6.6), the oldest first. Each is `{"id", "kind", "approvals", "created_at", "away", "rule"}`. `away` is the day until which the person set it aside ([Later](#later)), or null. `rule` is the rule that an accept adds, with `next_id` and the date of today; its `line` is 0. |
| `error` | `{"line", "message"}` when the active text is not valid any more (for example after a program update), else `null`. The active policy then applies nothing. |
| `file` | The file on disk, compared to the active policy. `state` is `same`, `missing`, `invalid` (with `error` and `sha256`) or `changed`. The `sha256` of an `invalid` file is `null` when Iris cannot read the file, when it is larger than 256 KiB, or when it changed during the read. Then nobody can discard it. A `changed` file has `sha256`, `text`, `mode`, and the rules that it `added`, `removed` and `changed` (`{"before", "after"}`). A rule that keeps its ID and changes any field other than `line` is changed. |

A rule is `{"id", "name", "effect", "verbs", "when", "by", "added", "job",
"line"}`. `when` holds only the conditions that the rule sets. `line` is the
line of the rule in its file, from 1.

## Review

The person decides the actions of one changeset in one request
(specification 2, section 5.5).

| Endpoint | Does |
|---|---|
| `POST /api/changesets/{id}/decide` | Body `{"actions": [{"revision", "n", "approve", "hash"}]}`: 1 to 500 decisions, each action once. `approve` `true` approves the action and needs the `hash` that the review showed. `false` denies it, with the reason "The person denied it in the review.". The answer is the changeset document after the decision. |
| `POST /api/changesets/{id}/withdraw` | No body. The person withdraws the changeset, in any state but `withdrawn` (section 5.5: "each changeset"): each open action and each draft action becomes `cancelled`, and applied and decided actions stay. A second withdraw is a 409. The withdraw of a write also withdraws the changeset of its send, so the mail does not leave; if the send left or is leaving now, the withdraw is a 409 and changes nothing. The answer is the changeset document after the withdraw. |
| `POST /api/changesets/{id}/comments` | Body `{"revision", "text", "key"}`. The person comments on the newest revision of an open changeset of a job (`docs/specs/2026-11-17-review-comments.md`). `text` has 1 to 4,000 characters, not only white space, and no NUL. `key` has 16 to 64 characters of `A-Z`, `a-z`, `0-9`, `_` and `-`; the client makes a new key for each new comment. A retry with the same key and the same body gives the first comment and writes nothing. A comment on a `waiting` job wakes the job. The next session of the job reads the comment in `comments/cs-<id>.md`. The answer is the comment: `{"id", "changeset", "revision", "text", "at"}`. A bad body is a 400. A changeset with no job, not open, of a done job, or with a newer revision is a 409, and nothing is written. |
| `GET /api/changesets/{id}/revisions` | `{"revisions": [{"revision", "why", "submitted"}]}`: the reason of each submitted revision of the changeset, oldest first (spec 2 section 5.6). A draft revision is not in the list. An unknown changeset is a 404. |
| `GET /api/changesets/{id}/comments` | `{"comments": [...]}`: each comment of the changeset, oldest first, in the form of the `POST` answer. |

The changeset must be open for each decision. Each action of a decision must wait for a person (`proposed` or `in_review`). The
decisions write in one transaction. If one is refused (a hash that changed,
an action that has a decision, a new revision that is a draft, or an action
that is not in the changeset), nothing is written and the answer is a 409.

## Files of a mail

The files come from the raw message in the store
(`docs/specs/2026-12-25-one-mail-undo-and-files.md`, section 3). Iris does not call
the provider for a file.

- A part of the message is a file when it has a file name, when its disposition is `attachment`, or when it is an attached message (one `.eml` file). Each other part is a file if it is not text and not a picture. So a picture in the text with no name is not in the list.
- `name` is safe: no path, no control character, no character that changes the direction of the text, and at most 200 bytes. `type` is what the mail says: do not trust it. `size` is the size of the download in bytes.
- `version` names the content that the list comes from. Send it with the download. If the message has other content now (a draft that changed), the answer is a 409: read the list again. A download with no valid `version` is a 400.
- `cut` is true when a limit stopped the list, so the message can have more files.
- `blocked` is null, or the reason why Iris does not give the files: hostile mail, and mail whose link check waits. The download is then a 409 with the same text.
- A message whose source is not in the store is a 409 for both. An index that is not in the list is a 404.
- The download always has `Content-Disposition: attachment`, `Content-Type: application/octet-stream`, `X-Content-Type-Options: nosniff` and `Content-Length`.

## Ledger

Each change that Iris made, and its undo (card R2-07, specification 2,
section 7).

| Endpoint | Does |
|---|---|
| `GET /api/ledger?limit=&after=&rule=` | `{"entries": [...], "next"}`: each ledger entry, the newest first. With `rule` (the ID of a rule), only the entries that this rule decided with what it does now, in each state. An edit of its effect, verbs, conditions or job starts a new list. A new name, author, date or place in the file does not, and a new order of the verbs does not. A rule that is not in the active policy has no entries. `limit` is 1 to 200, default 50. `after` is the `next` value of the page before. An `after` that is not such a value is a 400. |
| `GET /api/ledger/{id}` | One ledger entry (`l-12`), in the form of `GET /api/ledger`. An ID that no entry has, or that is not in the form `l-<n>`, is a 404. |
| `POST /api/ledger/{id}/undo` | No body or `{}`: the undo of the whole entry. `{"messages": ["m-4"]}` (1 to 200 IDs): the undo of these messages only, see below. The person undoes the entry `id` (`l-12`): the engine makes an approved changeset of the person with the inverse action (section 7.4), and applies it at its next step. The answer is the entry after the start, with `undo_open` true. An entry with no undo now (an open undo has each message, the state `writing` or `undone`, the undo `none`, or no changed message that is not gone) is a 409 with the reason, and nothing is written. An ID that no entry has, or that is not in the form `l-<n>`, is a 404. |
| `GET /api/ledger/{id}/unknown?limit=&after=` | `{"messages": [...], "next"}`: the messages of the entry that Iris could not confirm. Each message has the form of `GET /api/messages?ids=` (with `gone` and `hostile`), and `gmail`: `{"account", "thread"}`, the address of the account and the Gmail ID of the thread (Gmail opens a mail in its thread), or null for another provider. `outlook` is the address of the mail in Outlook on the web (`webLink` of Microsoft Graph), or null for another provider and for a mail whose address Iris does not have yet. IMAP has no web address of a mail. |
| `GET /api/ledger/{id}/messages?limit=&after=` | `{"messages": [...], "next"}`: the messages of the entry, in the order of their IDs. `limit` is 1 to 200, default 50. `after` is the `next` value of the page before. Each message has the form of `GET /api/messages?ids=` (with `gone` and `hostile`), and `state` and `can_undo`. An ID that no entry has is a 404. |

The undo of some messages of an entry (card R6-42,
`docs/specs/2026-12-25-one-mail-undo-and-files.md`):

- The other messages of the entry keep their undo. More than one such undo can be open at the same time, for different messages. An undo with no body then takes the messages that no open undo has. So `can_undo` and `undo_open` of an entry can both be true.
- A message that is back, or that an open undo has, needs no undo. If that is each message of the body, nothing is written, and the answer is 200 with the entry. So the same call again is safe, also when the entry is `undone`.
- A message that the entry did not change, or that is gone, is a 409, and nothing is written. An empty list, `null`, an unknown field or a text that is not a message ID is a 400. A wrong body never undoes the whole entry.
- `state` of a message is `changed` (the change stands), `returning` (an open undo has it), `back` (an undo brought it back), `unchanged` (Iris did not change it) or `unknown` (Iris cannot confirm the change). `can_undo` is true when an undo of this message can start now.
- The entry becomes `undone` when each message that it changed, and that is not gone, is back.

Each entry is `{"id", "verb", "args", "state", "at", "account", "account_removed", "error", "messages",
"changed", "items", "title", "changeset", "author", "decided_by", "rule",
"policy", "reason", "why", "can_undo", "undo_open", "undone_by", "undo_of",
"skipped", "tried", "retry", "mail", "returned"}`:

- `args` holds only the short arguments that the words of a verb need: `label`, `until`, `date` and `field`. Each other argument (for example the body of a draft) stays out.
- Each text has at most 2,000 characters, so a page stays small.
- `state` is `writing`, `applied`, `failed` or `undone`. `error` is the reason of a failure.
- `account` is the mailbox that the entry changed (`a-1`). One entry changes one mailbox. It is null for a state verb, and for an entry that migration 11 made for a change from before the ledger. Such an entry names no mail and has no undo. No release made one: v2026.11.16.1 has no changesets, and v2026.11.16.2 has the ledger. `account_removed` is the address of that account if the person removed it from Iris, and null if not. `GET /api/status` does not have a removed account after Iris deleted its mail, and the ledger keeps what Iris changed in it.
- `messages` counts the messages of the entry. `changed` counts the messages that Gmail confirmed. A `failed` entry can have changed some messages.
- `returned` counts the messages of `changed` that an undo of the entry brought back.
- `items` counts the items of a state verb (`close`, `decline`, `defer`, `correct`). `title` is the title of the first item.
- `author` is `{"kind", "name", "job", "goal"}`: `goal` is the goal of the job of an agent.
- `decided_by` is `rule` (with `rule` and `policy`) or `person`. `reason` is the reason of the decision, and `why` is the reason of the author.
- `can_undo` is true when an undo can start now (the view `ledger_can_undo`). `undo_open` is true while an undo waits or applies. `undone_by` is the entry of the undo. `undo_of` is the entry that this entry undoes.
- `mail` is `{"subject", "to", "recipients"}` for a `send` or a `draft` entry (issue 490): the subject of the draft (at most 200 characters), its first `to` address, and the count of all its recipients (to, cc and bcc). The words are the mail as it was at that entry: a create or a change of a draft gives the content that it wrote (its `post`). A send gives the content with the hash that it sent: the post of a ledger row with that hash, or else the stored bytes of its draft, only while they have that hash. A later change of the draft never changes the words of an older entry. `mail` is null for each other entry, and for a mail whose content Iris cannot read.
- `tried` counts the targets that an undo entry tries to restore: each message that the undone entry changed (also a message that is gone now) and each item of a state entry. An undo of some messages tries only these messages. Step 2 of the undo of `trash` (`archive`) tries only the messages that had no `INBOX` before the trash. `skipped` counts the targets of `tried` that an applied undo entry left as they were, because an earlier undo restored them, they changed again after the undone entry, or they are gone. `retry` is true when an undo of the undone entry can start now. For each other entry, `tried` and `skipped` are 0 and `retry` is false. An undo that changed nothing keeps the undone entry open (D18).

## Measures

The measures of the manifesto, "How we measure Iris" (card R5-12). The
engine computes them from the store. Nothing leaves the machine.

| Endpoint | Does |
|---|---|
| `GET /api/measures` | `{"days", "first_brief", "mirror", "memory", "approvals", "undo", "sends"}`. See below. |

- `days`: the newest 28 days of use, the newest first, each
  `{"day", "opens"}`. `opens` counts the different source mails that the
  person opened on that day. A day with no entry is a day with no use.
- `first_brief`: `{"connect", "brief", "seconds"}`, or `null` before the
  first brief with content. `connect` is the time of the first account (the
  connect step). `seconds` is the time between the two, rounded up to whole
  seconds. `brief` is the time of the first brief with content: an
  item of a section, a record or a bundle. The engine checks the brief every
  10 seconds in `iris serve`, after `iris mirror` and `iris understand`, and
  at each `/api/brief`. The store
  writes each time once (migration 27). A store from before migration
  27 that has an account has no record of the two times: each field is
  `null`, and the measure stays not known.
- `mirror`: the newest mirror check (`iris mirror verify`) of each account,
  each `{"account", "checked", "differences", "complete", "skipped",
  "stopped"}`. An account with no check has `checked`, `differences` and
  `skipped` `null`, and `complete` and `stopped` `false`.
  `differences` and `skipped` are `null` if the log has no count. `skipped`
  counts the messages that changed during the check: the check does not
  compare them. `stopped` is `true` when an error stopped the check.
  `complete` is `false` when an error stopped the check, or when the check
  skipped a message.
- `memory`: `{"rss_kib", "messages"}`. `rss_kib` is the resident memory of
  the engine from `ps`, or `null`.
- `approvals`: `{"decided", "approved"}`, the decisions of the person on the
  actions of an agent or of triage. The state verbs of the person are not in
  the count.
- `undo`: `{"applied", "undone"}`. `applied` counts the applied actions, and
  not an undo. `undone` counts the actions of them that an undo reversed, also
  when it brought back only some of the mails. A failed action is in both counts
  after a mail of it went back.
- `sends`: `{"sent", "unreviewed_after_hostile"}` (issue 472). `sent` counts
  the applied sends with a hostile record. `unreviewed_after_hostile` counts the applied sends
  that no person decided and whose draft thread had hostile evidence at the
  claim of the send (`ledger.hostile_before`, migration 59). A send from
  before migration 59 has no record and counts in neither field (issue
  1059). The target is zero.

- `today`: the day of the owner, `YYYY-MM-DD`, in the time zone of
  `iris zone` or else of the computer. Each day of `days` is a day in that
  zone. The client counts the days back from `today`.

Each request of the web client while the person is active (an input of the
person in the last 5 minutes) has the header `x-iris-day: YYYY-MM-DD`, the
date of the browser. A poll of a tab that nobody uses has no header. The
header says only that the person is active. The API counts on the day of the
owner (`today`), because the browser can have another date. (Before
`today` was in the answer, it counted on the date of the browser, and those
rows stay as they are.) `POST /api/stop` counts nothing, so that nothing comes
before Stop:

- The first request of a day counts a use of that day, before the request
  runs. So a read of the measures already has the day.
- `GET /api/messages/{id}` (the mail view) with success counts an open of
  that mail on that day. A mail counts once for each day, so a repeated
  request changes nothing.

The date of the header must be the date of the engine in UTC, or the day before
or after it. A request with no header, or with another day, counts nothing and runs
as usual.

## State verbs

The person closes, declines or defers one commitment (specification 2,
section 4). The engine makes a changeset with the author `person` and one
action, submits and approves it in one transaction, and applies it in the
same request.

| Endpoint | Does |
|---|---|
| `POST /api/items/{id}/close` | Body `{}` or `{"reason"}`. Sets the status `done`. The default reason is "Done.". |
| `POST /api/items/{id}/decline` | Body `{}` or `{"reason"}`. Sets the status `declined`. The default reason is "Declined.". |
| `POST /api/items/{id}/defer` | Body `{"date": "YYYY-MM-DD"}`, with an optional `reason`. Sets the status `deferred` and `deferred_until`. The commitment opens again at the start of that date in the time zone of the owner (`iris zone`; the default is the time zone of the computer). The same date again, with no `reason`, is the same decision while the person can take it back: the answer has its `entry` with `changed: false`, and nothing is written. So a retry is safe. |
| `POST /api/brief/bundle-N/skip` | Body `{"takes": "14,13,9"}`: the `takes` of the bundle that the person saw, from `bundles` of the brief or from the page of the bundle. Skips each letter (`feed`) of `takes` that is in the bundle of rule N now, in one changeset of the person with one `skip` for each item, and one transaction. What came into the bundle after the person saw it stays, also an older letter that a change of the rules put there. An item of another form stays. The answer is `{"changeset": "cs-3"}`. It has `null` when no item was there to skip: then nothing is written, so a retry is safe. A body that is not valid is a 400. A section that is not a bundle is a 404. |
| `POST /api/changesets/{id}/unskip` | No body. Takes back each `skip` of this changeset of the person, in one transaction. A skip that is undone changes nothing, so a retry is safe. An item that changed after its skip stays as it is. The answer is `{}`. A changeset of another author, or with no skip that can go back, is a 409, and nothing is written. A changeset that does not exist is a 404. |
| `GET /api/items/{id}/undo` | `{"entry": "l-12", "away": null}`. `away` is `{"until", "record"}` when the person set the conversation aside ([Later](#later)). `until` is a day, or null for "until a new mail comes". `record` is the number of the decision that hides it: `POST /api/later/remove` with it takes back this decision. `entry` is the ledger entry of the last decision on the item, when the person can take it back now. A decision is one of the verbs above, or `skip`, `mute` or `dismiss`. `entry` is null when there is no decision, when the decision also changed other items (then the undo is in the ledger), and when the item changed after it. An ID that no item has is a 404. |
| `POST /api/items/{id}/undo` | Body `{"entry": "l-12"}`. Takes back this decision. The undo and its apply are one transaction, with the ledger entries of specification 2, section 7.4. The answer is the item after it. An entry that is undone changes nothing, so a retry is safe. An entry that is not the last decision is a 409, and nothing is written. A body that is not valid is a 400. An ID that no item has is a 404. |

`close`, `decline` and `defer` also take the optional field `seen`: each mail
(`m-103`) that the person saw of the conversation of this mail. The brief shows
a commitment that you owe and this conversation as one row, so the
conversation ends in the same transaction, until a new mail comes
([Later](#later)). It stays in the brief if it has a mail of another person
that is not in `seen`. The change of the commitment does not depend on that.
The undo of the entry, in each way, brings back both. So does
`POST /api/later/remove` for the conversation, while the commitment did not
change after the answer. An ID in `seen` that is
not of a message is a 400.

A `reason` is 1 to 500 characters and not blank. The answer is the item
after the change, with `entry`: the ledger entry (`l-12`) of this change, for
`POST /api/items/{id}/undo`. `changed` is false only when the item had this decision
already, so another window can have made it. The verb changes only a commitment with the status `open`
or `deferred`. For another commitment, the answer is a 409 with the reason,
and the ledger keeps a `failed` entry. For an item of another form (for
example `POST /api/items/r-1/close`), the answer is a 400, and nothing is
written: no changeset and no ledger entry. A body that is not valid (for example, a date
that is not valid) is a 400, and nothing is written. An ID that no item has,
or another verb, is a 404.

## Outbox

The outbox holds each send that a person approved and that waits for its
hold or for the send switch (spec `docs/specs/2026-11-17-held-outbox.md`,
sections 5 and 6). The API reads the switch. It cannot change it: only
`iris sending on|off` at the terminal changes it.

| Endpoint | Does |
|---|---|
| `GET /api/outbox?limit=&after=` | Gives `{"sending": {"on", "since"}, "count", "sends", "next"}`. `count` is the number of all sends that wait. `sends` is one page in the order of the action ID: `limit` 1 to 200 (default 200). `next` is the `after` of the next page, or `null` on the last page. Each send has `draft` (`d-N`), `state` (`approved` or `held`), `approved`, `leaves` (`null` while sending is off), `flags`, and `to`, `cc`, `bcc`, `subject` and `attachments` (`name`, `type`, `size`) from the stored raw bytes of the draft. `bcc_check` is the provider (`gmail` or `outlook`) whose closed Bcc gate keeps the send held (spec `docs/specs/2026-11-24-send-content.md`, section 6.2), or `null`. A draft that Iris cannot read has `"readable": false` and no recipients. One answer is one snapshot of the store. |
| `POST /api/outbox/{d-N}/cancel` | No body. Cancels the open send of the draft: the send becomes `denied` by `person` with the reason "Cancelled in the outbox.". The answer is `{"cancelled": "d-N"}`. If the release claimed the send, the answer is a 409 "The send started. It cannot be cancelled.", and nothing changes. A draft with no send that waits, or an ID that is not a draft, is a 404. |

## Write

The write view of the web client (spec `docs/specs/2026-11-17-write.md`).
One press of Send writes a new mail or a reply. The engine makes the draft,
then the send. The send leaves after the hold, and only while sending is on.

| Endpoint | Does |
|---|---|
| `POST /api/write` | The body is `account` (`a-N`, a new mail) or `thread` (`t-N`) with `parent` (`m-N`, a reply), and `to`, `cc`, the optional `bcc` and `attachments` (entries of `POST /api/attachments`, with `name` and `type`), `subject` (a new mail only), `body`, `key` (16 to 64 letters, digits or hyphens) `flags` (the warnings that the person saw), and the optional `draft` (`d-N`, a change of that draft in place: it must be a draft of `account` or `thread`, else a 400; a draft of an account that is not Gmail is ignored, and the press makes a new draft). The request hash includes `draft`. With the optional `version` (the `version` of `GET /api/drafts/{d-N}` that the person saw), a draft that changed after that is a 409 `{"error", "stale": true}` that writes nothing. In one transaction: the changeset of the author `person`, the `draft` action, its submit, the approval and the send mark. A new write is a 201 `{"write": "cs-N"}`. A second try with the same key and the same mail is a 200 with the same `cs-N`, and writes nothing. A 409 `{"error", "flags", "new_recipients"}` writes nothing: the warnings are not the warnings that the person saw (`flags` holds the new warnings, and `new_recipients` holds each address of the mail that gives the flag `new_recipient`), a new mail came into the thread, or the key belongs to another mail. A body that is not valid (a target that is not an ID of its kind too), or a mail that the submit denies, is a 400. |
| `POST /api/attachments` | The body is the bytes of one file, at most 4 MiB. Writes the file to the attachment folder of the data folder and gives a 201 `{"sha256", "size"}`. A larger body is a 413, an empty body a 400. Nothing deletes a file of the folder (`docs/specs/2026-11-24-send-content.md`, section 2). |
| `GET /api/write/{cs-N}` | The state of the write: `saving`, `waiting` (`draft`, `sending`, `leaves_at`), `review` (`reason`), `sent` or `stopped` (`reason`, `draft`, and with a draft `change`: `update` when the next press can change the draft in place, `new` when it makes a new draft (an account that is not Gmail), or null; `newer_mail: true` when only a newer mail in the thread of a reply stops the change, and `left`: `yes` when the draft went out all the same, for example from Gmail, and `maybe` when a send began and has no definite end. With `left`, a client must not offer the mail for a second send). A write that got no send in 24 hours after the press is `stopped`: the engine makes no send for it. One answer is one snapshot of the store. A changeset that is not a write is a 404. |
| `GET /api/drafts/{d-N}` | The content of a draft for the form of a change: `draft`, `account`, `thread` (null for a new mail), `to`, `cc`, `bcc`, `subject`, `body`, `attachments`, and `change`: how the next press of Send writes the draft, with the values and the checks of `change` in `GET /api/write/{cs}`. `send` is the state of the newest send of the draft, with the values of `GET /api/write/{cs}`, or null when the draft has no send. While Iris still saves the mail of the last press on Send, the state is `saving`, and `write` is the changeset to withdraw (`POST /api/changesets/{cs}/withdraw`). The content has the newest words of the mail: the words of that press while Iris saves them and after a stop before that, until the draft changes at the provider. `version` names these words: it changes with each change of the draft and with each new action on it. A draft that does not exist, of an account that Iris removes, or with content that Iris does not write is a 404. |
| `GET /api/threads/{t-N}/draft` | The draft of the thread that the person can use now: `thread`, `based_on` (the newest mail when Iris wrote it), `nudge` (true for a reminder that Iris prepared because a person is late on an ask, card R3-07), `to` (for a nudge, the address of the person that owes, else null), `items` (for a nudge, each late commitment `c-N` that it names, at most 10, else an empty list) and `body`. One nudge goes to one person and names each late commitment of that person in the thread (decision D8). On the brief, a nudge marks only its commitments as `ready`, not the other items of its thread. A draft is stale after a newer mail or a hostile mark. A nudge is also stale when its commitment is done, hidden, changed or not late. A stale draft is a 404. A thread with no draft is a 404. Nothing is sent. |
| `GET /api/threads/{t-N}/reply?since=` | The start values of a reply: `account`, `parent` (`id`, `from`, `date`, and `text` cut to 600 characters), `to`, `cc`, `all`, `subject`, `topic` (the subject of the parent), `conversation` and `earlier`. `conversation` is the newest 20 mails of the thread that a reply can answer, oldest first, with the parent last: `id`, `from`, `sender_kind`, `date` and `received` (as in a message summary), `to`, `you` (the mail has the label `SENT`), `hostile` (a hostile mark, a link check that waits, or a hostile sender), `text` (cut to 4,000 characters) and `cut`. `reading: true` is on a mail whose text is not here yet: do not name it in `seen` of `done` or `later`. A mail with an old date can come after newer ones. When it came after the mail `since`, `conversation` has it too, with `late: true` (the 100 of these that came last, but never a mail of the person, and none of the first copy of the mailbox). `since` of the answer is the mail that the person had when they last answered the conversation (Done or Later. Their own mail does not count, because they can write it in a program that does not show the late mail). With no answer, it is the first mail of the conversation, so the late mails show. A page gives it back as `since` when it reads again, so a late mail stays on the page. A page that opens sends no `since`. `earlier` is the count of the mails that `conversation` leaves out. The parent is the newest mail of the thread that is not spam, trash or a draft. If the person wrote it (it has the label `SENT`), the reply goes to its recipients. Otherwise it goes to its `Reply-To` addresses, or to its sender if it has none, also when its `From` is the address of the person. `all` is the other people of the parent for reply all: its `From`, `To` and `Cc` (only `Cc` for a mail of the person), each once, with no address of the account or of `to` (issue #455). A thread with no mail to reply to is a 409. A parent that Iris did not read yet (new content after a sync, before understanding, or a mail with no raw content) is a 409. A thread that does not exist is a 404. |
| `POST /api/threads/{t-N}/draft` | A draft of the reply in the voice of the person (R3-04 intent path, `iris_voice::draft`). Body `{"intent": "...", "parent": "m-N"}`; the intent can be empty, and `parent` is the mail that the form shows (409 before the call if the reply parent is another mail now). One model call through the budget of understanding, and one more call if the answer is not a valid draft (not a refusal). The draft is saved in `reply_draft` and comes back as `body`, with `based_on`, `samples`, `unknown_cost` and `overrun`. It writes nothing to Gmail. 404 for a thread that does not exist; 400 for an intent over 2,000 characters; 409 for a thread with hostile mail, with mail that understanding did not read, or that changed during the call; 503 with no model, no budget, or when the lock of understanding stays held for 60 seconds (a running understanding run stops before its next message, #279); 502 if the model fails. |

## Later

The person sets a thing of the brief aside until a day (card R6-41,
`docs/specs/2026-12-25-later-and-decisions.md`).

| Endpoint | Does |
|---|---|
| `POST /api/later` | Body `{"id", "until", "seen"}`. `seen` is optional, for a conversation or a sender. For a conversation it holds each mail that the person saw, as for `done` below. For a sender it holds `newest` of the gate or of the page of the sender. When another mail came since then, the answer is a 409, and nothing is written. `until` is a day (`YYYY-MM-DD`) after today in the time zone of the owner. The answer is the thing, with `record`: the number of this decision, for `POST /api/later/remove`. A second request with the same day changes nothing, and `record` is null: then there is nothing to take back. It is null for a commitment too, because its decision is in the ledger. A request with another day changes the day. |
| `POST /api/items/v-{n}/done` | Body `{"seen": ["m-101", "m-103"]}`: each mail of the conversation that the person saw. The person is done with the conversation until a new mail comes. It leaves the brief, and it is not in the lists of Later. The answer is `{"id", "done", "record"}`. `done` is true when this request set it aside, and `record` is the number of this decision. `done` is false and `record` is null when nothing changed: the same request again, or a conversation that is not in the brief. If the conversation has another mail of another person, also a mail with an old date, a mail of the conversation in the bin or a mail that Iris did not read yet, the answer is a 409, and nothing is written. So it is when the text of a mail is not here yet, also when `seen` names this mail. An ID that is no conversation, or a `seen` with an ID that is no message, is a 400. A conversation that does not exist is a 404. `POST /api/later/remove` takes it back. |
| `POST /api/later/remove` | Body `{"id"}`, with an optional `record`. Brings the thing back now, and gives `{"id"}`. With `record`, it takes back only this decision: when a later one hides the thing, the answer is a 409, and nothing changes. A `record` of another thing is a 400. A thing that is not away gives 200 with no change. For a commitment, the engine undoes its `defer` entries in one transaction. If a later change of the commitment stands, or an entry holds other items too, the answer is a 409 with the reason, and nothing changes. |
| `GET /api/later?limit=&after=` | `{"count", "things", "next"}`, the first day first. `limit` is 1 to 200, default 50. |

A thing is `{"id", "title", "until", "since"}`, and a commitment also has
`direction` (`you_owe` or `owed_to_you`). `since` is `null` for a
commitment with no `defer` entry in the ledger. The title can be text of a mail or of an
agent. It is data.

| ID | Thing | Something new that brings it back before the day |
|---|---|---|
| `v-` | A conversation of the section `conversations` | A new mail in its thread |
| `cs-` | A change that waits for the person | A new revision |
| `j-` | A job that asks a question, or whose agent stopped | A new event or a new session |
| `p-` | A sender at the stranger gate | A new mail from its address |
| `g-` | A matter that Iris proposes | None |
| `rp-` | A rule that Iris proposes: `rp-` and the `id` of the proposal in `/api/policy` | None |
| `w-` | A watch whose mail arrived | Another mail that matches |
| `c-` | A commitment. The engine calls the verb `defer`, or its undo | None |

The brief leaves out a thing that is away. The sections `conversations` and `gate`, the
counts and the pages leave it out in the engine. The client leaves out the IDs of `away`,
because `/api/changesets`, `/api/jobs`, `/api/matters`, `/api/policy` and `/api/watches`
still give each entry. These lists say it themselves too, for a client with no answer of the
brief: `/api/changesets`, `/api/jobs` and `/api/matters` have `away`, a map from the ID to
the day of each thing of their kind that is away. A watch, a proposal of `/api/policy` and
the notice of a job have `away`, the day. A thing that the person decides, or that ends, leaves Later. If the
person takes that decision back, the thing waits again and shows. A thing comes back at the
first read of its day. A commitment comes back with the next step of the engine, at most
about one minute after the start of the day: until then, Later has it. A
deadline does not move: a change that is away still expires.

An ID of another kind, or a day that is not after today, is a 400. A thing that is not
there is a 404. A thing that does not wait for the person now is a 409.

## Decisions

`GET /api/decisions?limit=&after=` gives what the person decided, newest first (card
R6-41): `{"decisions", "next"}`. `limit` is 1 to 200, default 50. A decision is `{"kind",
"decision", "id", "title", "entry", "rule", "at", "count", "until", "undone", "undo"}`:

| `kind` | `decision` | `undo` |
|---|---|---|
| `item` | The state verb: `close`, `decline`, `defer`, `correct`, `skip`, `mute` or `dismiss` | The undo of the ledger entry, while it can start |
| `sender` | `accept`, `decline`, `trust` or `reopen` | The reopen with the number of this decision, for the newest answer to the sender |
| `change` | `deny`, or `withdraw` of the person | For a `deny`: the reopen, while the change is the newest revision, is not withdrawn, is not a send and did not expire. `null` for a `withdraw` |
| `topic` | `accept` or `decline`: the answer to a matter that Iris or an agent proposed. `undone` when the person deleted the accepted one | The reopen, while the topic did not change since the answer and the proposal is still valid |
| `rule` | `accept` or `dismiss`: the answer to a rule that Iris proposed | For a `dismiss`: the reopen. For an `accept`: the remove of the rule, while the active policy has it and `policy.toml` is the active policy |
| `watch` | `close`: a removal in the web client. The tool `watch_remove` and `iris watch remove` leave no record | The restore, or `null` while 100 watches wait and this one would wait too |
| `later` | `later`, or `done` for a conversation that is done until a new mail comes. Then `until` is `null` | The remove from Later, while the thing is away |

- `undo` is `{"path", "body"}`: the POST that takes the decision back now. A `body` of
  `null` is a request with no body. `null` for the full field: there is no way back.
- `entry` is the ID of the ledger entry of an `item`, such as `l-7`. `rule` is the number of
  the rule that an `accept` made, while the active policy has it. Each stays when `undo` is
  `null`. Each is `null` for the other decisions.
- `undone` says that the person took the decision back. A watch that came back leaves the
  list. So does a "no" to a change, an answer to a topic and a dismissed rule.
- `count` is the count of the items of a verb, or of the denied or cancelled actions: 0 for
  a withdraw that cancelled none. 1 for the others.
- A withdraw from before migration 87 is in the list only if it cancelled an action: that
  action has its time.
- `POST /api/changesets/{id}/reopen` and `POST /api/matters/{id}/reopen` take
  `{"decision"}`, and `POST /api/policy/reopen` takes `{"id", "decision"}`. `decision` is the
  number of the decision, from `undo`. The answer is the changeset, the matter or the
  policy. A decision that does not stand, or that cannot go back, is a 409.
- `until` is the day of a `later` or a `defer`.
- `title` can be text of a mail or of an agent. It is data. It is `null` for hostile mail.
- An approval is not in the list. The ledger shows what it did.

## Stranger gate

The gate is the `strangers` section of the brief, by sender (specification
1, section 6.7). A `hide` or a `bundle` rule takes an item out of the
section, so a rule decides before the gate asks the person.

`GET /api/gate` and `GET /api/gate/declined` give one page of senders:
`{"count", "senders": [...], "next"}`. `count` is the count of all senders of
the list. Each sender is `{"id", "address", "name", "count", "latest",
"items"}`: `count` is the count of its items in the list, `latest` is the date
of the newest mail of these items (null when no such mail has a date), and
`items` holds its newest 3 items. An item has `ready` as in the brief (`["draft"]` when its thread has a
reply draft that the person can use now, issue 478). A gate item never has
`"summary"`. The newest sender comes first, by the time of its newest item: the
`latest.at` of a conversation, else the date of the origin message. `limit`
is 1 to 200, default 50. `after` is the `next` value of the page before of
the same list. Another `after` is a 400.

- `/api/gate`: each sender of the kind `stranger` (or with no kind yet) that
  the person did not decline or set aside ([Later](#later)), with its items of `strangers`. A conversation
  is under each of its strangers.
- `/api/gate/declined`: each declined sender, with its open commitments and
  active conversations that would wait at the gate. A conversation that has
  another stranger waits at the gate under that stranger, not here. These
  items are in no section of the brief.

| Endpoint | Does |
|---|---|
| `POST /api/senders/{id}/accept` | The kind becomes `person`, decided by the person. The engine never changes it. Its items go to their sections. A second accept is no change. |
| `POST /api/senders/{id}/decline` | The sender leaves the gate, and its items leave the brief. The engine keeps the kind, so a declined sender can become `hostile` or known. The decline applies only while the kind is `stranger`. |
| `POST /api/senders/{id}/reopen` | Removes the accept or the decline. The engine decides the kind again from the mail of now. |

There is no body. The answer is the sender row: `{"id", "address", "name",
"kind", "decided_by", "declined", "decision", "changed"}`. `changed` is false when the
sender had this answer already, for example from another window. The query
`?was=` is optional: the `answer` that the person saw (`waiting`, `accepted`,
`declined` or `trusted`). If the sender has another answer now, the answer is
a 409 and nothing is written, but not if the sender has the wanted answer
already. `decision` is the number of the newest answer to the sender, a `reopen`
too, or null. The query `?decision=` is optional: the number that the person saw.
It works as `was`, and it also refuses when another window took the answer back and
gave the same one again. Accept and decline apply only to a
sender whose kind is `stranger` (or no kind yet) and whose mail of now gives
`stranger` too. For another sender, the answer is a 409 and nothing is
written. A `p-` ID that no sender has, or another answer, is a 404.

`GET /api/senders/{id}` gives one sender for its page, also when it is on no
list: the sender row, and `{"answer", "away", "known_as", "count", "first",
"mails", "newest", "items", "letters"}`. `answer` is `waiting` (at the gate now), `accepted`,
`declined` or `trusted` (`reopen` takes these three back), or null when the
person has nothing to answer. `away` is `{"until", "record"}` while the
person set the sender aside ([Later](#later)), or null: the day, and the number of
the decision for `POST /api/later/remove`. `known_as` is the
address of a known person with the same name, or null. `count` and `first`
are the count and the first date of the mail that came from the address and
is in the mailbox. `mails` has the IDs of its newest 5 mails, oldest first. `newest` is the mail that came last (`m-12`),
also one that Iris did not read yet: `seen` of `POST /api/later` names it. Each sender
of `/api/gate` has `newest` and `decision` too. `newest` is null when no mail came from the address.
`items` has the newest 3 items that this mail made, that no rule hides or
bundles and that are not from hostile mail. `letters` has the same for its
newest 4 items to read (`feed`), also those that a rule bundles. A `p-` ID that no sender has is a 404.

### Release a message from quarantine

| Endpoint | Does |
|---|---|
| `POST /api/messages/{id}/release` | Releases each mark `dmarc`, `spoof` and `link` that the message has now (issues 369, 373 and 374). Iris reads the message again without these marks. The marks `spam` and `phishing` and a `hostile` sender stay. |
| `POST /api/messages/{id}/unrelease` | Ends the release. The released marks are back in `hostile` at once. Iris then reads the message again as hostile mail: its items go, and its conversation changes. |

There is no body. The answer is the message, as `GET /api/messages/{id}`
gives it. The column `hostile` changes when the engine reads the message
again, so `released` shows the release at once. A 409 with no write comes
for a message that is gone, that has no mark to release, or that has no
release to end. A release also gives a 409 while Iris did not read the
current content yet, because its marks can be from old content. An `m-` ID that no message has is a 404. New content of the message
ends its release.

An accept makes the domain of the sender known, and a reopen of an accept
can make it unknown. So the engine decides the near copies of the domain
again (specification 1, section 6.7). In the same transaction, it deletes
the items from the mail of each sender that becomes `hostile` or stops being
`hostile`, and marks that mail for understanding again. The understanding
worker runs the model later.

## Errors

An error is `{"error": "<reason>"}`:

| Status | Cause |
|---|---|
| 400 | The search text, an ID, a filter or a request body is not valid. |
| 401 | The request has no `Authorization: Bearer` token of the sign-in, or a wrong one. |
| 403 | The `Host` is not the bound address, the `Origin` is another origin, or the sign-in code is not valid, was used or ended. |
| 405 | The code exchange was not a `POST`. |
| 404 | No object has the ID, or the path is not an endpoint. |
| 409 | A gate answer is for a sender that is not at the gate now: its kind is not `stranger`, or a rule took its items out. A policy change cannot apply: the policy or the file changed after the person saw it, the file is not valid, or the rule does not exist. Read the policy again. A review decision cannot apply: read the changeset again. |
| 500 | The store failed. |

## Sign-in

The API follows specification 2, section 8.6. At each start, `Auth::new(addr)`
makes a random web secret of 32 bytes and a one-time code. `iris serve`
prints the sign-in address `http://<addr>/#code=<code>`. `Auth::sign_in()`
makes one more code, for 2 minutes (`CODE_LIFE`). At most 8 codes wait
(`CODES_MAX`): a new code ends the oldest code of `sign_in`. `iris open`
gets such a code through the engine socket.

1. The client page reads the code from the fragment of the address. The
   browser does not send a fragment to a server.
2. The client sends `POST /api/session` with `{"code": "<code>"}`. The answer
   is `{"token": "<secret>"}`, one time only. A wrong, used or ended code gives 403.
3. The client keeps the token in the storage of its origin (for example
   `sessionStorage`), and sends `Authorization: Bearer <token>` with each
   request. A request without it gives 401.

The API does not use a cookie. A browser sends a cookie to each port of a host,
so a server of another OS user on another loopback port could get it. Storage
belongs to one origin, with its port. A download of `/raw` or of a file needs the header
too: fetch it, then save the blob. For a new code, run `iris open`.

## Sign in to a mailbox

These calls add an account, or sign in to it again
(`docs/specs/2026-12-27-sign-in-from-the-page.md`). The engine answers them
(`crates/iris/src/sign_in.rs`), and they need the token as each other call. No
answer holds a token, a password or the client secret.

| Endpoint | Does |
|---|---|
| `POST /api/sign-ins` | Starts a sign-in. The body has one of these forms: `{"provider": "gmail", "client", "write"}`, where `client` is the text of the client file; `{"provider": "outlook", "client_id", "tenant"}`; `{"account", "write"}` for an account that is there; `{"again"}` with the ID of a sign-in that failed. `write` and `tenant` can be absent. The answer is `{"id", "url", "ends"}`: open `url` in a browser. The list has at most 8 sign-ins, each for 1 hour, in memory only. A second start for the same account and access gives the sign-in that waits. |
| `GET /api/sign-ins/{id}` | `{"state", "provider", "account", "address", "testing", "why"}`. `state` is `waits`, `checks`, `done` or `failed`. `account` is the row ID when it is known: also that of the account that has the address already. `testing` is true when Google ends the sign-in after 7 days. 404 for a sign-in that ended. |
| `POST /api/sign-ins/{id}/answer` | Body `{"address"}`: the address of a browser that cannot reach Iris. The answer is that of the `GET`, after the check. |
| `POST /api/sign-ins/{id}/cancel` | Ends a sign-in that waits. |
| `POST /api/accounts/imap` | Body `{"address", "host", "port", "user", "password"}`. `port` (993) and `user` (the address) can be absent. Signs in one time, then saves the account. Gives `{"account", "address"}`. |
| `POST /api/accounts/{id}/password` | Body `{"password"}`: a new password for an IMAP account. The answer is that of the call above. |

A refusal of these calls is `{"error", "account"}`. `account` is the account that
has the address already, or null.

`GET /oauth/callback` is the redirect of the provider. It is outside `/api` and
needs no token: its proof is the OAuth `state`, which works one time. It answers
with a page that has no script.

## Bound address only

The API refuses each request whose `Host` is not the bound address (for
`127.0.0.1:4800`: `127.0.0.1:4800` or `localhost:4800`), and each request
with an `Origin` that is not `http://` and the same `Host`. So a web page on
another site cannot read the API through DNS rebinding. A request with no
`Origin` header is allowed. Each answer, also a refusal, has
`X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.

A dev server of the client must forward `/api` with the `Host` and the
`Origin` of the engine (in Vite: `changeOrigin: true`, and set `Origin` to the
target in `headers`).

## Ask

A question of the person about their mail (card R5-09). The engine searches
the mail for the words of the question, gives the best 12 messages to the
model as data, and answers with the messages that the answer comes from.

| Endpoint | Does |
|---|---|
| `POST /api/ask` | Body `{"question"}`, 1 to 500 characters. The answer is `{"answer", "sources", "read", "cost_micro_usd"}`. |

| Field | Content |
|---|---|
| `answer` | The answer, or `null` when the mail does not answer the question. The model gives the answer as claims, each with the numbers of its messages. A claim is one fact, in one or more sentences. One or more marks `[n]` come before the end mark of its last sentence, and name the sources of all of its text. The engine drops a claim with a number that names no message of the data. The text of a claim has no other mark. |
| `sources` | `{"n", "quote", "message", "stranger"}` for each source, in the order of `n` from 1. `message` is a message summary. `quote` is words of the message that support the answer, or `null`. The engine checks that the message has the words. `stranger` is `true` if the sender is a stranger (a sender with no row or the kind `stranger`): its text can try to mislead the answer, so the view marks the source (issue 255). |
| `read` | The count of messages that the model read. 0 means that no message matched, and no model call went out. |
| `cost_micro_usd` | The cost of the call, or `null` with no call or for a local model. |

The search leaves out gone mail, hostile mail, the mail of a hostile sender,
SPAM and TRASH. After the call, the engine checks each source again: against
these rules, and for a change of the date, sender, subject or text that the
model saw. A claim with a source that fails the check goes. The call
takes from the one model budget (see
`docs/specs/2026-11-16-cost-control.md`) and holds the run lock. With no
model, with a budget that cannot pay the worst case of the call, or while a
run of understanding holds the lock, the answer is a 503. A failed
model call, or a model answer that is not valid, is a 502. The text of the
answer is data: show it as text, never as markup.

## Watches

A watch is a search text (specification 1, section 5.6) that gives one notice
when a new mail matches (card R5-07, `docs/specs/2026-11-16-watch.md`).

| Route | Effect |
|---|---|
| `POST /api/watches` | Body `{"text"}`. Adds a watch and gives it with the status 201. When a watch waits for the same search already, it gives that one. An empty text, a text over 500 characters, a text that is not a valid search, or a 101st watch that waits is a 400. |
| `POST /api/watches/{id}/remove?mail=` | Removes the watch (`w-3`) and gives `{"removed", "ended"}`. `mail` is the mail of the watch that the person saw (`m-90`). With it, the person is done with this mail: each other watch that has it and the notice of a rule about it end in the same step, also when the mail is hostile now and the watch waits. `ended` has the ID of each one, with this watch. Without `mail`, the person stops the search, and only this watch ends, also when its mail came. When the watch has another mail now, it is a 409, because the person did not see that one. A watch that is not there is a 404. An ID that is not a `w-` ID is a 400. |
| `POST /api/watches/{id}/restore` | Brings back a watch that the person removed, and gives `{"restored"}`. What ended in the same step comes back too. A watch that waited waits again, and also finds the mail that came after its start. A watch that is not removed stays as it is. A watch that never was is a 404. When 100 watches wait, a 409. |
| `POST /api/notices/{id}/done` | Marks the notice (`n-3`) done and gives `{"done", "changed", "ended"}`. Each watch that has the mail of the notice ends in the same step. `ended` has the ID of each one, with this notice. A notice that is done already gives 200 with `changed` false: this call did nothing, so there is nothing to take back. A notice that is not there is a 404. An ID that is not an `n-` ID is a 400. |

Only a message that the mirror gets after the watch can match. It must also
have its clean text, no hostile mark, no hostile sender, no label `SENT` or
`DRAFT`, and a date at most 1 hour before the watch. The engine checks each
minute. Each watch matches one time only.
