# Spec: sign in and add an account from the page

- Date: 2026-12-27
- Card: R6-72
- Status: Agreed

## Problem

A person who adds a mailbox, or whose sign-in stopped, needs a terminal on the
machine that runs Iris. The pages "Add an account" and the page of an account show
a command (`iris account add client.json`) and nothing else (issue #1380). A person
who has no terminal open, or who uses Iris on a phone, cannot go on.

The engine has no web call for the sign-in. The sign-in of the command starts a
listener of its own on a free port of `127.0.0.1`, prints an address, and waits.

## Goal

1. A person adds a Gmail, an Outlook or an IMAP account in the page, with no command.
2. A person signs in again, and gives Iris write access to Gmail, in the page. Iris
   does not ask for the client file again.
3. The page never gets a token, and no answer of the engine holds a token, a
   password or the client secret.
4. A stop at any step saves nothing, or saves the complete account.
5. The sign-in works in a browser on the machine of Iris, in the Mac app, and on a
   phone or another computer that reaches Iris through the SSH tunnel of the README.

## Not in scope

- A shared client ID of the Iris project. Each person keeps an own client
  (path A of `docs/decisions/2026-11-google-sign-in.md`).
- A step of the setup at Google or Microsoft that Iris does for the person. Neither
  has an API for it (the same record).
- Another way to reach the engine from a phone. The engine listens on a loopback
  address only.
- The commands `iris account add`, `add-outlook` and `add-imap`. They stay as they
  are, with a listener of their own, because they work with no engine.

## Design

### 1. The redirect goes to the engine

The page of Iris works only at the bound address of the engine, or at `localhost`
with the same port: the guard refuses each other `Host` (specification 2, section 8.6). So a browser that shows the page
can reach the engine at `127.0.0.1:<port>`, also through the SSH tunnel, which uses
the same port at both ends. The sign-in from the page uses this port for its
redirect, and starts no listener:

| Provider | Redirect |
|---|---|
| Google | `http://<bound address>/oauth/callback` |
| Microsoft | `http://localhost:<port>/oauth/callback` |

Google allows each port of a loopback address for a desktop client (A1). Microsoft
ignores the port of a `localhost` redirect, but it compares the path (A2).

If the engine is bound to another loopback address than `127.0.0.1` or `[::1]`, the
start of a sign-in refuses with a text that names the command. Neither provider can
come back to such an address.

**Correction of the setup.** The record of the Microsoft sign-in tells the person to
register `http://localhost`, and Iris asks for `/oauth/callback`. By A2 these two do
not match. The build changes the record, the README and the page: the person
registers `http://localhost/oauth/callback`. The command uses the same path, so the
correction is for both. Nobody has done an Outlook sign-in at the real Microsoft yet
(issue #651), so no registration of the old form is in use.

### 2. One sign-in in the engine

`iris-auth` splits its `SignIn` in two parts: `Pending` (the client, the redirect
address, `state` and the PKCE verifier; it gives the address to open, and exchanges
the code) and the listener of the command around it. The page uses `Pending` alone.
So the two ways share the check of `state`, the exchange and the check of the scope.

The engine keeps the sign-ins of the page in memory, in one list behind one lock.
A sign-in has a random ID (128 bits), which is not the OAuth `state`, and one of
these states:

| State | Meaning | Next |
|---|---|---|
| `waits` | The person is at the provider. | `checks`, `failed`, or it ends |
| `checks` | One request took the answer out of the entry, and exchanges the code. | `done`, `failed` |
| `done` | The account is saved. | |
| `failed` | Nothing is saved. The entry has the reason. | |

- An entry lives for 1 hour from its start. After that, its ID is unknown. An entry
  in `checks` stays until its request ends.
- The list has at most 8 entries. A new sign-in drops the oldest entry that does not
  check. If all 8 check, the engine refuses with 409.
- The change from `waits` to `checks` happens under the lock and takes the `Pending`
  out. So one answer of a provider is used at most one time.
- An entry keeps the client of the person in memory until it goes away, so that
  "Try again" needs no file. The client is never in an answer.
- A second start for the same account and the same access gives the entry that waits,
  if it has 30 minutes or more. So a page that opens two times makes one sign-in.

A restart of the engine drops the list. Nothing of a sign-in is in the store before
it is done.

### 3. The calls

Each call under `/api` needs the bearer token of the page, as today.

| Call | Body and answer |
|---|---|
| `POST /api/sign-ins` | One of these bodies. `{"provider": "gmail", "client": "<text of the file>"}`. `{"provider": "outlook", "client_id", "tenant"}`, where `tenant` can be absent (`common`). `{"account": 3, "write": true}` for an account that is there, where `write` can be absent. `{"again": "<id>"}` for a sign-in that failed. The answer is `{"id", "url", "ends"}`. `url` is the address at the provider. |
| `GET /api/sign-ins/{id}` | `{"state", "provider", "account", "address", "testing", "why"}`. `account` is the row ID when it is known. `testing` is true when Google gave a limit of 7 days. `why` is a fixed text of Iris. 404 for an ID that ended. |
| `POST /api/sign-ins/{id}/answer` | `{"address"}`: the address of the browser, which the person pastes. The answer is that of the `GET`, after the exchange. |
| `POST /api/sign-ins/{id}/cancel` | Ends an entry that waits. |
| `POST /api/accounts/imap` | `{"address", "host", "port", "user", "password"}`. `port` can be absent (993), and `user` too (the address). The answer is `{"account", "address"}`. |
| `POST /api/accounts/{id}/password` | `{"password"}`: a new password for an IMAP account that is there. The server and the user name stay. |
| `GET /oauth/callback` | The redirect. It answers with a page (section 4). |

The start reads the client file with `Client::from_json` of today, so a file of the
type "Web application" gets the reason at once, before the person goes to Google.
The body of the start is at most 64 KiB.

`{"account"}` takes the client out of the sealed sign-in of the account. The scope is
`gmail.modify` if the body has `write`, or if the last sign-in of the account had it.
So a sign-in again never takes away write access without a word. The address has
`login_hint` with the address of the account (A3), so that the provider shows the
right mailbox first.

### 4. The callback

`GET /oauth/callback` cannot have the bearer token: the browser comes from the
provider. Its guards are:

1. The `Host` must be the bound address or `localhost` with its port, as for the API. So no other site reaches it
   through DNS rebinding.
2. The `state` (256 random bits) must be the one of an entry. The engine compares it
   in constant time. With another `state`, the answer is a 400 page, and no entry
   changes.
3. The entry must wait. If it checks, is done or failed, the page shows its state, and
   nothing is exchanged again. So a reload of the page is safe.

A right `state` proves that the person started the sign-in in a page with the token,
because only the answer of `POST /api/sign-ins` holds it. A program of another user
that gets the code (for example, one that listens on `[::1]` when the browser opens
`localhost`) cannot use it, because the PKCE verifier never leaves the engine. An `error` of the provider
with the right `state` makes the entry `failed`.

The request runs the exchange on a blocking thread of the API, in one of its slots.
Then it answers with a page that has no script: the result in one line, and "Go back
to Iris. You can close this page." It never shows text of the query. It escapes the
address of the mailbox, and an error is one of the fixed texts of `iris-auth`. Its
headers are `Cache-Control: no-store`, `Referrer-Policy: no-referrer`,
`X-Content-Type-Options: nosniff` and
`Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'`.

The page of Iris stays open in its own tab or window, and asks
`GET /api/sign-ins/{id}` each 2 seconds. So the Mac app works too: it opens each
address outside Iris in the browser of the Mac (`navigate` in `apps/mac/src/mac.rs`),
and that browser reaches the engine at the same address.

**The browser cannot reach Iris.** This happens when the person signs in with a
browser on another machine with no tunnel. That browser shows an error page, and its
address holds the answer. The page of Iris has a line "The page does not come back?"
that opens a field. The person pastes the address there (`POST …/answer`).

### 5. The save

The steps after the exchange are those of the command, in this order:

1. Read the address of the mailbox with the new access token.
2. For a sign-in of an account that is there: the address must be the one of that
   account. If it is not, the entry fails: "You signed in as b@example.com. This
   account is a@example.com." Nothing is saved.
3. Seal the sign-in and write it in one transaction, which also has the check:
   - A sign-in of an account that is there updates the row by its ID, and only while
     the account is not `removing` or `removed`. So a removal at the same time wins,
     and no account comes back.
   - A sign-in with read access only never replaces one of Gmail that lets Iris change
     mail. An older sign-in in another tab can end last, and then the entry fails with
     that reason.
   - A new account makes a row only if no account has this address (a `removed` one
     does not count). If there is one, the entry fails with the ID of that account,
     and the page has a way to it. So "Add an account" never changes the access of an
     account that is there.

A sign-in with read access only waits for the apply lock first, as today
(issue #683). The sync thread finds the new sign-in by itself, as after the command.

### 6. IMAP

The password goes from the field of the page to the engine in one request, as the API
key of the model does today (`POST /api/model`). The page clears the field when the
account is saved. No answer and no error holds the password. The engine signs in one
time to check it, and then saves the account. Only one IMAP check runs at a time: a
second one gets 409. The checks of the address, the server and the port are those of
the command, and the connection has TLS always.

A new sign-in of an account (each provider) ends the sync thread of the account, and
the engine starts a new one with the new sign-in and a new connection. So a thread that
waits for its next turn never uses the old connection again. A thread gets its secret
from one function, and that function refuses the secret of another sign-in. So no step
uses a new password on an old connection. A sync that runs at that
moment ends first, on its old connection. The first copy of a mailbox can take hours,
and it is the same mailbox, so a stop would only cost time. A server that does not
answer ends the sync at the time-out of the connection (60 seconds for IMAP, 5 minutes
for Google and Microsoft). The new sync starts a second or two after that end.

### 7. The page

The steps of "Add an account" stay. The last step changes from a command to this:

- Gmail: "Choose the file". When Iris took the file, the button "Sign in at Google" is
  the next step. It is a link to `url` that opens in the browser.
- Outlook: the field for the ID, and the ID of the directory behind "More". When the
  ID is complete, the page starts the sign-in, and "Sign in at Microsoft" is the next
  step.
- Other: the fields of today, the password, and "Connect".

A link needs an address at the time of the press, because a browser blocks a page
that opens after a request. So the start happens when the file or the ID is there,
and not at the press.

The page of an account with a stopped sign-in has the button "Sign in again". An
account that Iris can only read has "Let Iris change it" behind a press, with the
step at Google that it needs (the scope `gmail.modify`).

"Use a command instead" opens the command of today, on each of these pages.

## Options not chosen

- A listener for each sign-in, as the command has: the SSH tunnel does not carry its
  port, so a phone always needs the paste.
- The sign-in in the same tab, with a way back into Iris: the Mac app and a browser on
  another machine cannot do it. The steps and the field for the paste go away while
  the person is at the provider.
- The device code of Google: it does not allow the Gmail scopes (A4). The one of
  Microsoft needs a setting of the app that is off, and a code to type.
- The code exchange in the page: the page would have the tokens.
- The start in the store, so that it survives a restart: it would put the PKCE
  verifier in the store and in each backup, to save the person one press.
- Libraries: this change writes no new protocol code. It splits the sign-in code of
  `iris-auth`, which has its own tests, and uses it a second time. The crate `oauth2`
  would replace that code, and nothing here needs that. The query goes through
  `form_urlencoded`, as today.

## Failure list

Supported input of the callback: a query of at most 8 KiB with `state`, and `code` or
`error`. All other input gives a 400 page and changes nothing.

| Input or event | Result | Test |
|---|---|---|
| A `state` that is wrong, or none, or two different ones | 400 page. Each entry still waits. | engine test, with a property test of the query |
| Another `Host` | 403. No entry changes. | engine test |
| `error=access_denied` with the right `state` | `failed`: the person refused. Nothing saved. | engine test |
| Two callbacks with one `state` at the same time | One exchange. The other shows the state. | engine test with two threads |
| A reload of the callback page after the end | The page shows the result again. No exchange. | engine test |
| The paste and the callback for one sign-in | The first one takes it. The second one gets the state. | engine test |
| The provider refuses the code | `failed`. Nothing saved. "Try again" makes a new address. | engine test |
| No answer to the exchange (a time-out, a lost connection) | `failed`: Iris does not know if the provider took the code. Nothing saved. A code works one time, so Iris never sends it again. | engine test |
| The exchange works, and the read of the address fails | `failed`. Nothing saved. | engine test |
| The provider grants less than Iris needs | `failed`, with the missing permission. Nothing saved. | test of today, engine test |
| The person signs in to another mailbox | Section 5, step 2. Nothing saved. | engine test |
| Two sign-ins for one new mailbox at the same time | One account. The second one fails with the ID of the account. | engine test with two threads |
| The engine is bound to `127.0.0.2` | The start refuses, and names the command. | engine test |
| Somebody removes the account during the sign-in | The write finds no row. `failed`. | engine test |
| The engine stops while an entry waits | The ID is unknown (404). The page starts again. | client test |
| The engine stops after the save and before the answer | The account is there. The page sees it in `GET /api/status`, and says that it is connected. | client test |
| The person closes the page in the middle | The entry ends after 1 hour. A callback before that still saves the account, because the person said yes at the provider. | engine test |
| More than 8 sign-ins | The oldest one that does not check goes away. | engine test |
| Two sign-ins for one account, and the one with read access only ends last | Section 5, step 3. The one with write access stays. | engine test |
| `iris account add` saves the same new mailbox while a new account of the page is at the provider | The page fails with the ID of the account, as for each other account that is there. The sign-in of the command stays. | engine test |
| `iris account add` for an account that is there, while the page signs in to that account again | The last complete save counts: each write has a client and its token. | engine test |
| A wrong password, a server that does not answer | A fixed text. Nothing saved. | engine test |
| The answer of the IMAP call is lost | The page looks at the status: the account is there, or it is not. A second press is safe: it fails with the ID of the account, also when the server does not answer now, and the page shows that account. | engine test, client test |

## Impact

- `crates/iris-auth`: `Pending`, `login_hint`.
- `crates/iris`: a new module for the list and the save. The commands keep their save,
  which finds an account by its address.
- `crates/iris-store`: a save of a new account only, and an update of the sign-in by
  the ID of the account. No migration.
- `crates/iris-api`: the calls of section 3, and the callback outside the bearer
  guard.
- `client/`: the last step of `Connect.svelte`, `Account.svelte`, and the first start,
  which uses `Connect.svelte`.
- Documents: specification 1 section 4.9, specification 2 section 8.6 (one more path
  with no token), `crates/iris-api/README.md`, `README.md`, and the two sign-in
  records.

## Assumptions

- A1. Google allows `http://127.0.0.1:<port>` and `http://[::1]:<port>` for a desktop
  client, with any port. Evidence:
  <https://developers.google.com/identity/protocols/oauth2/native-app>. Iris uses the
  path `/oauth/callback` there since R1-02, and real sign-ins of the owner worked.
- A2. Microsoft ignores the port of a `localhost` redirect. The path must match:
  `http://localhost/MyWebApp` does not match `http://localhost/MyNativeApp`, and
  `http://localhost/abc` is a valid registration. Evidence:
  <https://learn.microsoft.com/en-us/entra/identity-platform/reply-url>, read on
  2026-12-27. If the path does not matter, the new registration still works.
- A3. `login_hint` is optional, and a provider that does not use it shows its normal
  page. Evidence: the page of A1 for Google. Microsoft:
  <https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow>.
- A4. The device flow of Google allows only a short list of scopes, without Gmail.
  Evidence: <https://developers.google.com/identity/protocols/oauth2/limited-input-device>.
- A5. A browser of a phone can finish the sign-in of a desktop client through the
  tunnel. Evidence: `pending`. Google ended the loopback redirect for the client types
  of mobile apps, and not for the type "Desktop app" (the page of A1). If Google
  refuses, the person signs in on a computer, and the field for the paste works.
- A6. The callback comes in the browser that shows Iris, or in one on the same
  machine or tunnel. If this is wrong, the paste is the way.

## External writes

The code exchange is the only call that changes something outside Iris: the provider
uses up the code and makes a refresh token.

| Outcome | What Iris does |
|---|---|
| Success | Saves the sealed sign-in in one transaction. |
| Definite rejection | `failed`, with the reason. Nothing saved. |
| Unknown result | `failed`. Nothing saved. The provider can have made a refresh token that nobody has. It gives no access, because nobody can read it. |
| Retry | Never with the same code. "Try again" is a new sign-in with a new `state` and a new verifier. |

A crash after the exchange and before the save has the same result as an unknown
result. The IMAP check only reads.

## Open questions

- Does the callback page close by itself in some browsers? The design does not need it.

## Acceptance criteria

1. With the fake token endpoint and the fake Gmail, a test adds an account with only
   HTTP calls of the page. Red if a step needs the command.
2. No answer of the calls and no line of the log holds the refresh token, the access
   token, the client secret or the password. Red if a search of all answers of the
   test finds one of them.
3. Each row of the failure list has its test.
4. On the desktop and on the phone, the pages "Add an account" and "Sign in again"
   show no command before a press on "Use a command instead".

## Verify

```bash
cargo test -p iris-auth -p iris-store -p iris-api -p iris --locked
cd client && npm run lint && npm test
```

## Rollout

None. The commands stay. A real sign-in on the Mac of the owner is part of the release
check of issue #651 (Outlook), and of the next new sign-in at Google.

## Risks

- One more path of the engine answers with no bearer token. Section 4 names its
  guards. To undo the change, revert the build PRs: the commands do the same work.
- Google or Microsoft changes its rule for the redirect. The field for the paste and
  the commands stay.

## Plan

Four PRs, in this order. Each one works alone, and the pages of today with their
commands stay until the last one.

1. R6-72, engine: the save (`iris-store`), the two IMAP calls, and the first sync at
   once after a sign-in.
2. R6-72, engine: `Pending` and `Reply` (`iris-auth`), and the base that the calls
   need.
3. R6-72, engine: the list, the calls under `/api/sign-ins` and the callback.
4. R6-72, client: the pages for the three providers.

## Test plan

The engine tests use the fake token endpoint, the fake Gmail, the fake Graph and the
fake IMAP server of today. The page tests use the fixtures of `client/test/ui-page.mjs`.

## Spec checks

- [x] Each assumption holds with a second caller, worker or tab: section 2 (one entry
      for one account, one use of an answer) and section 5 (the update by ID).
- [x] Each assumption holds when an outcome is unknown: "External writes".
- [x] Each dropped mechanism was dropped for a reason that makes it unnecessary: the
      listener of its own, because the engine has a port that the browser reaches.
- [x] Each "idempotent" step is not check-then-act: the state changes under one lock,
      and each save has its check in the same transaction as its write.
- [x] Each property that the design depends on has a test: the failure list.
- [x] The spec addresses the hardest problem of the change: a request with no token
      that saves a sign-in.
- [x] Each acceptance criterion can go red.
- [x] The assumptions do not contradict each other.
- [x] The failure list names the supported inputs and the safe result for all other
      input.
