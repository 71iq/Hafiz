/**
 * Engagement spec v4, 3.13 (REMIND-09): the Home reliability card in both locales, its fix and its
 * 30-day dismissal.
 */
import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import { ReliabilityCard, useReliabilityIssue } from "@/components/habit/ReliabilityCard";
import type { AppDatabase } from "@/lib/database/types";
import { strings } from "@/lib/i18n/strings";
import { DirectionProvider } from "@/lib/ui/direction";

jest.mock("@/lib/engagement/reliability-load", () => ({
  loadReliabilityIssue: jest.fn(),
  dismissReliabilityCard: jest.fn(async () => undefined),
  openReliabilityFix: jest.fn(async () => undefined),
}));

const TODAY = "2026-11-29";
const db = {} as AppDatabase;
const mocked = jest.requireMock("@/lib/engagement/reliability-load") as {
  loadReliabilityIssue: jest.Mock;
  dismissReliabilityCard: jest.Mock;
  openReliabilityFix: jest.Mock;
};

/** As Home places it: Home owns the reason through the hook. */
function HomeSlot({ language }: { language: "en" | "ar" }) {
  const { issue, dismiss } = useReliabilityIssue(db, TODAY);
  return <ReliabilityCard issue={issue} onDismiss={dismiss} language={language} s={strings[language]} />;
}

const renderCard = async (language: "en" | "ar") => {
  const view = render(
    <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
      <HomeSlot language={language} />
    </DirectionProvider>,
  );
  await act(async () => {});
  return view;
};

describe("the Home reliability card", () => {
  beforeEach(() => {
    mocked.loadReliabilityIssue.mockReset();
    mocked.dismissReliabilityCard.mockClear();
    mocked.openReliabilityFix.mockClear();
  });

  it("says why reminders may be late in English and opens the fix", async () => {
    mocked.loadReliabilityIssue.mockResolvedValue("exact");
    const view = await renderCard("en");
    expect(view.getByText("Reminders may not arrive")).toBeTruthy();
    expect(view.getByText("Your last reminders arrived late. Allowing exact times lets each one arrive at its time.")).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByText("Open settings"));
    });
    expect(mocked.openReliabilityFix).toHaveBeenCalledWith("exact");
    // Opening settings keeps the card until the cause is gone.
    expect(view.getByTestId("reliability-card")).toBeTruthy();
  });

  it("says notifications are off in Arabic, and Dismiss keeps it away", async () => {
    mocked.loadReliabilityIssue.mockResolvedValue("blocked");
    const view = await renderCard("ar");
    expect(view.getByText("قد لا تصل التذكيرات")).toBeTruthy();
    expect(view.getByText("الإشعارات متوقفة لحافظ على هذا الهاتف، وبتفعيلها يصلك تذكير الوِرد.")).toBeTruthy();
    expect(view.getByText("فتح الإعدادات")).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByText(strings.ar.habitDismiss));
    });
    expect(mocked.dismissReliabilityCard).toHaveBeenCalledWith(db, TODAY);
    expect(view.queryByTestId("reliability-card")).toBeNull();
  });

  it("shows the background-use reason, and nothing when every signal is fine", async () => {
    mocked.loadReliabilityIssue.mockResolvedValue("battery");
    const battery = await renderCard("en");
    expect(battery.getByText(strings.en["home.reliable.battery"])).toBeTruthy();
    battery.unmount();
    mocked.loadReliabilityIssue.mockResolvedValue(null);
    const none = await renderCard("en");
    expect(none.queryByTestId("reliability-card")).toBeNull();
  });
});
