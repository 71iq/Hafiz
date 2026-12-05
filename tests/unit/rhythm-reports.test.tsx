import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";
import { StudySection, SummarySection, STUDY_CONSENT_FIELDS } from "@/components/habit/RhythmReports";
import { STUDY_KEY, SUMMARY_SENT_KEY } from "@/lib/engagement/experiments";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { strings } from "@/lib/i18n/strings";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * WP-23 (engagement spec 9.4, 9.5) in Your rhythm: the summary shows every value before it can be
 * sent and then waits 30 days; the study asks for a code, shows a consent screen that lists every
 * field, and leaves only on a second tap. Network calls are mocked.
 */
const mockCalls: string[] = [];
let mockEnroll: { ok: true; state: unknown } | { ok: false; error: string } = { ok: false, error: "bad_code" };
jest.mock("@/lib/engagement/report-load", () => {
  const actual = jest.requireActual("@/lib/engagement/report-load");
  return {
    ...actual,
    sendSummary: jest.fn(async (db: { runAsync: (sql: string, args: unknown[]) => Promise<unknown> }) => {
      mockCalls.push("summary");
      await db.runAsync(
        "INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)",
        [
          "device_engagement_summary_sent",
          require("@/lib/habit/dates").localDateOf(new Date()),
          new Date().toISOString(),
        ],
      );
      return "sent";
    }),
    enrollInStudy: jest.fn(async (_db: unknown, code: string) => {
      mockCalls.push(`enroll:${code}`);
      return mockEnroll;
    }),
    leaveStudy: jest.fn(async (db: { runAsync: (sql: string, args: unknown[]) => Promise<unknown> }) => {
      mockCalls.push("leave");
      await db.runAsync("DELETE FROM user_settings WHERE key = ?", ["device_engagement_study"]);
      return "left";
    }),
  };
});
jest.mock("@/lib/app-update/build-info", () => ({ installedAppVersion: () => "1.0.25" }));

const today = localDateOf(new Date());

describe("Your rhythm reports (9.4, 9.5)", () => {
  let store: OutboxDatabase;
  const originalOS = Platform.OS;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    mockCalls.length = 0;
    Object.defineProperty(Platform, "OS", { configurable: true, get: () => "android" });
  });
  afterEach(async () => {
    await store.close();
    Object.defineProperty(Platform, "OS", { configurable: true, get: () => originalOS });
  });

  const put = (key: string, value: string) =>
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(key, value, new Date().toISOString());

  const renderPart = (part: "summary" | "study", language: "en" | "ar" = "en") => {
    const Part = part === "summary" ? SummarySection : StudySection;
    return render(
      <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
        <Part db={store.db} language={language} s={strings[language]} />
      </DirectionProvider>,
    );
  };

  it("sends nothing until the values are shown, sends exactly those values, then names the next date", async () => {
    const view = renderPart("summary");
    await waitFor(() => expect(view.getByText("Help improve Hafiz")).toBeTruthy());
    expect(view.queryByText("Send this summary")).toBeNull();
    await act(async () => fireEvent.press(view.getByText("Send an anonymous summary")));
    const values = JSON.parse(String(view.getByTestId("rhythm-summary-values").props.children));
    expect(Object.keys(values).sort()).toEqual([
      "app",
      "arms",
      "lifecycle",
      "locale",
      "metrics",
      "profile",
      "signals",
      "v",
    ]);
    expect(values.v).toBe(2);
    expect(Object.keys(values.signals).sort()).toEqual(["homeCards", "links", "templates"]);
    expect(mockCalls).toEqual([]);
    await act(async () => fireEvent.press(view.getByText("Send this summary")));
    expect(mockCalls).toEqual(["summary"]);
    const { sendSummary } = jest.requireMock("@/lib/engagement/report-load");
    expect((sendSummary as jest.Mock).mock.calls[0][1]).toEqual(values);
    await waitFor(() => expect(view.getByText("Sent. Thank you.")).toBeTruthy());
    expect(view.getByText(/^You can send another summary on /)).toBeTruthy();
    expect(view.queryByText("Send an anonymous summary")).toBeNull();
  });

  it("shows the next date in Arabic within 30 days of the last summary", async () => {
    put(SUMMARY_SENT_KEY, addDays(today, -3));
    const view = renderPart("summary", "ar");
    await waitFor(() => expect(view.getByText("المساعدة في تحسين حافظ")).toBeTruthy());
    expect(view.getByText(/^يمكن إرسال ملخّص آخر في /)).toBeTruthy();
    expect(view.queryByText("إرسال ملخّص مجهول الهوية")).toBeNull();
  });

  it("asks for a code, then lists every field on the consent screen before joining", async () => {
    const view = renderPart("study");
    await waitFor(() => expect(view.getByText("Join with a study code")).toBeTruthy());
    await act(async () => fireEvent.press(view.getByText("Join with a study code")));
    fireEvent.changeText(view.getByTestId("study-code-input"), "ab3k-7mqx");
    await act(async () => fireEvent.press(view.getByText("Continue")));
    expect(view.getByText("Before you join")).toBeTruthy();
    for (const key of STUDY_CONSENT_FIELDS) expect(view.getByText(strings.en[key])).toBeTruthy();
    expect(view.getByText(strings.en["study.consent.never"])).toBeTruthy();
    expect(view.getByText(strings.en["study.consent.arms"])).toBeTruthy();
    expect(mockCalls).toEqual([]);

    mockEnroll = { ok: false, error: "bad_code" };
    await act(async () => fireEvent.press(view.getByText("I agree, join the study")));
    expect(mockCalls).toEqual(["enroll:AB3K7MQX"]);
    expect(view.getByText("This code is not valid or has been used.")).toBeTruthy();

    mockEnroll = {
      ok: true,
      state: { token: "A".repeat(43), enrolledOn: today, consent: 1, uploadedThrough: null, number: "0A1B2C3D" },
    };
    await act(async () => fireEvent.press(view.getByText("Continue")));
    await act(async () => fireEvent.press(view.getByText("I agree, join the study")));
    await waitFor(() => expect(view.getByText(/^You joined on /)).toBeTruthy());
    expect(view.getByText("Your study number: 0A1B2C3D")).toBeTruthy();
  });

  it("leaves only on a second tap, in Arabic", async () => {
    put(STUDY_KEY, JSON.stringify({ token: "A".repeat(43), enrolledOn: today, consent: 1, uploadedThrough: null }));
    const view = renderPart("study", "ar");
    await waitFor(() => expect(view.getByText("مغادرة الدراسة")).toBeTruthy());
    expect(view.getByText(/^تاريخ الانضمام /)).toBeTruthy();
    await act(async () => fireEvent.press(view.getByText("مغادرة الدراسة")));
    expect(mockCalls).toEqual([]);
    await act(async () => fireEvent.press(view.getByText("المغادرة والحذف")));
    expect(mockCalls).toEqual(["leave"]);
    await waitFor(() => expect(view.getByText("الانضمام برمز الدراسة")).toBeTruthy());
  });

  it("offers the study only on Android, but always shows a membership", async () => {
    Object.defineProperty(Platform, "OS", { configurable: true, get: () => "web" });
    const web = renderPart("study");
    await waitFor(() => expect(web.queryByTestId("rhythm-study")).toBeNull());
    web.unmount();
    put(STUDY_KEY, JSON.stringify({ token: "A".repeat(43), enrolledOn: today, consent: 1, uploadedThrough: null }));
    const member = renderPart("study");
    await waitFor(() => expect(member.getByText("Leave the study")).toBeTruthy());
  });
});
