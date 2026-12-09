import type { Session } from "@supabase/supabase-js";
import { observeAuthSession } from "@/lib/auth/commands";
import { MUTASHABIHAT_DATA_VERSION, refreshMutashabihatRows } from "@/lib/database/mutashabihat-rows";
import { fullSync } from "@/lib/database/sync";
import { SMART_DECK_IDS } from "@/lib/fsrs/smart-decks";
import { insertRow, makeStudyCardRow, putSetting, SYNTHETIC_NEW_ISO as NEW, SYNTHETIC_OLD_ISO as OLD } from "@/tests/jest/fsrs";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("../../assets/data/mutashabihat/nourquran_hafiz_excluded_cards.json", () => ({
  cards: ["mutashabihat:synthetic-excluded:0"],
}));

const EXCLUDED = "mutashabihat:synthetic-excluded:0";
const USER_ID = "00000000-0000-4000-8000-000000000001";
const GROUP = "nq-sim-6b0cb090bae7db";
const RETIRED = `mutashabihat:${GROUP}:1`;
const KEPT = `mutashabihat:${GROUP}:0`;
const RELABELLED = `mutashabihat:${GROUP}:2`;

let mockSession: Session | null = null;
const mockRows = new Map<string, Record<string, unknown>[]>();

class MockQuery {
  private since: string | null = null;
  constructor(private readonly table: string) {}
  select() { return this; }
  eq() { return this; }
  gt(_column: string, value: string) { this.since = value; return this; }
  order() { return this; }
  async range(start: number, end: number) {
    const rows = (mockRows.get(`${this.table}:${this.since === null ? "restore" : "incremental"}`) ?? [])
      .map((row) => ({ user_id: USER_ID, synced_at: NEW, ...row }))
      .filter((row) => this.since === null || row.synced_at > this.since);
    return { data: rows.slice(start, end + 1), error: null };
  }
}

jest.mock("@/lib/auth/store", () => ({
  useAuthStore: { getState: () => ({ user: mockSession?.user ?? null, session: mockSession }) },
}));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabase: { from: (table: string) => new MockQuery(table) },
}));
jest.mock("@/lib/database/sync-queue", () => ({
  ...jest.requireActual<typeof import("@/lib/database/sync-queue")>("@/lib/database/sync-queue"),
  getPendingSyncEntries: async () => [],
}));
jest.mock("@/lib/achievements/queries", () => ({
  ...jest.requireActual<typeof import("@/lib/achievements/queries")>("@/lib/achievements/queries"),
  backfillAchievements: async () => 0,
}));

const groups = [[GROUP, "similar", "وَمَثَلُ ٱلَّذِينَ يُنفِقُونَ أَمْوَٰلَهُمُ", "nourquran:similars", 0]] as const;
const refs = [
  [GROUP, 0, 2, 261, "البقرة", "ينفقون", "وَٱعْلَمْ أَنَّ ٱللَّهَ عَزِيزٌ حَكِيمٌ", "مَّثَلُ ٱلَّذِينَ يُنفِقُونَ", "أَمْوَٰلَهُمْ"],
  [GROUP, 2, 2, 265, "البقرة", "بربوة", "ٱلْكَٰفِرِينَ", "وَمَثَلُ ٱلَّذِينَ يُنفِقُونَ أَمْوَٰلَهُمُ", "ٱبْتِغَآءَ"],
] as const;
const rowsFile = { schema_version: "1.0", version: MUTASHABIHAT_DATA_VERSION, groups, refs };

const remoteCard = (id: string, overrides: Record<string, string | number | null> = {}) =>
  makeStudyCardRow(id, {
    deck_id: id.startsWith("mutashabihat:") ? SMART_DECK_IDS.mutashabihat : id.startsWith("similar-tail:") ? SMART_DECK_IDS.similarTails : "synthetic",
    due: "2026-04-01T00:00:00.000Z", stability: 9.5, difficulty: 4.2, elapsed_days: 3, scheduled_days: 9, reps: 3,
    ...overrides,
  });

const remoteLog = (cardId: string, reviewedAt: string) => ({
  card_id: cardId, rating: 3, state: 2, due: "2026-04-01T00:00:00.000Z",
  stability: 9.5, difficulty: 4.2, elapsed_days: 3, scheduled_days: 9, reviewed_at: reviewedAt,
});

let store: OutboxDatabase;
const minutesAfter = (time: string, minutes: number) => new Date(Date.parse(time) + minutes * 60_000).toISOString();
const card = (id: string) => store.sql.prepare("SELECT * FROM study_cards WHERE id = ?").get(id) as Record<string, unknown> | undefined;
const queued = () => store.sql.prepare("SELECT operation, row_id, data FROM sync_queue WHERE table_name = 'study_cards' ORDER BY id").all() as { operation: string; row_id: string; data: string }[];
const logCount = (id: string) => (store.sql.prepare("SELECT COUNT(*) AS n FROM study_log WHERE card_id = ?").get(id) as { n: number }).n;

beforeEach(async () => {
  mockRows.clear();
  observeAuthSession(null);
  const payload = Buffer.from(JSON.stringify({ sub: USER_ID, session_id: "10000000-0000-4000-8000-000000000001" })).toString("base64url");
  mockSession = {
    user: { id: USER_ID, aud: "authenticated", created_at: OLD, app_metadata: {}, user_metadata: {} },
    access_token: `e30.${payload}.c2ln`, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600,
  };
  observeAuthSession(mockSession);
  jest.spyOn(console, "warn").mockImplementation(() => {});
  store = await openOutboxDatabase();
  const g = store.sql.prepare("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES (?, ?, ?, ?, ?)");
  for (const row of groups) g.run(...row);
  const r = store.sql.prepare("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar, tail_5, pre_text, similar_text, post_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const row of refs) r.run(...row);
  await refreshMutashabihatRows(store.db, async () => rowsFile);
});

afterEach(async () => {
  await store.close();
  mockSession = null;
  observeAuthSession(null);
  jest.restoreAllMocks();
});

describe("a retired similar-verse card arriving from the account", () => {
  it.each([RETIRED, EXCLUDED])("deletes %s on restore, queues its upload and keeps its log", async (id) => {
    mockRows.set("study_cards:restore", [remoteCard(id), remoteCard(KEPT), remoteCard("2:255")]);
    mockRows.set("study_log:restore", [remoteLog(id, "2026-01-10T08:00:00.000Z"), remoteLog(id, OLD)]);

    expect((await fullSync(store.db)).accountRestored).toBe(true);
    expect(card(id)?.deleted_at).toEqual(expect.any(String));
    expect(queued().map((e) => [e.operation, e.row_id])).toEqual([["DELETE", id]]);
    expect(JSON.parse(queued()[0].data)).toMatchObject({ id, deck_id: SMART_DECK_IDS.mutashabihat, reps: 3 });
    expect(logCount(id)).toBe(2);

    await refreshMutashabihatRows(store.db, async () => rowsFile);
    expect(queued()).toHaveLength(1);
  });

  it.each([RETIRED, EXCLUDED])("deletes %s on a pull and keeps it deleted across later pulls", async (id) => {
    for (const [k, v] of [
      [`sync_account_restore_${USER_ID}_20260614_account_restore_v1`, "true"],
      [`sync_initial_backfill_${USER_ID}_20260525_sync_v1`, "true"],
      [`sync_user_settings_backfill_${USER_ID}_20260528_user_settings_v1`, "true"],
      [`sync_habit_backfill_${USER_ID}_20261113_habit_v1`, "true"],
      ["last_pull_at", OLD],
    ]) putSetting(store.sql, k, v, OLD);

    mockRows.set("study_cards:incremental", [remoteCard(id)]);
    mockRows.set("study_log:incremental", [remoteLog(id, "2026-01-20T08:00:00.000Z")]);
    await fullSync(store.db);
    const deletedAt = card(id)?.deleted_at as string;
    expect(deletedAt).toEqual(expect.any(String));
    expect(queued().map((e) => [e.operation, e.row_id])).toEqual([["DELETE", id]]);
    expect(logCount(id)).toBe(1);

    const reviewedAgain = minutesAfter(deletedAt, 1);
    mockRows.set("study_cards:incremental", [remoteCard(id, { updated_at: reviewedAgain, last_review: reviewedAgain, reps: 4, synced_at: reviewedAgain })]);
    await fullSync(store.db);
    expect(card(id)?.deleted_at).toBe(deletedAt);
    expect(queued()).toHaveLength(1);

    const echoed = minutesAfter(reviewedAgain, 1);
    mockRows.set("study_cards:incremental", [remoteCard(id, { updated_at: echoed, deleted_at: echoed, synced_at: echoed })]);
    await fullSync(store.db);
    expect(card(id)?.deleted_at).toEqual(expect.any(String));
    expect(queued()).toHaveLength(1);
  });

  it("catches a live excluded card on launch when rows are current, and leaves live non-retired cards untouched", async () => {
    insertRow(store.sql, "study_cards", remoteCard(EXCLUDED));
    const load = jest.fn(async () => rowsFile);
    await expect(refreshMutashabihatRows(store.db, load)).resolves.toEqual({ replaced: false, retiredCards: [EXCLUDED] });
    expect(load).not.toHaveBeenCalled();
    expect(card(EXCLUDED)?.deleted_at).toEqual(expect.any(String));
    expect(queued().map((e) => [e.operation, e.row_id])).toEqual([["DELETE", EXCLUDED]]);

    store.sql.exec("DELETE FROM study_cards; DELETE FROM sync_queue;");
    const liveIds = [KEPT, RELABELLED, "2:255", `similar-tail:${GROUP}:1`];
    mockRows.set("study_cards:restore", liveIds.map((id) => remoteCard(id)));
    await fullSync(store.db);
    for (const id of liveIds) expect(card(id)).toMatchObject({ deleted_at: null, reps: 3, updated_at: NEW });
    expect(queued()).toEqual([]);
  });
});
