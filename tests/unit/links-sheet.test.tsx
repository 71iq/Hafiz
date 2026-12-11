import React from "react";
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { FirstWeekInviteCard } from "@/components/habit/FirstWeekInviteCard";
import { LinksSheet } from "@/components/habit/LinksSheet";
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import {
  answerInvite,
  INVITE_KEY,
  inviteDue,
  isInviteOffer,
  otherOfferShownToday,
  readInviteRecord,
  recordInviteShown,
  type InviteInput,
} from "@/lib/engagement/invite";
import { togetherMilestoneKey, type LinkView } from "@/lib/engagement/links";
import { LINK_CACHE_KEY, LINK_CHEERS_OFF_KEY, readLinkCheersOff } from "@/lib/engagement/links-read";
import { logEngagement, readEngagementLog } from "@/lib/engagement/log";
import { BACKGROUND_STANDBY_KEY } from "@/lib/engagement/standby-store";
import { useLinkPulls } from "@/lib/engagement/use-link-pulls";
import { localDateOf } from "@/lib/habit/dates";
import { strings } from "@/lib/i18n/strings";
import { emitSyncCompleted, emitSyncPulled } from "@/lib/sync/events";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const mockAuth = { user: { id: "user-a" } as { id: string } | null };
jest.mock("@/lib/auth/store", () => {
  const useAuthStore = Object.assign((select: (state: typeof mockAuth) => unknown) => select(mockAuth), {
    getState: () => mockAuth,
  });
  return { useAuthStore };
});
let mockLinksOn = true;
const mockCalls: string[] = [];
const mockRefresh = jest.fn(async (..._args: unknown[]): Promise<unknown> => null);
const mockCreateLinkInvite = jest.fn(async (..._args: unknown[]) => ({ ok: true, code: "K7Q2MX", expiresAt: "2026-12-06T00:00:00Z" }));
jest.mock("@/lib/engagement/links-load", () => {
  const actual = jest.requireActual("@/lib/engagement/links-load");
  return {
    ...actual,
    linksEnabled: jest.fn(async () => mockLinksOn),
    refreshLinks: (...args: unknown[]) => mockRefresh(...args),
    sendLinkCheer: jest.fn(async (_db: unknown, _id: string, kind: string) => {
      mockCalls.push(`cheer:${kind}`);
      return { ok: true };
    }),
    leaveLink: jest.fn(async () => {
      mockCalls.push("leave");
      return { ok: true };
    }),
    setLinkShare: jest.fn(async () => ({ ok: true })),
    joinLink: jest.fn(async () => ({ ok: false, error: "invalid_code" })),
    createLinkInvite: (...args: unknown[]) => mockCreateLinkInvite(...args),
  };
});
jest.mock("@/lib/database/provider", () => ({ useDatabaseStatus: () => ({ db: { fixture: true }, isReady: true }) }));
jest.mock("@/lib/engagement/background-task", () => ({ ensureEngagementBackgroundTask: jest.fn(async () => {}) }));

const TODAY = localDateOf(new Date());
const SAFE_METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

const buddy: LinkView = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "buddy",
  role: "buddy",
  name: "Maryam",
  child: false,
  otherKeptToday: true,
  recitedToday: null,
  together: { days: 12, through: TODAY, onHold: false },
  otherStreak: null,
  shareKept: true,
  shareTogether: true,
  cheersIn: [],
  cheersSent: [],
  createdAt: "2026-11-01T10:00:00Z",
};

const putSetting = (store: OutboxDatabase, key: string, value: string, at = new Date().toISOString()) =>
  store.sql
    .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
    .run(key, value, at);

const savePull = (store: OutboxDatabase, links: LinkView[], extra: { mode?: string; userId?: string | null; at?: string } = {}) => {
  const at = extra.at ?? new Date().toISOString();
  putSetting(
    store,
    LINK_CACHE_KEY,
    JSON.stringify({ mode: extra.mode ?? "account", userId: extra.userId !== undefined ? extra.userId : "user-a", fetchedAt: at, links }),
    at,
  );
};

describe("LinksSheet (6.9)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    mockCalls.length = 0;
    mockAuth.user = { id: "user-a" };
    mockLinksOn = true;
    mockRefresh.mockReset().mockResolvedValue(null);
    mockCreateLinkInvite.mockClear();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    await store.close();
    jest.restoreAllMocks();
  });

  const renderSheet = (language: "en" | "ar" = "en", start?: "buddy" | "teacher") =>
    render(
      <SafeAreaProvider initialMetrics={SAFE_METRICS}>
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <LinksSheet open onClose={jest.fn()} db={store.db} language={language} onSignIn={jest.fn()} start={start} />
        </DirectionProvider>
      </SafeAreaProvider>,
    );

  it("shows buddy facts, switches, presets, one-a-day cheer, and second-tap Leave", async () => {
    savePull(store, [buddy]);
    const view = renderSheet();
    await waitFor(() => expect(view.getByText("Maryam")).toBeTruthy());
    expect(view.getByText("Kept today")).toBeTruthy();
    expect(view.getByText(/^Days kept together: 12, through /)).toBeTruthy();
    expect(view.getByText("Counts days you both kept, for any reason. It is a different count from your streak.")).toBeTruthy();
    expect(view.getByLabelText('Share "Kept today"')).toBeTruthy();
    expect(view.getByLabelText("Show our days kept together")).toBeTruthy();
    expect(view.getByLabelText("Tell me when ⁨Maryam⁩ keeps today")).toBeTruthy();
    expect(view.getByText("Wave")).toBeTruthy();
    expect(view.queryByText('"Done for today. Rooting for you."')).toBeNull();

    await act(async () => {
      fireEvent.press(view.getByText("Wave"));
    });
    expect(mockCalls).toEqual(["cheer:wave"]);
    await waitFor(() =>
      expect(view.getByText("Sent. It shows with their next reminder or when they open Hafiz. One a day.")).toBeTruthy(),
    );

    mockCalls.length = 0;
    await act(async () => {
      fireEvent.press(view.getByText("Leave"));
    });
    expect(mockCalls).toEqual([]);
    await act(async () => {
      fireEvent.press(view.getByText("Tap again to leave"));
    });
    expect(mockCalls).toEqual(["leave"]);
  });

  it("records days-kept-together milestone on account (GR1-06) and toggles device-only cheers-off in both locales (GR1-03)", async () => {
    savePull(store, [{ ...buddy, together: { days: 7, through: TODAY, onHold: false } }]);
    const view = renderSheet();
    await waitFor(() => expect(view.getByText("You and \u2068Maryam\u2069: 7 days kept together.")).toBeTruthy());
    const key = togetherMilestoneKey(buddy.id, 7);
    await waitFor(() => expect(store.sql.prepare("SELECT key FROM user_settings WHERE key = ?").get(key)).toEqual({ key }));
    expect(isSyncableUserSetting(key)).toBe(true);

    const label = "Show cheers from \u2068Maryam\u2069";
    expect(view.getByLabelText(label).props.accessibilityState.checked).toBe(true);
    await act(async () => {
      fireEvent.press(view.getByLabelText(label));
    });
    await waitFor(() => expect(view.getByLabelText(label).props.accessibilityState.checked).toBe(false));
    expect([...(await readLinkCheersOff(store.db))]).toEqual([buddy.id]);
    expect(isSyncableUserSetting(LINK_CHEERS_OFF_KEY)).toBe(false);
    view.unmount();

    const ar = renderSheet("ar");
    await waitFor(() => expect(ar.getByText(/^أنت و\u2068Maryam\u2069: ٧ أيام معًا\.$/)).toBeTruthy());
    expect(ar.getByLabelText("إظهار تحيات \u2068Maryam\u2069")).toBeTruthy();
  });

  it("creates invite codes, handles invalid codes, and auto-requests code when opened with start=teacher (GR1-03)", async () => {
    savePull(store, []);
    const view = renderSheet();
    await waitFor(() => expect(view.getByText("Invite a buddy")).toBeTruthy());
    expect(view.getByText("Link your teacher")).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByText("Invite a buddy"));
    });
    await waitFor(() => expect(view.getByText("Code: K7Q2MX")).toBeTruthy());
    fireEvent.changeText(view.getByTestId("link-code-input"), "zzzzzz");
    await act(async () => {
      fireEvent.press(view.getAllByText("Join with a code").at(-1)!);
    });
    await waitFor(() => expect(view.getByText("That code didn't work. Check it, or ask for a new one.")).toBeTruthy());
    view.unmount();

    mockCreateLinkInvite.mockClear();
    const started = renderSheet("en", "teacher");
    await waitFor(() => expect(started.getByText("Code: K7Q2MX")).toBeTruthy());
    expect(started.getByText(/Your teacher enters this code/)).toBeTruthy();
    expect(mockCreateLinkInvite.mock.calls.map(([want]) => want)).toEqual(["teacher"]);
    started.unmount();

    // Rapid double-tap on Invite fires only one invite request before React commits busy state.
    mockCreateLinkInvite.mockClear();
    let finishInvite!: (result: { ok: true; code: string; expiresAt: string }) => void;
    mockCreateLinkInvite.mockImplementationOnce(
      () => new Promise<{ ok: true; code: string; expiresAt: string }>((resolve) => (finishInvite = resolve)),
    );
    const doubleTap = renderSheet();
    await waitFor(() => expect(doubleTap.getByText("Invite a buddy")).toBeTruthy());
    const inviteBtn = doubleTap.getByText("Invite a buddy");
    act(() => {
      fireEvent.press(inviteBtn);
      fireEvent.press(inviteBtn);
    });
    expect(mockCreateLinkInvite).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishInvite({ ok: true, code: "DOUBLE1", expiresAt: "2026-12-12T00:00:00Z" });
    });
    await waitFor(() => expect(doubleTap.getByText("Code: DOUBLE1")).toBeTruthy());
  });

  it("handles stale pulls, Android Rare bucket, adult vs child teacher share switch, and signed-out Arabic prompt", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const old = new Date(Date.now() - 5 * 3_600_000).toISOString();
    savePull(store, [buddy], { at: old });
    putSetting(store, BACKGROUND_STANDBY_KEY, JSON.stringify({ bucket: "rare", date: TODAY }), old);
    const stale = renderSheet();
    await waitFor(() => expect(stale.getByText("Not synced yet")).toBeTruthy());
    expect(stale.getByText("When Android limits Hafiz in the background, cheers may wait until you open the app.")).toBeTruthy();
    expect(stale.queryByText("Kept today") !== null).toBe(localDateOf(new Date(old)) === TODAY);
    stale.unmount();

    const teacher: LinkView = {
      ...buddy,
      id: "00000000-0000-4000-8000-000000000002",
      kind: "teacher",
      role: "learner",
      name: "Ustadha Huda",
      otherKeptToday: null,
      together: null,
      shareTogether: false,
    };
    savePull(store, [teacher]);
    const adult = renderSheet();
    await waitFor(() => expect(adult.getByText("Ustadha Huda")).toBeTruthy());
    expect(adult.getByLabelText('Share "Kept today"')).toBeTruthy();
    adult.unmount();

    putSetting(store, "device_learner_profile", "child");
    savePull(store, [teacher], { mode: "device", userId: null });
    const child = renderSheet();
    await waitFor(() => expect(child.getByText("Ustadha Huda")).toBeTruthy());
    expect(child.queryByLabelText('Share "Kept today"')).toBeNull();
    child.unmount();

    putSetting(store, "device_learner_profile", "self");
    mockAuth.user = null;
    savePull(store, []);
    const ar = renderSheet("ar");
    await waitFor(() =>
      expect(ar.getByText("يلزم تسجيل الدخول للربط مع شخص آخر، وكل ما عدا ذلك يعمل دون حساب.")).toBeTruthy(),
    );
    expect(ar.queryByText("دعوة صديق")).toBeNull();
  });
});

describe("FirstWeekInviteCard and inviteDue (GR1-03)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    mockAuth.user = { id: "user-a" };
    mockLinksOn = true;
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  const renderInvite = (props: Partial<React.ComponentProps<typeof FirstWeekInviteCard>> = {}, language: "en" | "ar" = "en") => {
    const onInvite = jest.fn();
    const view = render(
      <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
        <FirstWeekInviteCard
          db={store.db}
          language={language}
          today={TODAY}
          firstWeekDay={3}
          child={false}
          otherOfferShown={false}
          onInvite={onInvite}
          {...props}
        />
      </DirectionProvider>,
    );
    return { view, onInvite };
  };

  it("enforces inviteDue rules and device-only invite record / daily offer slot", async () => {
    const base: InviteInput = {
      today: TODAY,
      firstWeekDay: 3,
      child: false,
      signedIn: true,
      linksOn: true,
      linked: false,
      record: null,
      otherOfferToday: false,
    };
    expect([1, 2, 7, 8].map((day) => inviteDue({ ...base, firstWeekDay: day }))).toEqual([false, true, true, false]);
    for (const override of [
      { firstWeekDay: null },
      { child: true },
      { signedIn: false },
      { linksOn: false },
      { linked: true },
      { otherOfferToday: true },
      { record: { shown: TODAY, answer: "later" as const } },
      { record: { shown: "2020-01-01" } },
    ]) {
      expect(inviteDue({ ...base, ...override })).toBe(false);
    }
    expect(inviteDue({ ...base, record: { shown: TODAY } })).toBe(true);

    expect(isSyncableUserSetting(INVITE_KEY)).toBe(false);
    await recordInviteShown(store.db, TODAY);
    expect(await readInviteRecord(store.db)).toEqual({ shown: TODAY });
    expect((await readEngagementLog(store.db, { kinds: ["offer"], since: TODAY })).map(isInviteOffer)).toEqual([true]);
    expect(await otherOfferShownToday(store.db, TODAY)).toBe(false);
    await logEngagement(store.db, { kind: "offer", surface: "session", key: "intention", data: { choice: "shown" } });
    expect(await otherOfferShownToday(store.db, TODAY)).toBe(true);
    await answerInvite(store.db, TODAY, "buddy");
    expect(await readInviteRecord(store.db)).toEqual({ shown: TODAY, answer: "buddy" });
  });

  it("opens link sheet with chosen role, closes permanently on Not now, and respects gating in both locales", async () => {
    const first = renderInvite();
    expect(await first.view.findByText(strings.en["home.invite.title"])).toBeTruthy();
    expect(first.view.getByText(strings.en["home.invite.body"])).toBeTruthy();
    await act(async () => {
      fireEvent.press(first.view.getByText(strings.en["link.inviteTeacher"]));
    });
    expect(first.onInvite).toHaveBeenCalledWith("teacher");
    expect(first.view.queryByTestId("first-week-invite")).toBeNull();
    await waitFor(async () => expect((await readInviteRecord(store.db))?.answer).toBe("teacher"));
    first.view.unmount();

    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(INVITE_KEY);
    store.sql.prepare("DELETE FROM engagement_log").run();
    const later = renderInvite();
    const btn = await later.view.findByText(strings.en["home.invite.later"]);
    await act(async () => {
      fireEvent.press(btn);
    });
    expect(later.onInvite).not.toHaveBeenCalled();
    later.view.unmount();
    const afterLater = renderInvite();
    await act(async () => {
      await store.db.getFirstAsync("SELECT 1");
    });
    expect(afterLater.view.queryByTestId("first-week-invite")).toBeNull();
    afterLater.view.unmount();

    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(INVITE_KEY);
    store.sql.prepare("DELETE FROM engagement_log").run();
    const ar = renderInvite({}, "ar");
    expect(await ar.view.findByText(strings.ar["home.invite.title"])).toBeTruthy();
    expect(ar.view.getByText(strings.ar["link.inviteBuddy"])).toBeTruthy();
    ar.view.unmount();

    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(INVITE_KEY);
    store.sql.prepare("DELETE FROM engagement_log").run();
    const quiet = async (props: Partial<React.ComponentProps<typeof FirstWeekInviteCard>>) => {
      const { view } = renderInvite(props);
      await act(async () => {
        await store.db.getFirstAsync("SELECT 1");
      });
      expect(view.queryByTestId("first-week-invite")).toBeNull();
      view.unmount();
    };
    await quiet({ child: true });
    await quiet({ otherOfferShown: true });
    await quiet({ firstWeekDay: 1 });
    mockLinksOn = false;
    await quiet({});
    mockLinksOn = true;
    mockAuth.user = null;
    await quiet({});
    mockAuth.user = { id: "user-a" };
    savePull(store, [{ ...buddy, otherKeptToday: null, together: null }]);
    await quiet({});
    expect(await readInviteRecord(store.db)).toBeNull();
  });
});

describe("useLinkPulls (GR1-04)", () => {
  beforeEach(() => {
    mockAuth.user = { id: "user-1" };
    mockRefresh.mockReset().mockResolvedValue({ links: [] });
  });

  it("pulls once at start, pulls again on empty sync run, and does not double-pull when sync moves rows", async () => {
    const first = renderHook(() => useLinkPulls());
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
    expect(mockRefresh.mock.calls[0]![1]).toEqual({ force: true });
    emitSyncPulled();
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(2));
    expect(mockRefresh.mock.calls[1]![1]).toEqual({ force: false });
    first.unmount();

    mockRefresh.mockReset().mockResolvedValue({ links: [] });
    const second = renderHook(() => useLinkPulls());
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
    emitSyncPulled();
    emitSyncCompleted({ pushed: 1, pulled: 0 });
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockRefresh).toHaveBeenCalledTimes(2);
    second.unmount();
  });
});
