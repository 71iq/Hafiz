import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { useWidgetOffer, WidgetOfferCard } from "@/components/habit/WidgetOfferCard";
import type { AppDatabase } from "@/lib/database/types";
import { strings } from "@/lib/i18n/strings";
import { endWidgetOffers, markWidgetOfferShown, widgetOfferRung, type WidgetOfferRecord } from "@/lib/widget/settings";

let mockSupported = true;
let mockCanPin = true;
let mockPlacement = { small: 0, medium: 0 };
const mockRequestPin = jest.fn(async (_kind: string) => true);

jest.mock("@/lib/settings/context", () => ({ useSettings: () => ({ isDark: false }) }));
jest.mock("@/lib/widget/platform", () => ({
  widgetPlatform: {
    get supported() {
      return mockSupported;
    },
    canRequestPin: async () => mockCanPin,
    getPlacement: async () => mockPlacement,
    requestPin: (kind: string) => mockRequestPin(kind),
  },
}));
jest.mock("@/lib/widget/settings", () => ({
  ...jest.requireActual<typeof import("@/lib/widget/settings")>("@/lib/widget/settings"),
  markWidgetOfferShown: jest.fn(async () => undefined),
  endWidgetOffers: jest.fn(async () => undefined),
}));

const db = { name: "synthetic" } as unknown as AppDatabase;

beforeEach(() => {
  mockSupported = true;
  mockCanPin = true;
  mockPlacement = { small: 0, medium: 0 };
  mockRequestPin.mockClear();
  jest.mocked(markWidgetOfferShown).mockClear();
  jest.mocked(endWidgetOffers).mockClear();
});

describe("the widget offer's ladder (4.9)", () => {
  const empty: WidgetOfferRecord = { shown: [], ended: false };
  const rung = (record: WidgetOfferRecord, lifetime: number, today: string, notificationsDeclined = false) =>
    widgetOfferRung({ record, lifetime, today, notificationsDeclined });

  it("starts on lifetime day 4, not on day 3, the first milestone", () => {
    expect(rung(empty, 3, "2026-12-01")).toBeNull();
    expect(rung(empty, 4, "2026-12-01")).toBe("day4");
  });

  it("offers day 11 next, then the first session after notifications are declined, at least 7 days apart", () => {
    const afterDay4: WidgetOfferRecord = { shown: [{ date: "2026-12-01", rung: "day4" }], ended: false };
    expect(rung(afterDay4, 11, "2026-12-07")).toBeNull();
    expect(rung(afterDay4, 11, "2026-12-08")).toBe("day11");
    expect(rung(afterDay4, 6, "2026-12-08", true)).toBe("declined");
    const afterDay11: WidgetOfferRecord = {
      shown: [...afterDay4.shown, { date: "2026-12-08", rung: "day11" }],
      ended: false,
    };
    expect(rung(afterDay11, 20, "2026-12-20")).toBeNull();
    expect(rung(afterDay11, 20, "2026-12-20", true)).toBe("declined");
  });

  it("stops at 3 offers and after No thanks", () => {
    const three: WidgetOfferRecord = {
      shown: [
        { date: "2026-12-01", rung: "day4" },
        { date: "2026-12-08", rung: "day11" },
        { date: "2026-12-15", rung: "declined" },
      ],
      ended: false,
    };
    expect(rung(three, 40, "2027-01-30", true)).toBeNull();
    expect(rung({ shown: [], ended: true }, 11, "2026-12-01", true)).toBeNull();
  });
});

describe("useWidgetOffer (4.9)", () => {
  it("answers true when supported, pinnable and nothing is placed", async () => {
    const { result } = renderHook(() => useWidgetOffer());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it.each([
    ["unsupported", () => (mockSupported = false)],
    ["the launcher cannot pin", () => (mockCanPin = false)],
    ["a small widget is placed", () => (mockPlacement = { small: 1, medium: 0 })],
    ["a medium widget is placed", () => (mockPlacement = { small: 0, medium: 1 })],
  ])("answers false when %s", async (_name, change) => {
    change();
    const { result } = renderHook(() => useWidgetOffer());
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
    expect(result.current).toBe(false);
  });
});

describe("WidgetOfferCard", () => {
  it("records its rung as shown on first render, and Add widget asks for the small widget", async () => {
    render(<WidgetOfferCard db={db} rung="day4" today="2026-12-01" language="en" isDark={false} s={strings.en} />);
    expect(screen.getByText(strings.en.widgetOfferTitle)).toBeTruthy();
    await waitFor(() => expect(markWidgetOfferShown).toHaveBeenCalledWith(db, "day4", "2026-12-01"));
    fireEvent.press(screen.getByText(strings.en.widgetOfferAdd));
    expect(mockRequestPin).toHaveBeenCalledWith("small");
    expect(endWidgetOffers).not.toHaveBeenCalled();
    expect(screen.queryByText(strings.en.widgetOfferTitle)).toBeNull();
  });

  it("ends the ladder on Not now without asking to pin", () => {
    render(<WidgetOfferCard db={db} rung="day11" today="2026-12-08" language="ar" isDark={false} s={strings.ar} />);
    fireEvent.press(screen.getByText(strings.ar.notifSkip));
    expect(mockRequestPin).not.toHaveBeenCalled();
    expect(endWidgetOffers).toHaveBeenCalledWith(db);
    expect(screen.queryByText(strings.ar.widgetOfferTitle)).toBeNull();
    expect(markWidgetOfferShown).toHaveBeenCalledTimes(1);
  });
});
