# Actor dossier section layout

## Iteration 1 — orient and implement

- `goal`: Replace the profile dossier's three-column card grid with vertically ordered semantic sections without changing dossier content.
- `changes`: Replaced `xl:grid-cols-3` with `space-y-4`; converted Office Record, Country Context, and Party Context containers to named `section` elements; added a focused regression assertion.
- `commands`: `npm test -- --run src/test/actor-detail.test.tsx`; `npm run lint -- --quiet`; `npm run build`.
- `exit_codes`: All commands exited 0.
- `artifacts`: `src/pages/ActorDetail.tsx`; `src/test/actor-detail.test.tsx`; `dist/`.
- `observations`: Four focused actor-detail tests passed. ESLint passed. Vite transformed 4,364 modules and produced the production bundle; existing large-chunk warnings remain.
- `decision`: `keep` — the change is local to the requested dossier layout and preserves the existing data and styles.
- `risks`: Unit tests do not calculate browser layout geometry.
- `next_todo`: Drive the populated route in a real browser at desktop and mobile widths.

## Iteration 2 — critique pass 1 and visual proof

- `goal`: Prove that the dossier renders as full-width vertical sections in a browser.
- `changes`: Added a deterministic Playwright browser smoke harness with intercepted read-only data calls; fixed the harness so it creates and writes its own JSON report.
- `commands`: `node .vddp/scripts/actor-dossier-browser-smoke.mjs <playwright-core> http://127.0.0.1:4174 .vddp/artifacts/actor-dossier-layout`.
- `exit_codes`: The first wrapper command exited 1 because `tee` opened the report path before the harness created its directory; after moving report ownership into the harness, the command exited 0.
- `artifacts`: `.vddp/scripts/actor-dossier-browser-smoke.mjs`; `.vddp/artifacts/actor-dossier-layout/report.json`; `.vddp/artifacts/actor-dossier-layout/actor-dossier-desktop.png`; `.vddp/artifacts/actor-dossier-layout/actor-dossier-mobile.png`.
- `observations`: At 1440px the three section boxes were 540px wide at x=304 and had increasing y positions. At 390px they were 326px wide at x=32 and vertically ordered. Both had no horizontal overflow and no browser, console, or request errors. The actual screenshot content was visually inspected.
- `decision`: `keep` — browser geometry and visual hierarchy match the requested section layout.
- `risks`: A permissive mock could conceal an accidental new or broad API call.
- `next_todo`: Restrict the smoke harness to the exact bounded actor-detail requests.

## Iteration 3 — critique pass 2

- `goal`: Ensure the browser proof cannot silently accept unexpected actor-page API behavior.
- `changes`: Recorded every REST request, allowed only the exact actor, country, bounded supporting reads, and position-group RPC, and made unknown API paths fail the run.
- `commands`: `node .vddp/scripts/actor-dossier-browser-smoke.mjs <playwright-core> http://127.0.0.1:4174 .vddp/artifacts/actor-dossier-layout`.
- `exit_codes`: 0.
- `artifacts`: `.vddp/artifacts/actor-dossier-layout/report.json`.
- `observations`: The browser issued only the expected actor-scoped and bounded support queries. `unexpectedApiRequests`, console errors, page errors, and request failures were all empty.
- `decision`: `keep` — the deterministic visual check now fails closed on integration drift.
- `risks`: The initial mobile check covered 390px but not older 320px displays.
- `next_todo`: Attack the implementation at a 320px viewport and run the full regression suite.

## Iteration 4 — adversarial round 1

- `goal`: Find residual grid layout, malformed markup, or regressions outside the focused actor-detail test.
- `changes`: No production changes were needed.
- `commands`: `git diff --check -- src/pages/ActorDetail.tsx src/test/actor-detail.test.tsx .vddp/scripts/actor-dossier-browser-smoke.mjs`; residual `xl:grid-cols-3` search within the dossier source; `npm test -- --run`.
- `exit_codes`: All commands exited 0.
- `artifacts`: Vitest terminal report.
- `observations`: No residual three-column dossier class or whitespace errors were found. All 109 test files and 525 tests passed.
- `decision`: `keep` — no regression or half-wired layout path was found.
- `risks`: A narrower viewport could still reveal overflow.
- `next_todo`: Add and inspect a 320px browser run.

## Iteration 5 — adversarial round 2

- `goal`: Break the section layout at a narrow viewport and recheck production compilation.
- `changes`: Added a 320x568 compact browser case to the smoke harness.
- `commands`: Browser smoke at 1440px, 390px, and 320px; `npm run lint -- --quiet`; `npm run build`; `git diff --check`.
- `exit_codes`: All commands exited 0.
- `artifacts`: `.vddp/artifacts/actor-dossier-layout/actor-dossier-compact.png`; `.vddp/artifacts/actor-dossier-layout/report.json`; `dist/`.
- `observations`: At 320px all three sections were 256px wide at x=32, vertically ordered, and produced no horizontal overflow. The screenshot was visually inspected. ESLint and production build passed; only the repository's existing large-chunk warnings remain.
- `decision`: `keep` — the requested layout is robust across desktop, standard mobile, and compact mobile widths.
- `risks`: The live/local database is currently empty, so visual proof uses a deterministic intercepted fixture rather than persisted records.
- `next_todo`: Let the user refresh the active local preview and review the new hierarchy.
