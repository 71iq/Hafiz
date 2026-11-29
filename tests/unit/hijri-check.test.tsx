/**
 * Engagement spec v4, 6.8 and D-32 (WIRD-20): the Hijri check after Maghrib on the adjusted 29
 * Sha'ban and 29 Ramadan for Moonsighting Committee users, its answers on real SQLite, and the card
 * in both locales. Dates come from the runtime's Umm al-Qura calendar: 6 February 2027 is 29 Sha'ban
 * 1448 and Sha'ban has 30 days that year.
 */
import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import { HijriCheckCard } from "@/components/habit/HijriCheckCard";
import type { AppDatabase } from "@/lib/database/types";
import { hijriCheckDue, HIJRI_CHECK_KEY, type HijriCheck } from "@/lib/engagement/hijri-check";
import { readHabitSettings } from "@/lib/habit/settings";
import { strings } from "@/lib/i18n/strings";
import { hijriDateOf } from "@/lib/notifications/ramadan";
import type { PrayerLocation } from "@/lib/prayer/times";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { zonedClock } from "@/tests/jest/zoned-clock";

const RIYADH = zonedClock("Asia/Riyadh");
const EVE = "2027-02-06";
const LOCATION: PrayerLocation = {
  latitude: 24.71,
  longitude: 46.68,
  method: "MoonsightingCommittee",
  madhab: "shafi",
  source: "manual",
};

describe("when the Hijri check is due (D-32)", () => {
  it("runs on a calendar that has 29 Sha'ban 1448 on 6 February 2027", () => {
    expect(hijriDateOf(EVE)).toEqual({ year: 1448, month: 8, day: 29 });
    expect(hijriDateOf("2027-02-08")).toEqual({ year: 1448, month: 9, day: 1 });
  });

  const due = (overrides: Partial<Parameters<typeof hijriCheckDue>[0]> = {}) =>
    hijriCheckDue({
      now: RIYADH.at(EVE, 19 * 60),
      clock: RIYADH,
      offset: 0,
      location: LOCATION,
      answered: [],
      ...overrides,
    });

  it("asks after Maghrib on 29 Sha'ban about Ramadan, and not before Maghrib", () => {
    expect(due()).toEqual({ date: EVE, offset: 0, month: { month: 9, year: 1448 } });
    expect(due({ now: RIYADH.at(EVE, 15 * 60) })).toBeNull();
  });

  it("asks only Moonsighting Committee users, once a month, on the adjusted date", () => {
    expect(due({ location: { ...LOCATION, method: "UmmAlQura" } })).toBeNull();
    expect(due({ location: null })).toBeNull();
    expect(due({ answered: ["1448-9"] })).toBeNull();
    expect(due({ now: RIYADH.at("2027-02-05", 19 * 60), offset: 1 })).toEqual({
      date: "2027-02-05",
      offset: 1,
      month: { month: 9, year: 1448 },
    });
    expect(due({ now: RIYADH.at("2027-02-05", 19 * 60) })).toBeNull();
  });
});

describe("answering the Hijri check (SQLite)", () => {
  // The card tests below mock the loader and the answer; these use the real ones.
  const { answerHijriCheck, loadHijriCheck } =
    jest.requireActual<typeof import("@/lib/engagement/hijri-check")>("@/lib/engagement/hijri-check");
  let store: OutboxDatabase;
  const check: HijriCheck = { date: EVE, offset: 0, month: { month: 9, year: 1448 } };

  beforeEach(async () => {
    store = await openOutboxDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  const offset = async () => (await readHabitSettings(store.db)).hijriOffset;
  const queued = () =>
    store.sql.prepare("SELECT row_id FROM sync_queue WHERE table_name = 'user_settings'").all() as { row_id: string }[];

  it("Yes makes tomorrow 1 Ramadan, syncs the offset and is not asked again", async () => {
    expect(await answerHijriCheck(store.db, check, "yes")).toBe(1);
    expect(await offset()).toBe(1);
    expect(queued().map((row) => row.row_id)).toContain("habit_hijri_offset");
    // The answered month stays on this device.
    expect(queued().map((row) => row.row_id)).not.toContain(HIJRI_CHECK_KEY);
    await store.db.runAsync(
      "INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES ('notif_prayer_location', ?, ?)",
      [JSON.stringify(LOCATION), new Date().toISOString()],
    );
    expect(await loadHijriCheck(store.db, { now: RIYADH.at(EVE, 19 * 60), clock: RIYADH })).toBeNull();
  });

  it("Not yet keeps the day after as 1 Ramadan, and Not sure changes nothing", async () => {
    expect(await answerHijriCheck(store.db, check, "no")).toBe(0);
    expect(await offset()).toBe(0);
    expect(await answerHijriCheck(store.db, { ...check, month: { month: 10, year: 1448 } }, "unsure")).toBe(0);
    expect(await offset()).toBe(0);
  });
});

jest.mock("@/lib/engagement/hijri-check", () => ({
  ...jest.requireActual("@/lib/engagement/hijri-check"),
  loadHijriCheck: jest.fn(),
  answerHijriCheck: jest.fn(async () => 1),
}));
jest.mock("@/lib/engagement/address", () => ({ readAddressForm: jest.fn(async () => ({ form: "f", chosen: true })) }));

describe("the Hijri check card", () => {
  const db = {} as AppDatabase;
  const mocked = jest.requireMock("@/lib/engagement/hijri-check") as {
    loadHijriCheck: jest.Mock;
    answerHijriCheck: jest.Mock;
  };

  beforeEach(() => {
    mocked.loadHijriCheck.mockResolvedValue({ date: EVE, offset: 0, month: { month: 9, year: 1448 } });
    mocked.answerHijriCheck.mockClear();
  });

  const renderCard = async (language: "en" | "ar") => {
    const view = render(
      <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
        <HijriCheckCard db={db} today={EVE} language={language} s={strings[language]} />
      </DirectionProvider>,
    );
    await act(async () => {});
    return view;
  };

  it("asks in English with three equal answers, and closes after one", async () => {
    const view = await renderCard("en");
    expect(view.getByText("Has Ramadan begun where you are?")).toBeTruthy();
    for (const label of ["Yes", "Not yet", "Not sure"]) expect(view.getByText(label)).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByText("Yes"));
    });
    expect(mocked.answerHijriCheck).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ month: { month: 9, year: 1448 } }),
      "yes",
    );
    expect(view.queryByTestId("hijri-check")).toBeNull();
  });

  it("asks in Arabic, with the address form on Not sure", async () => {
    const view = await renderCard("ar");
    expect(view.getByText("هل بدأ شهر رمضان عندكم؟")).toBeTruthy();
    expect(view.getByText("لست متأكدة")).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByText("ليس بعد"));
    });
    expect(mocked.answerHijriCheck).toHaveBeenCalledWith(db, expect.anything(), "no");
  });

  it("shows nothing when no check is due", async () => {
    mocked.loadHijriCheck.mockResolvedValue(null);
    const view = await renderCard("en");
    expect(view.queryByTestId("hijri-check")).toBeNull();
  });
});
