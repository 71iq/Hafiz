import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { LinksSheet } from "@/components/habit/LinksSheet";
import { togetherMilestoneKey, type LinkView } from "@/lib/engagement/links";
import { LINK_CACHE_KEY, LINK_CHEERS_OFF_KEY, readLinkCheersOff } from "@/lib/engagement/links-read";
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import { BACKGROUND_STANDBY_KEY } from "@/lib/engagement/standby-store";
import { localDateOf } from "@/lib/habit/dates";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * Engagement 6.9: the link sheet shows each link's allowed facts, the switches, one cheer a day and
 * Leave behind a second tap, in both directions. The network side is mocked; refreshLinks leaves the
 * stored pull as the test wrote it.
 */
const mockAuth = { user: { id: "user-a" } as { id: string } | null };
jest.mock("@/lib/auth/store", () => {
  const useAuthStore = Object.assign((select: (state: typeof mockAuth) => unknown) => select(mockAuth), {
    getState: () => mockAuth,
  });
  return { useAuthStore };
});
const mockCalls: string[] = [];
jest.mock("@/lib/engagement/links-load", () => {
  const actual = jest.requireActual("@/lib/engagement/links-load");
  return {
    ...actual,
    refreshLinks: jest.fn(async () => null),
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
    createLinkInvite: jest.fn(async () => ({ ok: true, code: "K7Q2MX", expiresAt: "2026-12-06T00:00:00Z" })),
  };
});

const today = localDateOf(new Date());
const buddy: LinkView = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "buddy",
  role: "buddy",
  name: "Maryam",
  child: false,
  otherKeptToday: true,
  recitedToday: null,
  together: { days: 12, through: today, onHold: false },
  otherStreak: null,
  shareKept: true,
  shareTogether: true,
  cheersIn: [],
  cheersSent: [],
  createdAt: "2026-11-01T10:00:00Z",
};

describe("LinksSheet (6.9)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    mockCalls.length = 0;
    mockAuth.user = { id: "user-a" };
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    await store.close();
    jest.restoreAllMocks();
  });

  const savePull = (links: LinkView[]) =>
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(
        LINK_CACHE_KEY,
        JSON.stringify({ mode: "account", userId: "user-a", fetchedAt: new Date().toISOString(), links }),
        new Date().toISOString(),
      );

  const renderSheet = (language: "en" | "ar" = "en") =>
    render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <LinksSheet open onClose={jest.fn()} db={store.db} language={language} onSignIn={jest.fn()} />
        </DirectionProvider>
      </SafeAreaProvider>,
    );

  it("shows a buddy's kept today, the days kept together with its first note, the switches and the presets", async () => {
    savePull([buddy]);
    const view = renderSheet();
    await waitFor(() => expect(view.getByText("Maryam")).toBeTruthy());
    expect(view.getByText("Kept today")).toBeTruthy();
    expect(view.getByText(/^Days kept together: 12, through /)).toBeTruthy();
    expect(
      view.getByText("Counts days you both kept, for any reason. It is a different count from your streak."),
    ).toBeTruthy();
    expect(view.getByLabelText('Share "Kept today"')).toBeTruthy();
    expect(view.getByLabelText("Show our days kept together")).toBeTruthy();
    expect(view.getByLabelText("Tell me when ⁨Maryam⁩ keeps today")).toBeTruthy();
    // Today is not kept here, so the contingent preset is not offered.
    expect(view.getByText("Wave")).toBeTruthy();
    expect(view.queryByText('"Done for today. Rooting for you."')).toBeNull();
    await act(async () => fireEvent.press(view.getByText("Wave")));
    expect(mockCalls).toEqual(["cheer:wave"]);
    await waitFor(() =>
      expect(
        view.getByText("Sent. It shows with their next reminder or when they open Hafiz. One a day."),
      ).toBeTruthy(),
    );
  });

  it("names a days-kept-together milestone on the link card once and records it on the account (GR1-06)", async () => {
    savePull([{ ...buddy, together: { days: 7, through: today, onHold: false } }]);
    const view = renderSheet();
    await waitFor(() => expect(view.getByText("You and \u2068Maryam\u2069: 7 days kept together.")).toBeTruthy());
    const key = togetherMilestoneKey(buddy.id, 7);
    await waitFor(() =>
      expect(store.sql.prepare("SELECT key FROM user_settings WHERE key = ?").get(key)).toEqual({ key }),
    );
    expect(isSyncableUserSetting(key)).toBe(true);
    view.unmount();
    const ar = renderSheet("ar");
    await waitFor(() => expect(ar.getByText(/^أنت و\u2068Maryam\u2069: ٧ أيام معًا\.$/)).toBeTruthy());
  });

  it("turns one person's cheers off on this device with Show cheers from, in both languages (GR1-03)", async () => {
    savePull([buddy]);
    const view = renderSheet();
    const label = "Show cheers from \u2068Maryam\u2069";
    await waitFor(() => expect(view.getByLabelText(label)).toBeTruthy());
    expect(view.getByLabelText(label).props.accessibilityState.checked).toBe(true);
    await act(async () => fireEvent.press(view.getByLabelText(label)));
    await waitFor(() => expect(view.getByLabelText(label).props.accessibilityState.checked).toBe(false));
    expect([...(await readLinkCheersOff(store.db))]).toEqual([buddy.id]);
    // Stored on this device only: the key is outside the synced settings.
    expect(isSyncableUserSetting(LINK_CHEERS_OFF_KEY)).toBe(false);
    view.unmount();
    const ar = renderSheet("ar");
    await waitFor(() => expect(ar.getByLabelText("إظهار تحيات \u2068Maryam\u2069")).toBeTruthy());
  });

  it("leaves only on a second tap", async () => {
    savePull([buddy]);
    const view = renderSheet();
    await waitFor(() => expect(view.getByText("Leave")).toBeTruthy());
    await act(async () => fireEvent.press(view.getByText("Leave")));
    expect(mockCalls).toEqual([]);
    await act(async () => fireEvent.press(view.getByText("Tap again to leave")));
    expect(mockCalls).toEqual(["leave"]);
  });

  it("offers invites and a code field, shows a new code and a wrong code's message", async () => {
    savePull([]);
    const view = renderSheet();
    await waitFor(() => expect(view.getByText("Invite a buddy")).toBeTruthy());
    expect(view.getByText("Link your teacher")).toBeTruthy();
    await act(async () => fireEvent.press(view.getByText("Invite a buddy")));
    await waitFor(() => expect(view.getByText("Code: K7Q2MX")).toBeTruthy());
    fireEvent.changeText(view.getByTestId("link-code-input"), "zzzzzz");
    await act(async () => fireEvent.press(view.getAllByText("Join with a code").at(-1)!));
    await waitFor(() => expect(view.getByText("That code didn't work. Check it, or ask for a new one.")).toBeTruthy());
  });

  it("asks for the first-week invite's code as soon as it opens, once (GR1-03)", async () => {
    savePull([]);
    const { createLinkInvite } = jest.requireMock("@/lib/engagement/links-load") as { createLinkInvite: jest.Mock };
    createLinkInvite.mockClear();
    const view = render(
      <SafeAreaProvider
        initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
      >
        <DirectionProvider dir="ltr">
          <LinksSheet open onClose={jest.fn()} db={store.db} language="en" onSignIn={jest.fn()} start="teacher" />
        </DirectionProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(view.getByText("Code: K7Q2MX")).toBeTruthy());
    expect(view.getByText(/Your teacher enters this code/)).toBeTruthy();
    expect(createLinkInvite.mock.calls.map(([want]) => want)).toEqual(["teacher"]);
  });

  it("says a pull is not synced yet, and on Android in the Rare bucket that cheers may wait", async () => {
    jest.replaceProperty(Platform, "OS", "android");
    const old = new Date(Date.now() - 5 * 3_600_000).toISOString();
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(LINK_CACHE_KEY, JSON.stringify({ mode: "account", userId: "user-a", fetchedAt: old, links: [buddy] }), old);
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(BACKGROUND_STANDBY_KEY, JSON.stringify({ bucket: "rare", date: today }), old);
    const view = renderSheet();
    await waitFor(() => expect(view.getByText("Not synced yet")).toBeTruthy());
    expect(
      view.getByText("When Android limits Hafiz in the background, cheers may wait until you open the app."),
    ).toBeTruthy();
    // "Kept today" from a pull made earlier today still shows; one from an earlier date would not.
    expect(view.queryByText("Kept today") !== null).toBe(localDateOf(new Date(old)) === today);
  });

  it("offers the share switch on an account's teacher link, never on a child device's", async () => {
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
    savePull([teacher]);
    const adult = renderSheet();
    await waitFor(() => expect(adult.getByText("Ustadha Huda")).toBeTruthy());
    expect(adult.getByLabelText('Share "Kept today"')).toBeTruthy();
    adult.unmount();
    // A child device: its teacher link came through the link token, which has no account to change it.
    const set = (key: string, value: string) =>
      store.sql
        .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
        .run(key, value, new Date().toISOString());
    set("device_learner_profile", "child");
    set(
      LINK_CACHE_KEY,
      JSON.stringify({ mode: "device", userId: null, fetchedAt: new Date().toISOString(), links: [teacher] }),
    );
    const child = renderSheet();
    await waitFor(() => expect(child.getByText("Ustadha Huda")).toBeTruthy());
    expect(child.queryByLabelText('Share "Kept today"')).toBeNull();
  });

  it("asks an adult without an account to sign in, in Arabic too", async () => {
    mockAuth.user = null;
    savePull([]);
    const view = renderSheet("ar");
    await waitFor(() =>
      expect(view.getByText("يلزم تسجيل الدخول للربط مع شخص آخر، وكل ما عدا ذلك يعمل دون حساب.")).toBeTruthy(),
    );
    expect(view.queryByText("دعوة صديق")).toBeNull();
  });
});
