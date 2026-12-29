# Plan, design and track work

All products of the projectstarter kit use this process. `AGENTS.md` holds the
short rules. This file gives the detail.

## The parts

| Part | Where | Use |
|---|---|---|
| Board | A claude.ai artifact. The URL is `board` in `starter.json`. | Each piece of work and its status. The only tracker. |
| Before/after | One claude.ai artifact for each UI change | The owner sees the screens and the recommended option, and can pick another one |
| Product | `PRODUCT.md` | Who the users are, what the product is for, the design principles |
| Design system | `docs/DESIGN.md` | Colors, type, spacing and shared user interface (UI) parts |
| Roadmap | `docs/ROADMAP.md` | The order of the large pieces of work: Now, Next, Later |
| Specs | `docs/specs/<YYYY-MM-DD>-<name>.md` | The design of large or risky work |
| Design briefs | `docs/design/<YYYY-MM-DD>-<name>-brief.md` | The request to a designer (Claude Design or a person) |
| Decisions | `docs/decisions.md` | Each large decision, with the date and the reason |
| Release notes | The PR and the GitHub Release | What changed for users |

Do not keep a to-do list or a status table in a file, and do not use GitHub
Issues or another tool as a tracker. Use the board.

## The board

Iris uses its own board: the "Iris tracker" artifact. Its URL is `board` in
`starter.json`. It is not the kit board (`docs/board/board.html`), and Iris does
not publish the kit board. The owner moves cards on the page. Agents add and
move cards with the `ArtifactData` tool.

Each card is one document in the collection `items`. The document ID is the
release and a number, for example `R0-09`. The fields:

| Field | Value |
|---|---|
| `title` | The work, in a few words |
| `release` | The release number, 0 to 6 (see the manifesto, "The path") |
| `part` | `Project`, `Engine`, `Model`, `Safety`, `Client`, `Agents` or `Open model` |
| `status` | The column: `todo`, `doing`, `blocked` or `done` |
| `doneWhen` | The condition that completes the card |
| `dependsOn` | A list of card IDs that must be `done` first |
| `order` | A number that sorts the cards |
| `updatedAt` | The time of the change, in milliseconds since 1970 |

The collection `releases` holds one document for each release, with `n`,
`name`, `goal` and `exit`.

Rules for agents:

1. Before you add a card, list the collection `items`. Use the next free
   number of the release.
2. To change a card, use `update` with only the fields that change, with the
   version that you read (`if_version`). Always set `updatedAt`.
3. Change only the card of your own work.
4. When you need the owner, move the card to `blocked` and tell the owner in the
   thread. When the owner answers, move it back to `doing`.

Only an agent with the `ArtifactData` tool (a Claude session) can change the
board. Codex reviews the code and does not change the board.

## How work moves

| Column | The card is here when | The next step |
|---|---|---|
| `todo` | It is planned, or someone asked for it | Its `dependsOn` cards are `done`, and a thread starts it |
| `doing` | A thread works on it, and its PR can be open | The PR merges |
| `blocked` | It waits for the owner or for another card | The owner answers, or the other card is `done` |
| `done` | The PR merged into `develop` | The release PR takes it to `main` |

Put the card ID in the PR summary (`Card: R0-09`). When the PR merges, move the
card to `done`.

## When to write a spec

Write a spec for work that is one of these:

- Architectural: it changes how parts of the product connect.
- Ambiguous: two people can read the request in different ways.
- Irreversible: it cannot be undone after the release.
- Risky: external writes, sign-in, personal data, payments, migrations, deletes.

Copy `docs/templates/spec.md`. A copy edit, a one-line fix or a format change
needs no spec. Give each fact that you did not check in the `## Assumptions`
section.

## Spec checks

Do these checks before the spec goes to review. Each check finds a defect class
that costs many review rounds when the review finds it.

1. For each assumption, ask three questions:
   - Does it still hold when a second caller, worker or tab exists?
   - Does it still hold when an outcome is unknown: a time-out, a response that
     cannot be read, or a crash in the middle of a step?
   - If the design drops a mechanism, does the reason make the mechanism
     unnecessary? A reason that is only near the need leaves the need.
2. Find each step that the spec calls idempotent. If the step reads, then
   decides, then writes, it is check-then-act. Two callers can both pass the check.
3. For each property that the design depends on, name the test or the command
   that shows it. A property with only an argument is not settled.
4. Name the hardest problem of the change. Make sure that the design solves it
   and does not go around it.
5. For each acceptance criterion, ask what would make it go red. If nothing in
   the change can make it go red, it is documentation. Change it or remove it.
6. Read `## Assumptions` as one set. Two entries about the same property must
   agree.
7. Give each fact one home. If a fact is in two places, one place links to the
   other.
8. For input that the product does not control, for concurrency and for crash
   recovery, write the failure list (`## Failure list`). State the supported
   inputs, and one safe result for all other input. A promise with no limit
   ("never", "always", "each input") has no end in review.
9. Before the design writes its own parser, protocol client, format converter or
   security code, look for a maintained public library. Write the libraries that
   you checked in `## Options not chosen`.

A second check by another model or person is optional. Use it for a risky
design. The checker reads the spec and the code or data that each assumption is
about. The checker gives one of two verdicts: approved, or needs changes. A
caveat on an assumption is "needs changes". The author does not check their own
spec.

## Spec and code

When a spec exists, the code review reads the spec with the diff, and reports
each mismatch as one of these:

| Kind | Meaning | Fix |
|---|---|---|
| Violation | The code breaks a rule of the spec. The spec is right. | Fix the code. |
| Drift | The code went another way on purpose, and the spec does not say so. The code is right. | Fix the spec in the same PR. |
| Defect | The code is wrong, whatever the spec says. | Fix the code. |

A spec that describes an old design is worse than no spec. The next builder
reads it as instructions.

## UI changes: before and after

Each change to a screen has a page with screenshots of before and after. The
owner approved the recommended option in advance (`AGENTS.md`, "Standing
approval of the recommended option"). So steps 6 to 8 apply only when that
section says to wait for the owner. In all other cases, go from step 5 to
step 9 with the recommended option, and do step 8 directly before the merge: if
the owner picked another option in the meantime, build that one. Do these steps:

1. Read `PRODUCT.md` and `docs/DESIGN.md`.
2. Take screenshots of the screen as it is on `develop`: one at phone size
   (390 by 844) and one at desktop size (1440 by 900). Use Playwright, or the
   test tools of the product.
3. Build the new version. If the design is open, build two or three options.
   Take the same screenshots of each option.
4. Copy `docs/board/compare.html` to a scratch folder. Fill in its data block:
   the title, the card ID, the question, the recommended option, the reason,
   and the image path of each option at each size.
5. Publish the page as a new artifact with the capabilities
   `{"db": {}, "user": {}}`. Publish the screenshots in `files`, at the paths of
   the data block.
6. Move the card to `blocked`, until the owner picks.
7. Tell the owner. In a project thread, post the link and a decision card with
   the same options, so that the answer wakes the thread.
8. Read the answer: `ArtifactData`, collection `choice`, document `answer`. It
   has `option`, `label` and `note`. If the decision card and the page do not
   agree, use the newer answer and say so.
9. Build the chosen option. Do the changes of the note, if there is one. Delete
   the code of the other options. If the card is in `blocked`, move it back to
   `doing`.
10. In the PR, link the artifact and name the chosen option in `## Summary`. If
    the owner did not pick, write "Standing approval, D41".

A change that the owner cannot see on a screen (a refactor, a test, a style
change with no visible effect) needs no before/after. Say so in the PR.

## Design work

1. Read `PRODUCT.md` and `docs/DESIGN.md`.
2. For a new screen or a new flow, write a design brief from
   `docs/templates/design-brief.md`. Say which parts are fixed and which parts
   the designer decides.
3. Put the handoff files in `docs/design/<YYYY-MM-DD>-<name>/`, with a
   `README.md`.
4. Build the screens with the tokens and the parts of `docs/DESIGN.md`. If the
   design adds a token or a part, add it to `docs/DESIGN.md` in the same PR.
5. Show the result with a before/after page, as above.

## Work with many parts

1. A planning thread writes the spec, then adds one card for each part. Each
   card has a `doneWhen` and says which files it changes.
2. Do not build two cards that change the same files at the same time.
3. Each thread works on one card and opens one PR.
4. When each card is in `done`, the planning thread checks the result against
   the spec and reports once.

## Review the plan

Once each week, or when a large piece of work ends:

1. Move each card that is no longer wanted to `done`, with the reason in
   `doneWhen`.
2. Check the priorities of the open cards.
3. Update `docs/ROADMAP.md`.
