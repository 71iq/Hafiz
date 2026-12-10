import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react-native";
import { boardKeys } from "@/lib/board/api";
import type { BoardInputs } from "@/lib/social/queries";
import {
  BOARD_ACTIVITY_SETTLE_MS,
  boardBandsSentKey,
  membershipFromQuery,
  noteBoardMembership,
  refreshBoardBands,
  useBoardBandRefresh,
} from "@/lib/board/refresh";
import { hasCompletedAccountRestore } from "@/lib/database/sync";
import type { AppDatabase } from "@/lib/database/types";
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import { emitReviewActivity } from "@/lib/fsrs/review-events";
import { profilePrivacyKeys } from "@/lib/profile/privacy";
import { readLocalBoardInputs } from "@/lib/social/queries";
import { emitSyncCompleted } from "@/lib/sync/events";
import { bearerSubject, signedIn, signedOut, type FakeAuthState } from "./social-test-auth";

const USER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const JOINER = "00000000-0000-4000-8000-00000000000c";
const HOOK_JOINER = "00000000-0000-4000-8000-00000000000d";

const mockRpc = jest.fn<Promise<{ data: unknown; error: unknown }>, [string, Record<string, unknown>]>();
const mockHeaders: Record<string, string> = {};
const mockAuth: FakeAuthState = signedOut();
const mockSettings = new Map<string, string>();
const mockDb = {
  getFirstAsync: async (_sql: string, params: string[]) =>
    mockSettings.has(params[0]) ? { value: mockSettings.get(params[0]) } : null,
  runAsync: async (_sql: string, params: string[]) => {
    mockSettings.set(params[0], params[1]);
  },
} as unknown as AppDatabase;

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabaseAnonKey: () => "synthetic-public-key",
  supabase: {
    rpc: (fn: string, args: Record<string, unknown>) =>
      require("./social-test-auth").rpcBuilder(mockRpc(fn, args), mockHeaders),
    auth: { getSession: async () => ({ data: { session: mockAuth.session }, error: null }) },
  },
}));
jest.mock("@/lib/auth/store", () => ({
  useAuthStore: Object.assign((selector: (state: typeof mockAuth) => unknown) => selector(mockAuth), {
    getState: () => mockAuth,
  }),
}));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/settings/context", () => ({ useSettings: () => ({ uiLanguage: "en" }) }));
jest.mock("@/lib/social/queries", () => ({ readLocalBoardInputs: jest.fn() }));
jest.mock("@/lib/database/sync", () => ({ hasCompletedAccountRestore: jest.fn() }));

const juzAmma: BoardInputs = { bands: { levelBand: "juz_amma", paceBand: "light", utcOffsetMinutes: 180 }, weekStart: 6 };
const hafiz: BoardInputs = { bands: { levelBand: "hafiz", paceBand: "light", utcOffsetMinutes: 180 }, weekStart: 6 };
const MORNING = new Date(2026, 10, 13, 8);
const EVENING = new Date(2026, 10, 13, 20);
const NEXT_DAY = new Date(2026, 10, 14, 8);

let joined = true;
const privacy = (boardJoined: boolean) => ({
  board_joined: boardJoined,
  board_nickname: null,
  show_streak: false,
  show_juz_completions: false,
  is_minor: false,
});
const calls = (fn: string) => mockRpc.mock.calls.filter(([name]) => name === fn);
const sentBands = () => calls("refresh_board_bands").map(([, args]) => [args.p_level_band, args.p_today]);
const sentLevels = () => calls("refresh_board_bands").map(([, args]) => args.p_level_band);

function Probe() {
  useBoardBandRefresh();
  return null;
}

const queryClients: QueryClient[] = [];
function renderProbe() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  queryClients.push(client);
  const screen = render(
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>,
  );
  return { client, screen };
}

beforeEach(() => {
  joined = true;
  mockRpc.mockReset().mockImplementation(async (fn) => ({ data: fn === "get_profile_privacy" ? privacy(joined) : null, error: null }));
  mockSettings.clear();
  Object.assign(mockAuth, signedIn(USER));
  jest.mocked(readLocalBoardInputs).mockReset().mockResolvedValue(juzAmma);
  jest.mocked(hasCompletedAccountRestore).mockReset().mockResolvedValue(true);
});

afterEach(() => {
  for (const client of queryClients.splice(0)) client.clear();
});

describe("board band refresh logic (8.13)", () => {
  it("reports bands as signed-in account, re-sends on change/new day, and keeps local key unsynced", async () => {
    await expect(refreshBoardBands(mockDb, USER, "en", MORNING)).resolves.toEqual({ status: "sent" });
    expect(mockRpc).toHaveBeenCalledWith("refresh_board_bands", {
      p_level_band: "juz_amma",
      p_pace_band: "light",
      p_utc_offset_minutes: 180,
      p_today: "2026-11-13",
      p_week_start: 6,
    });
    expect(bearerSubject(mockHeaders.Authorization)).toBe(USER);
    expect(isSyncableUserSetting(boardBandsSentKey(USER))).toBe(false);

    await expect(refreshBoardBands(mockDb, USER, "en", EVENING)).resolves.toEqual({ status: "unchanged" });
    jest.mocked(readLocalBoardInputs).mockResolvedValue(hafiz);
    await expect(refreshBoardBands(mockDb, USER, "en", EVENING)).resolves.toEqual({ status: "sent" });
    await expect(refreshBoardBands(mockDb, USER, "en", NEXT_DAY)).resolves.toEqual({ status: "sent" });
    expect(sentBands()).toEqual([
      ["juz_amma", "2026-11-13"],
      ["hafiz", "2026-11-13"],
      ["hafiz", "2026-11-14"],
    ]);
    expect(calls("get_profile_privacy")).toHaveLength(2);
  });

  it("skips signed-out, guards mid-flight account switch, and waits for account restore", async () => {
    Object.assign(mockAuth, signedOut());
    await expect(refreshBoardBands(mockDb, null, "en", MORNING)).resolves.toEqual({ status: "skipped" });
    await expect(refreshBoardBands(mockDb, USER, "en", MORNING)).resolves.toEqual({ status: "skipped" });
    expect(mockRpc).not.toHaveBeenCalled();

    Object.assign(mockAuth, signedIn(USER));
    mockRpc.mockImplementation(async (fn) => {
      if (fn === "refresh_board_bands") Object.assign(mockAuth, signedIn(OTHER));
      return { data: fn === "get_profile_privacy" ? privacy(true) : null, error: null };
    });
    await expect(refreshBoardBands(mockDb, USER, "en", MORNING)).rejects.toMatchObject({ failure: { kind: "account_changed" } });
    expect(mockSettings.has(boardBandsSentKey(USER))).toBe(false);

    jest.mocked(readLocalBoardInputs).mockClear();
    mockRpc.mockReset().mockImplementation(async (fn) => ({ data: fn === "get_profile_privacy" ? privacy(true) : null, error: null }));
    Object.assign(mockAuth, signedIn(OTHER));
    jest.mocked(hasCompletedAccountRestore).mockResolvedValue(false);
    await expect(refreshBoardBands(mockDb, OTHER, "en", MORNING)).resolves.toEqual({ status: "restoring" });
    expect(hasCompletedAccountRestore).toHaveBeenCalledWith(mockDb, OTHER);
    expect(readLocalBoardInputs).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();

    jest.mocked(hasCompletedAccountRestore).mockResolvedValue(true);
    await expect(refreshBoardBands(mockDb, OTHER, "en", MORNING)).resolves.toEqual({ status: "sent" });
    expect(bearerSubject(mockHeaders.Authorization)).toBe(OTHER);
  });

  it("coalesces in-flight reports and re-runs once when inputs change mid-flight", async () => {
    let release: () => void = () => {};
    mockRpc.mockImplementation(async (fn) => {
      if (fn === "refresh_board_bands" && calls("refresh_board_bands").length === 1) {
        await new Promise<void>((resolve) => (release = resolve));
      }
      return { data: fn === "get_profile_privacy" ? privacy(true) : null, error: null };
    });
    const first = refreshBoardBands(mockDb, USER, "en", MORNING);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls("refresh_board_bands")).toHaveLength(1);

    jest.mocked(readLocalBoardInputs).mockResolvedValue(hafiz);
    const second = refreshBoardBands(mockDb, USER, "en", MORNING);
    const third = refreshBoardBands(mockDb, USER, "en", MORNING);
    release();
    await expect(Promise.all([first, second, third])).resolves.toEqual([{ status: "sent" }, { status: "sent" }, { status: "sent" }]);
    expect(sentBands()).toEqual([
      ["juz_amma", "2026-11-13"],
      ["hafiz", "2026-11-13"],
    ]);
  });

  it("handles off-board caching, unreadable privacy fallback, noted membership, and query membership extraction", async () => {
    joined = false;
    await expect(refreshBoardBands(mockDb, USER, "en", MORNING)).resolves.toEqual({ status: "off_board" });
    await expect(refreshBoardBands(mockDb, USER, "en", EVENING)).resolves.toEqual({ status: "off_board" });
    expect(readLocalBoardInputs).not.toHaveBeenCalled();
    expect(calls("refresh_board_bands")).toHaveLength(0);
    expect(calls("get_profile_privacy")).toHaveLength(1);

    joined = true;
    await expect(refreshBoardBands(mockDb, USER, "en", NEXT_DAY)).resolves.toEqual({ status: "sent" });
    expect(calls("get_profile_privacy")).toHaveLength(2);

    mockSettings.clear();
    mockRpc.mockReset().mockImplementation(async (fn) =>
      fn === "get_profile_privacy" ? { data: null, error: { message: "unavailable", code: "XX000" } } : { data: null, error: null },
    );
    await expect(refreshBoardBands(mockDb, USER, "en", MORNING)).resolves.toEqual({ status: "sent" });
    await expect(refreshBoardBands(mockDb, USER, "en", EVENING)).resolves.toEqual({ status: "unchanged" });
    expect(calls("get_profile_privacy")).toHaveLength(1);

    mockRpc.mockReset().mockImplementation(async (fn) => ({ data: fn === "get_profile_privacy" ? privacy(joined) : null, error: null }));
    Object.assign(mockAuth, signedIn(JOINER));
    joined = false;
    await expect(refreshBoardBands(mockDb, JOINER, "en", MORNING)).resolves.toEqual({ status: "off_board" });
    expect(noteBoardMembership(JOINER, true, MORNING)).toBe(true);
    expect(noteBoardMembership(JOINER, true, MORNING)).toBe(false);
    await expect(refreshBoardBands(mockDb, JOINER, "en", EVENING)).resolves.toEqual({ status: "sent" });
    expect(calls("get_profile_privacy")).toHaveLength(1);
    noteBoardMembership(JOINER, false, EVENING);
    await expect(refreshBoardBands(mockDb, JOINER, "en", EVENING)).resolves.toEqual({ status: "off_board" });

    const view = (status: string, source = "network") => ({ data: { status }, savedAt: "2026-11-13T08:00:00Z", source });
    expect(membershipFromQuery(profilePrivacyKeys.mine(USER), { boardJoined: true }, USER)).toBe(true);
    expect(membershipFromQuery(profilePrivacyKeys.mine(OTHER), { boardJoined: true }, USER)).toBeNull();
    expect(membershipFromQuery([...boardKeys.all(USER), "2026-11-13", "online"], view("not_joined"), USER)).toBe(false);
    expect(membershipFromQuery([...boardKeys.all(USER), "2026-11-13", "online"], view("ready"), USER)).toBe(true);
    expect(membershipFromQuery([...boardKeys.all(USER), "2026-11-13", "offline"], view("ready", "cache"), USER)).toBeNull();
    expect(membershipFromQuery([...boardKeys.all(OTHER), "2026-11-13"], view("ready"), USER)).toBeNull();
    expect(membershipFromQuery(["boardInputs", USER], view("ready"), USER)).toBeNull();
  });
});

describe("useBoardBandRefresh hook (8.13, W02 shell.sync.refresh)", () => {
  afterEach(() => jest.useRealTimers());

  it("waits for restore, reports once sync finishes, and settles subsequent pulled syncs", async () => {
    jest.mocked(hasCompletedAccountRestore).mockResolvedValue(false);
    renderProbe();
    await waitFor(() => expect(hasCompletedAccountRestore).toHaveBeenCalledWith(mockDb, USER));
    await act(async () => {});
    expect(readLocalBoardInputs).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();

    jest.mocked(hasCompletedAccountRestore).mockResolvedValue(true);
    await act(async () => {
      emitSyncCompleted({ pushed: 0, pulled: 40, accountRestored: true, localDataReplaced: true });
    });
    await waitFor(() => expect(sentLevels()).toEqual(["juz_amma"]));
    expect(bearerSubject(mockHeaders.Authorization)).toBe(USER);

    jest.useFakeTimers();
    try {
      jest.mocked(readLocalBoardInputs).mockResolvedValue(hafiz);
      const derivations = jest.mocked(readLocalBoardInputs).mock.calls.length;
      for (let echo = 0; echo < 3; echo += 1) {
        await act(async () => {
          emitSyncCompleted({ pushed: 1, pulled: 2 });
          jest.advanceTimersByTime(10_000);
        });
      }
      expect(jest.mocked(readLocalBoardInputs).mock.calls.length).toBe(derivations);
      await act(async () => {
        jest.advanceTimersByTime(BOARD_ACTIVITY_SETTLE_MS);
      });
      await waitFor(() => expect(sentLevels()).toEqual(["juz_amma", "hafiz"]));
      expect(jest.mocked(readLocalBoardInputs).mock.calls.length).toBe(derivations + 1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("reports at once when a restore that found no remote data finishes", async () => {
    jest.mocked(hasCompletedAccountRestore).mockResolvedValue(false);
    renderProbe();
    await waitFor(() => expect(hasCompletedAccountRestore).toHaveBeenCalledWith(mockDb, USER));
    await act(async () => {});
    expect(mockRpc).not.toHaveBeenCalled();
    jest.mocked(hasCompletedAccountRestore).mockResolvedValue(true);
    await act(async () => {
      emitSyncCompleted({ pushed: 0, pulled: 0, accountRestored: false, restoreCompleted: true });
    });
    await waitFor(() => expect(sentLevels()).toEqual(["juz_amma"]));
  });

  it("compares bands once a burst of review activity settles", async () => {
    jest.useFakeTimers();
    try {
      renderProbe();
      await waitFor(() => expect(sentLevels()).toEqual(["juz_amma"]));
      expect(readLocalBoardInputs).toHaveBeenCalledTimes(1);

      jest.mocked(readLocalBoardInputs).mockResolvedValue(hafiz);
      for (let grade = 0; grade < 5; grade += 1) {
        await act(async () => {
          emitReviewActivity();
          jest.advanceTimersByTime(5_000);
        });
      }
      expect(readLocalBoardInputs).toHaveBeenCalledTimes(1);

      await act(async () => {
        jest.advanceTimersByTime(BOARD_ACTIVITY_SETTLE_MS);
      });
      await waitFor(() => expect(sentLevels()).toEqual(["juz_amma", "hafiz"]));
      expect(readLocalBoardInputs).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("computes nothing off-board and reports once Board tab shows the account joined", async () => {
    jest.useFakeTimers();
    try {
      Object.assign(mockAuth, signedIn(HOOK_JOINER));
      joined = false;
      const { client } = renderProbe();
      await waitFor(() => expect(calls("get_profile_privacy")).toHaveLength(1));
      await act(async () => {
        emitReviewActivity();
        jest.advanceTimersByTime(BOARD_ACTIVITY_SETTLE_MS);
      });
      expect(readLocalBoardInputs).not.toHaveBeenCalled();
      expect(calls("get_profile_privacy")).toHaveLength(1);

      await act(async () => {
        client.setQueryData([...boardKeys.all(HOOK_JOINER), "2026-11-14", "online"], {
          data: { status: "gathering", weekStart: "2026-11-14", memberCount: 1, minMembers: 5 },
          savedAt: "2026-11-14T08:00:00.000Z",
          source: "network",
        });
      });
      await act(async () => {
        jest.advanceTimersByTime(BOARD_ACTIVITY_SETTLE_MS);
      });
      await waitFor(() => expect(sentLevels()).toEqual(["juz_amma"]));
      expect(bearerSubject(mockHeaders.Authorization)).toBe(HOOK_JOINER);
      expect(calls("get_profile_privacy")).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("invalidates only this account's Board inputs when a sync pulls or restores rows", async () => {
    const { client } = renderProbe();
    const invalidate = jest.spyOn(client, "invalidateQueries");
    await act(async () => {
      emitSyncCompleted({ pushed: 3, pulled: 0 });
    });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ["boardInputs", USER] });
    await act(async () => {
      emitSyncCompleted({ pushed: 0, pulled: 2 });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["boardInputs", USER] });
    invalidate.mockClear();
    await act(async () => {
      emitSyncCompleted({ pushed: 0, pulled: 0, restoreCompleted: true });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["boardInputs", USER] });
  });
});
