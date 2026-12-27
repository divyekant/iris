# Spec: undo for one mail of a change, and the files of a mail

- Date: 2026-12-25
- Card: R6-42
- Status: Built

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
from outside the inbox, the mail needs a later step 2 too. Step 2 counts for the
mail only with evidence that the mail is out of the inbox and out of the trash
(issue 1251): the step 2 entry has the mail with `done`, or step 2 read the mail at
the provider with no `INBOX` and no `TRASH`. A mail in the trash has no `INBOX` too,
so no `INBOX` alone is not evidence. "In place" means that the two steps of the undo
have nothing to change on the mail. So a mail that the person moved to spam or to a
folder of Outlook between the steps counts as back: the move of the person stays, and
a new undo changes nothing on that mail. An entry that waits for it never ends.
The table
`ledger_undo_in_place(action_id, message_id)` holds each such read. The claim of
step 2 writes it, and the recovery of a stopped step 2 writes it too. If the
recovery finds a mail of a started call in the trash, the result is unknown.
If a later change of a different action stands on the mail, step 2 does not change
the mail, but it reads it. So a mail that the other action marked as read is still
in the inbox and is not back. A mail that the other action put in the trash again
is not back. A mail that the other action archived is back. So a step 2 that fails after it archived one of two
mails gives back the first mail, and the second mail stays undoable. If Gmail did
archive the second mail (an unknown result), the next undo finds no `INBOX` and no
`TRASH` on it,
its step 2 saves that read, and the mail is back.

Migration 83 writes the rows for each older step 2 that is `applied`, and for each
mail that a recovery listed as `skipped`. The old state alone is not evidence,
because the old step 2 also ended `applied` for a mail that it skipped or that it
read in the trash. So the migration writes a row only if the mirror has the mail
with no `INBOX` and no `TRASH`: these labels are the last read at the provider.

An older whole undo could make its entry `undone` with a mail that is not back.
Migration 83 gives such an entry its state before the undo again, so the person can
undo it. It does this only if the undo was not taken back, and the mirror has such a
mail in the trash, or in the inbox after a skip that the ledger shows. A mail in the
inbox with no skip is there because the person moved it later: that move stays. Each
undo of the entry counts, not only the last one. This is the only step back of a
ledger state. The entries of the undo stay. The migration does not doubt a step 2
row with `done`: the ledger has no sign that tells a wrong `done` from a mail that
the person put in the trash after the undo. A wrong one needs a stop of the engine in
the call and a trash in Gmail before the next start. The mail is then in the trash
of the person, by an act of the person.

One view, `ledger_message_back`, holds this rule. Each reader uses the view: the
apply, `ledger_can_undo`, the end of an undo, and the API.

**Rules.**

| Rule | Where |
|---|---|
| An undo never changes a mail that is back. The apply counts it as unchanged. | The page query of `iris_apply::apply` |
| Two open undos of one entry have no mail in common. An undo of the entry while part undos are open is a part undo of the rest: each mail that is not back and that no open undo has. A whole undo has each mail, so it is alone. | `iris_apply::undo` and the trigger `ledger_undo_insert` |
| A part names only mails that the entry changed (`done`), and only for an entry of a mailbox verb. Its rows exist before the link, and do not change after it. | The triggers `ledger_undo_insert` and `ledger_undo_part_*` |
| An entry that never had a part undo becomes `undone` after a whole undo as today, except if a mail came out of the trash and step 2 left it in the inbox: then the entry keeps its undo. A later undo that finds this mail in place ends the undo, also if it changes nothing. An entry that had a part undo becomes `undone` after a part undo or a whole undo only when each mail that it changed, and that is not gone, is back, and no other undo of it is open. So a mail that the whole undo skipped keeps its undo. `undone_by` is then the entry of step 1 of the last undo. | The end of an undo in `iris-apply` |
| For an entry of a mailbox verb, `can_undo` is true only if one or more mails are not back and are in no open undo. So `can_undo` and `undo_open` can both be true. The rules of a state entry and of a draft change do not change: they have no mail in the ledger. | The view `ledger_can_undo` |

An `undone` entry stays `undone`, as today. If the person undoes the last part undo,
its mail is not back, and the page shows it as `changed` with `can_undo` false. The
way back is the undo of the newest entry (the undo of the part undo), which is an
ordinary entry with its own undo. No row leaves the state `undone`.

An entry with no part undo keeps the rule of today, because the state `undone` also
feeds the measures and the refusal of a proposed rule. A strict rule for each entry
would leave an entry open forever after the person moved one of its mails in Gmail.

All other rules of section 7.4 stay: the mails that changed after the entry stay
as they are, the mode `observe` does not hold an undo, an undo does not expire,
and the undo of an undo is a new action.

Two part undos of one entry can be open at the same time. So the person can take
back three mails with three presses, also while the account is offline.

### 2. The API of the undo

`POST /api/ledger/{id}/undo` takes an optional body `{"messages": ["m-4"]}`, with
1 to 200 IDs. No body, or `{}`, is the undo of the entry, as today. The answer is the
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
`{"version", "files": [{"index", "name", "type", "size"}], "cut", "blocked"}`.

- The files come from the raw message in the content folder of the store. The
  mirror keeps each raw message there. If the file is not there (the first sync
  did not fetch it yet, or the cleanup deleted it), the answer is a 409 that
  says so. Iris does not call the provider for a file.
- `index` is the place of the part in the list, from 0. It has a meaning only for
  the content that the list comes from, because the content of a draft can change.
- `version` is the SHA-256 of that content (`message.content_sha256`).
- A part is a file when it has a file name, when its disposition is `attachment`,
  or when it is an attached message. Each other leaf part is a file if it is not
  text, not a picture and not a calendar version of the body. So a picture of
  the body with no file name is not in the list, and one with a file name is.
- An attached message is one file (`.eml`). Its own files are not in the list.
- All versions of a `multipart/alternative` count, because a file in a version
  that the clean text does not use is still a file of the mail.
- `size` is the decoded size in bytes.
- `cut` is true when a limit of `iris-clean` stopped the list (500 parts, 8
  levels, 1 MiB of MIME fields, 8 MiB of outline).
- `blocked` is the reason why Iris does not give the files, or null.

`GET /api/messages/{id}/files/{index}?version=<version>` gives the bytes of one file.

- `version` is necessary. No `version`, or a text that is not a SHA-256, is a 400.
  If the mail has other content now, the answer is a 409, and the client reads the
  list again. The engine reads the content hash one time, and opens the file of that
  hash. So the person never gets another file than the one in the list.
- The headers are always `Content-Disposition: attachment`,
  `Content-Type: application/octet-stream`, `X-Content-Type-Options: nosniff` and
  `Content-Length`. The type that the mail names is only in the list.
- Mail with a hostile mark, mail whose link check waits, mail with the label
  `SPAM` and mail of a hostile sender give a 409 with the reason. After the
  person releases the mark or trusts the sender, the file opens.
- The download reads the raw file again in parts of 64 KiB and decodes each part.
  It holds no full file.
- The parse has a fixed bound, see "The outline" below.
- The guard of the API applies: the bound address, the origin and the token.

**The outline.** `mail-parser` reads one slice. A raw mail of 35 MB in memory breaks
the memory limit of specification 1 (50 MB for the program). So `iris-clean` reads
the raw file as a stream and makes an outline: the same bytes, without the middle of
each long base64 run.

- A run is a sequence of bytes of `A-Z a-z 0-9 + / =`, CR and LF, with no empty line.
  The outline keeps the first 4 KiB and the last 4 KiB of each run. A run starts at the
  start of a line. So each byte of a MIME field and of a boundary stays, and the limits of
  the MIME fields are the same as for the full message.
- A run holds no structure. A boundary line starts with `--`, a header has a `:`, a
  folded line starts with a space or a tab, and an empty line ends the run. So
  `mail-parser` finds the same parts in the outline as in the full message.
- The outline keeps a list of the dropped ranges, and maps each part to its range in
  the raw file. The size and the download read this range of the raw file.
- The outline has at most 8 MiB, the limit that understanding uses for a raw message.
  A larger outline (a large file that is not base64) stops there, `cut` is true, and
  a part that reaches the end of the outline is not in the list.
- One parse runs at a time in the process. Its memory is free before the first byte
  of the answer goes out. The peak is the outline and the part table of
  `mail-parser` (at most 1 MiB of MIME fields, `iris_clean::MIME_FIELD_LIMIT`).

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
- The full raw message in memory for the parse: 35 MB for a file of 25 MB.
- `memmap2` for the parse: one more dependency and unsafe code. The pages of the map
  count as memory of the program, and a damaged disk read stops the engine with a signal.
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
| A whole undo while a part is open, or a part while a whole undo is open | The undo of the entry takes the rest, or is a 409 if no mail is left. The part has nothing to do for a mail of the whole undo | The same test |
| The person archives a mail again after it came back, then undoes the rest | The mail stays archived | `a_whole_undo_leaves_a_mail_that_is_back` |
| A part undo gives back A. A later action changes B. A whole undo gives back C and skips B. Then the person undoes the later action | The entry stays `applied`, and B can come back | `a_whole_undo_after_a_part_keeps_a_skipped_mail_undoable` |
| The undo of a part undo (the mail is archived again) | The mail is not back, and the person can take it back again | `the_undo_of_a_part_makes_the_mail_undoable` |
| Step 2 of a part undo of a `trash` fails after some of its mails | A mail with `done` in step 2 is back. Each other mail is not back, and a new part undo archives it | `a_failed_second_step_keeps_the_mail_undoable` |
| A different action changes the mail between the two steps of the undo of a `trash` | The mail is back only if step 2 read it out of the inbox and out of the trash. Else the entry keeps its undo | `a_skipped_second_step_does_not_count_the_mail_as_back` |
| An older undo made its entry `undone` with a skipped mail in the inbox, or with a mail in the trash | Migration 83 makes the entry undoable again | `an_old_undo_that_ended_too_early_can_go_on` |
| The engine stops in step 2 of the undo of a `trash`, and the mail goes to the trash again | The recovery does not count the mail as back, and the entry keeps its undo | `a_recovered_second_step_does_not_count_a_mail_in_the_trash_as_back` |
| The undo of the last part undo of an `undone` entry | The entry stays `undone`. The new entry has the undo | `an_undone_entry_stays_undone` |
| Any order of part undos, whole undos and undos of undos | `back`, `returned` and the state of the entry agree with a model of the mailbox | A property test |
| Broken MIME: no end boundary, wrong base64, cut bytes, deep nesting | A list with `cut` or a shorter file. No panic, and the size in the list is the number of bytes of the download | A property test on changed messages |
| A file name with a path, control characters, text direction marks, quotes or 10,000 characters | The clean name of section 3 | A property test on the name and on the header |
| An index that is not in the list | 404 | `files.rs` |
| The draft changes in another tab between the list and the download | 409, and no byte of a file | `files.rs` |
| The raw file is not there | 409 with the reason | `files.rs` |
| A mail with 25 MB of base64, on many lines or on one line | The outline is smaller than 64 KiB, and the list is the list of the full parse | A property test: the parts of the outline are the parts of the full message, for generated and changed messages |
| A mail with more than 8 MiB that is not base64 | `cut` is true, and the files before the limit are in the list | `files.rs` |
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
- A 25 MB file downloads with the same SHA-256, and its outline is smaller
  than 64 KiB. Red if the list or the download holds the file.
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
