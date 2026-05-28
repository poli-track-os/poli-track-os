# Event Timeline Links

## Iteration 1

goal: Fix event timeline links that 404 on the GitHub Pages deployment path.

changes:
- Replaced the timeline actor row's raw root-relative anchor with React Router `Link` in `src/pages/Timeline.tsx`.
- Added `src/test/timeline.test.tsx` to reproduce the basename failure and verify source evidence links stay external.

commands:
- `printenv AGENT_PROFILE`
- `ls -la`
- `rg -n "event timeline|timeline|EventTimeline|events timeline|href=|Link" .`
- `rg --files`
- `sed -n '1,260p' src/pages/Timeline.tsx`
- `sed -n '1,220p' src/App.tsx`
- `sed -n '1,220p' src/test/internal-links.test.ts`
- `sed -n '1,220p' src/test/app.test.tsx`
- `cat package.json`
- `sed -n '1,220p' src/components/ActorTimeline.tsx`
- `sed -n '1,220p' src/lib/internal-links.ts`
- `rg -n "political_events|source_url|event_timestamp|timeline" src supabase scripts --glob '!src/pages/Timeline.tsx'`
- `sed -n '1,180p' src/test/proposal-source-url.test.ts`
- `sed -n '1,220p' src/lib/proposal-source-url.ts`
- `sed -n '1,180p' src/test/actor-detail.test.tsx`
- `sed -n '1,180p' src/test/proposals.test.tsx`
- `sed -n '1,140p' vite.config.ts`
- `rg -n "VITE_APP_BASE_PATH|BASE_URL|basename|github pages|pages" README.md docs wiki .github src vite.config.ts`
- `rg -n '<a href=\{`/|href=\{`/|href=\{"/|href="/' src/pages src/components`
- `ls -la .vddp`
- `git status --short`
- `sed -n '1,120p' src/test/setup.ts`
- `sed -n '1,120p' src/components/SiteHeader.tsx`
- `sed -n '1,120p' src/components/SiteFooter.tsx`
- `sed -n '1,120p' src/components/ThemeModeProvider.tsx`
- `npx vitest run src/test/timeline.test.tsx`
- `rg -n '<a href=\{`/|href=\{`/|href=\{"/|href="/' src/pages src/components`
- `npx eslint src/pages/Timeline.tsx src/test/timeline.test.tsx`
- `npm run typecheck`
- `npx vitest run src/test/timeline.test.tsx`
- `node --input-type=module -e '...'` live timeline `source_url` shape check
- `npm run build`
- `npm run lint`
- `npx vitest run src/test/timeline.test.tsx`
- `npm test`
- `git diff -- src/pages/Timeline.tsx src/test/timeline.test.tsx`
- `git status --short`
- `ls -la dist`

exit_codes:
- `printenv AGENT_PROFILE`: 1, no profile set; defaulted to ENGINEERING.
- Initial `rg`/`sed`/`ls`/`cat` orientation commands: 0 except one malformed shell search attempt, which was retried with corrected quoting and exited 0.
- Baseline `npx vitest run src/test/timeline.test.tsx`: 1, reproduced actor href `/actors/actor-1` instead of `/poli-track-os/actors/actor-1`; second test query was too broad.
- Post-fix `npx vitest run src/test/timeline.test.tsx`: 0.
- Critique pass 1 root-relative anchor scan: 1, meaning no matches after the fix.
- `npx eslint src/pages/Timeline.tsx src/test/timeline.test.tsx`: 0.
- `npm run typecheck`: 0.
- Critique pass 1 rerun `npx vitest run src/test/timeline.test.tsx`: 0.
- Live source URL shape check: 0.
- `npm run build`: 0.
- `npm run lint`: 0 with existing warnings outside touched files.
- Critique pass 2 rerun `npx vitest run src/test/timeline.test.tsx`: 0.
- `npm test`: 0.
- Final `git diff`, `git status --short`, and `ls -la dist`: 0.

artifacts:
- `src/pages/Timeline.tsx`
- `src/test/timeline.test.tsx`
- `dist/index.html`
- `dist/assets/Timeline-BETtPgDk.js`
- `.vddp/2026-05-28-event-timeline-links.md`

observations:
- The deployed app is configured with `VITE_APP_BASE_PATH=/poli-track-os/` in `.github/workflows/deploy-pages.yml`.
- `Timeline.tsx` was the only page/component match for a root-relative internal anchor pattern.
- The regression test reproduced the 404-causing href before the fix.
- React Router `Link` renders the actor link as `/poli-track-os/actors/actor-1` under a basename.
- A live sample of 100 non-null timeline source URLs had `malformedSourceUrlCount: 0`; source evidence links should remain external anchors.
- Full tests passed: 84 files, 392 tests.
- Full lint passed with 158 warnings, all pre-existing outside the touched files.

decision: keep

risks:
- External upstream source URLs can still return a real upstream 404 later; this change only fixes app-internal actor links that were losing the deployment basename.
- The live source URL check sampled 100 rows, not the entire table.

next_todo:
- None for this bug. If users report evidence-source 404s separately, add source-specific fallback or URL normalization by data source.
