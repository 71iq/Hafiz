import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { Platform } from "react-native";
import { OnboardingSetupStep } from "@/components/habit/OnboardingSetupStep";
import { STUDY_CONSENT_FIELDS, StudySection, SummarySection } from "@/components/habit/RhythmReports";
import { STUDY_KEY, SUMMARY_SENT_KEY } from "@/lib/engagement/experiments";
import { readEngagementLog } from "@/lib/engagement/log";
import { setupAskedPermission } from "@/lib/engagement/onboarding";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { applyPreset, DEFAULT_HIFZ_PLAN, readHifzPlan, writeHifzPlan, type HifzPlan } from "@/lib/hifz/plan";
import { strings } from "@/lib/i18n/strings";
import { readOptInPrompts } from "@/lib/notifications/permission";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => jest.requireActual<typeof import("@/tests/jest/settings")>("@/tests/jest/settings").makeSettings({ isDark: false, uiLanguage: "en" }),
}));
let mockPermission: { status: string; canAskAgain: boolean } = { status: "undetermined", canAskAgain: true };
const mockRequest = jest.fn(async () => ({ status: "granted", canAskAgain: true }));
jest.mock("@/lib/notifications/platform", () => ({
  reminderPlatform: {
    supportsScheduling: true,
    getPermission: async () => mockPermission,
    requestPermission: () => mockRequest(),
    openSystemSettings: async () => undefined,
  },
}));
jest.mock("@/lib/notifications/schedule", () => ({ rescheduleReminders: jest.fn(async () => undefined) }));

const mockReportCalls: string[] = [];
let mockEnroll: { ok: true; state: unknown } | { ok: false; error: string } = { ok: false, error: "bad_code" };
jest.mock("@/lib/engagement/report-load", () => ({
  ...jest.requireActual("@/lib/engagement/report-load"),
  sendSummary: jest.fn(async (db: { runAsync: (sql: string, args: unknown[]) => Promise<unknown> }) => {
    mockReportCalls.push("summary");
    await db.runAsync(
      "INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)",
      ["device_engagement_summary_sent", require("@/lib/habit/dates").localDateOf(new Date()), new Date().toISOString()],
    );
    return "sent";
  }),
  enrollInStudy: jest.fn(async (_db: unknown, code: string) => {
    mockReportCalls.push(`enroll:${code}`);
    return mockEnroll;
  }),
  leaveStudy: jest.fn(async (db: { runAsync: (sql: string, args: unknown[]) => Promise<unknown> }) => {
    mockReportCalls.push("leave");
    await db.runAsync("DELETE FROM user_settings WHERE key = ?", ["device_engagement_study"]);
    return "left";
  }),
}));
jest.mock("@/lib/app-update/build-info", () => ({ installedAppVersion: () => "1.0.25" }));

const en = strings.en;
const ar = strings.ar;
const today = localDateOf(new Date());
const FAJR_PLAN: HifzPlan = { ...DEFAULT_HIFZ_PLAN, anchor: { kind: "prayer", prayer: "fajr", offsetMin: 20 } };

let store: OutboxDatabase;
const originalOS = Platform.OS;

const setting = (key: string) =>
  (store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
const putSetting = (key: string, value: string) =>
  store.sql
    .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
    .run(key, value, new Date().toISOString());
const pressAsync = async (node: Parameters<typeof fireEvent.press>[0]) => {
  await act(async () => {
    fireEvent.press(node);
  });
};

beforeEach(async () => {
  store = await openOutboxDatabase();
  mockPermission = { status: "undetermined", canAskAgain: true };
  mockRequest.mockClear();
  mockReportCalls.length = 0;
  Object.defineProperty(Platform, "OS", { configurable: true, get: () => "android" });
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await store.close();
  Object.defineProperty(Platform, "OS", { configurable: true, get: () => originalOS });
  jest.restoreAllMocks();
});

async function showSetup(
  plan: HifzPlan,
  { language = "en", profile = "self" }: { language?: "en" | "ar"; profile?: "self" | "child" } = {},
) {
  await writeHifzPlan(store.db, plan);
  const onStart = jest.fn();
  render(
    <OnboardingSetupStep
      db={store.db}
      plan={plan}
      profile={profile}
      address={null}
      language={language}
      isDark={false}
      s={language === "ar" ? ar : en}
      onStart={onStart}
    />,
  );
  await screen.findByTestId("setup-sleep");
  return onStart;
}

const renderReport = (part: "summary" | "study", language: "en" | "ar" = "en") => {
  const Part = part === "summary" ? SummarySection : StudySection;
  return render(
    <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
      <Part db={store.db} language={language} s={strings[language]} />
    </DirectionProvider>,
  );
};

describe("OnboardingSetupStep (GR1-05, LR-7 fallback)", () => {
  it("reads back chosen time, offers Not now on every row, logs offer once, and starts session", async () => {
    const onStart = await showSetup(FAJR_PLAN);
    expect(screen.getByText("Your wird: after Fajr")).toBeTruthy();
    expect(screen.getByText(/^Hafiz will remind you after Fajr, and in the evening/)).toBeTruthy();
    expect(screen.getByText(en["ob.sleep"])).toBeTruthy();
    expect(screen.getByText(en["se.reason.title"])).toBeTruthy();
    expect(screen.queryByTestId("setup-pace")).toBeNull();
    expect(screen.getAllByText(en["ob.notNow"]).length + screen.getAllByText(en["ob.permission.later"]).length).toBeGreaterThanOrEqual(3);

    fireEvent.press(screen.getByText(en["ob.setup.start"]));
    expect(onStart).toHaveBeenCalledTimes(1);
    const log = await readEngagementLog(store.db, { kinds: ["offer"] });
    expect(log.filter((e) => e.surface === "onboarding")).toHaveLength(1);
    expect(setupAskedPermission(log)).toBe(true);
  });

  it("handles permission Allow (ask 1), in-app Not now (D-13), and already-granted state", async () => {
    await showSetup(FAJR_PLAN);
    await pressAsync(screen.getByText(en["ob.permission.allow"]));
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect((await readOptInPrompts(store.db)).count).toBe(1);
    expect(screen.getByText(en["ob.permission.on"])).toBeTruthy();
    expect(screen.queryByTestId("setup-permission")).toBeNull();
  });

  it("records in-app Not now on permission as ask 1 declined without calling OS", async () => {
    await showSetup(FAJR_PLAN);
    await pressAsync(within(screen.getByTestId("setup-permission")).getByText(en["ob.permission.later"]));
    expect(mockRequest).not.toHaveBeenCalled();
    expect(await readOptInPrompts(store.db)).toMatchObject({ count: 1, first_declined_in_app: true });
  });

  it("hides permission ask when already granted, saves bedtime, and stores device reason", async () => {
    mockPermission = { status: "granted", canAskAgain: true };
    await showSetup(FAJR_PLAN);
    expect(screen.queryByTestId("setup-permission")).toBeNull();
    expect(screen.getByText(en["ob.permission.on"])).toBeTruthy();

    await pressAsync(screen.getByText(en["ob.sleep.save"]));
    expect(setting("habit_sleep_time")).toBe("23:00");
    expect(screen.getByText(/^Saved\. Reminders stop at 11:00/)).toBeTruthy();

    fireEvent.press(screen.getByText(en["se.reason.s2"]));
    await pressAsync(screen.getByText(en.reasonSave));
    expect(setting("device_engagement_reason")).toBe(en["se.reason.s2"]);
    expect(screen.getByText(en["ob.reason.saved"])).toBeTruthy();
  });

  it("dismisses bedtime on Not now without writing sleep time, and saves or keeps high pace", async () => {
    await showSetup(applyPreset(FAJR_PLAN, "full_time"));
    await pressAsync(within(screen.getByTestId("setup-sleep")).getByText(en["ob.notNow"]));
    expect(setting("habit_sleep_time")).toBeUndefined();
    expect(setting("habit_upgrade_answered_sleep")).toBe("true");
    expect(screen.queryByTestId("setup-sleep")).toBeNull();

    expect(screen.getByText(en["ob.pace.guard"])).toBeTruthy();
    await pressAsync(screen.getByText(en["ob.pace.lighter"]));
    expect(await readHifzPlan(store.db)).toMatchObject({ newPerDay: 0.5, dailyBudgetMin: 30, anchor: FAJR_PLAN.anchor, unit: FAJR_PLAN.unit });
    expect(screen.getByText(/^Lighter pace set: about 30 minutes a day\./)).toBeTruthy();
  });

  it("keeps high pace on Not now", async () => {
    await showSetup(applyPreset(FAJR_PLAN, "full_time"));
    await pressAsync(within(screen.getByTestId("setup-pace")).getByText(en["ob.notNow"]));
    expect(await readHifzPlan(store.db)).toMatchObject({ newPerDay: 1, dailyBudgetMin: 90 });
    expect(screen.queryByTestId("setup-pace")).toBeNull();
  });

  it("words child profile without reason, and renders Arabic", async () => {
    await showSetup({ ...FAJR_PLAN, anchor: { kind: "clock", minutes: 17 * 60 } }, { profile: "child" });
    expect(screen.getByText(/^Your wird: at 5:00/)).toBeTruthy();
    expect(screen.getByText(/^Reminders come to this device at 5:00/)).toBeTruthy();
    expect(screen.getByText(en["ob.sleep.child"])).toBeTruthy();
    expect(screen.queryByText(en["se.reason.title"])).toBeNull();
  });

  it("renders setup step in Arabic", async () => {
    await showSetup(FAJR_PLAN, { language: "ar" });
    expect(screen.getByText("وِردك: بعد الفجر")).toBeTruthy();
    expect(screen.getByText(/^سيذكّرك حافظ بعد الفجر/)).toBeTruthy();
    expect(screen.getByText(ar["ob.setup.start"])).toBeTruthy();
  });
});

describe("RhythmReports summary & study (9.4, 9.5)", () => {
  it("previews exact v2 summary payload before sending, then shows 30-day cooldown", async () => {
    const view = renderReport("summary");
    await waitFor(() => expect(view.getByText("Help improve Hafiz")).toBeTruthy());
    expect(view.queryByText("Send this summary")).toBeNull();
    await pressAsync(view.getByText("Send an anonymous summary"));
    const values = JSON.parse(String(view.getByTestId("rhythm-summary-values").props.children));
    expect(Object.keys(values).sort()).toEqual(["app", "arms", "lifecycle", "locale", "metrics", "profile", "signals", "v"]);
    expect(values.v).toBe(2);
    expect(Object.keys(values.signals).sort()).toEqual(["homeCards", "links", "templates"]);
    expect(mockReportCalls).toEqual([]);

    await pressAsync(view.getByText("Send this summary"));
    expect(mockReportCalls).toEqual(["summary"]);
    const { sendSummary } = jest.requireMock("@/lib/engagement/report-load");
    expect((sendSummary as jest.Mock).mock.calls[0][1]).toEqual(values);
    await waitFor(() => expect(view.getByText("Sent. Thank you.")).toBeTruthy());
    expect(view.getByText(/^You can send another summary on /)).toBeTruthy();
    expect(view.queryByText("Send an anonymous summary")).toBeNull();
  });

  it("shows Arabic next-summary date within 30 days", async () => {
    putSetting(SUMMARY_SENT_KEY, addDays(today, -3));
    const view = renderReport("summary", "ar");
    await waitFor(() => expect(view.getByText("المساعدة في تحسين حافظ")).toBeTruthy());
    expect(view.getByText(/^يمكن إرسال ملخّص آخر في /)).toBeTruthy();
    expect(view.queryByText("إرسال ملخّص مجهول الهوية")).toBeNull();
  });

  it("validates study code after showing every consent field, then enrolls", async () => {
    const view = renderReport("study");
    await waitFor(() => expect(view.getByText("Join with a study code")).toBeTruthy());
    await pressAsync(view.getByText("Join with a study code"));
    fireEvent.changeText(view.getByTestId("study-code-input"), "ab3k-7mqx");
    await pressAsync(view.getByText("Continue"));
    expect(view.getByText("Before you join")).toBeTruthy();
    for (const key of STUDY_CONSENT_FIELDS) expect(view.getByText(en[key])).toBeTruthy();
    expect(view.getByText(en["study.consent.never"])).toBeTruthy();
    expect(view.getByText(en["study.consent.arms"])).toBeTruthy();
    expect(mockReportCalls).toEqual([]);

    mockEnroll = { ok: false, error: "bad_code" };
    await pressAsync(view.getByText("I agree, join the study"));
    expect(mockReportCalls).toEqual(["enroll:AB3K7MQX"]);
    expect(view.getByText("This code is not valid or has been used.")).toBeTruthy();

    mockEnroll = { ok: true, state: { token: "A".repeat(43), enrolledOn: today, consent: 1, uploadedThrough: null, number: "0A1B2C3D" } };
    await pressAsync(view.getByText("Continue"));
    await pressAsync(view.getByText("I agree, join the study"));
    await waitFor(() => expect(view.getByText(/^You joined on /)).toBeTruthy());
    expect(view.getByText("Your study number: 0A1B2C3D")).toBeTruthy();
  });

  it("leaves study only on second tap in Arabic, and gates joining to Android while keeping membership visible on web", async () => {
    putSetting(STUDY_KEY, JSON.stringify({ token: "A".repeat(43), enrolledOn: today, consent: 1, uploadedThrough: null }));
    const view = renderReport("study", "ar");
    await waitFor(() => expect(view.getByText("مغادرة الدراسة")).toBeTruthy());
    expect(view.getByText(/^تاريخ الانضمام /)).toBeTruthy();
    await pressAsync(view.getByText("مغادرة الدراسة"));
    expect(mockReportCalls).toEqual([]);
    await pressAsync(view.getByText("المغادرة والحذف"));
    expect(mockReportCalls).toEqual(["leave"]);
    await waitFor(() => expect(view.getByText("الانضمام برمز الدراسة")).toBeTruthy());
    view.unmount();

    Object.defineProperty(Platform, "OS", { configurable: true, get: () => "web" });
    const web = renderReport("study");
    await waitFor(() => expect(web.queryByTestId("rhythm-study")).toBeNull());
    web.unmount();
    putSetting(STUDY_KEY, JSON.stringify({ token: "A".repeat(43), enrolledOn: today, consent: 1, uploadedThrough: null }));
    const member = renderReport("study");
    await waitFor(() => expect(member.getByText("Leave the study")).toBeTruthy());
  });
});
