# Hafiz

Offline-first Quran memorization app (`hafizquran.app`), Expo Router + React Native (web, Android, iOS). Read `package.json` and source for versions/scripts.

## Core Contract

- Accurate Quran content, offline reading & local progress, optional sync preserving user data & ownership. Arabic RTL & English LTR, touch & keyboard, web & native share one contract.
- Simple ownership over extra layers: reuse existing feature components/adapters before adding wrappers; derive values instead of duplicating state; reserve React effects for external sync/lifecycle; keep domain logic testable offline.

## Project Map

- Read `docs/CODEBASE-MAP.md` first (domain-to-file/test index & glossary).
- `app/` routes; `components/` feature UI (`components/ui/` reusable controls); `lib/` SQLite, sync, themes, i18n, navigation, adapters; `assets/data/` protected datasets & Quran DB; `supabase/` schema, migrations, functions; `tests/`, `scripts/` checks. Never edit generated `dist/`, `public/data/`, or native builds.
- `user cases.md` lists user behavior; `docs/feature-tree.json` maps every screen, widget, transition, and shared flow (`docs/feature-tree.md`). Update `docs/feature-tree.json` in the same change when any of those or a user case changes (`tests/unit/feature-tree.test.ts`).
- Check active branch/worktree first and preserve unrelated edits. Modernization work uses its assigned worktree (`git worktree list`) and `docs/refactoring/RUNBOOK.md`; ordinary work stays in its checkout.

## Hard Constraints

- **Offline & persistence**: Local reading never depends on network. Preserve sync IDs, timestamps, soft deletes, and conflict semantics. Read local schema, server policies, and sync callers before persistence edits.
- **Optimistic UX**: Show actions immediately: write locally -> sync/call server -> reconcile -> roll back with a visible recoverable error if rejected. Move network-blocking flows toward this when touching them; server auth/account checks stay authoritative.
- **Protected Quran data**: Text, IDs, verse/word positions, page mappings, Arabic assets, fonts, and generated DBs require explicit data-change authorization. Preserve `NOTICE.md` licenses. Copy/share Unicode text, never `text_qcf2` glyphs. Preserve `v2_page` & page-font nav; replacing a page source needs 604-page validation. Runtime assets need native require maps, `scripts/pack-android-content.cjs`, and web copy/fetch handling.
- **Android APK compatibility**: APK packs Quran DB, datasets, and V4 pages. Classic pages and optional tafsirs download from `hafizquran.app` content-hashed font paths and `/data/tafsir-sources/`, verified against APK hashes. Web deploys must keep serving them unchanged for released APKs.
- **UI, RTL & themes**: Use `components/ui/` & `ResponsiveOverlay` (dismissal, focus restoration, scrolling, safe areas, keyboard avoidance). Use semantic theme tokens; fix overflow via sizing/wrapping, not shrinking typography unless requested. Put changed UI strings in Arabic RTL & English LTR; use `lib/ui/viewport.ts` for responsive checks. Cover light/white, beige, dark, AMOLED, and system themes; expand theme/locale/input checks when affected.
- **Engagement honesty**: Home, notifications, widgets, session end, Progress, recap, share card, and Settings must: state each figure's window & rule (e.g. "in your year", streak-counted days); never contradict at the same minute (same day count, stake, person across Home/widget/banner/notification); drop claims once false (server, streak, person, deadline); show deadlines as clock times, not countdowns; never inflate counts. Extend `tests/unit/engagement-lifecycle.test.ts` for new figures/claims.

## Trace the Whole Flow

- **Entry points**: tabs, reader, search, bookmarks, cold/warm deep links -> fix `lib/navigation/` helpers, not one caller.
- **Clients**: check sibling `.web`/`.native`/`.android`/`.ios` files; verify affected platforms, state untested targets.
- **Locales**: RTL/LTR ordering, gestures, bilingual strings.
- **State**: startup, loading, empty/error recovery, offline, account restore, reconnect, app resume — survive reload without stale async results.
- **Account**: local SQLite, remote sync, UI — verify merge/restore policy and cross-user isolation.

## Dev, Checks & Verification

- `npm run`: `start` (Expo), `web` (web client), `android`/`ios` (may rebuild/install — inspect target first and preserve installed app data).
- Fast gates: `npm run check` (typecheck, ESLint, `check:boundaries`, `test:scripts`), `typecheck`, `test:unit` (all Jest suites) or `-- --runTestsByPath <file>`, `build:web` (static export).
- `test:ui:phase` is report-only and can exit 0 on Playwright failures — inspect its summary/report.
- Match checks to risk (no stacked unrelated suites or repeating constituents via `verify:*`): docs/agent setup -> path/instruction check + `git diff --check`; localized source -> nearest check + `typecheck`; shared nav/data/DB/config -> relevant tests + `build:web`.
- Format scoped edits with `npm run format:changed` (`format` is repo-wide); follow existing ESLint/Prettier config. `build:db` regenerates protected Quran data (authorized data-pipeline task only).
- Visible UI -> `ui-visual-verification`; native -> `react-native-skills`. Use sanitized isolated fixtures, report browser & native evidence separately, preserve installed device app/data.
- Logic/state bugs: write a focused failing-then-passing regression (extend existing suite when it fits). Test owning behavior at one layer; add integration tests only for independently failing boundaries. Pure spacing/color fixes need rendered evidence, not markup-mirroring tests.

## Production & Migrations

- Read `docs/hetzner-migration.md` & `deploy/hetzner/` before infra/deploy/DB ops.
- Production: static Expo export behind Caddy + dedicated self-hosted Supabase, separate from ElPsyCongroo. Vercel & Supabase Cloud are retired — follow the private admin procedure (no old links/invented CLI). Keep secrets server-side; only intended public values in client bundles.
- `supabase/migrations/` files run on the next deploy from `main`. Merging one is a production schema change: requires owner authorization, single-transaction execution, and compatibility with current web & released Android. Always add a new file (applied migrations never rerun). Never target production for previews, migration experiments, or resets.

## Delivery & Android Release

- For implementation, align on observable outcomes at the start. Open one PR per requirement from a scoped task branch based on `origin/main`. Stack only dependent work and state the merge order. Keep explicitly local work local.
- Use the personal `pr-delivery` skill when available. Verify each PR against its current base, including applicable tests, builds, security, and an independent review of substantive behavior. In the PR, explain before and after, verification, visual comparisons or measurements when relevant, caveats, rollback and the recommended merge decision with risk. Use sanitized evidence only.
- Keep PRs open for the owner's final decision. Never push directly to `main`, enable auto-merge or release from a task branch. After an authorized merge, confirm the landed change and verify deployment separately. Learn from confirmed mistakes and preserve intentional decisions.
- **Android release**: No OTA updates — if a change affects Android-shipped code (`app/`, `components/`, `lib/`, `assets/`, native config, deps; not web-only/server-only/docs), include an `app.json` version bump in the PR. Check `expo.version` and `expo.android.versionCode` against both `main` and `https://hafizquran.app/downloads/android/latest.json` again before merge. Use the emulator and report any untested physical phone coverage. After merge, confirm the previous published release is in the history of `main`, then run `scripts/release-android.sh` from a clean checkout of the approved landed revision. Confirm the hosted version and checksum.

## Safe Ops & Docs

- Preserve other checkouts/services; stop only processes you started via recorded PID (never broad name/path matches).
- Document durable constraints and non-obvious reasons; update existing paragraphs when decisions change. Keep temp plans, research notes, review ledgers, and PR evidence outside the repo. User-facing docs omit contributor tooling/implementation details.
- `AGENTS.md` is canonical (`CLAUDE.md` imports it). Keep project rules here, personal workflows in `~/.agents/skills`, and use `council` when requested (model order/gate live in that skill, not project copies).
