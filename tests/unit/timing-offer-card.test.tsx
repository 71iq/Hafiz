import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import { TimingOfferCard } from "@/components/habit/TimingOfferCard";
import type { AppDatabase } from "@/lib/database/types";
import {
  answerTimingOffer,
  loadTimingOffer,
  markTimingOfferShown,
  type TimingCardLoad,
} from "@/lib/engagement/timing-load";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import type { HabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { parseHabitSettings } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { deviceClock, formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import { rescheduleReminders } from "@/lib/notifications/schedule";
import { DirectionProvider } from "@/lib/ui/direction";

jest.mock("@/lib/engagement/timing-load", () => ({
  loadTimingOffer: jest.fn(),
  markTimingOfferShown: jest.fn(async () => {}),
  answerTimingOffer: jest.fn(async () => {}),
}));
jest.mock("@/lib/notifications/schedule", () => ({ rescheduleReminders: jest.fn(async () => ({})) }));

const TODAY = localDateOf(new Date());
const db = {} as AppDatabase;

function overview(): HabitOverview {
  const days = [{ localDate: addDays(TODAY, -1), status: "done" as const, fullMet: false }];
  const snapshot = buildHabitSnapshot({
    days,
    today: TODAY,
    now: deviceClock.at(TODAY, 15 * 60),
    makeUpCutoff: deviceClock.at(TODAY, 12 * 60 + 30),
    pause: null,
    goal: null,
  });
  return {
    ...snapshot,
    settings: { ...parseHabitSettings(new Map()), minimum: DEFAULT_WIRD_MINIMUM, rules: DEFAULT_HABIT_RULES },
    days,
    minimumProgressToday: 1,
  };
}

const ANCHOR = { kind: "prayer" as const, prayer: "fajr" as const, offsetMinutes: 35 };

function renderCard(language: "en" | "ar") {
  return render(
    <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
      <TimingOfferCard db={db} overview={overview()} language={language} s={strings[language]} />
    </DirectionProvider>,
  );
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("Home's timing card (REMIND-08)", () => {
  it("asks the fade with F named and two equal answers, and closes after a choice in both locales", async () => {
    const at = deviceClock.at(TODAY, 21 * 60);
    const load: TimingCardLoad = {
      offer: { kind: "fade", at, usual: 20 * 60, because: "starts" },
      anchorKey: "prayer:fajr:35",
      anchor: ANCHOR,
    };
    for (const language of ["en", "ar"] as const) {
      jest.mocked(loadTimingOffer).mockResolvedValue(load);
      const s = strings[language];
      const view = renderCard(language);
      await settle();
      const time = formatClockMinutesForDisplay(21 * 60, language);
      expect(view.getByText(interpolate(s["home.fade.offer"], { time }))).toBeTruthy();
      expect(markTimingOfferShown).toHaveBeenCalledWith(db, load);
      fireEvent.press(view.getByText(s["home.fade.yes"]));
      await settle();
      expect(answerTimingOffer).toHaveBeenLastCalledWith(db, load, "accept");
      expect(rescheduleReminders).toHaveBeenCalled();
      expect(view.queryByText(s["home.fade.no"])).toBeNull();
      view.unmount();
    }
  });

  it("does not say the user starts on their own when only the 90-day answer asked for the fade (D-53)", async () => {
    const at = deviceClock.at(TODAY, 21 * 60);
    jest.mocked(loadTimingOffer).mockResolvedValue({
      offer: { kind: "fade", at, usual: 20 * 60, because: "answer" },
      anchorKey: "prayer:fajr:35",
      anchor: ANCHOR,
    });
    for (const language of ["en", "ar"] as const) {
      const s = strings[language];
      const view = renderCard(language);
      await settle();
      expect(view.getByText(s["home.motivation.fadeOffer"])).toBeTruthy();
      expect(
        view.queryByText(interpolate(s["home.fade.offer"], { time: formatClockMinutesForDisplay(21 * 60, language) })),
      ).toBeNull();
      expect(view.getByText(s["home.fade.yes"])).toBeTruthy();
      view.unmount();
    }
  });

  it("names the current time on the button that keeps it", async () => {
    const suggestion = {
      kind: "prayer" as const,
      prayer: "maghrib" as const,
      anchor: { kind: "prayer" as const, prayer: "maghrib" as const, offsetMinutes: 25 },
    };
    jest
      .mocked(loadTimingOffer)
      .mockResolvedValue({ offer: { kind: "suggest", suggestion }, anchorKey: "prayer:fajr:35", anchor: ANCHOR });
    const view = renderCard("ar");
    await settle();
    expect(view.getByText("بدايتك في الغالب بعد المغرب. هل ننقل التذكير إلى ما بعد المغرب؟")).toBeTruthy();
    fireEvent.press(view.getByText("الإبقاء على بعد الفجر"));
    await settle();
    expect(answerTimingOffer).toHaveBeenLastCalledWith(db, expect.anything(), "keep");
  });

  it("shows nothing when no offer is due", async () => {
    jest.mocked(loadTimingOffer).mockResolvedValue(null);
    const view = renderCard("en");
    await settle();
    expect(view.toJSON()).toBeNull();
    expect(markTimingOfferShown).not.toHaveBeenCalled();
  });
});
