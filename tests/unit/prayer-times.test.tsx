import React from "react";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { PrayerTimesSetup } from "@/components/notifications/PrayerTimesSetup";
import { strings } from "@/lib/i18n/strings";
import { buildWirdCalendar, foldLine } from "@/lib/notifications/calendar";
import { hijriDateOf, isRamadan } from "@/lib/notifications/ramadan";
import { parseManualCoordinates, requestDeviceCoordinates } from "@/lib/prayer/location";
import { parsePrayerLocation, readPrayerLocation, writePrayerLocation } from "@/lib/prayer/settings";
import { computePrayerTimes, createDhuhrResolver, minutesAfterPrayer, type PrayerLocation } from "@/lib/prayer/times";
import { DirectionProvider } from "@/lib/ui/direction";
import { findAncestorByClassName } from "../rtl/rtl-test-utils";

jest.mock("expo-location", () => ({}));
jest.mock("@/lib/notifications/calendar-file", () => ({ saveCalendarFile: jest.fn() }));
jest.mock("@/lib/settings/context", () => ({
  ...jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context"),
  useSettings: () => jest.requireActual<typeof import("@/tests/jest/settings")>("@/tests/jest/settings").makeSettings({ isDark: false, isRTL: false, uiLanguage: "en" }),
}));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => ({ name: "isolated-prayer-fixture" }) }));
jest.mock("@/lib/prayer/settings", () => ({
  ...jest.requireActual<typeof import("@/lib/prayer/settings")>("@/lib/prayer/settings"),
  readPrayerLocation: jest.fn(async () => null),
  writePrayerLocation: jest.fn(async () => {}),
}));
jest.mock("@/lib/notifications/schedule", () => ({ rescheduleReminders: jest.fn(async () => {}) }));
jest.mock("@/lib/habit/use-habit-overview", () => ({ emitHabitChanged: jest.fn() }));
jest.mock("@/lib/prayer/location", () => ({
  ...jest.requireActual<typeof import("@/lib/prayer/location")>("@/lib/prayer/location"),
  requestDeviceCoordinates: jest.fn(),
}));

const MAKKAH: PrayerLocation = { latitude: 21.42, longitude: 39.83, method: "UmmAlQura", madhab: "shafi", source: "manual" };
const LONDON: PrayerLocation = { latitude: 51.51, longitude: -0.13, method: "MuslimWorldLeague", madhab: "hanafi", source: "manual" };
const s = strings.en;

const utcMinutes = (at: Date) => at.getUTCHours() * 60 + at.getUTCMinutes();
const renderSetup = () =>
  render(
    <DirectionProvider dir="ltr">
      <PrayerTimesSetup />
    </DirectionProvider>,
  );

describe("prayer times, Ramadan & calendar", () => {
  it("computes ordered prayers, Hanafi Asr, high latitudes, and Dhuhr/offset resolvers", () => {
    const times = computePrayerTimes(MAKKAH, "2026-11-12")!;
    const order = [times.fajr, times.sunrise, times.dhuhr, times.asr, times.maghrib, times.isha].map((t) => t.getTime());
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(utcMinutes(times.dhuhr)).toBeGreaterThanOrEqual(9 * 60);
    expect(utcMinutes(times.dhuhr)).toBeLessThanOrEqual(9 * 60 + 25);
    expect((times.isha.getTime() - times.maghrib.getTime()) / 60_000).toBe(90);

    const shafi = computePrayerTimes({ ...LONDON, madhab: "shafi" }, "2026-06-21")!;
    const hanafi = computePrayerTimes(LONDON, "2026-06-21")!;
    expect(hanafi.asr.getTime()).toBeGreaterThan(shafi.asr.getTime());
    expect(computePrayerTimes({ ...LONDON, latitude: 64.15, longitude: -21.94 }, "2026-06-21")).not.toBeNull();

    expect(createDhuhrResolver(null)("2026-11-12")).toBeNull();
    expect(createDhuhrResolver(MAKKAH)("2026-11-12")?.getTime()).toBe(times.dhuhr.getTime());
    expect(minutesAfterPrayer(MAKKAH, "2026-11-12", "fajr", 20)!.getTime() - times.fajr.getTime()).toBe(20 * 60_000);
    expect(minutesAfterPrayer(null, "2026-11-12", "fajr", 20)).toBeNull();
  });

  it("parses manual coordinates, stored locations, and Umm al-Qura Ramadan dates", () => {
    expect(parseManualCoordinates("21.4225", "39.8262")).toEqual({ latitude: 21.42, longitude: 39.83 });
    expect(parseManualCoordinates("٢١٫٤٢", "-0,13")).toEqual({ latitude: 21.42, longitude: -0.13 });
    expect(parseManualCoordinates("91", "0")).toBeNull();
    expect(parseManualCoordinates("abc", "0")).toBeNull();

    expect(parsePrayerLocation(JSON.stringify(MAKKAH))).toEqual(MAKKAH);
    expect(parsePrayerLocation(JSON.stringify({ ...MAKKAH, method: "Unknown" }))).toBeNull();
    expect(parsePrayerLocation("not json")).toBeNull();

    expect(hijriDateOf("2026-02-18")).toEqual({ year: 1447, month: 9, day: 1 });
    expect(isRamadan("2026-03-01")).toBe(true);
    expect(isRamadan("2026-11-12")).toBe(false);
  });

  it("builds a daily floating-time .ics reminder and folds long UTF-8 lines at 75 octets (AMB-05)", () => {
    const ics = buildWirdCalendar({
      date: "2026-11-12",
      now: new Date("2026-11-12T09:00:00Z"),
      events: [
        { minutes: 5 * 60 + 20, title: "Daily wird (Hafiz)", description: "A few minutes, then rest; it counts.", uid: "daily-wird@hafizquran.app" },
      ],
    });
    for (const part of ["\r\nDTSTART:20261112T052000\r\n", "\r\nRRULE:FREQ=DAILY\r\n", "\r\nDTSTAMP:20261112T090000Z\r\n", "DESCRIPTION:A few minutes\\, then rest\\; it counts.", "BEGIN:VALARM"]) {
      expect(ics).toContain(part);
    }
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);

    const line = `SUMMARY:${"الوِرد اليومي ".repeat(10)}`;
    const folded = foldLine(line);
    const encoder = new TextEncoder();
    for (const part of folded.split("\r\n")) expect(encoder.encode(part).length).toBeLessThanOrEqual(75);
    expect(folded.split("\r\n ").join("")).toBe(line);
  });
});

describe("PrayerTimesSetup (REMIND-02)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("keeps advanced options closed behind one summary row until pressed", async () => {
    const view = renderSetup();
    await waitFor(() => expect(readPrayerLocation).toHaveBeenCalled());
    expect(view.getByText(s.notifUseMyLocation)).toBeTruthy();
    for (const hidden of [s.notifSaveCoordinates, s.notifCalculationMethod, s.notifAsrMethod]) expect(view.queryByText(hidden)).toBeNull();
    const row = view.getByRole("button", { name: new RegExp(s.notifPrayerAdvanced) });
    expect(row.props.accessibilityState).toMatchObject({ expanded: false });
    expect(view.getByText(`${s.notifMethodMuslimWorldLeague} · ${s.notifAsrStandard}`)).toBeTruthy();

    fireEvent.press(row);
    expect(view.getByRole("button", { name: new RegExp(s.notifPrayerAdvanced) }).props.accessibilityState).toMatchObject({ expanded: true });
    for (const shown of [s.notifSaveCoordinates, s.notifCalculationMethod, s.notifAsrMethod]) expect(view.getByText(shown)).toBeTruthy();
  });

  it("saves an Asr change silently without showing a location-saved message", async () => {
    jest.mocked(readPrayerLocation).mockResolvedValueOnce({ ...MAKKAH, method: "MuslimWorldLeague" } as never);
    const view = renderSetup();
    await waitFor(() => expect(readPrayerLocation).toHaveBeenCalled());
    expect(view.queryByText(s.notifAsrMethod)).toBeNull();
    fireEvent.press(view.getByText(s.notifPrayerAdvanced));
    fireEvent.press(await view.findByText(s.notifAsrHanafi));
    await waitFor(() => expect(writePrayerLocation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ madhab: "hanafi" })));
    expect(view.queryByText(s.notifLocationSaved)).toBeNull();
  });

  it("places location failure under Use my location and invalid coordinates under Save coordinates", async () => {
    jest.mocked(requestDeviceCoordinates).mockResolvedValue({ kind: "denied", canAskAgain: false });
    const view = renderSetup();

    fireEvent.press(view.getByText(s.notifUseMyLocation));
    const denied = await view.findByText(s.notifLocationDenied);
    expect(view.getByRole("button", { name: new RegExp(s.notifPrayerAdvanced) }).props.accessibilityState).toMatchObject({ expanded: true });
    expect(view.getByText(s.notifSaveCoordinates)).toBeTruthy();
    const locGroup = within(findAncestorByClassName(denied, "gap-2") as never);
    expect(locGroup.getByText(s.notifUseMyLocation)).toBeTruthy();
    expect(locGroup.queryByText(s.notifSaveCoordinates)).toBeNull();
    expect(denied.props.className).toContain("text-warm-700");
    expect(denied.props.className).not.toContain("text-red");

    fireEvent.changeText(view.getByLabelText(s.notifLatitude), "200");
    fireEvent.changeText(view.getByLabelText(s.notifLongitude), "39");
    fireEvent.press(view.getByText(s.notifSaveCoordinates));

    const invalid = await view.findByText(s.notifCoordinatesInvalid);
    await waitFor(() => expect(view.queryByText(s.notifLocationDenied)).toBeNull());
    const coordGroup = within(findAncestorByClassName(invalid, "gap-2") as never);
    expect(coordGroup.getByText(s.notifSaveCoordinates)).toBeTruthy();
    expect(coordGroup.queryByText(s.notifUseMyLocation)).toBeNull();
    expect(invalid.props.className).toContain("text-red-600");
  });
});
