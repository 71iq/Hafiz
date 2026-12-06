import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { FirstWeekInviteCard } from "@/components/habit/FirstWeekInviteCard";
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
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import { logEngagement, readEngagementLog } from "@/lib/engagement/log";
import { LINK_CACHE_KEY } from "@/lib/engagement/links-read";
import { localDateOf } from "@/lib/habit/dates";
import { strings } from "@/lib/i18n/strings";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/** GR1-03: the first-week invite on Home, its once-only rule and its place as the day's one offer. */
const mockAuth = { user: { id: "user-a" } as { id: string } | null };
jest.mock("@/lib/auth/store", () => {
  const useAuthStore = Object.assign((select: (state: typeof mockAuth) => unknown) => select(mockAuth), {
    getState: () => mockAuth,
  });
  return { useAuthStore };
});
let mockLinksOn = true;
jest.mock("@/lib/engagement/links-load", () => ({
  ...jest.requireActual("@/lib/engagement/links-load"),
  linksEnabled: jest.fn(async () => mockLinksOn),
}));

const TODAY = localDateOf(new Date());

describe("inviteDue", () => {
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

  it("shows on wird days 2 to 7 of the first week, for an adult with an account, while links are on", () => {
    expect([1, 2, 7, 8].map((day) => inviteDue({ ...base, firstWeekDay: day }))).toEqual([false, true, true, false]);
    expect(inviteDue({ ...base, firstWeekDay: null })).toBe(false);
    expect(inviteDue({ ...base, child: true })).toBe(false);
    expect(inviteDue({ ...base, signedIn: false })).toBe(false);
    expect(inviteDue({ ...base, linksOn: false })).toBe(false);
    expect(inviteDue({ ...base, linked: true })).toBe(false);
  });

  it("is the day's one offer, and shows on one date only, answered or not", () => {
    expect(inviteDue({ ...base, otherOfferToday: true })).toBe(false);
    expect(inviteDue({ ...base, record: { shown: TODAY } })).toBe(true);
    expect(inviteDue({ ...base, record: { shown: TODAY, answer: "later" } })).toBe(false);
    expect(inviteDue({ ...base, record: { shown: "2020-01-01" } })).toBe(false);
  });
});

describe("the invite's record", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
  });
  afterEach(async () => {
    await store.close();
  });

  it("stays on this device, takes the day's offer, and closes on an answer", async () => {
    expect(isSyncableUserSetting(INVITE_KEY)).toBe(false);
    await recordInviteShown(store.db, TODAY);
    expect(await readInviteRecord(store.db)).toEqual({ shown: TODAY });
    const offers = await readEngagementLog(store.db, { kinds: ["offer"], since: TODAY });
    expect(offers.map(isInviteOffer)).toEqual([true]);
    // The invite itself is not "another offer"; a session-end offer is.
    expect(await otherOfferShownToday(store.db, TODAY)).toBe(false);
    await logEngagement(store.db, { kind: "offer", surface: "session", key: "intention", data: { choice: "shown" } });
    expect(await otherOfferShownToday(store.db, TODAY)).toBe(true);
    await answerInvite(store.db, TODAY, "buddy");
    expect(await readInviteRecord(store.db)).toEqual({ shown: TODAY, answer: "buddy" });
  });
});

describe("FirstWeekInviteCard", () => {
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

  const renderCard = (props: Partial<React.ComponentProps<typeof FirstWeekInviteCard>> = {}, language: "en" | "ar" = "en") => {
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

  it("offers a buddy, a teacher or Not now, and opens the link sheet with the choice", async () => {
    const { view, onInvite } = renderCard();
    expect(await view.findByText(strings.en["home.invite.title"])).toBeTruthy();
    expect(view.getByText(strings.en["home.invite.body"])).toBeTruthy();
    await act(async () => fireEvent.press(view.getByText(strings.en["link.inviteTeacher"])));
    expect(onInvite).toHaveBeenCalledWith("teacher");
    expect(view.queryByTestId("first-week-invite")).toBeNull();
    await waitFor(async () => expect((await readInviteRecord(store.db))?.answer).toBe("teacher"));
  });

  it("closes for good on Not now, and does not come back the next time Home loads", async () => {
    const { view, onInvite } = renderCard();
    const later = await view.findByText(strings.en["home.invite.later"]);
    await act(async () => fireEvent.press(later));
    expect(onInvite).not.toHaveBeenCalled();
    view.unmount();
    const again = renderCard();
    await act(async () => {
      await store.db.getFirstAsync("SELECT 1");
    });
    expect(again.view.queryByTestId("first-week-invite")).toBeNull();
  });

  it("shows in Arabic, and never on a child profile, with a link, without links on or beside another offer", async () => {
    const ar = renderCard({}, "ar");
    expect(await ar.view.findByText(strings.ar["home.invite.title"])).toBeTruthy();
    expect(ar.view.getByText(strings.ar["link.inviteBuddy"])).toBeTruthy();
    ar.view.unmount();
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(INVITE_KEY);
    store.sql.prepare("DELETE FROM engagement_log").run();
    const quiet = async (props: Partial<React.ComponentProps<typeof FirstWeekInviteCard>>) => {
      const { view } = renderCard(props);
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
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(
        LINK_CACHE_KEY,
        JSON.stringify({
          mode: "account",
          userId: "user-a",
          fetchedAt: new Date().toISOString(),
          links: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              kind: "buddy",
              role: "buddy",
              name: "Maryam",
              child: false,
              otherKeptToday: null,
              recitedToday: null,
              together: null,
              otherStreak: null,
              shareKept: true,
              shareTogether: true,
              cheersIn: [],
              cheersSent: [],
              createdAt: "2026-11-01T10:00:00Z",
            },
          ],
        }),
        new Date().toISOString(),
      );
    await quiet({});
    expect(await readInviteRecord(store.db)).toBeNull();
  });
});
