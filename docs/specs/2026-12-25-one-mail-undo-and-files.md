# Spec: undo for one mail of a change, and the files of a mail

- Date: 2026-12-25
- Card: R6-42
- Status: Agreed

## Problem

The new look (`docs/specs/2026-12-25-new-look.md`) shows a change as a page
with each of its mails. The person wants to take back one mail of the change.
Today `POST /api/ledger/{id}/undo` takes back the full entry only.

A mail can have files. The API gives the clean text of a mail and its raw
source. It gives no list of the files, and no way to open one file.

## Goal

1. The person takes back one or more mails of a ledger entry. The other mails
   of the entry keep their undo.
2. The person sees the files of a mail, and downloads one file.

## Not in scope

- A screen. The cards R6-26 and R6-39 use these endpoints.
- The undo of one item of a state entry, and of a part of a draft change. Each
  has one item or one draft in practice.
- A preview of a file in the browser. A file is a download only.
- A read of a file by an agent.

## Design

### 1. The part of an undo

An undo stays an ordinary changeset of the person (specification 2, section 7.4).
A part undo names the mails that it takes back, in the new table
`ledger_undo_part(action_id, message_id)`. An undo with no row in the table is a
whole undo, as today. The target of the action stays the entry
(`{"ledger": ["l-N"]}`), and `resolved.messages` holds only the mails of the
part. The hash of the approval covers `resolved`. So the open model and its
version do not change.

The part of step 2 of the undo of a `trash` is the part of step 1.

**Back.** A mail of an entry is *back* when the newest change of the mail in the
chain of undos of the entry is an undo of the entry (not an undo of that undo).
The chain has only step 1 links, because step 2 only moves the mail out of the
inbox. Each step of the chain reverses the step before it, and a row with `done`
is a change that the provider confirmed. So the newest row with `done` decides:
an odd number of steps from the entry is back. If the trash had taken the mail
from outside the inbox, the mail is back only after an `applied` step 2 that has
the mail. So a failed step 2 keeps the mail undoable.

One view, `ledger_message_back`, holds this rule. Each reader uses the view: the
apply, `ledger_can_undo`, the end of an undo, and the API.

**Rules.**

| Rule | Where |
|---|---|
| An undo never changes a mail that is back. The apply counts it as unchanged. | The page query of `iris_apply::apply` |
| Two open undos of one entry have no mail in common. A whole undo has each mail, so it is alone. | The trigger `ledger_undo_insert` |
| A part names only mails that the entry changed (`done`), and only for an entry of a mailbox verb. Its rows exist before the link, and do not change after it. | The triggers `ledger_undo_insert` and `ledger_undo_part_*` |
| An entry becomes `undone` after a whole undo as today. After a part undo, it becomes `undone` when each mail that it changed, and that is not gone, is back, and no other undo of it is open. `undone_by` is then the entry of step 1 of the last part. | The end of an undo in `iris-apply` |
| `can_undo` is true only if one or more mails are not back. | The view `ledger_can_undo` |

All other rules of section 7.4 stay: the mails that changed after the entry stay
as they are, the mode `observe` does not hold an undo, an undo does not expire,
and the undo of an undo is a new action.

Two part undos of one entry can be open at the same time. So the person can take
back three mails with three presses, also while the account is offline.

### 2. The API of the undo

`POST /api/ledger/{id}/undo` takes an optional body `{"messages": ["m-4"]}`, with
1 to 200 IDs. No body, or `{}`, is the whole undo, as today. The answer is the
entry.

For each mail of the body, in one transaction with the write:

| State of the mail | Result |
|---|---|
| Not back, no open undo has it | It goes into the new part undo |
| Back, or an open undo has it | Nothing to do for this mail |
| The entry did not change it | 409, and nothing is written |
| Gone | 409, and nothing is written |

If there is nothing to do for each mail, the answer is 200 with the entry, and
nothing is written. So a second press, and a retry after a lost response, give
the same answer as the first one. This is true also when the entry is `undone`.
An empty list, `null`, an unknown field and a text that is not a message ID are a
400: they never become a whole undo.

The entry of `GET /api/ledger` gets `returned`: the number of its mails that are
back. `tried` of a part undo counts the mails of the part.

`GET /api/ledger/{id}/messages?limit=&after=` gives the mails of the entry, a page
at a time: `{"messages": [...], "next"}`. Each one is a message summary with
`gone`, as in `GET /api/messages`, and:

- `state`: `changed` (the change stands), `returning` (an open undo has it),
  `back`, `unchanged` (Iris did not change it) or `unknown` (Iris could not
  confirm the change).
- `can_undo`: true when a part undo of this mail can start now.

### 3. The files of a mail

`GET /api/messages/{id}/files` gives
`{"files": [{"index", "name", "type", "size"}], "cut", "blocked"}`.

- The files come from the raw message in the content folder of the store. The
  mirror keeps each raw message there. If the file is not there (the first sync
  did not fetch it yet, or the cleanup deleted it), the answer is a 409 that
  says so. Iris does not call the provider for a file.
- `index` is the place of the part in the list, from 0. The raw message of a mail
  does not change, except for a draft.
- A part is a file when it has a file name, when its disposition is `attachment`,
  or when it is an attached message. Each other leaf part is a file if it is not
  text, not a picture and not a calendar version of the body. So a picture of
  the body with no file name is not in the list, and one with a file name is.
- An attached message is one file (`.eml`). Its own files are not in the list.
- All versions of a `multipart/alternative` count, because a file in a version
  that the clean text does not use is still a file of the mail.
- `size` is the decoded size in bytes.
- `cut` is true when a limit of `iris-clean` stopped the list (500 parts, 8
  levels, 1 MiB of MIME fields).
- `blocked` is the reason why Iris does not give the files, or null.

`GET /api/messages/{id}/files/{index}` gives the bytes of one file.

- The headers are always `Content-Disposition: attachment`,
  `Content-Type: application/octet-stream`, `X-Content-Type-Options: nosniff` and
  `Content-Length`. The type that the mail names is only in the list.
- Mail with a hostile mark, mail whose link check waits, mail with the label
  `SPAM` and mail of a hostile sender give a 409 with the reason. After the
  person releases the mark or trusts the sender, the file opens.
- The download reads the raw file again in parts of 64 KiB and decodes each part.
  It holds no full file.
- Only the parse needs the full raw message in memory, because `mail-parser` reads
  one slice. One parse runs at a time in the process, and the memory is free
  before the first byte goes out. A raw message larger than 150 MiB (the limit
  of the largest provider) is a 409.
- The guard of the API applies: the bound address, the origin and the token.

**The file name.** `iris_clean` cleans the name one time. The list and the header
use the same clean name:

1. Take the text after the last `/` or `\`.
2. Drop control characters, and characters that change the direction of text or
   that a person does not see.
3. Replace each of `< > : " | ? *` with `_`.
4. Drop dots and spaces at the start and at the end.
5. Keep at most 200 bytes, and keep the end of the name after its last dot.
6. An empty result becomes `file-<index + 1>`, with an extension for a known type.
7. A device name of Windows (`CON`, `NUL`, `COM1` and others) gets a `_` in front.

The header has `filename*` (RFC 8187, UTF-8, with percent signs) and a `filename`
with ASCII only.

## Options not chosen

- A list of messages in `targets`: it changes the open model, needs a new minor
  version, and each reader of `targets` must learn it.
- A column `back` in `ledger_message`: a second truth that each write of `done` must
  keep correct. The view reads the rows that exist.
- One open undo of an entry, as today: the second press gives a 409 until the
  engine applied the first undo.
- An own MIME parser that reads a stream: `mail-parser` is the library of the
  product (decision D3), and a second parser can see other parts than the
  clean text sees. `mail-parser` has no stream API.
- `memmap2` for the parse: one more dependency and unsafe code. A damaged disk
  read then stops the engine with a signal. The parse is short.
- The type of the mail in `Content-Type`: a browser can act on it. The client has
  the type in the list.
- The files in `GET /api/messages/{id}`: each read of a mail would parse the raw file.

## Failure list

Supported input: the raw bytes of one RFC 5322 message, and the bodies of section 2.
For all other input, the safe result is a 4xx answer with no write, or a list with
`cut`. Nothing writes to the disk.

| Input or event | Result | Test |
|---|---|---|
| Two presses for the same mail, in two tabs | One undo. The second answer is the entry | `a_second_part_undo_of_a_mail_writes_nothing` |
| Part undos of two mails at the same time | Both apply. The entry becomes `undone` after the last one | `open_parts_have_no_mail_in_common` |
| A whole undo while a part is open, or a part while a whole undo is open | The whole undo is a 409. The part has nothing to do for a mail of the whole undo | The same test |
| The person archives a mail again after it came back, then undoes the rest | The mail stays archived | `a_whole_undo_leaves_a_mail_that_is_back` |
| The undo of a part undo (the mail is archived again) | The mail is not back, and the person can take it back again | `the_undo_of_a_part_makes_the_mail_undoable` |
| Step 2 of a part undo of a `trash` fails | The mail is not back. A new part undo archives it | `a_failed_second_step_keeps_the_mail_undoable` |
| Any order of part undos, whole undos and undos of undos | `back`, `returned` and the state of the entry agree with a model of the mailbox | A property test |
| Broken MIME: no end boundary, wrong base64, cut bytes, deep nesting | A list with `cut` or a shorter file. No panic, and the size in the list is the number of bytes of the download | A property test on changed messages |
| A file name with a path, control characters, text direction marks, quotes or 10,000 characters | The clean name of section 3 | A property test on the name and on the header |
| An index that is not in the list | 404 | `files.rs` |
| The raw file is not there, or is too large | 409 with the reason | `files.rs` |
| The raw file changes or goes during a download | The open file stays readable, because the store replaces a file only with a rename | `files.rs` |
| A read error in the middle of a download | The answer ends early. `Content-Length` shows it to the browser | None: no test can make the error on both systems |

## Impact

`crates/iris-store` (one migration), `crates/iris-changeset`, `crates/iris-apply`,
`crates/iris-clean`, `crates/iris-api`, the README of the API, specification 2
section 7.4, `client/src/api.ts` and `client/dev/fixtures.ts`. No screen changes.

## Assumptions

- The store keeps the raw bytes of each fetched message. Evidence:
  specification 1, section 5.3, and `iris_sync` (`content_writer`).
- An undo changes only mails that its entry changed. Evidence: the query in step 2
  of `iris_apply::apply`, and the test `an_undo_in_any_order_changes_only_a_free_message`.
- The engine applies each approved action of an account in the order of its ID, one
  at a time. Two applies are not a risk: `apply.lock` holds the second one.
- A decode of quoted-printable in parts gives the same bytes as a decode of the whole.
  Evidence: the test `qp_chunks_stay_bounded_and_decode_as_the_whole`, and limit #90.

## External writes

The apply of a part undo makes the calls of an ordinary undo (`batchModify`,
`messages.untrash`), with the ledger and the recovery of specification 2, sections 7.2
and 7.3:

- Success: the mail has `done`, and it is back.
- A definite rejection: the undo is `failed`, and the mail is not back. The person
  can take it back again.
- An unknown result: the recovery reads the mail and never repeats the call. It sets
  `done` or lists the mail as `unknown`. An `unknown` mail is not back. A new part undo
  reads the labels first, and changes only what is left.
- Retry: a press again is a new undo of only the mails that are not back.

The files make no external write.

## Open questions

None.

## Acceptance criteria

- One mail of an archive of three comes back at the fake Gmail, the other two stay
  archived, and the entry keeps its undo. Red if the undo takes the whole entry.
- After three part undos the entry is `undone`. Red if it stays `applied`.
- The same press two times writes one changeset. Red if it writes two.
- A 25 MB file downloads with the same SHA-256, and the reader of the download holds
  at most 256 KiB. Red if the download holds the file.
- A hostile mail gives no byte of a file. Red if the status is not 409.

## Verify

```bash
cargo test -p iris-store -p iris-changeset -p iris-apply -p iris-clean -p iris-api
```

## Rollout

The migration adds one table and one view, and makes one trigger and one view again.
An older client sends no body, and gets the whole undo as before.

## Risks

- The view reads the undo chain for each mail of an entry. A chain has few entries,
  and an entry with no undo ends after one lookup in an index.
- Rollback: an older program does not open a newer store, as for each migration.

## Plan

1. R6-42, PR 1: this spec.
2. R6-42, PR 2: undo for a part of an entry (sections 1 and 2).
3. R6-42, PR 3: the files of a mail (section 3).

## Spec checks

- [x] Each assumption holds with a second tab: the check and the write of a part undo
  are in one write transaction, and the trigger refuses two undos of one mail.
- [x] Each assumption holds when an outcome is unknown: only `done` makes a mail back.
- [x] Each dropped mechanism was dropped for a reason: "one open undo of an entry"
  protects each mail from two undos. The new rule protects the same thing for each mail.
- [x] The no-op of a second press is not check-then-act, because the transaction is one.
- [x] Each property has a test in the failure list.
- [x] The hardest problem is when a mail is back after a chain of undos and a failed step 2.
- [x] Each acceptance criterion can go red.
- [x] The failure list names the safe result for all other input.
