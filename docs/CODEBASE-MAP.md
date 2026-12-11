# Hafiz Codebase Map

1-file index mapping each domain to its routes, UI components, logic, and nearest unit tests. Read `AGENTS.md` for hard rules and `package.json` for scripts.

## Domain Index

- **Mushaf & Reader** — `app/(tabs)/mushaf.tsx`, `app/open.tsx` | `components/mushaf/` (`PageMushaf`, `MushafPage`, `AyahBlock`, `AyahDetailModal`, `WordDetailSheet`, `RecitationPlayerBar`) | `lib/mushaf/`, `lib/fonts/`, `lib/tafsir/`, `lib/translations/`, `lib/audio/`, `lib/word/`, `lib/qiraat/` | tests: `mushaf-core.test.ts`, `mushaf-fonts-and-page.test.tsx`, `page-mushaf-landing.test.tsx`, `word-detail-sheet.test.tsx`, `tafsir-selection.test.tsx`, `audio-session-owner.test.tsx`
- **Search & Navigation** — `app/(tabs)/search.tsx`, `app/+native-intent.ts`, `app/open.tsx` | `components/mushaf/GoToNavigator.tsx`, `components/ui/AppNavigation.tsx` | `lib/search/`, `lib/navigation/` (`open-mushaf`, `entry-route`, `reader-session`) | tests: `search-core.test.ts`, `search-results.test.tsx`, `navigation-and-routing.test.tsx`, `router-integration.test.tsx`
- **Hifz & Wird** — `app/hifz/` (`setup.tsx`, `memorize.tsx`, `review.tsx`) | `components/hifz/` (`HifzSetupFlow`, `RecitationPage`, `ReviewPhaseViews`, `WirdPlanCard`) | `lib/hifz/` (`daily-plan`, `plan`, `memorize`, `review`, `grading`, `similar`, `weak-spots`) | tests: `hifz-core.test.ts`, `hifz-memorize-and-review.test.ts`, `hifz-plan-and-unit-switch.test.ts`, `hifz-screens.test.tsx`, `mutashabihat-corpus.test.ts`
- **Flashcards, FSRS & Smart Decks** — `app/(tabs)/flashcards.tsx`, `app/flashcards/` (`session.tsx`, `vocab.tsx`) | `components/flashcards/` (`SessionCardViews`, `GradingButtons`, `DeckCardsSheet`, `SmartDeckFilterSheet`) | `lib/fsrs/` (`scheduler`, `review-transition`, `persist-review`, `queries`, `smart-decks`, `card-mutations`) | tests: `fsrs-core.test.ts`, `review-queue.test.ts`, `deck-sheets.test.tsx`, `smart-deck-similar-prompt.test.ts`, `session-due-date.test.tsx`
- **Habit & Engagement** — `app/(tabs)/home.tsx`, `app/onboarding.tsx`, `app/(tabs)/progress.tsx` | `components/home/`, `components/habit/`, `components/progress/` | `lib/habit/` (`streak`, `settle`, `reconcile`, `earn-back`, `grace`), `lib/engagement/` (`lifecycle`, `facts`, `home-card`, `copy-packs`) | tests: `engagement-lifecycle.test.ts`, `habit-core.test.ts`, `habit-wird-progress.test.ts`, `engagement-state.test.ts`, `session-end-logic.test.ts`
- **Notifications & Widgets** — `app/reminder.tsx` | `components/notifications/`, `components/settings/HomeWidgetSettings.tsx`, `components/habit/WidgetOfferCard.tsx` | `lib/notifications/` (`planner`, `schedule`, `platform*`, `web-push*`), `lib/widget/` (`load`, `timeline`, `publish*`, `platform.android`) | tests: `notifications-planner.test.ts`, `notifications-schedule.test.ts`, `web-push.test.tsx`, `widget-core.test.ts`, `widget-publishing.test.tsx`
- **Database & Offline** — `app/_layout.tsx` | `components/ui/DatabaseErrorState.tsx`, `components/ui/OfflineBanner.tsx` | `lib/database/` (`schema`, `connection-owner`, `init`, `bridge-connection`, `bundled-database*`, `native-loaders*`) | tests: `database-core-and-worker.test.ts`, `database-bridge.test.tsx`, `schema-and-migrations.test.ts`, `outbox-atomicity.test.tsx`, `content-import-safety.test.ts`
- **Auth, Sync & Quran Foundation** — `app/auth/` (`login`, `signup`, `callback`, `qf-callback`, `reset-password`) | `components/auth/`, `components/sync/RestoreConsent.tsx`, `components/settings/AccountSyncCard.tsx` | `lib/auth/` (`coordinator`, `store`, `oauth`, `commands`), `lib/database/sync*.ts`, `lib/sync/useSync.ts`, `lib/quran-foundation/` | tests: `auth-core.test.ts`, `auth-runtime-store.test.ts`, `sync-restore-contract.test.ts`, `sync-concurrency.test.tsx`, `qf-sync-owner.test.ts`
- **Reflections, Notes & Board** — `app/(tabs)/reflection-feed.tsx`, `app/(tabs)/reflection-journey.tsx`, `app/(tabs)/leaderboard.tsx`, `app/profile/` | `components/reflections/`, `components/notes/`, `components/social/`, `components/profile/`, `components/reflection-journey/` | `lib/reflections/`, `lib/notes/queries.ts`, `lib/social/`, `lib/board/`, `lib/leaderboard/api.ts`, `lib/profile/`, `lib/achievements/` | tests: `reflection-core.test.ts`, `reflection-mutations.test.tsx`, `bookmarks-notes-and-preview.test.tsx`, `social-core.test.ts`, `board-screen.test.tsx`
- **Settings, Themes, i18n, UI & Zayt** — `app/(tabs)/settings.tsx`, `app/dev/zayt.tsx`, `app/about.tsx`, `app/privacy.tsx`, `app/terms.tsx` | `components/ui/` (`ResponsiveOverlay`, `Button`, `Card`, `Text`, `Field`), `components/settings/`, `components/zayt/`, `components/app-update/` | `lib/settings/`, `lib/i18n/`, `lib/ui/` (`viewport`, `direction`, `reduced-motion`), `lib/zayt/`, `lib/app-update/` | tests: `settings-behavior.test.tsx`, `i18n-and-catalog.test.ts`, `ui-primitives.test.tsx`, `rtl-component-contracts.test.tsx`, `zayt-core.test.ts`

All listed tests live in `tests/unit/`.

## Conventions & Key Docs

- **Platform files**: `.web.ts(x)` (web), `.native.ts(x)` (Android+iOS), `.android.ts(x)` / `.ios.ts(x)` (single OS). Always inspect sibling files.
- **Native & deploy**: `modules/` (Android native modules), `scripts/pack-android-content.cjs`, `docs/android-home-widgets.md`, `docs/hetzner-migration.md`, `deploy/hetzner/`.
- **Contracts**: `docs/feature-tree.json` (`tests/unit/feature-tree.test.ts`), `docs/study/pre-registration.md` (`tests/unit/study-boundaries.test.ts`), `docs/copy-packs.md`.

## Domain Glossary

- **Ayah reference**: Surah + Ayah numbers (not _Verse ID_ / _Ayah ID_).
- **Word reference**: Ayah reference + 1-based word position (not _Word ID_ / _token index_).
- **Mushaf page**: 1 of 604 canonical pages (not _Screen_ / _document page_).
- **Reading selection**: Active Ayah/word range for reader actions (not _Highlight_ / _selected text_).
- **Study card**: Persisted review item with Quran target + scheduling state (not _Flashcard row_ / _FSRS card_).
- **Review deck**: Named study-card group sharing review policy & limits (not _Card list_ / _collection_).
- **Smart deck**: Review deck driven by Quran relationships/content rules (not _Virtual deck_ / _dynamic filter_).
- **Deck review policy**: Limits, ordering, retention target, learning steps, enabled review modes (not _Scheduler config_ / _deck options_).
- **Review mode**: Card Q&A perspective: next Ayah, translation, word meaning (not _Card side_ / _test type_).
- **Review transition**: Scheduling result of rating a card at a timestamp: next state, review record, same-day requeue (not _Grade result_ / _card update_).
- **Review session**: Ordered run through due study cards including same-day requeued cards (not _Review screen_ / _study run_).
- **Private note**: Owner-only content attached to Quran material (not _Reflection_).
- **Reflection**: User commentary that may appear in reflection feed & public interactions (not _Note_ / _private note_).
