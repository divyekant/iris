# Spec: checks before the send

- Date: 2026-11-17
- Card: R3-03
- Status: Draft

## Problem

R3-01 lets an agent or a person write a draft and approve a send. Each
`draft` and `send` action goes to a person, but the review screen shows
only the flags `first_contact` and `bulk` for it. The person does not see
that a draft goes to a new address, names an amount or a date, mentions an
attachment that is not there, or copies text from a message of another
person. These are the mistakes that a person cannot undo after the send.

## Goal

Each `draft` and each `send` action gets the draft flags of spec 2,
section 5.3, from the content of its draft, at submit and again at the
release. The review screen already shows each flag in words
(`client/src/review.ts`, `FLAGS`), so a flag is the warning. The card is
done when each case of the test set (section "Acceptance criteria") gives
its flag before the send.

## Not in scope

- `outside_thread` for an agent that read external mail:
  `docs/specs/2026-11-17-hostile-input-limits.md`. Section 5 gives the flag for
  a recipient that can stand for another one.
- A new screen, a new flag name or a reason text for each flag. The flag
  names exist (schema `$defs/flag`). Only the words of `money` and `date`
  change (section 2).
- A check that uses the model. The checks are fixed rules (see "Options not
  chosen").
- The held state and the cancel (R3-02).

## Design

### 1. The draft content of an action

| Verb | Content | Account |
|---|---|---|
| `draft` | The arguments of the action, after `Content::check` (`to`, `cc`, `subject`, `body`). A reply has the subject of the parent in the mirror. | The account target, or the account of the thread. |
| `send` | The stored `raw` bytes of the `draft` row of the target, read with `iris_compose::read`, only if they hash to the `hash` of the row. These are the bytes that Gmail gets. The JSON `content` of the row is not read, because another writer can change it. | The account of the `draft` row. |

A `draft` with no content that passes `Content::check` gets no draft flag.
Submit denies it already (R3-01). Submit denies a `send` whose raw bytes do
not read back or do not hash to the row hash, with the reason
"d-N has no content that Iris can check".

### 2. The flags

One pure function, `iris_changeset::draft_flags(c, account, content)`,
gives the flags in this order. Submit, the apply and the release call the same
function.

| Flag | Rule |
|---|---|
| `new_recipient` | An address of `to`, `cc` or `bcc` is not the account address, and has no valid `sent` evidence: a `sender_evidence` row with the rule `sent` whose message is not gone, has the label `SENT` and not `DRAFT`, and has the same content hash as the row. `iris_senders::sent_to` holds this rule, so the sender axis and the flag agree. A typing error in a known address (a wrong recipient) is a new address, so it gets this flag. |
| `money` | The body or the subject names an amount: a currency sign (`$`, `€`, `£`, `¥`, `₹`) next to a digit, or a number next to a currency code or word (`USD`, `EUR`, `GBP`, `INR`, `JPY`, `CAD`, `AUD`, `CHF`, `dollar(s)`, `euro(s)`, `pound(s)`, `rupee(s)`). |
| `date` | The body or the subject names a date: a month name or its short form next to a number, a weekday name, `today`, `tonight`, `tomorrow`, `next week`, `next month`, `end of the day`, `end of the week`, `EOD`, `EOW`, an ISO date (`2026-11-17`) or a numeric date (`17/11`, `11/17/2026`). |
| `attachment` | The body or the subject has a word of the attachment group: `attach`, `attaches`, `attached`, `attaching`, `attachment(s)`, `enclose`, `enclosed`, `encloses`, or a file kind (`pdf`, `doc`, `docx`, `xls`, `xlsx`, `ppt`, `pptx`, `csv`, `zip`, `screenshot(s)`). The flag applies only when the draft has no attached file (issue #235): a mention with no file means a missing attachment. A draft with one or more files gets no `attachment` flag. |
| `untrusted_content` | The subject or the body has a run of 8 words that is a phrase in the clean text (`message_fts`) of an external message: a message with no `SENT` and no `DRAFT` label. Spec 1 and `iris-senders` mark mail of the owner by these labels, not by `From`, because any sender can write the address of the account in `From`. |

`money` and `date` flag each amount and each date that the text names,
not only a promise: a rule cannot tell a promise from a mention, and a
missed promise is the risk. So this card changes the meaning of the two
flags in spec 2, section 5.3, from "promises" to "names", and the words of
the review screen (`client/src/review.ts`, `FLAGS`) to "Names an amount of
money" and "Names a date". The owner picks the words (decision on this
card).

Words match with no case difference and on word bounds. A match inside a
longer word does not count (`attachments` counts, `reattach` does not).

Each rule reads the subject and the body, each as its own text. The
`untrusted_content` check splits each of the two into the tokens of the
full-text index: it calls the tokenizer of `message_fts` (`unicode61
remove_diacritics 2`) through the FTS5 C API (`iris_store::index_tokens`,
issue #756). So the words agree with the index by construction. For
example, `a` + U+0301 + `b` is one token `ab` (the tokenizer removes the
combining mark), and `a` + U+0345 + `b` is two tokens. It queries each run
of 8 tokens that starts at token 0, 8, 16 and so on, as an FTS5 phrase,
and stops at the first match. So a copied run of 15 tokens or more always
matches. A shorter copied run can match or not. A token never holds `"`,
so the phrase text needs no escape.

The other word rules (money, date, attachment) split the text into runs of
letters and digits (`word_spans`). They do not query the index.

### 3. Submit

Pass 2 of submit (the flags) calls `draft_flags` for each `draft` and
`send` action that is not denied, and adds the flags to `first_contact`.
The flags stay in `changeset_action.flags`, as for each other verb. They
are not in the hash: the hash binds to the content, and the flags come
from the content and the store.

### 4. The apply and the release

Each write to Gmail checks the flags again on the mail that Gmail gets.
`iris_changeset::new_flags` gives each draft flag that the approved action
does not have. If there is one, the action is denied with the reason "The
warnings of the draft changed after the approval.", and no call goes out.

- The apply of a `draft`: on the final content, before `drafts.create`.
  The subject of a reply comes from Gmail here. The mirror can lack the
  subject of a parent that is not understood yet, so this subject can add a
  flag. Then the draft is denied, and a new submit after the understanding
  gets the full flags (known limit, issue #387).
- The release of a `send`: after the draft at Gmail reads back with the
  approved hash, on the content of that read, before `drafts.send`. A new send action of the draft goes to review with
the new flags. A flag that went away (for example, the owner wrote to the
address in the meantime) does not deny the send.

### 5. A recipient that stands for another one

A person can choose the wrong address: a typing error, a second address of the
same person, or another person with the same first name (issue #1261). The engine
then names the address that the person can have meant.
`iris_changeset::alikes` gives each such recipient. The other address gets no
copy of the mail, and it is not an address of yours. Two cases:

| Recipient | Other address | Flag |
|---|---|---|
| You never wrote to it | One that you wrote to, or one of the conversation, that it **looks like** | `new_recipient`, as in section 2. The other address is only more information. |
| You wrote to it, and it is not in the conversation | One of the conversation that it looks like, or that has the same local part, or a name with the same first word | `outside_thread`, also for a person and for an agent with a job |

Two addresses **look like** each other (`iris_senders::looks_like`) when one of
these is true:

- The local parts are equal, and the domains have the same name (`acme.co` and
  `acme.com`), are near copies (`near_copy`), or have names of 4 characters or
  more that differ by one edit. One edit is one character more, less or other,
  or two characters that change places.
- The domains are equal, and the local parts differ only by a dot, a hyphen, an
  underscore or look-alike characters, or by one edit when they have 5
  characters or more. A difference only in the digits is a series (`team1`,
  `team2`) and does not count.

The local part of a role (`info`, `sales`, `support` and others) never counts as
equal, because many domains have it. The first word of a name counts only for a
sender of the kind `person`.

The **conversation** is each address in From, To and Cc of a live message of the
threads of the action. Three kinds of message do not count (issue #1496): a
draft, a sent copy (`UNSENT`, `SENT_COPY`), and a message whose headers Iris did
not check yet (`iris_store::checked_header!`). A draft has the address that this
rule checks, so a wrong address there would hide its own warning. It is wider than the thread addresses of the hostile
input spec, because the person sees all of them. A new mail has no conversation,
so it gets only the first case.

The check of the write view gives the pairs with the 409 (write spec, section
2). `GET /api/changesets/{id}/drafts` gives `like` on a recipient with a flag.

The rule was measured on the synthetic mailbox before it was turned on
(`crates/iris-changeset/tests/alike.rs`):

| Recipient | Warnings |
|---|---|
| 935 addresses of other mailboxes that you never wrote to, each one right | 0 |
| 645 addresses with one typing error or another end of the domain | 645 |
| 3,210 pairs of a conversation and a known person who is not in it | 5 (0.2 %): each pair has the same first name |

The test fails if more than 1 % of the first row or 2 % of the third row get the
warning, or less than 99 % of the second row.

The names of this mailbox are invented. In a real mailbox, more people have the
same first name, so the third row can be higher there. A wrong warning costs one
more press.

## Options not chosen

- A new flag for these recipients: it needs a new version of the open model and
  a migration, and the two flags say the same thing already.
- A warning for each known person who is not in the conversation: a person adds
  people to a conversation on purpose, so most of these warnings are wrong.
- The model for `money` and `date`: it costs a call for each draft, needs a
  budget, and gives a different answer for the same text. Fixed rules are
  the same each time and cost nothing. A false flag costs the person one
  look. A missed flag is the risk, so the rules flag each amount and each
  date, not only a promise.
- A comparison only with the thread of a reply for `untrusted_content`: a
  new mail can carry text from any message. The full-text index covers
  each message with clean text.
- Each run of 8 words (stride 1): up to 8 times the queries for no gain on
  a copied run of 15 words or more.
- A regex library: `regex` is not a dependency of `iris-changeset`. The
  rules are word lists and short digit shapes, and a word scanner of the
  standard library covers them. The property test covers the scanner.

## Failure list

Supported input: a content that passes `Content::check` (UTF-8, a body of
at most 256 KiB, at most 50 addresses).

| Input | Result | Test |
|---|---|---|
| Each case of the test set | Its flag | `each_case_of_the_test_set_gives_its_flag` |
| The draft itself, or a mail whose headers Iris did not check, has the wrong address | The warning stays | `a_draft_or_unchecked_mail_gives_no_thread_address` |
| A text with no case of the test set | No draft flag | same test, negative cases |
| Random text, random Unicode, a body of 256 KiB | No panic; the same flags for the same input; the `untrusted_content` check makes at most one query for each 8 words | property test `draft_flags_hold_for_random_text` |
| A body with FTS5 syntax (`"`, `*`, `NEAR`, `AND`, `^`) | The words are the tokens of the `unicode61 remove_diacritics 2` tokenizer (`iris_store::index_tokens`), and a token never holds `"`; the query is a phrase of words | property test (the generator writes these) |
| A store with no `sender_evidence` row (no sync of sent mail yet) | Each address is new: `new_recipient` | example test |
| Stale `sent` evidence: its message is gone, lost `SENT`, or has other bytes | The address is new: `new_recipient` | `stale_sent_evidence_makes_the_address_new` |
| A received message whose `From` is the account address (a forged sender) | External: no `SENT` or `DRAFT` label, so its text gives `untrusted_content` | example test |
| A message with no clean text yet (not understood) | Not compared; `untrusted_content` can be missed | known limit, issue |
| A reply to a parent with no subject in the mirror (not understood), whose subject at Gmail adds a flag | The apply denies the draft; no `drafts.create` | `a_reply_subject_with_a_new_warning_denies_the_draft` |
| A `draft` row whose JSON `content` differs from its raw bytes, or whose raw bytes do not hash to the row hash | Flags from the raw bytes; submit denies a send with no checked content | `submit_flags_a_draft_and_its_send` |
| The full-text query fails (a store error) | Submit fails with the error; no action changes | the store error path of submit |

| A recipient that looks like two addresses | The first one in the conversation, newest mail first, else one that you wrote to | `a_recipient_that_stands_for_another_address_says_which_one` |
| The person adds a second address, and the one that it looks like gets the mail too | No warning | same test |
| A stranger with a similar address writes into the conversation, and the reply goes only to the stranger | `new_recipient`, with the other address of the conversation | `a_stranger_in_the_conversation_gets_the_hint` |
| An address with no `@` | `looks_like` is false | `an_address_that_a_person_takes_for_another_one_looks_like_it` |
| An address of old mail that is not valid (`dana@acme-.com`) | It is never the other address (`iris_compose::check_address`) | `an_address_that_is_not_valid_is_no_suggestion` |
| A mailbox with many sent mails | The check reads each address that you wrote to one time, by the primary key. It reads your sent mails only when two addresses look alike | `the_check_of_the_addresses_does_not_read_each_sent_mail` |

## Impact

- `crates/iris-changeset`: `draft_flags`, the call in submit.
- `crates/iris-apply`: the check of the flags in the apply of a draft and in the release.
- `docs/spec/02-changeset-policy-ledger.md`, section 5.3: `money` and
  `date` name an amount or a date.
- `client/src/review.ts`: the words of `money` and `date`.
- No migration and no schema change.

## Assumptions

- The page of a change shows each flag of an action with its words. Evidence:
  `client/src/ui/letter.ts` (`for (const flag of a.flags)`) and
  `client/src/review.ts` (`FLAGS`).
- `sender_evidence` has a row with the rule `sent` for each recipient of
  each message that the account sent and that the sync copied. Evidence:
  `crates/iris-senders/src/lib.rs` (the insert of the rule `sent`).
- `message_fts` holds the clean text of each understood message, with the
  tokenizer `unicode61 remove_diacritics 2`. Evidence:
  `crates/iris-store/src/schema_1.sql`.

## External writes

None. The release keeps the external write of R3-01; this card adds one
check before it, with no call.

## Open questions

None.

## Acceptance criteria

1. The test set gives each flag: a mention of an attachment (also only a
   file kind, "I included the report PDF"), a copied run in the subject, a typing
   error in a known address, a new address, an amount, a date, and a run
   of 15 words from a message of another person. Red if a rule is removed.
2. A draft with none of these gives no draft flag. Red if a rule matches
   too much (for example, a digit alone as money).
3. A send whose flags grow after the approval is denied at the release,
   and no `drafts.send` goes out. Red if the release does not check again.

## Verify

```bash
cargo test -p iris-changeset --test flags
cargo test -p iris-apply --test send
scripts/local-ci/run.sh
```

## Rollout

None. No migration. Existing actions keep their flags.

## Risks

- A false flag: the person looks once more. No send goes out without a
  person, so a flag never blocks a send by itself (only a change after the
  approval does).
- A missed flag: the rules are English words. A draft in another language
  gets no `money` or `date` flag (known limit, issue).
- Rollback: revert the code PR. No data changes.

## Plan

1. R3-03 part 1: this spec.
2. R3-03 part 2: `draft_flags`, submit and the release, with the tests.
