# Iris web client

The web client of Iris: Svelte 5, TypeScript and Vite. The build makes static
files in `client/dist`. The crate `crates/iris-web` embeds these files in the
`iris` program, so no Node runs at run time.

## Build a release

Use this command from the root of the repository. It builds the client first,
then the program:

```bash
(cd client && npx --yes pnpm@10.28.0 install --frozen-lockfile && npm run build) && IRIS_REQUIRE_CLIENT=1 cargo build --release
```

`IRIS_REQUIRE_CLIENT=1` stops the build if `client/dist` does not exist.
Without it, `cargo build` still works with no client build, and the program
serves a fallback page that tells you to build the client.

## Work on the client

1. Install the packages: `pnpm install --frozen-lockfile`. Then install the browser of the phone tests (`test/phone.test.mjs`): `npx playwright-core install --only-shell chromium`. It downloads the headless Chromium shell (about 270 MB on disk) one time, and does nothing if the shell is there. Local CI runs this step in its private HOME (`.local-ci/home`), where it cannot see a browser of the host, so it downloads the shell one time for each checkout, also in a cloud session. On Linux, Chromium also needs system libraries. Install them one time with `npx playwright-core install-deps chromium` (it uses `sudo` to run the package manager). If they are missing, the phone tests stop with a message that gives this command. A cloud session has them.
2. Start the dev server: `pnpm dev`. It sends `/api` to the engine on
   `127.0.0.1:4800` (`iris serve`). With no engine, use
   `pnpm dev --mode fixtures`: the answers come from `dev/fixtures.ts`, which
   uses the examples of `docs/spec/schema/examples`.
   With an engine, `iris serve` prints a one-time sign-in address,
   `http://127.0.0.1:4800/#code=...`. To use it on the dev server, open the
   same fragment on the dev origin: `http://localhost:5173/#code=...`. The
   client removes the code from the address, gets a token for it from
   `POST /api/session`, and keeps the token in `sessionStorage`. Each API call
   sends the token in the `Authorization` header. The dev proxy sends the
   `Host` of the engine, and the `Origin` of the engine for the dev page only.
3. Before a commit, run `npm run lint` (type check) and `npm test` (a test build in `.test-build` and the tests).
   To find a browser test that reads the page too early, run its file with late answers:
   `IRIS_LATE=400 node --test test/ui-brief-page.test.mjs`. Each answer then comes up to 400 ms late.
   A page test waits until each request has its answer. If a handler of a test waits for a promise that the test ends,
   put the promise in `held` (`test/ui-page.mjs`). Else the test stops with "No answer in 30 seconds".

## Design tokens

`src/ui/tokens.css` holds the tokens from `.kalos.yaml`: the palettes `look_dark` and
`look_light`, the type scale (1.2 from 16px), the 4px spacing, the radii and the
transitions. The palette follows the system.

If you change a color in `.kalos.yaml`, change the same value in `src/ui/tokens.css`.
`test/ui-tokens.test.mjs` fails if the two files do not agree, or if a text color has a
contrast below 4.5 (WCAG AA) on its background. `docs/DESIGN.md` has the rules of each part.

## Places and pages

The client is in `src/ui/`. It reads the local API of the engine (`crates/iris-api`).
The address is `#/<place>[/<list>][/<page>]`, and `src/ui/route.ts` reads and writes it.
`src/ui/places.ts` says which component draws each list and each page.

| Address | What it shows |
|---|---|
| `#/brief` | Each thing that needs you, in groups |
| `#/find`, `#/find/topics`, `#/find/todo`, `#/find/conversations`, `#/find/records`, `#/find/reading`, `#/find/alerts` | Search and questions, and the full lists |
| `#/activity`, `#/activity/jobs`, `#/activity/outbox`, `#/activity/history` | What Iris does now and did before |
| `#/settings/<page>` | `mode`, `rules`, `accounts`, `zone`, `model`, `measures` |
| `#/<place>/<id>` | One thing beside its list, for example `#/brief/c-311` or `#/find/m-55210` |
| `#/<place>/write`, `#/<place>/write/<id>` | A new mail, a reply (`t-42`) or a draft (`d-7`) |

An address of the old client, for example `#/mail/m-55210`, opens the page of the same thing.
The Mac app and older bookmarks use these addresses.

Mail text is data. The client shows it as text and never renders the HTML of a
mail.

## The old client

The client of before is in `src/App.svelte` and `src/views/`, with `src/tokens.css`. `?look=old` in
the address starts it, and `src/look.ts` keeps the choice. Card R6-47 deletes it.
