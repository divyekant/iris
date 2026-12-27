# Iris

@AGENTS.md

## Claude cloud sessions

- GitHub GraphQL is blocked in cloud sessions, so `gh pr list` and `gh pr view`
  fail with HTTP 403. Use the REST API: `gh api repos/divyekant/iris/pulls`.
  `scripts/review/review.py` uses REST only.
- Do not set `GH_TOKEN` or `GITHUB_TOKEN`. The cloud GitHub proxy signs in `gh`
  and git.
- The SessionStart hook starts the local CI warm-up. Its log is
  `.local-ci/prepare.log`.
- Do not use `sleep` or a polling loop to wait for a PR. The review command waits
  for the checks that it needs.

## Design Standards (managed by Kalos)

These standards apply to the web client in `client/`. `.kalos.yaml` holds the tokens.

- Palette "Iris": iris violet on violet ink neutrals. Primary: #a998ff (dark), #5340cf (light)
- Semantic colors: warning=#f9cc4b with on_warning=#251a00 (both palettes); error=#ff9d94 (dark), #9c1a12 (light); success=primary; info=primary
- Font: Inter, system-ui, sans-serif
- Mono font: 'SF Mono', 'Cascadia Mono', 'Menlo', monospace
- Voice font: 'Hedvig Letters Serif', ui-serif, Georgia, serif. Only for the words that Iris says: the opening, titles and section names. Never for mail text or controls.
- Type scale: 1.2 from 16px base
- Spacing: 4px base unit, use multiples only
- Radii: none=0, sm=4, md=8, lg=12, xl=16, full=9999
- Max 12 unique colors
- All colors must map to design tokens
- Max 3 font families
- All spacing must be multiples of base unit
- Min contrast ratio: 4.5 (WCAG AA) for text, primary and error, also on each tint
- Require alt text on all images
- Active brand: dark
- 2 brand palettes configured (dark, light)
- Transitions: fast=120ms, move=200ms, far=400ms, all with cubic-bezier(0.32, 0.72, 0, 1)
- Violet (primary) is the next step, the open row and the focus. Yellow (warning) is only for what is late or in trouble
