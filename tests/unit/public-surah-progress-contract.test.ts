import { expectSource, readSource } from "@/tests/jest/source-contract";

const migrationPath = "supabase/migrations/20260614120000_public_surah_progress_from_study_cards.sql";

describe("public Surah Progress aggregate contract", () => {
  it("maintains public_surah_progress from synced study_cards on the server", () => {
    expectSource(readSource(migrationPath), {
      contain: [
        "CREATE SCHEMA IF NOT EXISTS private;",
        "CREATE TABLE IF NOT EXISTS public.public_surah_progress",
        "ALTER TABLE public.public_surah_progress ENABLE ROW LEVEL SECURITY",
        'CREATE POLICY "Public surah progress is publicly readable"',
        "CREATE OR REPLACE FUNCTION private.refresh_public_surah_progress_for_user",
        "CREATE TRIGGER study_cards_public_surah_progress_insert",
        "CREATE TRIGGER study_cards_public_surah_progress_update",
        "CREATE TRIGGER study_cards_public_surah_progress_delete",
        "REFERENCING NEW TABLE AS new_rows",
        "REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows",
        "SELECT DISTINCT user_id FROM public.study_cards",
      ],
    });
  });

  it("keeps the server aggregate aligned with local Surah Progress card filters", () => {
    expectSource(readSource("lib/profile/progress.ts"), {
      contain: [
        "word:%",
        "MUTASHABIHAT_DECK_ID",
        "SMART_DECK_IDS.mutashabihat",
        "SMART_DECK_IDS.similarTails",
        "SMART_DECK_IDS.qiraat",
        "SMART_DECK_IDS.reasonsOfRevelation",
      ],
    });
    expectSource(readSource(migrationPath), {
      contain: [
        "word:%",
        "default-mutashabihat",
        "default-similar-tails",
        "default-qiraat",
        "default-reasons-of-revelation",
        "mutashabihat:%",
        "reps > 0 OR last_review IS NOT NULL",
      ],
    });
  });

  it("keeps SECURITY DEFINER functions out of the exposed public schema", () => {
    const migration = readSource(migrationPath);
    const fns = [...migration.matchAll(/CREATE OR REPLACE FUNCTION ([\w.]+)[\s\S]*?SECURITY DEFINER/g)].map((m) => m[1]);
    expect(fns.length).toBeGreaterThan(0);
    expect(fns.every((name) => name.startsWith("private."))).toBe(true);
    expect(migration).toContain("REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;");
  });

  it("refreshes public aggregates after normal client sync completes", () => {
    const syncHook = readSource("lib/sync/useSync.ts");
    const fullSyncIndex = syncHook.indexOf(": await fullSync(db);");
    const updateStatsIndex = syncHook.indexOf("await updateProfileStats(db).catch");
    expect(syncHook).toContain('import { updateProfileStats } from "@/lib/fsrs/leaderboard-sync";');
    expect(fullSyncIndex).toBeGreaterThanOrEqual(0);
    expect(updateStatsIndex).toBeGreaterThan(fullSyncIndex);
  });
});
