/**
 * GR1-05 (3.15): a tapped web push wird reminder opens /reminder, which resolves today's step on the
 * device through the shared reminder-route helper and replaces itself with it. An open tab already
 * in a session stays there.
 */
import React from "react";
import { render, waitFor } from "@testing-library/react-native";
import ReminderRoute from "@/app/reminder";
import { resolveReminderHref } from "@/lib/notifications/reminder-route";
import { webPushOpensOver } from "@/lib/notifications/use-web-push";

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace }),
  router: { push: jest.fn(), navigate: jest.fn() },
  usePathname: () => "/home",
}));
const mockDb = {};
jest.mock("@/lib/database/provider", () => ({
  useDatabaseStatus: () => ({ db: mockDb, isReady: true, progress: null, error: null }),
}));
jest.mock("@/components/LoadingScreen", () => ({ LoadingScreen: () => null }));
jest.mock("@/lib/notifications/reminder-route", () => ({ resolveReminderHref: jest.fn() }));

beforeEach(() => {
  mockReplace.mockClear();
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

describe("the /reminder route (GR1-05)", () => {
  it("replaces itself with the step the resolver gives for the wird route", async () => {
    jest.mocked(resolveReminderHref).mockResolvedValue({ pathname: "/hifz/review" } as never);
    render(<ReminderRoute />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith({ pathname: "/hifz/review" }));
    expect(resolveReminderHref).toHaveBeenCalledWith(mockDb, "wird");
  });

  it("opens Home when the step cannot be read", async () => {
    jest.mocked(resolveReminderHref).mockRejectedValue(new Error("synthetic read failure"));
    render(<ReminderRoute />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(tabs)/home"));
  });

  it("leaves a session under way where it is, and opens other links over any screen", () => {
    expect(webPushOpensOver("/hifz/review", "/reminder")).toBe(false);
    expect(webPushOpensOver("/flashcards/session", "/reminder")).toBe(false);
    expect(webPushOpensOver("/hifz/memorize", "/reminder")).toBe(false);
    expect(webPushOpensOver("/home", "/reminder")).toBe(true);
    expect(webPushOpensOver("/hifz/review", "/open?surah=18&ayah=1")).toBe(true);
    expect(webPushOpensOver("/hifz/setup", "/reminder")).toBe(true);
  });
});
