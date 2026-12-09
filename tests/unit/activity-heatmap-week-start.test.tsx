import React from "react";
import { Platform } from "react-native";
import { fireEvent, render } from "@testing-library/react-native";
import { ActivityHeatmap } from "@/components/progress/ActivityHeatmap";
import type { DayStatus } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";

jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual("@/lib/settings/context"),
  useSettings: () => ({ themeColors: { surfaceHigh: "#eeeeee", surfaceMid: "#f4f4f4" } }),
}));

const NOW = new Date(2026, 10, 14, 12);
const dateKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const weekdayOf = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getDay();
};
const doneDays = (): Map<string, DayStatus> => {
  const map = new Map<string, DayStatus>();
  for (let back = 0; back < 120; back++) {
    const d = new Date(NOW);
    d.setDate(d.getDate() - back);
    map.set(dateKey(d), "done");
  }
  return map;
};
const cellDates = (view: ReturnType<typeof render>) =>
  view.getAllByTestId(/^heatmap-day-/).map((n) => String(n.props.testID).slice("heatmap-day-".length));

describe("ActivityHeatmap week start and day access", () => {
  const data = [{ date: "2026-11-13", count: 3 }];
  const statuses = new Map<string, DayStatus>([["2026-11-13", "done"]]);

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    [0, ["Mon", "Wed", "Fri"]],
    [1, ["Mon", "Wed", "Fri"]],
    [4, ["Fri", "Mon", "Wed"]],
    [6, ["Mon", "Wed", "Fri"]],
  ])("starts each column on day %i and labels the rows those days fall on", (weekStart, labelOrder) => {
    const view = render(<ActivityHeatmap data={[]} isDark={false} s={strings.en} dayStatuses={doneDays()} weekStart={weekStart} />);
    const dates = cellDates(view);
    for (let i = 0; i < dates.length; i += 7) expect(weekdayOf(dates[i])).toBe(weekStart);
    expect(dates[dates.length - 1]).toBe(dateKey(NOW));
    expect(dates.length).toBe(12 * 7 + ((NOW.getDay() - weekStart + 7) % 7) + 1);
    expect(view.getAllByLabelText(/^(Monday|Wednesday|Friday)$/).map((n) => n.props.children)).toEqual(labelOrder);
  });

  it("keeps Sunday columns when no week start is given", () => {
    const view = render(<ActivityHeatmap data={[]} isDark={false} s={strings.en} dayStatuses={doneDays()} />);
    expect(weekdayOf(cellDates(view)[0])).toBe(0);
  });

  it("inspects every day from the labeled selector with localized labels and no hitSlop overlap", () => {
    const view = render(<ActivityHeatmap data={data} isDark={false} s={strings.en} dayStatuses={statuses} weekStart={6} />);
    expect(view.getByText("Today · Sat, 14 Nov: 0 reviews")).toBeTruthy();
    expect(view.getByLabelText(strings.en.heatmapNextDay).props.accessibilityState?.disabled).toBe(true);

    fireEvent.press(view.getByLabelText(strings.en.heatmapPreviousDay));
    expect(view.getByText("Fri, 13 Nov: 3 reviews")).toBeTruthy();
    fireEvent.press(view.getByText("Fri, 13 Nov: 3 reviews"));
    expect(view.getByText("Friday, 13 November 2026")).toBeTruthy();
    expect(view.getByText("3 reviews · Wird")).toBeTruthy();

    const cell = view.getByTestId("heatmap-day-2026-11-13");
    expect(cell.props.accessibilityLabel).toBe("Friday, 13 November 2026: 3 reviews, Wird");
    expect(view.getByTestId("heatmap-day-2026-11-12").props.accessibilityLabel).toBe("Thursday, 12 November 2026: 0 reviews");
    expect(cell.props.hitSlop).toBeUndefined();
  });

  it("shows localized Less/More legend and Arabic intensity ranges", () => {
    const arabic = render(<ActivityHeatmap data={data} isDark={false} s={strings.ar} isRTL />);
    for (const label of [strings.ar.heatmapLess, "٠", "١–١٠", "١١–٢٥", "٢٦+", strings.ar.heatmapMore]) {
      expect(arabic.getByText(label)).toBeTruthy();
    }
    expect(arabic.getByText(`${strings.ar.heatmapToday} · السبت ١٤ نوفمبر: ٠ مراجعة`)).toBeTruthy();
  });

  it.each([
    ["en", false, "ArrowLeft", "Sat, 7 Nov: 0 reviews"],
    ["ar", true, "ArrowRight", "السبت ٧ نوفمبر: ٠ مراجعة"],
  ] as const)("moves roving focus by week with arrow keys in %s", (language, isRTL, earlierKey, label) => {
    jest.replaceProperty(Platform, "OS", "web");
    const view = render(<ActivityHeatmap data={data} isDark={false} s={strings[language]} isRTL={isRTL} weekStart={6} />);
    const preventDefault = jest.fn();
    const day = (date: string) => view.getByTestId(`heatmap-day-${date}`);
    const key = (date: string, value: string) => fireEvent(day(date), "keyDown", { key: value, preventDefault });
    key("2026-11-14", earlierKey);
    expect(preventDefault).toHaveBeenCalled();
    expect(view.getByText(label)).toBeTruthy();
    key("2026-11-07", "End");
    expect(day("2026-11-14").props.focusable).toBe(true);
    expect(day("2026-11-07").props.focusable).toBe(false);
    key("2026-11-07", "ArrowDown");
    expect(day("2026-11-08").props.accessibilityState.selected).toBe(true);
  });
});
