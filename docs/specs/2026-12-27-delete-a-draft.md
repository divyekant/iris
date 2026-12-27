# Spec: delete a draft from Iris

- Date: 2026-12-27
- Card: none (limit issues #1287 and #1094)
- Status: Draft

## Problem

The person opens a draft that Iris made (`write/d-N`) and does not want it any
more. "Discard" removes only the words in the browser. The draft stays in the
mailbox, and the person must delete it in the mail program (issue #1287).

Iris also keeps the attachment files of a draft that is gone at the provider.
Nothing tells the attachment cleanup that the draft is gone (issue #1094).

## Goal

1. The person deletes a draft of Iris from its page, and can take it back.
2. The attachment cleanup deletes the files in a draft that is gone.

## Not in scope

- A permanent delete. Specification 2, section 4, has no verb for it, and this
  stays. `drafts.delete` of Gmail deletes at once and for good, so Iris does not
  use it.
- A draft that Iris did not make. Iris shows it as a mail. It has no `d-N`.
- A delete by an agent or by a rule. An agent already has the verb `trash` for
  a mail (`m-N`), with its rules. This spec adds no verb and no target.
- A file that a change removed from a draft, when that draft is gone. The undo of
  the change needs it, and nothing proves that the draft is gone. Issue #1428
  records this limit. It costs disk, never a file.
- IMAP. Iris makes no draft there (`docs/specs/2026-11-17-imap-provider.md`), so
  there is no `d-N`.

## Design

### 1. A delete is the verb `trash`

The mirror has the message of a draft, with the label `DRAFT` and the header
`Message-ID`. The row `draft` has the same ID in `message_id_hdr`. One of the two
can have the angle brackets and the other one not, so the comparison leaves them
out. The delete is
the verb `trash` (specification 2, section 4) on this message. So the ledger,
the recovery, the undo, the mode and the emergency stop are the ones of `trash`,
and the mailbox keeps the draft in its trash.

The **message of a draft** is a live message of the same account with this
`Message-ID` and with `From` as the address of the account. One function in
`iris-changeset` gives it, `draft_message(c, draft)`, and each part of this spec
uses it. Its rule:

1. Look at the messages with the label `DRAFT` and not `TRASH`. One match is the
   answer.
2. With no match in step 1, look at the messages with the label `TRASH`. One
   match is the answer, and the draft is in the trash.
3. No match, or two or more matches in one step: no answer. Iris then does not
   know the message. It deletes nothing, and it keeps the files.

The function starts from the mail with `From` as the address of the account
(index `header_from_addr`), so it needs no new index.

### 2. A draft in the trash

A draft is **in the trash** when one of these is true:

- Its message has the label `TRASH`. The person can also do this in the mail
  program.
- The provider says that the draft is in the trash (see below).
- A `trash` action on its message is `approved`, or its ledger entry is in
  `writing`.

A draft in the trash takes no change and no send. The reason is "The draft is in
the trash." These checks get the rule:

- `change_denied`, for a change: at the submit, before the claim and in the
  claim.
- `draft_busy`, for a send: at the submit.
- The release of a send: the check before the claim, and the transaction of the
  claim (`claim` in `crates/iris-apply/src/send.rs`). Today the release does not
  run `draft_busy` again.

The mirror can be behind: the person moves the draft to the trash in the mail
program, and the release comes before the next sync. So the provider decides,
not the mirror. The release of a send and the apply of a change read the draft
at the provider before each claim already (`draft_raw`). `DraftRaw` gets the
field `trashed`:

- Gmail: `TRASH` is in `message.labelIds` of the answer of `users.drafts.get`.
- Outlook: the `parentFolderId` of the message is the folder Deleted Items.
  `draft_raw` reads the message first already. If the ID of that folder is not
  known, the read is an error.

With `trashed`, the engine denies the action: "The draft is in the trash." An
answer with no `labelIds`, or an error of the read, is not a "no": the apply
ends with the error before its claim, makes no write, and tries again later, as
for each failed read today. A move to the trash between this read and the send
call stays possible, as for each change at the provider today. It takes less
than the time of one request.

The reply page and the write page do not offer such a draft.

### 3. API

`POST /api/drafts/{d-N}/delete` with `{"version": "..."}`, the version that the
person saw (`GET /api/drafts/{d-N}`). In one write transaction:

1. An unknown draft gives 404.
2. A draft that is in the trash: 200, and nothing changes. If Iris deletes it
   or deleted it, `changeset` is the changeset of that delete, so a second try
   after a lost answer gets the answer of the first one. If the person moved it
   to the trash in the mail program, `changeset` is `null`.
3. Another version gives 409 with `stale`, as a press on Send does.
4. A reason of `change_blocked` (the draft is sent, or waits to send) gives 409
   with the reason.
5. With no answer of `draft_message`: 409, "Iris does not see this
   draft in your mailbox yet. Try again in a minute." The sync brings a new
   draft with the next run. A draft that is gone gives the same answer, because
   the engine cannot know the difference.
6. Else the engine makes a changeset of the person with one action, `trash` on
   the message, submits it and approves it. The answer is
   `{"draft": "d-N", "changeset": "cs-N"}`.

`GET /api/drafts/{d-N}` gives `"trashed": true` for a draft in the trash, and its
`change` is then `null`.

`POST /api/drafts/{d-N}/restore` with `{"changeset": "cs-N"}`, the changeset that
the delete gave, takes that delete back. A changeset that is no delete by the
person of this draft alone gives 404: a changeset with other mail in it, or a
delete of another mail with the same `Message-ID`. So no other mail comes back
with the draft. Activity has the undo of such a changeset, and a delete of a
draft that it moved to the trash gives `"changeset": null`.

The state of the draft in the mirror decides. The first row that applies gives
the answer:

| State | Result |
|---|---|
| The message of the delete is gone, and so is the draft | 409, "The draft is not in the trash of your mailbox any more." Nothing changes. With both gone, the mirror cannot tell which mail it was |
| The person deleted the draft again in Iris after this delete | 409, and nothing changes: an old Undo never touches a newer delete |
| The provider call of the delete goes out now | 409, "Iris deletes the draft now. Try again in a minute." |
| An undo of this delete is open | 200 with `"back": false`. Nothing changes |
| The draft is not in the trash | 200 with `"back": true`. A delete that waits is withdrawn |
| The draft is in the trash, and the ledger entry of the delete moved it | The undo of the entry starts (`iris_apply::undo`), as `POST /api/ledger/{l-N}/undo` does. 200 with `"back": false` |
| The draft is in the trash, and the delete did not move it there | 409, "Take the draft out of the trash in your mail program." A delete that waits is withdrawn |

`back` is `false` until the engine did the undo, because the provider can have
another state than the mirror. For example, the person emptied the trash a moment
ago. The entry of the undo then moved nothing, and the draft stays "in the trash"
in Iris until the next sync says that it is gone.

The mirror has the labels of now and not their history. So if the person takes
the draft out of the trash in the mail program and moves it there again, the Undo
of the delete still brings it back. This is the meaning of the Undo: the draft
that Iris deleted comes out of the trash. The undo in Activity has the same rule.

A delete while the undo of the last one is open gives 409, "Iris brings the draft
back now. Try again in a minute." The undo has two steps, and the draft is out of
the trash after the first one. The answer is the same until the second one ends.

### 4. Outlook

`trash` of Outlook moves only from the inbox and the archive, and `untrash`
moves to the inbox. Two changes in `crates/iris-graph`:

- `trash` moves also from Drafts, but only a message with `isDraft`.
- `untrash` moves a message with `isDraft` to Drafts, and each other message to
  the inbox.

Iris reads Outlook with immutable IDs, so a moved draft keeps its ID, and the row
`draft` stays correct.

### 5. The undo

The undo of a `trash` has two steps: `untrash`, then `archive` of a message that
had no `INBOX` before and has it now (specification 2, section 7.4). A draft has
no `INBOX`. After `untrash`, the message has `DRAFT` and not `TRASH`, so step 2
has nothing to do.

### 6. The files of a gone draft

The attachment cleanup (`docs/specs/2026-11-25-attachment-cleanup.md`) keeps
each file of a draft row that is not sent and not foreign. New rule: the content
of the draft row keeps no file when the draft is **gone** in the mirror: no live
message of the account, from its address, has its `Message-ID` and the label
`DRAFT` or `TRASH`. Two matches are not "no message". A file is deleted only when it is 30 days old,
as today.

The mirror is no proof that the provider has no draft: a changed draft can get a
new ID (issue #1001), and a mirror can be behind. So a wrong answer must cost
nothing. The row `draft` has the exact bytes of the message in `raw`, with each
file, so the folder is only a copy of these files. One function in `iris-apply`
gives the file of the folder, and it is the only caller of `attachment_path`. When
the folder does not have the file, a second function takes it from the `raw` of a
draft row whose content names the SHA-256, and checks the SHA-256 and the size.
Two parts read files today, and both use the two functions in this order:
`has_files`, with which the API decides if it offers a change, and `files`, with
which each apply builds a mail. `files` also writes the file to the folder again
(`put_attachment`), so the undo of the change has it. `has_files` writes nothing,
because it runs in a read. So the page, the press and the
apply always agree. With no valid copy, the page offers no change and the apply
denies the action, as today.

The files of the content before a change (`ledger.pre`) stay as today, because
`raw` does not have a file that the change removed. See "Not in scope".

### 7. Screen

The page of a draft (`write/d-N`) has the small action "Delete draft" while the
person changed nothing. After a change, the action is "Discard", and it drops
only the new words, as today. So one press never does both.

A draft that cannot change now, but that nothing sends, has "Delete draft" too.
Examples: a new mail came into its conversation, or the mail that it answers is
in the trash. The page shows the words of the draft and "Make a new reply" or
"Make a new mail", which takes these words. The page does not guess if the engine
takes the delete: a refusal shows its reason there, and nothing changes. A draft
that is sent, that waits to send or that a newer draft replaced has no "Delete
draft".

While Iris has only read access to the account, or needs a new sign-in there,
the page has no "Delete draft". It says why, and what to do. Iris cannot move a
draft in that mailbox now, so the action would promise too much. "Discard"
changes only this window. The page has it, as today, where it shows new words of
the person that cannot leave because the draft cannot change any more. While
only the account stops the form, the page has no action, as today: the words stay
until Iris can write there again.

A draft that the person moved to the trash in the mail program (`changeset` is
`null`): the page closes, and the notice says "The draft is in the trash
already", with no Undo.

After "Delete draft" the page closes, and with it the page of the mail in the
Outbox (`d-N`) if the draft opened from there. Words that the person writes
before the answer comes stay, and with the answer the page says that the draft is
in the trash. If the draft changed in another place, the page shows its new words
first, and deletes nothing.

After the page closed, the notice says "The draft is in the
trash of your mailbox", with Undo. While Iris only looks or is stopped, the
notice says "The draft goes to the trash when Iris works again". A refusal stays
on the page as a line, with the reason of the engine.

After Undo, the notice says "The draft is back" for `"back": true`. Else it says
"The draft comes back", because the engine must still take the draft out of the
trash of the mailbox.

If the answer of the delete is lost, or does not come in 20 seconds, the page
asks again by itself, one time, with the version of the press. The first answer
comes back (section 2). If that answer is lost too, the page reads the draft
again, says that Iris does not know if the draft is in the trash, and "Delete
draft" stays while nothing sends the draft.

A new press is a new decision of the person about the draft that the page shows
at that time. So it names the version of that draft, not the version of the
press before it. If the draft is in the trash now, the version does not count
(section 2): the page says that the draft is in the trash, and that "Delete
draft" gives the Undo. So the way back is not lost.

A file that is on its way to Iris is a change of the person, so the page then
has no "Delete draft".

A page that says "It is in the trash of your mailbox" reads the draft again
while a person looks at it. It shows the draft when it is out of the trash.

## Options not chosen

- `drafts.delete`: it has no undo, and Iris has no permanent delete.
- A draft target (`d-N`) for the verb `trash`: agents and rules would get a new
  way to touch drafts, and the open model would change. A message target does
  the same work.
- A question before the delete: the look uses Undo (`docs/DESIGN.md`).
- A column `draft.gone_at`: a sync, an apply and a recovery must keep it
  correct. The mirror already has the state.
- Delete the files on a `NotFound` of the draft ID: no proof (issue #1001).

No library applies.

## Failure list

| Input or event | Result | Test |
|---|---|---|
| A second press, or a second try after a lost answer | The first changeset, no second action | API test |
| The draft changed since the person saw it | 409 `stale`, no action | API test |
| The draft waits to send, or is sent | 409 with the reason, no action | API test |
| A press on Send, or a change, after the delete and before its apply | Refused: "The draft is in the trash." | changeset test |
| A send that was approved, and the person moves the draft to the trash in the mail program before the release. The mirror still has `DRAFT` | The read of the draft at the provider says `trashed`. The send is denied, and the provider gets no `drafts.send` | apply test, for Gmail and Outlook |
| The provider does not say if the draft is in the trash (no `labelIds`, no folder ID, an error) | No claim and no write. The next turn reads again | apply test |
| The person moved the draft to the trash in the mail program, then presses "Delete draft" | 200 with `changeset: null`, no action | API test |
| The draft changed at the provider between the press and the apply: its message has a new ID | The apply gets "not found" for the message. The entry is `failed`, and the draft stays | apply test |
| Restore before the apply | The changeset is withdrawn, no provider call | API test |
| Restore while the apply writes | 409, and a later try works | API test |
| Undo after the person emptied the trash | 409 with the reason, no action | API test |
| Undo of a changeset that also has other mail | 404, and the other delete stays | API test |
| The person moves the draft to the trash in the mail program between the press and the apply, then presses Undo | The changeset is withdrawn, and 409: "Take the draft out of the trash in your mail program." | API test |
| A delete between the two steps of an undo | 409, and no new changeset | API test |
| Undo of the delete of another mail with the same `Message-ID`, and that mail is gone | 404, and the other delete stays | API test |
| Undo after the person emptied the trash, before the next sync | 200 with `"back": false`. The entry of the undo moved nothing | API test |
| Undo of a draft that the person took out of the trash in the mail program | 200 with `"back": true`, and no provider call | API test |
| An old Undo after a second delete | 409, and the second delete stays | API test |
| A `Message-ID` with angle brackets in the header row and without them in the draft row | The same ID | API test, with the header row as understanding writes it |
| A newer message in the trash with the `Message-ID` of a live draft | The message with `DRAFT` is the message of the draft | changeset test |
| Two messages with `DRAFT`, or two with `TRASH`, and this `Message-ID` | No answer: the delete is refused, and the files stay | changeset and store test |
| A message of another sender with the same `Message-ID` | It is not from the address of the account, so it does not match | changeset test |
| A cleanup while another mail program gave a live draft a new ID, or while the mirror is behind | `GET /api/drafts/{d-N}` still offers a change, and the change has the files | apply test |
| The undo of a change that removed a file, after such a cleanup | The file is still in the folder, and the undo works | store and apply test |
| `raw` does not parse, or a file has another SHA-256 | No change is offered, and an apply is denied | apply test |

## Impact

- `crates/iris-changeset`: `draft_message`, the rule "in the trash", the delete
  and the restore.
- `crates/iris-api`: two endpoints. `GET /api/drafts/{d-N}` gives the reason of
  section 2 in the field that it has for a draft that cannot change.
- `crates/iris-provider`, `crates/iris-gmail`, `crates/iris-graph`: the field
  `trashed` of `DraftRaw`. `crates/iris-graph`: `trash` and `untrash` of a draft.
- `crates/iris-store`: the query of the live files. No migration.
- `crates/iris-apply`: the check of `trashed`, and the one function for a file.
- `client`: the page of a draft.
- Changes of other specs, in the PR that builds each part: specification 2,
  section 4 (the row `draft`: "Iris never deletes a draft for good"), the send
  spec, the write spec, the draft change spec and the attachment cleanup spec,
  where they say that Iris does not delete a draft or keeps its files.

## Assumptions

| Assumption | Evidence |
|---|---|
| The mirror has the drafts of Gmail and Outlook with the label `DRAFT` and the `Message-ID` | `crates/iris-understand/src/store.rs` writes the header row before it stops at a draft. `label_ids` in `crates/iris-graph/src/provider.rs` gives `DRAFT`. |
| The row `draft` has the `Message-ID` that Gmail gave | `crates/iris-apply/src/send.rs` reads the new draft back and keeps the ID. If that read fails, the row has the ID of Iris, and section 3 step 5 refuses the delete. |
| `messages.trash` of Gmail works on the message of a draft, and the message then has `DRAFT` and `TRASH` | Pending on a real account. A report of another program says so: https://github.com/bulwarkmail/legacy-proxy/issues/86. If Gmail refuses, the entry is `failed` with the reason and the draft stays. If Gmail removes `DRAFT`, `TRASH` alone still marks the draft. |
| `users.drafts.get` gives the `labelIds` of the message, also with `format=raw` | The Gmail reference of `Format`: `RAW` gives "the full email message data" and leaves out only `payload`. Pending on a real account. If it is missing, the apply writes nothing (section 2). |
| `messages.untrash` brings the draft back as a draft | Pending on a real account. If Gmail does not make it a draft again, the next change or send reads the draft, gets "not found", and is denied. The words stay in the mail and in Iris. |
| Outlook keeps `isDraft` in Deleted Items | Pending on a real account. If not, `untrash` puts the message in the inbox, and the apply archives it, as for each mail. |

## External writes

| Call | Success | Definite rejection | Unknown result | Retry |
|---|---|---|---|---|
| `messages.trash` (Gmail) or the move to Deleted Items (Outlook), for one message | The entry is `applied`, and the mirror has `TRASH` | The entry is `failed` with the reason. Iris moved nothing, but this does not say where the draft is: the person can have moved it to the trash in the mail program. If the provider or the mirror says that it is in the trash, it takes no change and no send (section 2). Else it takes them again | The recovery of specification 2, section 7.3: it reads the message and does not make the call again | A new press of the person starts from the state of now: a draft in the trash gives 200 with `"changeset": null`, and each other one gets a new changeset |
| `messages.untrash` (Gmail) or the move to Drafts (Outlook), for one message | The undo is `applied`, and the draft can change again | The undo is `failed`. Iris moved nothing, and the next read of the provider or the mirror says where the draft is | The same recovery | A new press on Undo, or the undo in Activity |

## Open questions

None.

## Acceptance criteria

1. "Delete draft" on `write/d-N` puts the message in the trash of the fake
   Gmail and the fake Graph, and Undo brings it back as a draft that Iris can
   change and send. Red if the message is in the inbox, or the change is denied.
2. No send and no change of a draft in the trash reaches the provider, also when
   the mirror does not know of the trash yet. Red if the fake server gets
   `drafts.send` or `drafts.update`.
3. The cleanup deletes an old file of a draft whose message is gone, and keeps
   it while the message is in the mirror, also in the trash. Red if one of the
   two is wrong.
4. After a cleanup deleted the files of a live draft, its page offers the
   change, and the mail at the provider has them. Red if one of the two fails.

## Verify

```bash
cargo test -p iris-changeset -p iris-api -p iris-apply -p iris-store -p iris-gmail -p iris-graph
npm --prefix client test
```

## Rollout

None.

## Risks

A draft goes to the trash with one press. The notice and Activity have the undo.
To go back, revert the client PR: the endpoints then have no caller.

## Plan

1. Engine: sections 1 to 5, with the API (closes no issue).
2. Store and apply: section 6 (closes #1094).
3. Client: section 7, with a before/after page (closes #1287).
