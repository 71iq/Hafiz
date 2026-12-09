import * as fc from "fast-check";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { boardRead, boardViewSchema, fetchBoard, joinBoard } from "@/lib/board/api";
import type { DatabaseExecutor } from "@/lib/database/types";
import { loadPageCards, type PageCard } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN, parseHifzPlan } from "@/lib/hifz/plan";
import { strings } from "@/lib/i18n/strings";
import { fetchPublicAchievementUnlocks, fetchPublicProfile, fetchPublicSurahProgress } from "@/lib/leaderboard/api";
import { fetchProfileSummary, saveProfilePrivacy } from "@/lib/profile/privacy";
import {
  approximatePagesFromAyahs,
  deviceUtcOffsetMinutes,
  LEVEL_BANDS,
  levelBand,
  memorizedPagesFromCards,
  newPagesPerDay,
  offsetBand,
  paceBand,
  socialBands,
} from "@/lib/social/bands";
import { loadWithSocialCache } from "@/lib/social/cache";
import { socialFailureMessage } from "@/lib/social/messages";
import { captureSocialOwner, requireSocialOwner } from "@/lib/social/owner";
import { readLocalBoardInputs, readLocalSocialBands } from "@/lib/social/queries";
import { classifyRemoteError, socialFailureOf } from "@/lib/social/remote";
import { formatSocialDate } from "@/lib/social/text";
import { deferred } from "@/tests/jest/async";
import { bearerSubject, signedIn, signedOut, type FakeAuthState } from "./social-test-auth";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("@/lib/hifz/pages", () => ({
  ...jest.requireActual<typeof import("@/lib/hifz/pages")>("@/lib/hifz/pages"),
  loadPageCards: jest.fn(),
}));

const mockRpc = jest.fn<Promise<{ data: unknown; error: unknown }>, [string, Record<string, unknown>]>();
const mockHeaders: Record<string, string> = {};
const mockTables = new Map<string, { data: unknown; error: unknown }>();
const mockSelections: Array<{ table: string; columns: string }> = [];
let mockConfigured = true;
let mockAuth: FakeAuthState;
let mockClientSession: FakeAuthState["session"];

function mockFrom(table: string) {
  const result = mockTables.get(table) ?? { data: [], error: null };
  const query = Object.assign(Promise.resolve(result), {
    maybeSingle: () => Promise.resolve(result),
    select: (columns: string) => {
      mockSelections.push({ table, columns });
      return query;
    },
    eq: () => query,
    order: () => query,
  });
  return query;
}

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => mockConfigured,
  supabaseAnonKey: () => "synthetic-public-key",
  supabase: {
    supabaseKey: "synthetic-public-key",
    rpc: (fn: string, args: Record<string, unknown>) =>
      require("./social-test-auth").rpcBuilder(mockRpc(fn, args), mockHeaders),
    from: (table: string) => mockFrom(table),
    auth: { getSession: async () => ({ data: { session: mockClientSession }, error: null }) },
  },
}));
jest.mock("@/lib/auth/store", () => ({ useAuthStore: { getState: () => mockAuth } }));

const USER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const signIn = (state: FakeAuthState) => {
  mockAuth = state;
  mockClientSession = state.session;
};
const owner = () => requireSocialOwner(USER);

const boardInputs = { bands: { levelBand: "juz_amma", paceBand: "light", utcOffsetMinutes: 180 }, weekStart: 6 } as const;
const readyBoard = {
  status: "ready",
  week_start: "2026-11-09",
  member_count: 5,
  min_members: 5,
  standings: [
    { rank: 1, name: "Little Star", uses_nickname: true, avatar_url: null, points: 3, streak: 4, is_me: false },
    { rank: 2, name: "Member B", uses_nickname: false, avatar_url: null, points: 2, streak: 1, is_me: true },
  ],
};

async function waitForRpc() {
  for (let i = 0; i < 20 && mockRpc.mock.calls.length === 0; i += 1) await Promise.resolve();
  expect(mockRpc).toHaveBeenCalled();
}

beforeEach(async () => {
  mockRpc.mockReset();
  for (const key of Object.keys(mockHeaders)) delete mockHeaders[key];
  mockTables.clear();
  mockSelections.length = 0;
  mockConfigured = true;
  signIn(signedIn(USER));
  jest.mocked(loadPageCards).mockReset();
  await AsyncStorage.clear();
});

describe("board adapter & profile API (SOC-01, SB-01)", () => {
  const read = boardRead(boardInputs, "2026-11-13");

  it("parses board states, validates schema, never exposes ids, and joins with bands", async () => {
    mockRpc.mockResolvedValue({ data: { ...readyBoard, standings: readyBoard.standings.slice(0, 1) }, error: null });
    const view = await fetchBoard(boardInputs, "2026-11-13", owner());
    expect(mockRpc).toHaveBeenCalledWith("get_board", {
      p_level_band: "juz_amma",
      p_pace_band: "light",
      p_utc_offset_minutes: 180,
      p_today: "2026-11-13",
      p_week_start: 6,
    });
    expect(view).toEqual({
      status: "ready",
      weekStart: "2026-11-09",
      memberCount: 5,
      minMembers: 5,
      standings: [{ rank: 1, name: "Little Star", usesNickname: true, avatarUrl: null, points: 3, streak: 4, isMe: false }],
    });
    expect(boardViewSchema.safeParse({ status: "gathering", week_start: "2026-11-09", member_count: 2, min_members: 5 }).success).toBe(true);
    expect(boardViewSchema.safeParse({ status: "ready", week_start: "2026-11-09" }).success).toBe(false);

    mockRpc.mockClear();
    mockRpc.mockResolvedValue({ data: { status: "gathering", week_start: "2026-11-09", member_count: 1, min_members: 5 }, error: null });
    await joinBoard({ nickname: "Little Star", inputs: boardInputs, today: "2026-11-13" }, owner());
    expect(mockRpc.mock.calls[0]).toEqual([
      "join_board",
      {
        p_nickname: "Little Star",
        p_level_band: "juz_amma",
        p_pace_band: "light",
        p_utc_offset_minutes: 180,
        p_today: "2026-11-13",
        p_week_start: 6,
      },
    ]);
    expect(bearerSubject(mockHeaders.Authorization)).toBe(USER);
  });

  it("enforces viewer/public-key isolation on profile summary and saves privacy choices", async () => {
    mockRpc.mockResolvedValue({ data: { streak: null, juz_completed: [30] }, error: null });
    await expect(fetchProfileSummary(OTHER, USER)).resolves.toEqual({ streak: null, juzCompleted: [30] });
    expect(bearerSubject(mockHeaders.Authorization)).toBe(USER);

    mockRpc.mockClear();
    await expect(fetchProfileSummary(OTHER)).rejects.toMatchObject({ failure: { kind: "account_changed" } });
    expect(mockRpc).not.toHaveBeenCalled();

    signIn(signedOut());
    mockClientSession = signedIn(USER).session;
    mockRpc.mockResolvedValue({ data: { streak: 3, juz_completed: null }, error: null });
    await expect(fetchProfileSummary(OTHER)).resolves.toEqual({ streak: 3, juzCompleted: null });
    expect(mockHeaders.Authorization).toBe("Bearer synthetic-public-key");

    signIn(signedOut());
    mockRpc.mockReset();
    const pending = deferred<{ data: unknown; error: unknown }>();
    mockRpc.mockReturnValue(pending.promise);
    const load = fetchProfileSummary(OTHER);
    await waitForRpc();
    signIn(signedIn(USER));
    pending.resolve({ data: { streak: 9, juz_completed: [1] }, error: null });
    await expect(load).rejects.toMatchObject({ failure: { kind: "account_changed" } });

    mockRpc.mockResolvedValue({
      data: { board_joined: true, board_nickname: "Little Star", show_streak: true, show_juz_completions: false, is_minor: false },
      error: null,
    });
    await expect(saveProfilePrivacy({ showStreak: true, showJuzCompletions: false }, owner())).resolves.toEqual({
      boardJoined: true,
      boardNickname: "Little Star",
      showStreak: true,
      showJuzCompletions: false,
    });
    expect(mockRpc).toHaveBeenCalledWith("set_profile_privacy", { p_show_streak: true, p_show_juz_completions: false });
    expect(bearerSubject(mockHeaders.Authorization)).toBe(USER);
  });

  it("caches per account offline, falls back on network failure, surfaces server refusals, and drops corrupt cache", async () => {
    mockRpc.mockResolvedValue({ data: readyBoard, error: null });
    const fresh = await loadWithSocialCache({
      userId: USER,
      name: "board",
      read,
      offline: false,
      now: () => new Date("2026-11-13T08:00:00.000Z"),
    });
    expect(fresh.source).toBe("network");

    mockRpc.mockReset();
    const cached = await loadWithSocialCache({ userId: USER, name: "board", read, offline: true });
    expect(mockRpc).not.toHaveBeenCalled();
    expect(cached).toMatchObject({ source: "cache", savedAt: "2026-11-13T08:00:00.000Z" });
    expect(cached.data).toMatchObject({ status: "ready", standings: [{ rank: 1 }, { rank: 2 }] });

    signIn(signedIn(OTHER));
    await expect(loadWithSocialCache({ userId: OTHER, name: "board", read, offline: true })).rejects.toMatchObject({
      failure: { kind: "offline" },
    });

    signIn(signedIn(USER));
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: "TypeError: Network request failed" } });
    await expect(loadWithSocialCache({ userId: USER, name: "board", read, offline: false })).resolves.toMatchObject({
      source: "cache",
    });

    mockRpc.mockResolvedValueOnce({ data: null, error: { code: "P0001", message: "invalid_bands" } });
    await expect(loadWithSocialCache({ userId: USER, name: "board", read, offline: false })).rejects.toMatchObject({
      failure: { kind: "rejected", code: "invalid_bands" },
    });

    await AsyncStorage.setItem(
      `hafiz_social_cache_v1:${USER}:board`,
      JSON.stringify({ savedAt: "2026-11-13T08:00:00.000Z", payload: { status: "broken" } }),
    );
    await expect(loadWithSocialCache({ userId: USER, name: "board", read, offline: true })).rejects.toMatchObject({
      failure: { kind: "offline" },
    });
  });

  it("classifies remote errors and localizes Board refusals", () => {
    expect(classifyRemoteError(new TypeError("Failed to fetch"))).toEqual({ kind: "offline" });
    expect(classifyRemoteError({ message: "invalid_nickname" })).toEqual({ kind: "rejected", code: "invalid_nickname" });
    expect(classifyRemoteError({ message: "duplicate key" })).toEqual({ kind: "failed", message: "duplicate key" });
    const error = { code: "P0001", message: "invalid_nickname" };
    expect(socialFailureOf(error)).toEqual({ kind: "rejected", code: "invalid_nickname" });
    expect(socialFailureMessage(error, strings.ar)).toBe(strings.ar.socialErrorNickname);
    expect(socialFailureMessage({ message: "upstream exploded" }, strings.en)).toBe(strings.en.socialErrorGeneric);
  });

  it("binds requests strictly to the starting account and session", async () => {
    mockRpc.mockResolvedValue({ data: readyBoard, error: null });
    await fetchBoard(boardInputs, "2026-11-13", owner());
    expect(bearerSubject(mockHeaders.Authorization)).toBe(USER);

    mockRpc.mockReset();
    const captured = owner();
    mockClientSession = signedIn(OTHER).session;
    await expect(fetchBoard(boardInputs, "2026-11-13", captured)).rejects.toMatchObject({
      failure: { kind: "account_changed" },
    });
    expect(mockRpc).not.toHaveBeenCalled();

    signIn(signedIn(USER));
    const pending = deferred<{ data: unknown; error: unknown }>();
    mockRpc.mockReturnValue(pending.promise);
    const load = loadWithSocialCache({ userId: USER, name: "board", read, offline: false });
    await waitForRpc();
    signIn(signedIn(OTHER));
    pending.resolve({ data: readyBoard, error: null });
    await expect(load).rejects.toMatchObject({ failure: { kind: "account_changed" } });
    expect(await AsyncStorage.getItem(`hafiz_social_cache_v1:${USER}:board`)).toBeNull();
    expect(await AsyncStorage.getItem(`hafiz_social_cache_v1:${OTHER}:board`)).toBeNull();

    signIn(signedIn(USER));
    const firstSignIn = owner();
    signIn(signedIn(USER, "00000000-0000-4000-9000-000000000002"));
    expect(firstSignIn.isCurrent()).toBe(false);

    signIn(signedOut());
    await expect(loadWithSocialCache({ userId: USER, name: "board", read, offline: true })).rejects.toMatchObject({
      failure: { kind: "account_changed" },
    });
    expect(captureSocialOwner(USER)).toBeNull();
  });
});

describe("social bands & local device inputs (8.13, STR-28)", () => {
  it.each([
    [0, "starting"],
    [19.9, "starting"],
    [20, "juz_amma"],
    [60, "juz_amma"],
    [60.5, "juz_4_15"],
    [300, "juz_4_15"],
    [300.5, "juz_16_29"],
    [603, "juz_16_29"],
    [604, "hafiz"],
    [-5, "starting"],
    [Number.NaN, "starting"],
  ] as const)("levelBand(%s) === %s", (pages, band) => {
    expect(levelBand(pages)).toBe(band);
  });

  it("levelBand never moves down as more pages are memorized", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 604, noNaN: true }), fc.double({ min: 0, max: 604, noNaN: true }), (a, b) => {
        const [low, high] = a <= b ? [a, b] : [b, a];
        return LEVEL_BANDS.indexOf(levelBand(low)) <= LEVEL_BANDS.indexOf(levelBand(high));
      }),
    );
  });

  it.each([
    [0, "maintenance"],
    [-1, "maintenance"],
    [Number.NaN, "maintenance"],
    [0.25, "light"],
    [1 / 3, "light"],
    [0.5, "half_page"],
    [0.99, "half_page"],
    [1, "page_plus"],
    [2, "page_plus"],
  ] as const)("paceBand(%s) === %s", (pages, band) => {
    expect(paceBand(pages)).toBe(band);
  });

  it("buckets UTC offsets, converts local inputs, and combines bands", () => {
    for (const [min, expected] of [
      [0, 0],
      [-60, 0],
      [60, 1],
      [180, 2],
      [-180, -1],
      [330, 3],
      [-720, -6],
      [840, 7],
    ] as const) {
      expect(offsetBand(min)).toBe(expected);
    }
    for (let m = -720; m <= 840; m += 15) expect(offsetBand(m)).toBe(Math.floor(m / 120 + 0.5));
    const at = new Date("2026-11-13T12:00:00Z");
    const tzSpy = jest.spyOn(at, "getTimezoneOffset").mockReturnValue(-180);
    expect(deviceUtcOffsetMinutes(at)).toBe(180);
    tzSpy.mockRestore();

    expect(approximatePagesFromAyahs(0)).toBe(0);
    expect(approximatePagesFromAyahs(103)).toBeCloseTo(10);
    expect(approximatePagesFromAyahs(6236)).toBe(604);
    expect(approximatePagesFromAyahs(-3)).toBe(0);

    expect(newPagesPerDay(parseHifzPlan(null))).toBe(0);
    expect(newPagesPerDay(parseHifzPlan("not json"))).toBe(0);
    expect(newPagesPerDay(parseHifzPlan('{"method":"page"}'))).toBe(0);
    expect(newPagesPerDay(parseHifzPlan(JSON.stringify({ ...DEFAULT_HIFZ_PLAN, method: "review_only" })))).toBe(0);
    expect(paceBand(newPagesPerDay(parseHifzPlan(JSON.stringify(DEFAULT_HIFZ_PLAN))))).toBe("half_page");
    expect(paceBand(newPagesPerDay(parseHifzPlan('{"newPerDay":1}')))).toBe("page_plus");
    expect(newPagesPerDay(parseHifzPlan('{"new_per_day":2}'))).toBe(DEFAULT_HIFZ_PLAN.newPerDay);

    expect(levelBand(memorizedPagesFromCards({ memorizedPageCards: 604, memorizedAyahCards: 0 }))).toBe("hafiz");
    expect(levelBand(memorizedPagesFromCards({ memorizedPageCards: 20, memorizedAyahCards: 0 }))).toBe("juz_amma");
    expect(levelBand(memorizedPagesFromCards({ memorizedPageCards: 0, memorizedAyahCards: 6236 }))).toBe("hafiz");
    expect(memorizedPagesFromCards({ memorizedPageCards: 30, memorizedAyahCards: 103 })).toBe(30);
    expect(memorizedPagesFromCards({ memorizedPageCards: Number.NaN, memorizedAyahCards: -1 })).toBe(0);

    expect(socialBands({ memorizedPages: 58, newPerDayPages: 0.5, utcOffsetMinutes: 180 })).toEqual({
      levelBand: "juz_amma",
      paceBand: "half_page",
      utcOffsetMinutes: 180,
    });
  });

  it("derives bands and week start from local device DB", async () => {
    const pageCard = (page: number, tier: PageCard["tier"], rating: number): PageCard =>
      ({ page, tier, row: { id: `page:madani15:${page}` }, history: { grades: [{ date: "2026-11-01", rating }] } }) as unknown as PageCard;
    const fakeDb = (options: { plan: unknown; ayahCards: number; settings?: Record<string, string> }): DatabaseExecutor =>
      ({
        getFirstAsync: async (sql: string) =>
          sql.includes("hifz_plan")
            ? options.plan === null
              ? null
              : { value: JSON.stringify(options.plan) }
            : { count: options.ayahCards },
        getAllAsync: async () => Object.entries(options.settings ?? {}).map(([key, value]) => ({ key, value })),
      }) as unknown as DatabaseExecutor;

    jest.mocked(loadPageCards).mockResolvedValue([
      ...Array.from({ length: 604 }, (_, i) => pageCard(i + 1, "long_term", 3)),
      pageCard(1, "new", 4),
    ]);
    await expect(
      readLocalSocialBands(fakeDb({ plan: DEFAULT_HIFZ_PLAN, ayahCards: 0 }), new Date("2026-11-13T12:00:00Z")),
    ).resolves.toMatchObject({ levelBand: "hafiz", paceBand: "half_page" });

    jest.mocked(loadPageCards).mockResolvedValue([
      ...Array.from({ length: 20 }, (_, i) => pageCard(i + 1, "recent", 3)),
      ...Array.from({ length: 300 }, (_, i) => pageCard(i + 21, "long_term.unverified", 4)),
      ...Array.from({ length: 100 }, (_, i) => pageCard(i + 321, "long_term", 2)),
    ]);
    await expect(readLocalSocialBands(fakeDb({ plan: null, ayahCards: 0 }))).resolves.toMatchObject({
      levelBand: "juz_amma",
      paceBand: "maintenance",
    });

    jest.mocked(loadPageCards).mockResolvedValue([]);
    await expect(readLocalSocialBands(fakeDb({ plan: null, ayahCards: 6236 }))).resolves.toMatchObject({
      levelBand: "hafiz",
    });
    await expect(readLocalBoardInputs(fakeDb({ plan: null, ayahCards: 0 }), "ar")).resolves.toMatchObject({ weekStart: 6 });
    await expect(readLocalBoardInputs(fakeDb({ plan: null, ayahCards: 0 }), "en")).resolves.toMatchObject({ weekStart: 1 });
    await expect(
      readLocalBoardInputs(fakeDb({ plan: null, ayahCards: 0, settings: { habit_week_start: "0" } }), "ar"),
    ).resolves.toMatchObject({ weekStart: 0 });
  });
});

describe("social dates", () => {
  it("formats Arabic-Indic digits, calendar dates, and instants", () => {
    expect(formatSocialDate("2026-11-14", "ar")).toContain("١٤");
    expect(formatSocialDate("2026-11-14", "ar")).not.toMatch(/[0-9]/);
    expect(formatSocialDate("2026-11-14", "en")).toContain("14");
    expect(formatSocialDate("2026-11-14", "en")).toMatch(/14/);
    const instant = new Date(2026, 10, 14, 0, 30);
    const day = new Intl.DateTimeFormat("en", { day: "numeric" }).format(instant);
    expect(formatSocialDate(instant.toISOString(), "en")).toContain(day);
  });
});

describe("RF-191 public profile rows are validated", () => {
  const PROFILE_USER = "00000000-0000-4000-8000-000000000001";
  afterEach(() => jest.restoreAllMocks());

  it("reads identity columns, handles bio/country fallback, validates bad rows, and preserves null fallbacks", async () => {
    mockTables.set("profiles", {
      data: { id: PROFILE_USER, username: "amina", display_name: null, avatar_url: null, bio: "Hi", country: null },
      error: null,
    });
    await expect(fetchPublicProfile(PROFILE_USER)).resolves.toEqual({
      id: PROFILE_USER,
      username: "amina",
      display_name: null,
      avatar_url: null,
      bio: "Hi",
      country: null,
    });
    expect(mockSelections).toEqual([
      { table: "profiles", columns: "id, username, display_name, avatar_url, bio, country" },
    ]);

    let calls = 0;
    mockTables.set("profiles", { data: null, error: { code: "PGRST204", message: "column profiles.bio does not exist" } });
    const fallback = { data: { id: PROFILE_USER, username: "amina", display_name: "A", avatar_url: null }, error: null };
    const original = mockTables.get.bind(mockTables);
    const spy = jest
      .spyOn(mockTables, "get")
      .mockImplementation((table) => (table === "profiles" && calls++ > 0 ? fallback : original(table)));
    await expect(fetchPublicProfile(PROFILE_USER)).resolves.toEqual({
      id: PROFILE_USER,
      username: "amina",
      display_name: "A",
      avatar_url: null,
      bio: null,
      country: null,
    });
    spy.mockRestore();

    mockTables.set("profiles", { data: { id: PROFILE_USER, username: 7 }, error: null });
    await expect(fetchPublicProfile(PROFILE_USER)).rejects.toThrow();

    mockTables.set("public_surah_progress", { data: [{ surah: "2", total_cards: 3 }], error: null });
    await expect(fetchPublicSurahProgress(PROFILE_USER)).rejects.toThrow();

    mockTables.set("achievement_unlocks", { data: [{ unlocked_at: "2026-11-01T00:00:00Z" }], error: null });
    await expect(fetchPublicAchievementUnlocks(PROFILE_USER)).rejects.toThrow();

    mockTables.set("public_surah_progress", { data: [{ surah: 2, total_cards: null, memorized_cards: 1 }], error: null });
    await expect(fetchPublicSurahProgress(PROFILE_USER)).resolves.toEqual([{ surah: 2, totalCards: 0, memorized: 1 }]);
  });
});
