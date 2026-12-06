import { logEngagement, storePick } from "@/lib/engagement/log";
import { activeCopyPackLines, setCopyPackLines } from "@/lib/engagement/copy-pack-registry";
import { COPY_PACKS_CACHE_KEY } from "@/lib/engagement/copy-packs-load";
import { sha256Hex } from "@/lib/sha256";
import { router } from "expo-router";
import { putUserSetting } from "@/lib/database/user-settings";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import type { HabitDayRow } from "@/lib/habit/types";
import { DEFAULT_HIFZ_PLAN, writeHifzPlan } from "@/lib/hifz/plan";
import { declareMemorizedPages, loadTodayWird } from "@/lib/hifz/pages";
import { loadHabitOverview, putHabitDay } from "@/lib/habit/queries";
import { buildHomeCard, loadHomeCardContext } from "@/lib/engagement/home-load";
import { loadStudyState } from "@/lib/study/resolve";
import { dismissReminderBanner, loadReminderBanner } from "@/lib/notifications/banner";
import { projectHabit } from "@/lib/notifications/habit-projection";
import type {
  PermissionState,
  PresentedReminder,
  ReminderData,
  ReminderRequest,
  ReminderResponse,
  ScheduledReminder,
} from "@/lib/notifications/platform-types";
import {
  answerPermissionPrompt,
  readOptInPrompts,
  requestNotificationPermission,
  readPermissionPrompt,
} from "@/lib/notifications/permission";
import { reminderPlatform } from "@/lib/notifications/platform";
import { planNotifications } from "@/lib/notifications/planner";
import { openReminderRoute, resolveReminderHref } from "@/lib/notifications/reminder-route";
import {
  diffReminders,
  loadReminderContext,
  previewReminders,
  reconcileReminders,
  requestHomeLater,
  recordReminderOpened,
  requestRemindLater,
  rescheduleReminders,
  rescheduleRemindersHoldingLock,
} from "@/lib/notifications/schedule";
import { readBackgroundStandby } from "@/lib/engagement/standby-store";
import { saveRamadanPlan } from "@/lib/engagement/long-term-load";
import { readPostedReminders } from "@/lib/notifications/log";
import { lateDeliveries } from "@/lib/engagement/reliability";
import { exportWirdCalendar } from "@/lib/notifications/calendar";
import { saveCalendarFile } from "@/lib/notifications/calendar-file";
import { loadReviewSittingAhead } from "@/lib/notifications/review-today";
import { LOCAL_KEYS, readReminderPrefs, REVIEW_ANCHOR_KEY, writeReminderPref } from "@/lib/notifications/settings";
import { loadReviewLeft } from "@/lib/hifz/review-left";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("expo-router", () => ({ router: { push: jest.fn(), navigate: jest.fn() } }));
// Today's review list comes from the hifz plan (lib/hifz/review-left); these tests set it directly.
jest.mock("@/lib/hifz/review-left", () => ({ loadReviewLeft: jest.fn() }));
jest.mock("@/lib/notifications/calendar-file", () => ({ saveCalendarFile: jest.fn(async () => {}) }));
// 3.13: the Android reliability signals; null (iOS, web) unless a test sets them.
const mockSignals: { current: import("@/lib/engagement/reliability").ReliabilitySignals | null } = { current: null };
jest.mock("@/lib/notifications/reliability-platform", () => ({
  readReliability: async () => mockSignals.current,
  openExactAlarmSettings: async () => false,
}));

// 2.8.1, D-40: the native Later (HafizLaterReceiver); unsupported unless a test turns it on.
type MockLaterEntry = Record<string, unknown> & { logId: string };
const mockLater = {
  supported: false,
  offer: null as string | null,
  readAt: 0,
  log: [] as MockLaterEntry[],
  gates: new Map<string, number>(),
  coverage: null as { date: string; until: number; allowMakeUp: boolean } | null,
  usedDay: 0,
};
jest.mock("@/lib/notifications/later-platform", () => ({
  laterPlatform: {
    get supported() {
      return mockLater.supported;
    },
    setOffer: async (json: string | null, readAt: number) => {
      mockLater.offer = json;
      mockLater.readAt = readAt;
      // LaterStore.saveOffer: the replan that saw the tap lowers today's gate to the Later it keeps,
      // or clears it once the plan drops that Later.
      const offer = json ? (JSON.parse(json) as { date: string; gateMs: number; waiting: { at: number } | null }) : null;
      const key = offer ? `wird:${offer.date}` : null;
      const held = key ? mockLater.gates.get(key) : undefined;
      if (offer && key && held) {
        if (!offer.waiting) mockLater.gates.delete(key);
        else mockLater.gates.set(key, Math.min(held, offer.waiting.at + offer.gateMs));
      }
    },
    readLog: async () => JSON.stringify(mockLater.log),
    ackLog: async (ids: readonly string[]) => {
      mockLater.log = mockLater.log.filter((entry) => !ids.includes(entry.logId));
    },
    setDayCoverage: async (date: string, until: number, allowMakeUp: boolean) => {
      mockLater.coverage = { date, until, allowMakeUp };
    },
  },
}));

type FakePlatform = {
  supportsScheduling: boolean;
  badgeOnDelivery: boolean;
  permission: PermissionState;
  requested: PermissionState;
  scheduled: (ScheduledReminder & { request: ReminderRequest })[];
  presented: PresentedReminder[];
  dismissed: string[];
  badge: number | null;
  nextId: number;
};

const fake: FakePlatform = {
  supportsScheduling: true,
  badgeOnDelivery: false,
  permission: { status: "granted", canAskAgain: true },
  requested: { status: "granted", canAskAgain: true },
  scheduled: [],
  presented: [],
  dismissed: [],
  badge: null,
  nextId: 1,
};

jest.mock("@/lib/notifications/platform", () => ({
  reminderPlatform: {
    get supportsScheduling() {
      return fake.supportsScheduling;
    },
    get badgeOnDelivery() {
      return fake.badgeOnDelivery;
    },
    getPermission: async () => fake.permission,
    requestPermission: async () => {
      fake.permission = fake.requested;
      return fake.requested;
    },
    configure: async () => {},
    listScheduled: async () => fake.scheduled.map(({ osId, data }) => ({ osId, data })),
    listPresented: async () => fake.presented,
    schedule: async (request: ReminderRequest) => {
      const osId = `os-${fake.nextId++}`;
      fake.scheduled.push({ osId, data: request.data, request });
      return osId;
    },
    cancel: async (ids: readonly string[]) => {
      fake.scheduled = fake.scheduled.filter((item) => !ids.includes(item.osId));
    },
    dismiss: async (ids: readonly string[]) => {
      fake.dismissed.push(...ids);
      fake.presented = fake.presented.filter((item) => !ids.includes(item.osId));
    },
    setBadge: async (count: number) => {
      fake.badge = count;
    },
    openSystemSettings: jest.fn(async () => {}),
    subscribeResponses: () => () => {},
    takeLaunchResponse: async () => null,
  },
}));

let store: OutboxDatabase;
const TODAY = "2026-11-12";
const at = (date: string, hours: number, minutes = 0) => atLocalTime(date, hours * 60 + minutes);

function day(date: string, status: "done" | "grace" = "done"): HabitDayRow {
  const stamp = at(date, 20).toISOString();
  return {
    local_date: date,
    status,
    earned_status: status,
    reason: null,
    excuse_updated_at: null,
    minimum_met: status === "done" ? 1 : 0,
    full_met: 0,
    manzil_cycle_completed: 0,
    source_session_id: null,
    credited_through: null,
    tz: "UTC",
    created_at: stamp,
    updated_at: stamp,
  };
}

async function seed(dates: string[]) {
  await store.db.withTransactionAsync(async (tx) => {
    for (const date of dates) await putHabitDay(tx, day(date));
  });
}

function lastDays(count: number, endOffset = -1): string[] {
  return Array.from({ length: count }, (_, index) => addDays(TODAY, endOffset - index));
}

/** The OS shows every reminder due by `until` and stops holding it, as a one-shot alarm does. */
function osFires(until: Date) {
  fake.scheduled = fake.scheduled.filter((item) => item.data.at > until.getTime());
}

function logRow(id: string) {
  return store.sql.prepare("SELECT delivered_at, cancelled_at FROM notification_log WHERE id = ?").get(id);
}

function storedSetting(key: string): unknown {
  const row = store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key);
  return row ? JSON.parse(String(row.value)) : null;
}

function scheduledTypes() {
  return fake.scheduled
    .map((item) => `${item.data.localDate} ${item.data.type}`)
    .sort();
}

function logCount(where = "1 = 1") {
  return Number(store.sql.prepare(`SELECT COUNT(*) AS count FROM notification_log WHERE ${where}`).get()?.count);
}

async function insertSession(id: string, started: Date) {
  const stamp = started.toISOString();
  await store.db.runAsync(
    `INSERT INTO review_sessions (id, kind, deck_id, started_at, ended_at, duration_ms, local_date, tz, cards_reviewed,
      pages_reviewed, new_lines, clean_pages, errors, minimum_met, full_met, source, created_at, updated_at, deleted_at)
     VALUES (?, 'cards', NULL, ?, ?, 60000, ?, 'UTC', 3, 0, 0, 0, 0, 0, 0, 'app', ?, ?, NULL)`,
    [id, stamp, stamp, localDateOf(started), stamp, stamp],
  );
}

/** A log row for a reminder the OS no longer holds; `delivered` is when this device saw it shown. */
async function addLogRow(id: string, type: string, scheduled: Date, delivered: Date | null = null) {
  await store.db.runAsync(
    `INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for, os_id, delivered_at, opened_at, converted, cancelled_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, 0, NULL)`,
    [id, type, `${type}.1`, localDateOf(scheduled), scheduled.toISOString(), delivered?.toISOString() ?? null],
  );
}

beforeEach(async () => {
  store = await openOutboxDatabase();
  Object.assign(fake, {
    supportsScheduling: true,
    badgeOnDelivery: false,
    permission: { status: "granted", canAskAgain: true },
    requested: { status: "granted", canAskAgain: true },
    scheduled: [],
    presented: [],
    dismissed: [],
    badge: null,
    nextId: 1,
  });
  Object.assign(mockLater, { supported: false, offer: null, readAt: 0, log: [], gates: new Map(), coverage: null, usedDay: 0 });
  jest.mocked(loadReviewLeft).mockResolvedValue({ hasPlan: false, left: false });
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await store.db.getFirstAsync("SELECT 1");
  await store.close();
  jest.restoreAllMocks();
});

describe("rescheduleReminders", () => {
  it("replaces only the target date's morning cue after an intention, preserving its time, body and caps", async () => {
    await seed(lastDays(5));
    const now = at(TODAY, 3);
    await rescheduleReminders(store.db, { now, language: "en" });
    const morning = () => fake.scheduled.find(item => item.data.localDate === TODAY && item.data.type === "wird_reminder")!;
    const original = morning();
    const count = fake.scheduled.length;
    await logEngagement(store.db, { kind: "intent", key: "event:breakfast", data: { for: TODAY }, now });
    await rescheduleReminders(store.db, { now, language: "en" });
    expect(morning().request.title).toBe("Your breakfast plan");
    expect(morning().request.body).toBe(original.request.body);
    expect(morning().data.at).toBe(original.data.at);
    expect(morning().data.sensitive).toBe(true);
    expect(fake.scheduled).toHaveLength(count);
    expect(fake.scheduled.filter(item => item.request.title === "Your breakfast plan")).toHaveLength(1);
    await logEngagement(store.db, { kind: "intent", key: "unsure", data: { for: TODAY }, now: new Date(now.getTime() + 1000) });
    await rescheduleReminders(store.db, { now: new Date(now.getTime() + 2000), language: "en" });
    expect(morning().request.title).toBe(original.request.title);
  });

  it("hands the patch its fields: the gate, the large icon, and the public title on sensitive families (3.1, 3.18)", async () => {
    // Yesterday was missed after a 5-day run: today opens with the make-up reminder, which is sensitive.
    await seed(lastDays(5, -2));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const makeUp = fake.scheduled.find((item) => item.data.type === "makeup_window" && item.data.localDate === TODAY)!;
    expect(makeUp.data).toMatchObject({ gate: `wird:${TODAY}`, largeIcon: "zayt_n_warm", sensitive: true, publicTitle: "Hafiz: today's wird" });
    const evening = fake.scheduled.find((item) => item.data.type === "streak_at_risk")!;
    expect(evening.data.gate).toBe(`wird:${evening.data.localDate}`);
    expect(evening.data.sensitive).toBeUndefined();
    expect(evening.data.publicTitle).toBeUndefined();
    // With Show Zayt off there is no large icon.
    await store.db.runAsync("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES ('habit_hide_zayt', 'true', ?)", [
      new Date().toISOString(),
    ]);
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(fake.scheduled.every((item) => item.data.largeIcon === undefined)).toBe(true);
  });

  it("plans the wird reminders only on the reminder device the account names (D-59)", async () => {
    await seed(lastDays(5));
    const put = (key: string, value: string) =>
      store.db.runAsync("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)", [key, value, new Date().toISOString()]);
    await put("habit_reminder_device", "other-device");
    // A named install with no heartbeat is gone, so this install still plans (D-59).
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(fake.scheduled.some((item) => item.data.type === "wird_reminder")).toBe(true);
    await put("habit_device_other-device", JSON.stringify({ date: TODAY, version: "1.0.24", platform: "android" }));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(fake.scheduled.filter((item) => item.data.type !== "review_reminder" && item.data.type !== "friday_kahf")).toEqual([]);
    await put("device_install_key_id", "other-device");
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(fake.scheduled.some((item) => item.data.type === "wird_reminder")).toBe(true);
  });

  it("leaves the wird reminders to the most recently active other phone when none is named (D-59, 2.9.3)", async () => {
    await seed(lastDays(5));
    const put = (key: string, value: string) =>
      store.db.runAsync("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)", [key, value, new Date().toISOString()]);
    await put("device_install_key_id", "this-phone-01");
    await put("habit_device_this-phone-01", JSON.stringify({ date: addDays(TODAY, -1), version: "1.0.24", platform: "android" }));
    await put("habit_device_tablet-00001", JSON.stringify({ date: TODAY, version: "1.0.24", platform: "android" }));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(fake.scheduled.some((item) => item.data.type === "wird_reminder")).toBe(false);
    // This phone open today and later than the tablet's date: it takes the reminders, worded for two devices.
    await put("habit_device_this-phone-01", JSON.stringify({ date: TODAY, version: "1.0.24", platform: "android" }));
    await put("habit_device_tablet-00001", JSON.stringify({ date: addDays(TODAY, -2), version: "1.0.24", platform: "android" }));
    const context = await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });
    expect(context.input.reminderDevice).toBe(true);
    expect(context.input.multiDevice).toBe(true);
  });

  it("gives the planner the step Home's streak card words, read from the same database at the same minute (GR2-01)", async () => {
    // A make-up day: yesterday is open until the cutoff. Today's portion is 7 new lines, 3 of them
    // memorized already, so both surfaces must name 4.
    await seed(lastDays(4, -2));
    await writeHifzPlan(store.db, DEFAULT_HIFZ_PLAN);
    const now = at(TODAY, 9);
    for (const [index, id] of ["chunk:madani15:582:1-2", "chunk:madani15:582:3-3"].entries()) {
      const stamp = new Date(now.getTime() - (index + 1) * 60_000).toISOString();
      await store.db.runAsync(
        `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, tz)
         VALUES (?, 3, 1, ?, 1, 5, 0, 1, ?, ?, 'UTC')`,
        [id, stamp, stamp, TODAY],
      );
    }

    const context = await loadReminderContext(store.db, { now, language: "en" });

    const overview = await loadHabitOverview(store.db, { now });
    expect(overview.streak.makeUpPending).toBe(true);
    const [study, wird, homeContext] = await Promise.all([
      loadStudyState(store.db, now),
      loadTodayWird(store.db, now),
      loadHomeCardContext(store.db, overview),
    ]);
    // Home's inputs, as app/(tabs)/home.tsx passes them to useHomeCard.
    const card = buildHomeCard({
      snapshot: overview,
      days: overview.days,
      settings: overview.settings,
      context: homeContext,
      now,
      language: "en",
      step: study.step,
      planUnit: wird!.plan.unit,
      wirdLeft: true,
      planLeft: null,
      newLinesLeft: Math.max(0, wird!.newLines - wird!.memorizeLinesToday),
      hasMemorized: (wird?.memorizedPages ?? 0) > 0,
      showZayt: false,
      hijri: () => null,
    });
    expect(card.view.step.key).toBe("memorize");
    expect(card.view.step.step).toEqual({ unit: "newLines", lines: 4 });
    expect(context.input.todayStep).toEqual(card.view.step);
    // Later dates forecast from the stored plan, with nothing memorized yet.
    expect(context.input.forecastPlan).toEqual({
      method: DEFAULT_HIFZ_PLAN.method,
      unit: DEFAULT_HIFZ_PLAN.unit,
      newPerDay: DEFAULT_HIFZ_PLAN.newPerDay,
      studyDays: DEFAULT_HIFZ_PLAN.studyDays,
    });
    expect(context.input.hasMemorized).toBe(false);
  });

  it("on a make-up day the planner's review step counts the make-up's reviews, as Home's card does (GR2-01)", async () => {
    await seed(lastDays(4, -2));
    await writeHifzPlan(store.db, { ...DEFAULT_HIFZ_PLAN, newPerDay: 0, method: "review_only", cycleDays: 10 });
    const now = at(TODAY, 9);
    await declareMemorizedPages(store.db, { pages: [1, 2, 3], cycleDays: 10, now: at(addDays(TODAY, -20), 10) });
    // Half a page reviewed this morning went to yesterday's make-up, so half a page is left for it.
    const stamp = new Date(now.getTime() - 60_000).toISOString();
    await store.db.runAsync(
      `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, tz, makeup_for)
       VALUES ('half:madani15:1:a', 3, 2, ?, 10, 5, 20, 10, ?, ?, 'UTC', ?)`,
      [stamp, stamp, TODAY, addDays(TODAY, -1)],
    );

    const context = await loadReminderContext(store.db, { now, language: "en" });

    const overview = await loadHabitOverview(store.db, { now });
    expect(overview.streak.makeUpPending).toBe(true);
    const [study, wird, homeContext] = await Promise.all([
      loadStudyState(store.db, now),
      loadTodayWird(store.db, now),
      loadHomeCardContext(store.db, overview),
    ]);
    const card = buildHomeCard({
      snapshot: overview,
      days: overview.days,
      settings: overview.settings,
      context: homeContext,
      now,
      language: "en",
      step: study.step,
      planUnit: wird!.plan.unit,
      wirdLeft: true,
      planLeft: null,
      newLinesLeft: Math.max(0, wird!.newLines - wird!.memorizeLinesToday),
      hasMemorized: (wird?.memorizedPages ?? 0) > 0,
      showZayt: false,
      hijri: () => null,
    });
    expect(card.view.step.key).toBe("review");
    expect(card.view.step.step).toEqual({ unit: "pages", pages: 0.5 });
    expect(context.input.todayStep).toEqual(card.view.step);
    // Home's rule: memorized ayah cards (none here) or memorized pages.
    expect(context.input.hasMemorized).toBe((wird?.memorizedPages ?? 0) > 0);
  });

  it("schedules wird reminders on their channel and extras on Extras, and replaces them when exact times change (3.1, 3.13)", async () => {
    await seed(lastDays(5));
    await writeReminderPref(store.db, { kind: "type", type: "friday_kahf", value: true });
    mockSignals.current = { notificationsEnabled: true, exactAlarms: false, backgroundRestricted: false, standbyBucket: "active", sdk: 34 };
    try {
      await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
      const channels = new Map(fake.scheduled.map((item) => [item.data.type, item.request.channel]));
      expect(channels.get("wird_reminder")).toBe("wird");
      expect(channels.get("streak_at_risk")).toBe("wird");
      expect(channels.get("friday_kahf")).toBe("extras");
      const before = fake.scheduled.map((item) => item.osId);
      // Unchanged grant: the reminders stay.
      await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
      expect(fake.scheduled.map((item) => item.osId)).toEqual(before);
      // Allowing exact times replaces every inexact alarm.
      mockSignals.current = { ...mockSignals.current, exactAlarms: true };
      await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
      expect(fake.scheduled.some((item) => before.includes(item.osId))).toBe(false);
      expect(fake.scheduled.length).toBe(before.length);
    } finally {
      mockSignals.current = null;
    }
  });

  it("plans only each day's first wird reminder in the Restricted bucket (3.13)", async () => {
    await seed(lastDays(12));
    mockSignals.current = { notificationsEnabled: true, exactAlarms: true, backgroundRestricted: false, standbyBucket: "restricted", sdk: 34 };
    try {
      await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
      const perDate = new Map<string, number>();
      for (const item of fake.scheduled) perDate.set(item.data.localDate, (perDate.get(item.data.localDate) ?? 0) + 1);
      expect([...perDate.values()].every((count) => count === 1)).toBe(true);
      expect(fake.scheduled.some((item) => item.data.type === "streak_at_risk")).toBe(false);
    } finally {
      mockSignals.current = null;
    }
  });

  it("keeps the standby bucket only from the periodic work's run, for the Home card (3.13)", async () => {
    await seed(lastDays(5));
    mockSignals.current = { notificationsEnabled: true, exactAlarms: true, backgroundRestricted: false, standbyBucket: "restricted", sdk: 34 };
    try {
      await rescheduleRemindersHoldingLock(store.db, { now: at(TODAY, 3), language: "en" });
      expect(await readBackgroundStandby(store.db, TODAY)).toBe("restricted");
      // A foreground run reads Active and leaves the background reading alone.
      mockSignals.current = { ...mockSignals.current, standbyBucket: "active" };
      await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
      expect(await readBackgroundStandby(store.db, TODAY)).toBe("restricted");
    } finally {
      mockSignals.current = null;
    }
  });

  it("records when Android posted a reminder, once (3.13)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const first = fake.scheduled.find((item) => item.data.type === "wird_reminder")!;
    const postedAt = first.data.at + 70 * 60_000;
    fake.presented = [{ osId: first.osId, data: first.data, postedAt }];
    osFires(new Date(first.data.at));
    await rescheduleReminders(store.db, { now: new Date(postedAt + 5 * 60_000), language: "en" });
    fake.presented = [{ osId: first.osId, data: first.data, postedAt: postedAt + 60_000 }];
    await rescheduleReminders(store.db, { now: new Date(postedAt + 10 * 60_000), language: "en" });
    const row = store.sql.prepare("SELECT posted_at FROM notification_log WHERE id = ?").get(first.data.logId) as { posted_at: string };
    expect(row.posted_at).toBe(new Date(postedAt).toISOString());
  });

  it("counts a late reminder the user tapped or answered with Later, which never stays in the tray (3.13)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const [first, second] = [...fake.scheduled].sort((a, b) => a.data.at - b.data.at);
    // Android 14 without the exact grant: each one posts about an hour late. A tap clears it from
    // the tray (autoCancel) and Later dismisses it, so the tray read at the next run finds nothing.
    const tapped = { data: first.data, action: "open", postedAt: first.data.at + 60 * 60_000 } as const;
    osFires(new Date(tapped.postedAt));
    await recordReminderOpened(store.db, tapped, new Date(tapped.postedAt + 60_000));
    const later = { data: second.data, action: "remind_later", osId: second.osId, postedAt: second.data.at + 62 * 60_000 } as const;
    osFires(new Date(later.postedAt));
    await requestRemindLater(store.db, later, { now: new Date(later.postedAt + 60_000) });
    fake.presented = [];
    await rescheduleReminders(store.db, { now: new Date(later.postedAt + 5 * 60_000), language: "en" });
    const rows = await readPostedReminders(store.db, new Date(later.postedAt + 10 * 60_000));
    expect(lateDeliveries(rows)).toBe(2);
  });

  it("schedules dated reminders for the next 14 days and logs each one", async () => {
    await seed(lastDays(5));
    const result = await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(result.status).toBe("scheduled");
    expect(scheduledTypes().slice(0, 2)).toEqual([`${TODAY} streak_at_risk`, `${TODAY} wird_reminder`]);
    // The counted reminders reach 7 unanswered on day 5, so from day 6 the batch sends every other
    // day (NOT-09), and day 6's reminder becomes the quiet notice that says so (3.10). The day-7
    // comeback note is not under back-off (3.11). Any day without a reminder was left out by that
    // back-off and nothing else.
    const dates = new Set(fake.scheduled.map((item) => item.data.localDate));
    for (let offset = 0; offset < 4; offset += 1) expect(dates.has(addDays(TODAY, offset))).toBe(true);
    const notices = fake.scheduled.filter((item) => item.data.type === "quiet_notice");
    expect(notices.map((item) => [item.data.localDate, item.request.body])).toEqual([
      [addDays(TODAY, 5), "Reminders will come every other day for now. One session brings them back to daily."],
    ]);
    const missing = Array.from({ length: 7 }, (_, offset) => addDays(TODAY, offset)).filter((date) => !dates.has(date));
    for (const date of missing) {
      expect(result.plan?.skipped.filter((item) => item.localDate === date).every((item) => item.reason === "backoff")).toBe(true);
    }
    expect(logCount()).toBe(fake.scheduled.length);
    const first = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    expect(first.data.at).toBe(at(TODAY, 5, 20).getTime());
    expect(first.request.remindLaterAction).toBe(true);
    // Five wird days in a row with no setup date: today can be the sixth, so the morning uses the
    // first-week family (2.6 LS-2, 8.2.3).
    expect(first.request.title).toBe("Your first week");
  });

  it("is idempotent: a second run keeps every reminder", async () => {
    await seed(lastDays(5));
    const first = await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const ids = fake.scheduled.map((item) => item.osId).sort();
    const second = await rescheduleReminders(store.db, { now: at(TODAY, 3, 5), language: "en" });
    expect(second.created).toBe(0);
    expect(second.cancelled).toBe(0);
    expect(second.kept).toBe(first.created);
    expect(fake.scheduled.map((item) => item.osId).sort()).toEqual(ids);
  });

  it("schedules again the planned reminders the OS no longer holds, and logs that it restored them (GR1-02)", async () => {
    await seed(lastDays(5));
    const first = await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    // The OS no longer holds any of them.
    const planned = first.created;
    fake.scheduled = [];
    const second = await rescheduleReminders(store.db, { now: at(TODAY, 3, 5), language: "en" });
    expect(second.kept).toBe(0);
    expect(second.created).toBe(planned);
    expect(fake.scheduled).toHaveLength(planned);
    expect(logCount()).toBe(planned);
    const restored = store.sql.prepare("SELECT data FROM engagement_log WHERE kind = 'reminders_restored'").all();
    expect(restored.map((row) => JSON.parse(String(row.data)))).toEqual([{ count: planned }]);
    // Nothing lost, nothing logged.
    await rescheduleReminders(store.db, { now: at(TODAY, 3, 10), language: "en" });
    expect(
      store.sql.prepare("SELECT COUNT(*) AS count FROM engagement_log WHERE kind = 'reminders_restored'").get()?.count,
    ).toBe(1);
  });

  it("logs each force-stop Android reports once, dated by the stop, as a restore (GR1-02)", async () => {
    await seed(lastDays(5));
    const stops = [at(addDays(TODAY, -3), 9).getTime(), at(addDays(TODAY, -1), 22).getTime()];
    mockSignals.current = {
      notificationsEnabled: true,
      exactAlarms: true,
      backgroundRestricted: false,
      standbyBucket: "active",
      sdk: 31,
      stoppedAt: stops,
    };
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    await rescheduleReminders(store.db, { now: at(TODAY, 3, 5), language: "en" });
    const rows = store.sql
      .prepare("SELECT key, local_date, at FROM engagement_log WHERE kind = 'reminders_restored' ORDER BY at")
      .all();
    expect(rows).toEqual(
      stops.map((stop) => ({ key: `stop:${stop}`, local_date: localDateOf(new Date(stop)), at: new Date(stop).toISOString() })),
    );
    mockSignals.current = null;
  });

  it("does not count a reminder it cancelled itself as restored (GR1-02)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    // Reminders off: every reminder is cancelled on purpose, then on again.
    await writeReminderPref(store.db, { kind: "enabled", value: false });
    await rescheduleReminders(store.db, { now: at(TODAY, 3, 5), language: "en" });
    expect(fake.scheduled).toHaveLength(0);
    await writeReminderPref(store.db, { kind: "enabled", value: true });
    const again = await rescheduleReminders(store.db, { now: at(TODAY, 3, 10), language: "en" });
    expect(again.created).toBeGreaterThan(0);
    expect(
      store.sql.prepare("SELECT COUNT(*) AS count FROM engagement_log WHERE kind = 'reminders_restored'").get()?.count,
    ).toBe(0);
  });

  it("keeps tonight's bedtime reminder when it replans within 15 minutes of L with the wird still open", async () => {
    // Ten days past the first week with both grace days spent: the streak itself is at stake (D-33).
    await seed([...lastDays(5, -6), ...lastDays(3)]);
    await store.db.withTransactionAsync(async (tx) => {
      for (const date of [addDays(TODAY, -5), addDays(TODAY, -4)]) await putHabitDay(tx, day(date, "grace"));
    });
    await writeReminderPref(store.db, { kind: "type", type: "late_reminder", value: true });
    await rescheduleReminders(store.db, { now: at(TODAY, 22), language: "en" });
    const lateId = fake.scheduled.find((item) => item.data.type === "late_reminder" && item.data.localDate === TODAY)?.osId;
    expect(lateId).toBeDefined();
    osFires(at(TODAY, 22, 20));
    await rescheduleReminders(store.db, { now: at(TODAY, 22, 20), language: "en" });
    expect(fake.scheduled.filter((item) => item.data.type === "late_reminder" && item.data.localDate === TODAY).map((item) => item.osId)).toEqual([lateId]);
  });

  it("cancels today's wird reminders once the day is done and tidies the tray (NOT-05)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const morning = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    fake.presented = [
      { osId: "shown-today", data: { ...fake.scheduled[0].data, localDate: TODAY, type: "wird_reminder" } },
      { osId: "shown-yesterday", data: { ...fake.scheduled[0].data, localDate: addDays(TODAY, -1), type: "wird_reminder" } },
    ];
    await seed([TODAY]);
    osFires(at(TODAY, 7));
    await rescheduleReminders(store.db, { now: at(TODAY, 7), language: "en" });
    expect(fake.scheduled.some((item) => item.data.localDate === TODAY)).toBe(false);
    // The 05:20 reminder fired: its OS id in notification_log is dismissed too (2.9.2).
    expect(fake.dismissed.sort()).toEqual([morning.osId, "shown-today", "shown-yesterday"].sort());
    // The 05:20 reminder already fired, so its row stays for back-off; the evening one is gone.
    expect(logCount(`local_date = '${TODAY}' AND scheduled_for > '${at(TODAY, 7).toISOString()}'`)).toBe(0);
    expect(logCount(`local_date = '${TODAY}' AND type = 'wird_reminder'`)).toBe(1);
  });

  it("treats the merged al-Kahf reminder as the morning wird reminder: Later, the badge and the done-day tray (3.4, 2.9.2)", async () => {
    const friday = addDays(TODAY, 1);
    await seed(lastDays(6, 0));
    await writeReminderPref(store.db, { kind: "type", type: "friday_kahf", value: true });
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 8 * 60 } });
    await writeReminderPref(store.db, { kind: "badge", value: true });
    fake.badgeOnDelivery = true;
    await rescheduleReminders(store.db, { now: at(friday, 3), language: "en" });
    const merged = fake.scheduled.find((item) => item.data.type === "friday_kahf" && item.data.localDate === friday)!;
    expect(merged.request.body).toContain("Surah al-Kahf, then today's wird");
    expect({ later: merged.request.remindLaterAction, badge: merged.request.badge }).toEqual({ later: true, badge: true });

    // It fires at 08:00 and the day is done by 08:30: the next run takes it out of the tray.
    osFires(at(friday, 8));
    fake.presented = [{ osId: merged.osId, data: merged.data }];
    await seed([friday]);
    await rescheduleReminders(store.db, { now: at(friday, 8, 30), language: "en" });
    expect(fake.dismissed).toContain(merged.osId);
  });

  it("cancels everything when the master switch is off or permission is missing", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    await writeReminderPref(store.db, { kind: "enabled", value: false });
    expect((await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" })).status).toBe("disabled");
    expect(fake.scheduled).toEqual([]);
    expect(logCount()).toBe(0);

    await writeReminderPref(store.db, { kind: "enabled", value: true });
    fake.permission = { status: "denied", canAskAgain: false };
    expect((await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" })).status).toBe("no_permission");
    expect(fake.scheduled).toEqual([]);
  });

  it("renders Arabic when the app is in Arabic", async () => {
    await seed(lastDays(5));
    await store.db.runAsync("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES ('ui_language', 'ar', ?)", [
      new Date().toISOString(),
    ]);
    await rescheduleReminders(store.db, { now: at(TODAY, 3) });
    const wird = fake.scheduled.find((item) => item.data.type === "wird_reminder")!;
    expect(wird.request.title).toBe("أسبوعك الأول");
  });

  it("sets the app-icon badge only when enabled and today is open (AMB-04)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(fake.badge).toBe(0);
    await writeReminderPref(store.db, { kind: "badge", value: true });
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(fake.badge).toBe(1);
    await seed([TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 8), language: "en" });
    expect(fake.badge).toBe(0);
  });

  it("moves the reminder to the next natural point, two hours on without prayer times, and drops it when the wird is done (2.8.1)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const original = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    // It showed, and stays in the tray after its action button is pressed, as on Android.
    osFires(at(TODAY, 5, 21));
    fake.presented = [...fake.presented, { osId: original.osId, data: original.data }];
    const response: ReminderResponse = { data: original.data, action: "remind_later", osId: original.osId };
    expect(await requestRemindLater(store.db, response, { now: at(TODAY, 5, 30) })).toBe(true);
    const followUp = fake.scheduled.find((item) => item.data.type === "remind_later");
    expect(followUp?.data.at).toBe(at(TODAY, 7, 30).getTime());
    // NOT-05b: the follow-up replaces the original, which leaves the tray.
    expect(fake.presented.some((item) => item.osId === original.osId)).toBe(false);

    await seed([TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 6), language: "en" });
    expect(fake.scheduled.some((item) => item.data.type === "remind_later")).toBe(false);
    const pending = store.sql.prepare("SELECT COUNT(*) AS count FROM user_settings WHERE key = ?").get(LOCAL_KEYS.remindLater);
    expect(Number(pending?.count)).toBe(0);
  });

  it("moves the make-up reminder's Later to before the make-up cutoff, not two hours on (STR-07)", async () => {
    // Yesterday was missed; the make-up reminder comes at C − 90, 11:00, before the 11:30 reminder time.
    await seed(lastDays(5, -2));
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 11 * 60 + 30 } });
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const makeUp = fake.scheduled.find((item) => item.data.type === "makeup_window" && item.data.localDate === TODAY)!;
    expect(makeUp.data.at).toBe(at(TODAY, 11).getTime());
    osFires(at(TODAY, 11));
    const response: ReminderResponse = { data: makeUp.data, action: "remind_later", osId: makeUp.osId };
    expect(await requestRemindLater(store.db, response, { now: at(TODAY, 11, 2) })).toBe(true);
    const followUp = fake.scheduled.find((item) => item.data.type === "remind_later")!;
    expect(followUp.data.at).toBe(at(TODAY, 12).getTime());
    expect(followUp.data.at).toBeLessThan(at(TODAY, 12, 30).getTime());
  });

  it("moves the cue to Home's Later point once a day, and not after a Later is already waiting (2.8.1, WP-06)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(await requestHomeLater(store.db, at(TODAY, 9), { now: at(TODAY, 7) })).toBe(true);
    expect(fake.scheduled.find((item) => item.data.type === "remind_later")?.data.at).toBe(at(TODAY, 9).getTime());
    // One Later a day: a second one is refused, and so is a time already past.
    expect(await requestHomeLater(store.db, at(TODAY, 10), { now: at(TODAY, 7, 5) })).toBe(false);
    expect(fake.scheduled.filter((item) => item.data.type === "remind_later")).toHaveLength(1);
    expect(await requestHomeLater(store.db, at(TODAY, 6), { now: at(TODAY, 7, 5) })).toBe(false);
  });

  it("refuses Home's Later with reminders off", async () => {
    await seed(lastDays(5));
    await writeReminderPref(store.db, { kind: "enabled", value: false });
    expect(await requestHomeLater(store.db, at(TODAY, 9), { now: at(TODAY, 7) })).toBe(false);
  });

  it.each(["done", "excused", "paused"] as const)(
    "cancels an overdue follow-up the OS still holds once today is %s (NOT-05b)",
    async (cover) => {
      await seed(lastDays(5));
      await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
      const original = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
      osFires(at(TODAY, 5, 21));
      expect(await requestRemindLater(store.db, { data: original.data, action: "remind_later" }, { now: at(TODAY, 5, 30) })).toBe(true);
      const followUp = () => fake.scheduled.find((item) => item.data.type === "remind_later");
      expect(followUp()?.data.at).toBe(at(TODAY, 7, 30).getTime());

      // 07:45: the 07:30 alarm is late and the OS still holds it when the day becomes covered.
      if (cover === "done") await seed([TODAY]);
      else if (cover === "excused") await putHabitDay(store.db, { ...day(TODAY), status: "excused", earned_status: null, reason: "illness", minimum_met: 0 });
      else await putUserSetting(store.db, "habit_pause", JSON.stringify({ start: TODAY, end: addDays(TODAY, 3) }));
      await rescheduleReminders(store.db, { now: at(TODAY, 7, 45), language: "en" });
      expect(followUp()).toBeUndefined();
    },
  );

  it("keeps the original when the system refuses to schedule its follow-up (NOT-05b)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const original = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    osFires(at(TODAY, 5, 21));
    fake.presented = [...fake.presented, { osId: original.osId, data: original.data }];
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const schedule = jest.spyOn(reminderPlatform, "schedule").mockRejectedValue(new Error("Synthetic scheduling failure"));
    const response: ReminderResponse = { data: original.data, action: "remind_later", osId: original.osId };
    expect(await requestRemindLater(store.db, response, { now: at(TODAY, 5, 30) })).toBe(false);
    schedule.mockRestore();
    expect(fake.scheduled.some((item) => item.data.type === "remind_later")).toBe(false);
    expect(fake.presented.some((item) => item.osId === original.osId)).toBe(true);
  });

  it("keeps an overdue follow-up the OS still holds while today is still open", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const original = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    osFires(at(TODAY, 5, 21));
    await requestRemindLater(store.db, { data: original.data, action: "remind_later" }, { now: at(TODAY, 5, 30) });
    const followUp = fake.scheduled.find((item) => item.data.type === "remind_later")!;
    await rescheduleReminders(store.db, { now: at(TODAY, 7, 45), language: "en" });
    expect(fake.scheduled.find((item) => item.data.type === "remind_later")?.osId).toBe(followUp.osId);
  });

  it("refuses a follow-up that would cross midnight or land in quiet hours", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const original = fake.scheduled[0];
    expect(await requestRemindLater(store.db, { data: original.data, action: "remind_later" }, { now: at(TODAY, 22, 30) })).toBe(false);
    expect(
      await requestRemindLater(store.db, { data: { ...original.data, localDate: addDays(TODAY, -1) }, action: "remind_later" }, { now: at(TODAY, 9) }),
    ).toBe(false);
  });

  it("marks a reminder converted when a session starts within 2 hours", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const started = at(TODAY, 6).toISOString();
    await store.db.runAsync(
      `INSERT INTO review_sessions (id, kind, deck_id, started_at, ended_at, duration_ms, local_date, tz, cards_reviewed,
        pages_reviewed, new_lines, clean_pages, errors, minimum_met, full_met, source, created_at, updated_at, deleted_at)
       VALUES ('s1', 'cards', NULL, ?, ?, 60000, ?, 'UTC', 3, 0, 0, 0, 0, 0, 0, 'app', ?, ?, NULL)`,
      [started, started, TODAY, started, started],
    );
    osFires(at(TODAY, 9));
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    expect(logCount("converted = 1 AND type = 'wird_reminder'")).toBe(1);
  });

  it.each([
    ["seen in the tray", true],
    ["swiped away before the app ran", false],
  ])("counts a delayed delivery %s from when it showed, not from its time (NOT-09)", async (_label, presented) => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const wird = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    // The OS holds the 05:20 alarm until 10:00, then shows it; the app runs at 10:01.
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    fake.scheduled = fake.scheduled.filter((item) => item.osId !== wird.osId);
    fake.presented = presented ? [{ osId: wird.osId, data: wird.data }] : [];
    await rescheduleReminders(store.db, { now: at(TODAY, 10, 1), language: "en" });
    expect(storedSetting(LOCAL_KEYS.backoff)).toMatchObject({ consecutive_ignored: 0, cursor: null });

    // A session at 10:10 answers it.
    await insertSession("s-after-delivery", at(TODAY, 10, 10));
    await rescheduleReminders(store.db, { now: at(TODAY, 10, 15), language: "en" });
    expect(logCount(`id = '${wird.data.logId}' AND converted = 1`)).toBe(1);
  });

  it("keeps a late alarm the OS still holds as pending, and counts it only once the OS lets go", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const wird = () => fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY);
    const original = wird()!;
    // 05:30: the 05:20 alarm is late and the OS still holds it.
    await rescheduleReminders(store.db, { now: at(TODAY, 5, 30), language: "en" });
    expect(wird()?.osId).toBe(original.osId);
    expect(logRow(original.data.logId)).toEqual({ delivered_at: null, cancelled_at: null });
    const late = await loadReminderContext(store.db, {
      now: at(TODAY, 5, 30),
      language: "en",
      stillScheduled: new Set([original.data.logId]),
    });
    expect(late.input.delivered.filter((item) => item.localDate === TODAY)).toEqual([]);
    expect(late.input.late?.map((item) => item.type)).toEqual(["wird_reminder"]);

    // The OS shows it at 05:31 and no longer holds it.
    osFires(at(TODAY, 5, 31));
    await rescheduleReminders(store.db, { now: at(TODAY, 5, 40), language: "en" });
    const after = await loadReminderContext(store.db, { now: at(TODAY, 5, 40), language: "en", stillScheduled: new Set() });
    expect(after.input.delivered.map((item) => `${item.localDate} ${item.type}`)).toContain(`${TODAY} wird_reminder`);
  });

  it("records a late alarm it cancels as cancelled, never as delivered", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const original = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    await seed([TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 5, 30), language: "en" });
    expect(fake.scheduled.some((item) => item.osId === original.osId)).toBe(false);
    expect(logRow(original.data.logId)).toEqual({ delivered_at: null, cancelled_at: at(TODAY, 5, 30).toISOString() });
    const later = await loadReminderContext(store.db, { now: at(TODAY, 9), language: "en" });
    expect(later.input.delivered.filter((item) => item.localDate === TODAY)).toEqual([]);
  });

  it("leaves a reminder about to fire alone, so it is logged once and the evening reminder stays", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const wirdToday = () => fake.scheduled.filter((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY);
    const original = wirdToday()[0].osId;
    for (const now of [at(TODAY, 5, 19), new Date(at(TODAY, 5, 19).getTime() + 30_000)]) {
      const result = await rescheduleReminders(store.db, { now, language: "en" });
      expect(result.created).toBe(0);
      expect(wirdToday().map((item) => item.osId)).toEqual([original]);
    }
    await rescheduleReminders(store.db, { now: at(TODAY, 5, 25), language: "en" });
    expect(logCount(`local_date = '${TODAY}' AND type = 'wird_reminder'`)).toBe(1);
    expect(scheduledTypes()).toContain(`${TODAY} streak_at_risk`);
  });

  it("records a reminder cancelled just before its time as cancelled, never as delivered", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    await seed([TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 5, 19), language: "en" });
    expect(fake.scheduled.some((item) => item.data.localDate === TODAY && item.data.type === "wird_reminder")).toBe(false);
    const row = store.sql
      .prepare("SELECT cancelled_at FROM notification_log WHERE local_date = ? AND type = 'wird_reminder'")
      .get(TODAY);
    expect(row?.cancelled_at).toBe(at(TODAY, 5, 19).toISOString());
    const later = await loadReminderContext(store.db, { now: at(TODAY, 9), language: "en" });
    expect(later.input.delivered.filter((item) => item.localDate === TODAY)).toEqual([]);
  });

  it("refuses a follow-up once two reminders fired that day (NOT-07)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const original = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    // A second wird-type reminder fired; an extra such as al-Kahf would not take a wird place (3.5).
    await addLogRow("comeback-1", "comeback", at(TODAY, 9));
    osFires(at(TODAY, 10));
    // It showed and is still in the tray.
    fake.presented = [...fake.presented, { osId: original.osId, data: original.data }];
    const response = { data: original.data, action: "remind_later" as const, osId: original.osId };
    expect(await requestRemindLater(store.db, response, { now: at(TODAY, 10) })).toBe(false);
    expect(fake.scheduled.some((item) => item.data.type === "remind_later")).toBe(false);
    // With no follow-up coming, the original stays where it is.
    expect(fake.presented.some((item) => item.osId === original.osId)).toBe(true);
  });

  it("keeps back-off until the next session, however old the ignored reminders are (NOT-09)", async () => {
    // 14 reminders ignored from 25 October to 7 November, then no session for months.
    for (let offset = 0; offset < 14; offset += 1) {
      const date = addDays("2026-10-25", offset);
      await addLogRow(`ignored-${offset}`, "wird_reminder", at(date, 5, 20));
    }
    const level = async (date: string) => (await loadReminderContext(store.db, { now: at(date, 3), language: "en" })).input.backoff;
    expect(await level("2026-11-08")).toBe(2);
    await rescheduleReminders(store.db, { now: at("2026-11-08", 3), language: "en" });
    expect(await level("2026-11-24")).toBe(2);

    // Past the log's 90-day retention the rows are gone, and the stored count still holds.
    await rescheduleReminders(store.db, { now: at("2027-02-10", 3), language: "en" });
    expect(logCount(`id LIKE 'ignored-%'`)).toBe(0);
    expect(await level("2027-02-11")).toBe(2);

    await insertSession("s-back", at("2027-02-11", 6));
    expect(await level("2027-02-11")).toBe(0);
  });

  it("remembers a shown back-off notice until the next session, so each level is announced once (3.10)", async () => {
    // Seven ignored reminders, then the every-other-day notice shown on 2 November.
    for (let offset = 0; offset < 7; offset += 1) {
      const shown = at(addDays("2026-10-25", offset), 5, 20);
      await addLogRow(`ignored-${offset}`, "wird_reminder", shown, shown);
    }
    const notice = at("2026-11-02", 5, 20);
    await store.db.runAsync(
      `INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for, os_id, delivered_at, opened_at, converted, cancelled_at)
       VALUES ('ease', 'quiet_notice', 'notifTQuietEaseP', '2026-11-02', ?, NULL, ?, NULL, 0, NULL)`,
      [notice.toISOString(), notice.toISOString()],
    );
    const context = () => loadReminderContext(store.db, { now: at("2026-11-03", 3), language: "en" });
    expect((await context()).quietAnnounced).toBe(1);
    await rescheduleReminders(store.db, { now: at("2026-11-03", 3), language: "en" });
    expect(storedSetting(LOCAL_KEYS.backoff)).toMatchObject({ level: 1, announced: 1 });
    expect(fake.scheduled.filter((item) => item.request.body.startsWith("Reminders will come every other day"))).toEqual([]);
    // The notice row leaves the log; the stored record still holds it.
    await store.db.runAsync("DELETE FROM notification_log WHERE id = 'ease'");
    expect((await context()).quietAnnounced).toBe(1);
    // A session starts the tally over, and with it the announcement.
    await insertSession("s-back", at("2026-11-03", 2));
    expect((await context()).quietAnnounced).toBe(0);
  });

  it("adds new ignored reminders to the stored total after old rows are pruned (NOT-09)", async () => {
    // Runs only record outcomes here, so the log holds just these rows.
    await writeReminderPref(store.db, { kind: "enabled", value: false });
    const backoff = () => storedSetting(LOCAL_KEYS.backoff) as { consecutive_ignored: number; level: number };
    for (let offset = 0; offset < 7; offset += 1) {
      const shown = at(addDays("2026-08-01", offset), 5, 20);
      await addLogRow(`old-${offset}`, "wird_reminder", shown, shown);
    }
    await rescheduleReminders(store.db, { now: at("2026-08-10", 3), language: "en" });
    expect(backoff()).toMatchObject({ consecutive_ignored: 7, level: 1 });

    // 90 days on, the seven rows are pruned; seven new reminders are ignored after that.
    await rescheduleReminders(store.db, { now: at("2026-11-10", 3), language: "en" });
    expect(logCount("id LIKE 'old-%'")).toBe(0);
    for (let offset = 0; offset < 7; offset += 1) {
      const shown = at(addDays("2026-11-11", offset), 5, 20);
      await addLogRow(`new-${offset}`, "wird_reminder", shown, shown);
    }
    await rescheduleReminders(store.db, { now: at("2026-11-19", 3), language: "en" });
    expect(backoff()).toMatchObject({ consecutive_ignored: 14, level: 2 });
    await rescheduleReminders(store.db, { now: at("2026-11-20", 3), language: "en" });
    expect(backoff().consecutive_ignored).toBe(14);
  });
});

describe("reconcileReminders", () => {
  const NOW = at(TODAY, 5, 19);
  const scheduledAt = (osId: string, type: "wird_reminder" | "streak_at_risk", time: Date) => ({
    osId,
    data: {
      source: "hafiz-reminder" as const,
      logId: osId,
      type,
      localDate: TODAY,
      route: "wird" as const,
      at: time.getTime(),
      contentKey: `${osId}-old`,
    },
  });
  const desiredAt = (type: "wird_reminder" | "streak_at_risk", time: Date) => ({
    slot: { type, localDate: TODAY, at: time, templateId: `${type}.2`, vars: {}, route: "wird" as const },
    channel: "wird" as const,
    title: "",
    body: "",
    remindLaterAction: false,
    badge: false,
    contentKey: `${type}-new`,
  });

  it("keeps a reminder about to fire even when its text or time changed, and replaces later ones", () => {
    const scheduled = [scheduledAt("soon", "wird_reminder", at(TODAY, 5, 20)), scheduledAt("evening", "streak_at_risk", at(TODAY, 21))];
    const result = reconcileReminders(scheduled, [desiredAt("wird_reminder", at(TODAY, 8)), desiredAt("streak_at_risk", at(TODAY, 21))], NOW);
    expect(result.keep.map((item) => item.osId)).toEqual(["soon"]);
    expect(result.cancel.map((item) => item.osId)).toEqual(["evening"]);
    expect(result.create.map((item) => item.slot.type)).toEqual(["streak_at_risk"]);
  });

  it("keeps a late reminder already set when a replan after 23:00 keeps it, and creates none", () => {
    const late = { ...scheduledAt("late", "streak_at_risk", at(TODAY, 23, 15)), data: { ...scheduledAt("late", "streak_at_risk", at(TODAY, 23, 15)).data, type: "late_reminder" as const } };
    const keepOnly = { ...desiredAt("streak_at_risk", at(TODAY, 23, 15)), slot: { ...desiredAt("streak_at_risk", at(TODAY, 23, 15)).slot, type: "late_reminder" as const, existingOnly: true } };
    const kept = reconcileReminders([late], [keepOnly], at(TODAY, 23, 1));
    expect(kept.keep.map((item) => item.osId)).toEqual(["late"]);
    expect(kept.cancel).toEqual([]);
    expect(kept.create).toEqual([]);
    // With nothing set, a keep-only slot schedules nothing.
    expect(reconcileReminders([], [keepOnly], at(TODAY, 23, 1)).create).toEqual([]);
  });

  it("cancels a reminder about to fire that the plan no longer has, and clears one already due", () => {
    const scheduled = [scheduledAt("soon", "wird_reminder", at(TODAY, 5, 20)), scheduledAt("due", "wird_reminder", at(TODAY, 5, 18))];
    const result = reconcileReminders(scheduled, [], NOW);
    expect(result.keep).toEqual([]);
    expect(result.cancel.map((item) => item.osId).sort()).toEqual(["due", "soon"]);
  });
});

describe("reminder routes", () => {
  it("asks the study resolver for the wird route: Home without a plan, the next step with one", async () => {
    expect(await resolveReminderHref(store.db, "wird")).toBe("/(tabs)/home");
    // A fresh plan has nothing to review yet and new lines to memorize today.
    await writeHifzPlan(store.db, { ...DEFAULT_HIFZ_PLAN, unit: "half" });
    expect(await resolveReminderHref(store.db, "wird")).toBe("/hifz/memorize");
    expect(await resolveReminderHref(store.db, "kahf")).toEqual({ pathname: "/open", params: { surah: "18", ayah: "1" } });
  });

  it("pushes a study step or al-Kahf and navigates, never pushes, to Home", async () => {
    await openReminderRoute(store.db, "wird");
    expect(router.navigate).toHaveBeenLastCalledWith("/(tabs)/home");
    expect(router.push).not.toHaveBeenCalled();
    await writeHifzPlan(store.db, DEFAULT_HIFZ_PLAN);
    await openReminderRoute(store.db, "wird");
    expect(router.push).toHaveBeenLastCalledWith("/hifz/memorize");
    await openReminderRoute(store.db, "home");
    expect(router.navigate).toHaveBeenLastCalledWith("/(tabs)/home");
  });
});

describe("permission prompts (ONB-02, ONB-03)", () => {
  async function addSession() {
    const started = at(TODAY, 6).toISOString();
    await store.db.runAsync(
      `INSERT INTO review_sessions (id, kind, deck_id, started_at, ended_at, duration_ms, local_date, tz, cards_reviewed,
        pages_reviewed, new_lines, clean_pages, errors, minimum_met, full_met, source, created_at, updated_at, deleted_at)
       VALUES ('s1', 'cards', NULL, ?, ?, 60000, ?, 'UTC', 3, 0, 0, 0, 0, 0, 0, 'app', ?, ?, NULL)`,
      [started, started, TODAY, started, started],
    );
  }

  it("offers the prompt only after the first session, then waits between prompts", async () => {
    fake.permission = { status: "undetermined", canAskAgain: true };
    fake.requested = { status: "denied", canAskAgain: true };
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(TODAY, 9) }))).toBe(false);
    await addSession();
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(TODAY, 9) }))).toBe(true);
    await answerPermissionPrompt(store.db, { number: 1, action: "request" }, true, { now: at(TODAY, 9) });
    expect(fake.permission.status).toBe("denied");
    expect(await readOptInPrompts(store.db)).toEqual({ count: 1, last_shown_at: at(TODAY, 9).toISOString() });
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(addDays(TODAY, 1), 9) }))).toBe(false);
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(addDays(TODAY, 2), 9) }))).toBe(true);
    await answerPermissionPrompt(store.db, { number: 2, action: "request" }, false, { now: at(addDays(TODAY, 2), 9) });
    expect((await readOptInPrompts(store.db)).count).toBe(2);
  });

  it("counts a first in-app decline without starting the system-dialog cooldown", async () => {
    fake.permission = { status: "undetermined", canAskAgain: true };
    await addSession();
    const now = at(TODAY, 9);
    await answerPermissionPrompt(store.db, { number: 1, action: "request" }, false, { now });
    expect(await readOptInPrompts(store.db)).toMatchObject({ count: 1, last_shown_at: now.toISOString() });
    expect(Boolean(await readPermissionPrompt(store.db, { now }))).toBe(true);

    await answerPermissionPrompt(store.db, { number: 2, action: "request" }, false, { now });
    expect(Boolean(await readPermissionPrompt(store.db, { now }))).toBe(false);
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(addDays(TODAY, 7), 9) }))).toBe(true);
  });

  it("opens settings for a later ask when system prompts are blocked, and counts one answer across surfaces", async () => {
    await addSession();
    fake.permission = { status: "denied", canAskAgain: false };
    await putUserSetting(store.db, LOCAL_KEYS.optInPrompts, JSON.stringify({ count: 2, last_shown_at: at(addDays(TODAY, -7), 8).toISOString() }));
    const now = at(TODAY, 9);
    const prompt = await readPermissionPrompt(store.db, { now });
    expect(prompt).toEqual({ number: 3, action: "settings" });
    jest.mocked(reminderPlatform.openSystemSettings).mockRejectedValueOnce(new Error("Settings did not open"));
    await expect(answerPermissionPrompt(store.db, prompt!, true, { now })).rejects.toThrow("Settings did not open");
    expect((await readOptInPrompts(store.db)).count).toBe(2);
    jest.mocked(reminderPlatform.openSystemSettings).mockClear();
    await Promise.all([answerPermissionPrompt(store.db, prompt!, true, { now }), answerPermissionPrompt(store.db, prompt!, true, { now })]);
    expect(reminderPlatform.openSystemSettings).toHaveBeenCalledTimes(1);
    expect((await readOptInPrompts(store.db)).count).toBe(3);
    expect(await readPermissionPrompt(store.db, { now })).toBeNull();
  });

  it("never offers when the OS will not ask again, and schedules once granted", async () => {
    await addSession();
    fake.permission = { status: "denied", canAskAgain: false };
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(TODAY, 9) }))).toBe(false);
    fake.permission = { status: "undetermined", canAskAgain: true };
    fake.requested = { status: "granted", canAskAgain: true };
    await seed(lastDays(5));
    await requestNotificationPermission(store.db, { now: at(TODAY, 3) });
    expect(fake.scheduled.length).toBeGreaterThan(0);
  });
});

describe("in-app banner (NOT-03)", () => {
  beforeEach(() => {
    fake.supportsScheduling = false;
  });

  it("shows the latest due reminder after the anchor time, until dismissed or done", async () => {
    await seed(lastDays(5));
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 4), language: "en" })).toBeNull();
    const morning = await loadReminderBanner(store.db, { now: at(TODAY, 9), language: "en" });
    expect(morning).toEqual(expect.objectContaining({ kind: "reminder", type: "wird_reminder", route: "wird" }));
    const evening = await loadReminderBanner(store.db, { now: at(TODAY, 21, 30), language: "en" });
    expect(evening).toEqual(expect.objectContaining({ type: "streak_at_risk" }));
    await dismissReminderBanner(store.db, evening!);
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 21, 40), language: "en" })).toBeNull();
    await seed([addDays(TODAY, 0)]);
    expect(await loadReminderBanner(store.db, { now: at(addDays(TODAY, 0), 22), language: "en" })).toBeNull();
  });

  it("loads the cached copy packs itself, so a stored pack line holds on a fresh load (D-10, D-38)", async () => {
    // Past the first week, whose own lines take the morning slot.
    await seed(lastDays(20));
    const packLine = { id: "wird-a", surface: "notification", family: "wird", en: "Sample drop for the test. Today: {{step}}.", ar: "قطرة تجريبية للاختبار. اليوم: {{step}}." };
    const review = { reviewedBy: "Test", reviewedAt: "2026-11-01" };
    const text = JSON.stringify({ schema: 1, id: "test", review: { en: review, ar: review }, lines: [packLine] });
    const cache = { checkedAt: at(TODAY, 1).toISOString(), attemptedAt: at(TODAY, 1).toISOString(), manifestVersion: 1, packs: [{ id: "test", sha256: sha256Hex(text), text }] };
    await putUserSetting(store.db, COPY_PACKS_CACHE_KEY, JSON.stringify(cache));
    // The banner showed this pack line this morning, before the page was reloaded.
    await storePick(store.db, { surface: "banner", date: TODAY, slot: "wird_reminder", key: "pack.test.wird-a", now: at(TODAY, 8) });
    // A fresh page: no other loader has filled the pool yet.
    setCopyPackLines([]);
    try {
      const banner = await loadReminderBanner(store.db, { now: at(TODAY, 9), language: "en" });
      expect(banner).toEqual(expect.objectContaining({ kind: "reminder", type: "wird_reminder" }));
      expect(banner?.kind === "reminder" && banner.body).toMatch(/^Sample drop for the test\. Today: /);
      expect(activeCopyPackLines().map((line) => line.key)).toEqual(["pack.test.wird-a"]);
    } finally {
      setCopyPackLines([]);
    }
  });

  it("shows the al-Kahf banner under Home's streak card when an evening wird reminder is the latest due (REMIND-06)", async () => {
    const friday = addDays(TODAY, 1);
    await seed(lastDays(6, 0));
    await writeReminderPref(store.db, { kind: "type", type: "friday_kahf", value: true });
    const now = at(friday, 21, 10);
    expect(await loadReminderBanner(store.db, { now, language: "en" })).toEqual(
      expect.objectContaining({ type: "streak_at_risk" }),
    );
    expect(await loadReminderBanner(store.db, { now, language: "en", streakCardShown: true })).toEqual(
      expect.objectContaining({ kind: "reminder", type: "friday_kahf", route: "kahf" }),
    );
  });

  it("holds the Ramadan time question while 1 to 3 Ramadan's plan offer is open: one Ramadan card at a time (GR1-01)", async () => {
    // 1 Ramadan 1448 is 2027-02-08 by Umm al-Qura.
    const first = "2027-02-08";
    await store.db.withTransactionAsync(async (tx) => {
      for (let back = 1; back <= 10; back += 1) await putHabitDay(tx, day(addDays(first, -back)));
    });
    expect(await loadReminderBanner(store.db, { now: at(first, 12), language: "en" })).not.toEqual(
      expect.objectContaining({ kind: "ramadan_offer" }),
    );
    // The plan offer answered (here declined): the time question comes next.
    await saveRamadanPlan(store.db, { year: 1448, pages: 0 });
    expect(await loadReminderBanner(store.db, { now: at(first, 12), language: "en" })).toEqual({
      kind: "ramadan_offer",
      hijriYear: 1448,
      localDate: first,
      textKey: "notifRamadanOffer",
    });
    // On 4 Ramadan the plan offer is over, so the question shows without an answer.
    await putUserSetting(store.db, "habit_ramadan_plan", JSON.stringify({ year: 1447, pages: 2 }));
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, 3), 12), language: "en" })).toEqual(
      expect.objectContaining({ kind: "ramadan_offer", hijriYear: 1448, textKey: "notifRamadanOffer" }),
    );
    // GR2-01: "has begun" is for 1 to 7 Ramadan; from the 8th the offer is for the rest of the month.
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, 6), 12), language: "en" })).toEqual(
      expect.objectContaining({ kind: "ramadan_offer", textKey: "notifRamadanOffer" }),
    );
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, 7), 12), language: "en" })).toEqual(
      expect.objectContaining({ kind: "ramadan_offer", textKey: "notifRamadanOfferRest" }),
    );
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, 24), 12), language: "en" })).toEqual(
      expect.objectContaining({ kind: "ramadan_offer", textKey: "notifRamadanOfferRest" }),
    );
    // D-32: with the month begun a day earlier where the user lives, 7 Feb is already 1 Ramadan.
    await putUserSetting(store.db, "habit_hijri_offset", "1");
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, -1), 12), language: "en" })).not.toEqual(
      expect.objectContaining({ kind: "ramadan_offer" }),
    );
    await saveRamadanPlan(store.db, { year: 1448, pages: 0 });
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, -1), 12), language: "en" })).toEqual(
      expect.objectContaining({ kind: "ramadan_offer", hijriYear: 1448 }),
    );
  });

  it("does not schedule anything on web", async () => {
    await seed(lastDays(5));
    expect((await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" })).status).toBe("unsupported");
    expect(fake.scheduled).toEqual([]);
    expect(localDateOf(at(TODAY, 3))).toBe(TODAY);
  });
});

describe("diffReminders", () => {
  it("keeps matching reminders, cancels the rest and creates what is missing", () => {
    const data = (key: string) => ({
      source: "hafiz-reminder" as const,
      logId: key,
      type: "wird_reminder" as const,
      localDate: TODAY,
      route: "wird" as const,
      at: 0,
      contentKey: key,
    });
    const scheduled = [{ osId: "1", data: data("a") }, { osId: "2", data: data("b") }];
    const desired = ["a", "c"].map((key) => ({
      slot: { type: "wird_reminder" as const, localDate: TODAY, at: new Date(0), templateId: "wird_reminder.9", vars: {}, route: "wird" as const },
      channel: "wird" as const,
      title: "",
      body: "",
      remindLaterAction: false,
      badge: false,
      contentKey: key,
    }));
    const result = diffReminders(scheduled, desired);
    expect(result.keep.map((item) => item.osId)).toEqual(["1"]);
    expect(result.cancel.map((item) => item.osId)).toEqual(["2"]);
    expect(result.create.map((item) => item.contentKey)).toEqual(["c"]);
  });
});

describe("a day already done under another headline (NOT-04, STR-07)", () => {
  it("clears today's tray and badge after today's wird is done during an earn-back", async () => {
    // Ten excused days three days back leave a broken streak to earn back.
    for (let offset = -3; offset > -13; offset--) {
      await putHabitDay(store.db, {
        ...day(addDays(TODAY, offset)),
        status: "excused",
        earned_status: null,
        reason: "illness",
        minimum_met: 0,
      });
    }
    await writeReminderPref(store.db, { kind: "badge", value: true });
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    // Today is window day 2, so the morning reminder carries the way back (3.2).
    const alarm = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    expect(alarm).toBeTruthy();
    osFires(at(TODAY, 7));
    fake.presented = [{ osId: alarm.osId, data: alarm.data }];
    await seed([TODAY]);
    const context = await loadReminderContext(store.db, { now: at(TODAY, 7), language: "en" });
    const snapshot = projectHabit(context.input, TODAY, at(TODAY, 7)).snapshot;
    expect(snapshot.streak.todayStatus).toBe("done");
    expect(snapshot.headline.kind).toBe("earn_back");

    await rescheduleReminders(store.db, { now: at(TODAY, 7), language: "en" });

    expect({ presented: fake.presented.length, badge: fake.badge }).toEqual({ presented: 0, badge: 0 });
  });

  it("clears the badge and today's reminder but keeps yesterday's open make-up reminder", async () => {
    await seed(lastDays(5, -2));
    await writeReminderPref(store.db, { kind: "badge", value: true });
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const makeUp = fake.scheduled.find((item) => item.data.type === "makeup_window" && item.data.localDate === TODAY)!;
    expect(makeUp).toBeTruthy();
    const wird: PresentedReminder = {
      osId: "synthetic-wird",
      data: { ...makeUp.data, logId: "synthetic-wird-log", type: "wird_reminder", route: "wird" },
    };
    fake.scheduled = fake.scheduled.filter((item) => item.osId !== makeUp.osId);
    fake.presented = [{ osId: makeUp.osId, data: makeUp.data }, wird];
    await seed([TODAY]);
    const context = await loadReminderContext(store.db, { now: at(TODAY, 9), language: "en" });
    const snapshot = projectHabit(context.input, TODAY, at(TODAY, 9)).snapshot;
    expect(snapshot.streak.todayStatus).toBe("done");
    expect(snapshot.headline.kind).toBe("make_up_open");

    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });

    expect(fake.badge).toBe(0);
    expect(fake.presented.map((item) => item.data.type)).toEqual(["makeup_window"]);
  });
});

describe("when the day is done (2.9.2, 3.12)", () => {
  const dayDone = () =>
    store.sql.prepare("SELECT local_date, at FROM engagement_log WHERE kind = 'day_done' ORDER BY at").all();

  it("leaves a fired reminder in the tray while today is open", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    osFires(at(TODAY, 7));
    await rescheduleReminders(store.db, { now: at(TODAY, 7), language: "en" });
    expect(fake.dismissed).toEqual([]);
    expect(dayDone()).toEqual([]);
  });

  it("dismisses today's fired wird reminders by their logged OS id, and none for other dates", async () => {
    await seed(lastDays(5));
    await addLogRow("yesterday-row", "wird_reminder", at(addDays(TODAY, -1), 5, 20));
    await store.db.runAsync("UPDATE notification_log SET os_id = 'os-yesterday' WHERE id = 'yesterday-row'");
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const fired = fake.scheduled.filter((item) => item.data.localDate === TODAY && item.data.at <= at(TODAY, 18).getTime());
    expect(fired.length).toBeGreaterThan(0);
    // The OS lists nothing it can read, as for a notification posted with data this build rejects.
    osFires(at(TODAY, 18));
    await seed([TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 18), language: "en" });
    expect(fake.dismissed.sort()).toEqual(fired.map((item) => item.osId).sort());
    expect(fake.scheduled.some((item) => item.data.localDate === TODAY)).toBe(false);
  });

  it("records the first time today's minimum is met, once, and nothing for an excused day", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    await seed([TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 7), language: "en" });
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    expect(dayDone()).toEqual([{ local_date: TODAY, at: at(TODAY, 7).toISOString() }]);

    const tomorrow = addDays(TODAY, 1);
    await putHabitDay(store.db, { ...day(tomorrow), status: "excused", earned_status: null, reason: "travel", minimum_met: 0 });
    await rescheduleReminders(store.db, { now: at(tomorrow, 9), language: "en" });
    expect(dayDone()).toHaveLength(1);
  });

  it("records the done day on web too, where nothing is scheduled", async () => {
    fake.supportsScheduling = false;
    await seed([...lastDays(5), TODAY]);
    expect((await rescheduleReminders(store.db, { now: at(TODAY, 10), language: "en" })).status).toBe("unsupported");
    expect(dayDone()).toEqual([{ local_date: TODAY, at: at(TODAY, 10).toISOString() }]);
  });

  const badges = () => fake.scheduled.map((item) => ({ type: item.data.type, badge: item.request.badge }));

  it("puts the badge in each wird reminder on iOS while the badge setting is on, and in nothing else", async () => {
    await seed(lastDays(5));
    fake.badgeOnDelivery = true;
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(badges().every((item) => !item.badge)).toBe(true);

    await writeReminderPref(store.db, { kind: "badge", value: true });
    const result = await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    // Each wird reminder is replaced, so the scheduled one carries the badge. The back-off quiet
    // notice (3.10) is not about today's wird, so it keeps its place and has none.
    expect(result.kept).toBe(1);
    expect(badges().length).toBeGreaterThan(0);
    expect(badges().every((item) => item.badge === (item.type !== "quiet_notice"))).toBe(true);

    // The review reminder is not about today's wird, so it sets no badge.
    jest.mocked(loadReviewLeft).mockResolvedValue({ hasPlan: true, left: true });
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: { kind: "clock", minutes: 19 * 60 } });
    await seed([TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    const today = badges().filter((_, index) => fake.scheduled[index].data.localDate === TODAY);
    expect(today).toEqual([{ type: "review_reminder", badge: false }]);
  });

  it("sets no badge in yesterday's make-up reminder once today is done, matching the app's badge", async () => {
    await seed(lastDays(5, -2));
    fake.badgeOnDelivery = true;
    await writeReminderPref(store.db, { kind: "badge", value: true });
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const open = fake.scheduled.find((item) => item.data.type === "makeup_window" && item.data.localDate === TODAY)!;
    expect({ badge: open.request.badge, app: fake.badge }).toEqual({ badge: true, app: 1 });

    await seed([TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 5), language: "en" });
    const makeUp = fake.scheduled.find((item) => item.data.type === "makeup_window" && item.data.localDate === TODAY)!;
    expect(makeUp).toBeTruthy();
    expect({ badge: makeUp.request.badge, app: fake.badge }).toEqual({ badge: false, app: 0 });
  });

  it("never puts a count in an Android reminder, so turning the badge on replaces nothing", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    await writeReminderPref(store.db, { kind: "badge", value: true });
    const result = await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(badges().every((item) => !item.badge)).toBe(true);
    expect({ created: result.created, cancelled: result.cancelled }).toEqual({ created: 0, cancelled: 0 });
    expect(fake.badge).toBe(1);
  });
});

describe("what a run keeps from its plan (WP-09)", () => {
  const startSince = () =>
    (store.sql.prepare("SELECT value FROM user_settings WHERE key = 'notif_start_since'").get() as { value: string } | undefined)?.value;

  it("stores the LS-1 start date once, so the start reminders taper and stop (2.6)", async () => {
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(startSince()).toBe(JSON.stringify({ since: TODAY }));
    await rescheduleReminders(store.db, { now: at(addDays(TODAY, 1), 3), language: "en" });
    expect(startSince()).toBe(JSON.stringify({ since: TODAY }));
    const later = await loadReminderContext(store.db, { now: at(addDays(TODAY, 30), 3), language: "en" });
    expect(later.input.startSince).toBe(TODAY);
    // Day 31: past the stop note, nothing about the wird is planned.
    const plan = planNotifications(later.input);
    expect(plan.slots.filter((slot) => slot.type === "wird_reminder" || slot.type === "quiet_notice")).toEqual([]);
  });

  it("starts LS-1 over on the first run that finds a saved plan, so weeks before setup do not count (2.6)", async () => {
    fake.permission = { status: "denied", canAskAgain: true };
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(startSince()).toBe(JSON.stringify({ since: TODAY }));

    // Five weeks of reading later, the plan is saved and permission granted at setup.
    const saved = addDays(TODAY, 35);
    await writeHifzPlan(store.db, DEFAULT_HIFZ_PLAN);
    fake.permission = { status: "granted", canAskAgain: true };
    await rescheduleReminders(store.db, { now: at(saved, 3), language: "en" });
    expect(startSince()).toBe(JSON.stringify({ since: saved, plan: true }));
    await rescheduleReminders(store.db, { now: at(addDays(saved, 1), 3), language: "en" });
    expect(startSince()).toBe(JSON.stringify({ since: saved, plan: true }));

    // Days 1 to 7 after setup each get the start reminder, as on a fresh install.
    const context = await loadReminderContext(store.db, { now: at(saved, 3), language: "en" });
    expect(context.input.startSince).toBe(saved);
    const starts = planNotifications(context.input).slots.filter((slot) => slot.type === "wird_reminder");
    expect(starts.map((slot) => slot.localDate)).toEqual(Array.from({ length: 7 }, (_, index) => addDays(saved, index)));
  });

  it("stores the start date without notification permission too, so the in-app banner tapers alike", async () => {
    fake.permission = { status: "denied", canAskAgain: false };
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(startSince()).toBe(JSON.stringify({ since: TODAY }));
  });

  it("counts an upgraded install's start from its first wird reminder in the log", async () => {
    await addLogRow("old-1", "wird_reminder", at(addDays(TODAY, -40), 5, 20), at(addDays(TODAY, -40), 5, 20));
    const context = await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });
    expect(context.input.startSince).toBe(addDays(TODAY, -40));
    expect(planNotifications(context.input).slots.filter((slot) => slot.type === "wird_reminder")).toEqual([]);
  });

  it("stores no start date once a wird day exists", async () => {
    await seed(lastDays(2));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(startSince()).toBeUndefined();
  });

  it("records today's evening kind and stake class for the metrics (M-18, P-17)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const row = store.sql.prepare("SELECT local_date, key, data FROM engagement_log WHERE kind = 'evening'").get() as
      | { local_date: string; key: string; data: string }
      | undefined;
    expect(row).toEqual({ local_date: TODAY, key: "firstWeek", data: JSON.stringify({ kind: "firstWeek", stakeClass: "none", linked: false }) });
    // A replan keeps one row for the date.
    await rescheduleReminders(store.db, { now: at(TODAY, 4), language: "en" });
    expect(store.sql.prepare("SELECT COUNT(*) AS n FROM engagement_log WHERE kind = 'evening'").get()).toEqual({ n: 1 });
  });

  it("offers Later only where it still fits before R_day − 30 min (2.8.1)", async () => {
    await seed(lastDays(5));
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 21 * 60 + 40 } });
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const morning = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    // An hour after 21:40 is 22:40, after 22:30 with the default 23:00 sleep time.
    expect(morning.request.remindLaterAction).toBe(false);
  });
});

describe("hifz cards in the surah named by reminder copy (NOT-14)", () => {
  const old = "2026-01-01T00:00:00.000Z";
  const seed = () => {
    store.sql
      .prepare("INSERT OR REPLACE INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (?, ?, ?, 286, 'Medinan')")
      .run(2, "سورة البقرة", "The Cow");
    store.sql
      .prepare("INSERT OR REPLACE INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (?, ?, ?, 200, 'Medinan')")
      .run(3, "سورة آل عمران", "The Family of Imran");
    return store.sql.prepare(
      `INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state,
        last_review, created_at, updated_at, deleted_at) VALUES (?, ?, ?, 1, 5, 0, 0, 0, 1, 0, 1, NULL, ?, ?, NULL)`,
    );
  };
  const setPlan = (unit: "ayah" | "page") =>
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES ('hifz_plan', ?, ?)")
      .run(JSON.stringify({ ...DEFAULT_HIFZ_PLAN, unit }), old);

  it("names the overdue ayah card's surah for an ayah plan, even when hundreds of old chunk and page cards are due first", async () => {
    const insert = seed();
    setPlan("ayah");
    for (let line = 1; line <= 320; line++) insert.run(`chunk:madani15:${line}:1-4`, "hifz-sabaq", old, old, old);
    insert.run("2:255", "default-retention", at(addDays(TODAY, -1), 8).toISOString(), old, old);

    const context = await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });

    expect(context.input.facts(TODAY)).toEqual({ surah: 2 });
  });

  it("never names a hidden Retention card for a page plan, and names a daily card's surah instead", async () => {
    const insert = seed();
    setPlan("page");
    insert.run("2:255", "default-retention", at(addDays(TODAY, -2), 8).toISOString(), old, old);
    insert.run("word:3:7:2", "meanings", at(addDays(TODAY, -1), 8).toISOString(), old, old);

    const context = await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });

    expect(context.input.facts(TODAY)).toEqual({ surah: 3 });
  });

  it("names a similar-verse card only after its group has another memorized ayah", async () => {
    const insert = seed();
    setPlan("page");
    store.sql
      .prepare("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES ('g', 'similar', 'cue', 'test', 0)")
      .run();
    store.sql
      .prepare("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar) VALUES ('g', 1, 3, 7, 'آل عمران')")
      .run();
    insert.run("mutashabihat:g:1", "default-mutashabihat", at(addDays(TODAY, -1), 8).toISOString(), old, old);

    const initial = await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });
    expect(initial.input.facts(TODAY)).toEqual({});
    store.sql.exec("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah) VALUES ('g', 2, 2, 1)");
    for (const id of ["3:7", "2:1"]) {
      insert.run(id, "default-retention", old, old, old);
      store.sql.prepare("UPDATE study_cards SET reps = 1 WHERE id = ?").run(id);
    }

    const context = await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });

    expect(context.input.facts(TODAY)).toEqual({ surah: 3 });
  });
});

describe("a remind-later request during a reschedule (NOT-05b)", () => {
  it("keeps today's follow-up when a run that read yesterday's spent one finishes after the request", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const original = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    const yesterday = addDays(TODAY, -1);
    await putUserSetting(
      store.db,
      LOCAL_KEYS.remindLater,
      JSON.stringify({ at: at(yesterday, 20).toISOString(), local_date: yesterday, fingerprint: "synthetic-old" }),
    );
    // A foreground run reads that spent follow-up, then waits on the OS.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const paused = new Promise<void>((resolve) => (reached = resolve));
    jest.spyOn(reminderPlatform, "getPermission").mockImplementationOnce(async () => {
      reached();
      await gate;
      return fake.permission;
    });
    const run = rescheduleReminders(store.db, { now: at(TODAY, 5, 30), language: "en" });
    await paused;

    const request = requestRemindLater(store.db, { data: original.data, action: "remind_later" }, { now: at(TODAY, 5, 30) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await run;

    expect(await request).toBe(true);
    expect(fake.scheduled.find((item) => item.data.type === "remind_later")?.data.at).toBe(at(TODAY, 7, 30).getTime());
  });
});

describe("yesterday's notification with reminders off (NOT-06)", () => {
  it.each(["disabled", "denied"] as const)("leaves the tray when reminders are %s", async (state) => {
    await seed(lastDays(5, -2));
    const yesterday = addDays(TODAY, -1);
    fake.presented = [
      {
        osId: "synthetic-yesterday",
        data: {
          source: "hafiz-reminder",
          logId: "synthetic-yesterday-log",
          type: "wird_reminder",
          localDate: yesterday,
          route: "wird",
          at: at(yesterday, 9).getTime(),
          contentKey: "synthetic",
        },
      },
    ];
    if (state === "disabled") await writeReminderPref(store.db, { kind: "enabled", value: false });
    else fake.permission = { status: "denied", canAskAgain: false };

    await rescheduleReminders(store.db, { now: at(TODAY, 7), language: "en" });

    expect(fake.presented).toEqual([]);
  });
});

describe("the second sitting for review (REMIND-07)", () => {
  const REVIEW = { kind: "clock", minutes: 19 * 60 } as const;
  const reviewLeft = (left: boolean) => jest.mocked(loadReviewLeft).mockResolvedValue({ hasPlan: true, left });
  const rawSetting = (key: string) => store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key)?.value ?? null;
  const shownReview = (): PresentedReminder => ({
    osId: "shown-review",
    data: {
      source: "hafiz-reminder",
      logId: "shown-review-log",
      type: "review_reminder",
      localDate: TODAY,
      route: "wird",
      at: at(TODAY, 19).getTime(),
      contentKey: "synthetic-review",
    },
  });

  beforeEach(async () => {
    reviewLeft(true);
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: REVIEW });
  });

  it("keeps the second sitting in its own synced key, and stores off as off", async () => {
    expect((await readReminderPrefs(store.db)).reviewAnchor).toEqual(REVIEW);
    expect(JSON.parse(String(rawSetting(REVIEW_ANCHOR_KEY)))).toEqual(REVIEW);
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: null });
    expect(rawSetting(REVIEW_ANCHOR_KEY)).toBe("off");
    expect((await readReminderPrefs(store.db)).reviewAnchor).toBeNull();
    expect(rawSetting("notif_pref_review_reminder")).toBeNull();
    const queued = store.sql.prepare("SELECT COUNT(*) AS count FROM sync_queue WHERE row_id = ?").get(REVIEW_ANCHOR_KEY);
    expect(Number(queued?.count)).toBeGreaterThan(0);
  });

  it("schedules today's review reminder after the minimum, keeps it shown, and clears it once review is done", async () => {
    await seed([...lastDays(5), TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    const review = fake.scheduled.find((item) => item.data.type === "review_reminder" && item.data.localDate === TODAY)!;
    expect(review.data.at).toBe(at(TODAY, 19).getTime());
    expect(review.data.route).toBe("wird");
    expect(review.request.remindLaterAction).toBe(false);
    expect(review.request.title).toBe("Second sitting");

    osFires(at(TODAY, 19, 5));
    fake.presented = [{ osId: review.osId, data: review.data }];
    await rescheduleReminders(store.db, { now: at(TODAY, 19, 5), language: "en" });
    // Only the minimum is met: review is still left, so the notification stays.
    expect(fake.presented.map((item) => item.data.type)).toEqual(["review_reminder"]);

    reviewLeft(false);
    await rescheduleReminders(store.db, { now: at(TODAY, 19, 30), language: "en" });
    expect(fake.dismissed).toEqual([review.osId]);
  });

  it.each(["excused", "paused", "second sitting off", "reminders off"] as const)("clears a shown review reminder when %s", async (change) => {
    await seed(lastDays(5));
    if (change === "excused") {
      await putHabitDay(store.db, { ...day(TODAY), status: "excused", earned_status: null, reason: "travel", minimum_met: 0 });
    } else if (change === "paused") {
      await putUserSetting(store.db, "habit_pause", JSON.stringify({ start: TODAY, end: addDays(TODAY, 3) }));
    } else if (change === "second sitting off") {
      await writeReminderPref(store.db, { kind: "reviewAnchor", value: null });
    } else {
      await writeReminderPref(store.db, { kind: "enabled", value: false });
    }
    fake.presented = [shownReview()];
    await rescheduleReminders(store.db, { now: at(TODAY, 19, 10), language: "en" });
    expect(fake.dismissed).toEqual(["shown-review"]);
  });

  it("shows the Home banner after the review time once the minimum is met, until review is done", async () => {
    fake.supportsScheduling = false;
    await seed([...lastDays(5), TODAY]);
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 18), language: "en" })).toBeNull();
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).toEqual(
      expect.objectContaining({ kind: "reminder", type: "review_reminder", route: "wird", title: "Second sitting" }),
    );
    reviewLeft(false);
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 40), language: "en" })).toBeNull();
  });

  it.each(["excused", "paused", "no plan"] as const)("shows no review banner when today is %s", async (state) => {
    fake.supportsScheduling = false;
    // A recited day stays recited, so the excused case sets today aside before any session.
    await seed(state === "excused" ? lastDays(5) : [...lastDays(5), TODAY]);
    if (state === "excused") {
      await putHabitDay(store.db, { ...day(TODAY), status: "excused", earned_status: null, reason: "travel", minimum_met: 0 });
    } else if (state === "paused") {
      await putUserSetting(store.db, "habit_pause", JSON.stringify({ start: TODAY, end: addDays(TODAY, 3) }));
    } else {
      jest.mocked(loadReviewLeft).mockResolvedValue({ hasPlan: false, left: false });
    }
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).not.toEqual(
      expect.objectContaining({ type: "review_reminder" }),
    );
  });

  it("keeps the main-sitting banner before today's minimum, and shows the review one once it is met", async () => {
    fake.supportsScheduling = false;
    // A one-day streak, so no evening streak-risk slot caps the review out of the banner plan.
    await seed(lastDays(1));
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).toEqual(
      expect.objectContaining({ type: "wird_reminder" }),
    );
    await seed([TODAY]);
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).toEqual(
      expect.objectContaining({ type: "review_reminder" }),
    );
  });

  it("shows the review banner under an open earn-back once the minimum is met, but not before it", async () => {
    fake.supportsScheduling = false;
    for (let offset = -3; offset > -13; offset--) {
      await putHabitDay(store.db, { ...day(addDays(TODAY, offset)), status: "excused", earned_status: null, reason: "illness", minimum_met: 0 });
    }
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).not.toEqual(
      expect.objectContaining({ type: "review_reminder" }),
    );
    await seed([TODAY]);
    const context = await loadReminderContext(store.db, { now: at(TODAY, 19, 30), language: "en" });
    expect(projectHabit(context.input, TODAY, at(TODAY, 19, 30)).snapshot.headline.kind).toBe("earn_back");
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).toEqual(
      expect.objectContaining({ type: "review_reminder" }),
    );
  });

  it("adds a second calendar event with its own UID while the second sitting is on", async () => {
    await exportWirdCalendar(store.db, { now: at(TODAY, 9), language: "en" });
    const both = jest.mocked(saveCalendarFile).mock.calls.at(-1)![1];
    expect(both).toContain("UID:daily-wird@hafizquran.app");
    expect(both).toContain("UID:daily-review@hafizquran.app");
    expect(both).toContain(`DTSTART:${TODAY.replace(/-/g, "")}T190000`);
    expect(both).toContain("SUMMARY:Review sitting (Hafiz)");
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: null });
    await exportWirdCalendar(store.db, { now: at(TODAY, 9), language: "en" });
    const one = jest.mocked(saveCalendarFile).mock.calls.at(-1)![1];
    expect(one.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(one).not.toContain("daily-review@hafizquran.app");
  });

  it("names the second sitting at session end only while it is ahead today with review left", async () => {
    expect(await loadReviewSittingAhead(store.db, { now: at(TODAY, 9) })).toEqual(REVIEW);
    expect(await loadReviewSittingAhead(store.db, { now: at(TODAY, 19, 30) })).toBeNull();
    reviewLeft(false);
    expect(await loadReviewSittingAhead(store.db, { now: at(TODAY, 9) })).toBeNull();
    reviewLeft(true);
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: null });
    expect(await loadReviewSittingAhead(store.db, { now: at(TODAY, 9) })).toBeNull();
  });
});

describe("line memory and success counts (3.9, WP-10)", () => {
  const picks = (surface: string) =>
    store.sql
      .prepare("SELECT local_date, slot, key, data FROM engagement_log WHERE kind = 'pick' AND surface = ? ORDER BY local_date, slot")
      .all(surface) as { local_date: string; slot: string; key: string; data: string }[];
  const bodies = () =>
    fake.scheduled.map((item) => `${item.data.localDate} ${item.data.type} ${item.request.body}`).sort();

  it("logs each reminder's language, pool and surface, and stores its line as the notification pick", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "ar" });
    const rows = store.sql.prepare("SELECT type, template_id, local_date, scheduled_for, language, pool, surface FROM notification_log").all() as Record<string, string>[];
    expect(rows.length).toBe(fake.scheduled.length);
    for (const row of rows) {
      // Quiet notices speak in the plain voice only (D-56).
      const pool = row.type === "quiet_notice" ? "plain" : "zayt";
      expect(row).toEqual(expect.objectContaining({ language: "ar", pool, surface: "notification" }));
    }
    const stored = picks("notification");
    expect(stored.map((pick) => `${pick.local_date} ${pick.slot} ${pick.key}`).sort()).toEqual(
      rows.map((row) => `${row.local_date} ${row.type} ${row.template_id}`).sort(),
    );
    // Each pick carries the instant it shows, so it counts for the 10-day rule from then (3.9).
    for (const pick of stored) {
      const row = rows.find((item) => item.local_date === pick.local_date && item.type === pick.slot)!;
      expect(JSON.parse(pick.data)).toEqual({ shownAt: row.scheduled_for });
    }
  });

  it("names the reminder about to fire, not the newly planned time, after a time change (B3-FIX H5)", async () => {
    await seed(lastDays(5));
    const planned = (await previewReminders(store.db, { now: at(TODAY, 3), language: "en" })).next!;
    expect(planned).toBeTruthy();
    // The old reminder of that type and date is due in a minute. The run keeps it in place of the
    // planned slot (reconcileReminders), so it is the one that fires.
    const now = new Date(planned.at.getTime() - 15 * 60_000);
    const soon = now.getTime() + 60_000;
    fake.scheduled.push({
      osId: "old",
      data: { source: "hafiz-reminder", logId: "old", type: planned.type, localDate: planned.localDate, route: planned.route, at: soon, contentKey: "old" },
      request: {} as ReminderRequest,
    });
    const preview = await previewReminders(store.db, { now, language: "en" });
    expect(preview.next?.at.getTime()).toBe(soon);
    expect(preview.next?.type).toBe(planned.type);
    // One due later than that is replaced by the run, so the plan's time stands.
    fake.scheduled[0] = { ...fake.scheduled[0], data: { ...fake.scheduled[0].data, at: now.getTime() + 3 * 60_000 } };
    expect((await previewReminders(store.db, { now, language: "en" })).next?.at.getTime()).toBe(planned.at.getTime());
  });

  it("names a held reminder whose time has passed but has not posted, as the run keeps it (B3-FIX B)", async () => {
    await seed(lastDays(5));
    const planned = (await previewReminders(store.db, { now: at(TODAY, 3), language: "en" })).next!;
    const now = new Date(planned.at.getTime() - 15 * 60_000);
    // A late alarm the OS still holds, a minute past its time. reconcileReminders keeps it in place of
    // the planned slot of its type and date, so it posts next, not the plan's time.
    const late = now.getTime() - 60_000;
    fake.scheduled.push({
      osId: "late",
      data: { source: "hafiz-reminder", logId: "late", type: planned.type, localDate: planned.localDate, route: planned.route, at: late, contentKey: "late" },
      request: {} as ReminderRequest,
    });
    const preview = await previewReminders(store.db, { now, language: "en" });
    expect(preview.next?.at.getTime()).toBe(late);
    expect(preview.next?.localDate).toBe(planned.localDate);
  });

  it("makes the install salt only in the reminder run, never while a screen reads the plan", async () => {
    await seed(lastDays(5));
    const salt = () =>
      store.sql.prepare("SELECT value FROM user_settings WHERE key = 'device_line_salt'").all() as { value: string }[];
    await previewReminders(store.db, { now: at(TODAY, 3), language: "en" });
    await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });
    expect(salt()).toEqual([]);
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const made = salt();
    expect(made).toEqual([{ value: expect.stringMatching(/.+/) }]);
    await rescheduleReminders(store.db, { now: at(TODAY, 4), language: "en" });
    expect(salt()).toEqual(made);
  });

  it("keeps every reminder's words from the stored picks when the install salt changes", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const before = bodies();
    // The OS loses the reminders (a reinstall of the schedule) and the salt is new: only the picks remain.
    fake.scheduled = [];
    await store.db.runAsync("DELETE FROM notification_log");
    await store.db.runAsync("UPDATE user_settings SET value = 'another-salt' WHERE key = 'device_line_salt'");
    await rescheduleReminders(store.db, { now: at(TODAY, 3, 20), language: "en" });
    expect(bodies()).toEqual(before);
  });

  it("reads the success counts in the reminder's language, from settled rows only", async () => {
    await seed(lastDays(5));
    const add = (id: string, template: string, daysAgo: number, language: string | null, converted: number) =>
      store.db.runAsync(
        `INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for, os_id, delivered_at, opened_at, converted, cancelled_at, language, pool, surface)
         VALUES (?, 'wird_reminder', ?, ?, ?, NULL, ?, NULL, ?, NULL, ?, 'zayt', 'notification')`,
        [id, template, addDays(TODAY, -daysAgo), at(addDays(TODAY, -daysAgo), 5).toISOString(), at(addDays(TODAY, -daysAgo), 5).toISOString(), converted, language],
      );
    await add("en-1", "notifTWirdZ3", 3, "en", 1);
    await add("en-2", "notifTWirdZ3", 4, "en", 0);
    await add("old-1", "notifTWirdZ3", 5, null, 1);
    await add("ar-1", "notifTWirdZ3", 6, "ar", 1);
    await add("ar-2", "notifTWirdZ13", 7, "ar", 1);
    // Still inside its 2-hour window: not counted yet.
    await store.db.runAsync(
      `INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for, os_id, delivered_at, opened_at, converted, cancelled_at, language)
       VALUES ('open-1', 'wird_reminder', 'notifTWirdZ3', ?, ?, NULL, ?, NULL, 0, NULL, 'en')`,
      [TODAY, at(TODAY, 5).toISOString(), at(TODAY, 5).toISOString()],
    );
    const { input } = await loadReminderContext(store.db, { now: at(TODAY, 6), language: "en" });
    expect(Object.fromEntries(input.templateStats ?? [])).toEqual({ notifTWirdZ3: { sends: 3, starts: 2 } });
    // Every shown reminder joins the line history, whatever its language.
    expect(input.lineHistory?.map((use) => use.templateId).sort()).toEqual(
      ["notifTWirdZ13", "notifTWirdZ3", "notifTWirdZ3", "notifTWirdZ3", "notifTWirdZ3", "notifTWirdZ3"].sort(),
    );
  });

  it("gives the in-app banner its own stored pick, so its line holds through the day", async () => {
    fake.supportsScheduling = false;
    await seed(lastDays(5));
    const first = await loadReminderBanner(store.db, { now: at(TODAY, 9), language: "en" });
    expect(first).toEqual(expect.objectContaining({ kind: "reminder", type: "wird_reminder" }));
    const stored = picks("banner");
    expect(stored).toEqual([expect.objectContaining({ local_date: TODAY, slot: "wird_reminder" })]);
    await store.db.runAsync("UPDATE user_settings SET value = 'another-salt' WHERE key = 'device_line_salt'");
    const again = await loadReminderBanner(store.db, { now: at(TODAY, 11), language: "en" });
    expect(again).toEqual(first);
    // The banner's lines are not the notification surface's.
    expect(picks("notification")).toEqual([]);
  });
});

/**
 * What HafizLaterReceiver does on a tap (LaterStore.take and the receiver, in Kotlin), against the fake
 * OS: the next prayer point, else the first fallback mark two hours on; while yesterday's make-up is
 * open nothing after its limit, the fallback then the last mark up to it at least 30 minutes on; one a
 * day; the Later request with no gate; the drops cancelled; the gate raised to the Later + 30 min; a
 * log entry.
 */
function nativeLaterTap(now: Date, source: "notification" | "widget", from?: ScheduledReminder): string | null {
  type Choice = {
    at: number;
    title: string;
    body: string;
    templateId: string;
    key: string;
    prayer: string | null;
    largeIcon: string | null;
    publicTitle: string | null;
    drops: string[];
  };
  type Offer = {
    date: string;
    from: number;
    until: number;
    fingerprint: string;
    language: string;
    gateMs: number;
    makeUp: { until: number; latest: number } | null;
    lockHidden: boolean;
    points: Choice[];
    fallback: (Omit<Choice, "at" | "key" | "prayer"> & { marks: { at: number; key: string }[] }) | null;
  };
  if (!mockLater.offer) return null;
  const offer = JSON.parse(mockLater.offer) as Offer;
  const ms = now.getTime();
  if (ms < offer.from || ms >= offer.until || mockLater.usedDay === offer.from) return null;
  if (from && from.data.localDate !== offer.date) return null;
  const limit = offer.makeUp && ms < offer.makeUp.until ? offer.makeUp.latest : Infinity;
  const point = offer.points.find((item) => item.at > ms && item.at <= limit);
  const marks = offer.fallback?.marks ?? [];
  let mark = point ? null : marks.find((item) => item.at >= ms + 2 * 3_600_000);
  if (!point && limit !== Infinity && (!mark || mark.at > limit)) {
    const last = marks.filter((item) => item.at <= limit).at(-1);
    mark = last && last.at >= ms + 30 * 60_000 ? last : undefined;
  }
  const choice: Choice | null = point
    ? point
    : mark && offer.fallback
      ? { ...offer.fallback, at: mark.at, key: mark.key, prayer: null }
      : null;
  if (!choice) return null;
  const osId = `native-${fake.nextId++}`;
  const logId = `native-log-${osId}`;
  const data: ReminderData = {
    source: "hafiz-reminder",
    logId,
    type: "remind_later",
    localDate: offer.date,
    route: "wird",
    at: choice.at,
    contentKey: choice.key,
    ...(choice.largeIcon ? { largeIcon: choice.largeIcon } : {}),
    ...(choice.publicTitle ? { sensitive: true, publicTitle: choice.publicTitle } : {}),
    ...(offer.lockHidden ? { lockHidden: true } : {}),
  };
  const request: ReminderRequest = { title: choice.title, body: choice.body, data, remindLaterAction: false, badge: false, channel: "wird" };
  fake.scheduled = fake.scheduled.filter((item) => !choice.drops.includes(item.osId));
  fake.scheduled.push({ osId, data, request });
  if (from) fake.presented = fake.presented.filter((item) => item.osId !== from.osId);
  mockLater.usedDay = offer.from;
  const gate = `wird:${offer.date}`;
  mockLater.gates.set(gate, Math.max(mockLater.gates.get(gate) ?? 0, choice.at + offer.gateMs));
  mockLater.log.push({
    logId,
    osId,
    at: choice.at,
    date: offer.date,
    templateId: choice.templateId,
    fingerprint: offer.fingerprint,
    ...(choice.prayer ? { prayer: choice.prayer } : {}),
    language: offer.language,
    source,
    tappedAt: ms,
    ...(from ? { fromLogId: from.data.logId, postedAt: from.data.at + 60_000 } : {}),
    drops: choice.drops,
  });
  return osId;
}

describe("the native Later (2.8.1, D-40)", () => {
  beforeEach(() => {
    mockLater.supported = true;
  });

  const eveningToday = () => fake.scheduled.find((item) => item.data.type === "streak_at_risk" && item.data.localDate === TODAY);

  it("joins the log, keeps the receiver's notification and leaves the evening out of the day's cap", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const morning = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    // The morning reminder offers Later; the evening, the day's second wird reminder, does not (3.5).
    expect(morning.request.remindLaterAction).toBe(true);
    expect(eveningToday()?.request.remindLaterAction).toBe(false);
    osFires(at(TODAY, 5, 21));
    fake.presented = [{ osId: morning.osId, data: morning.data }];
    await rescheduleReminders(store.db, { now: at(TODAY, 5, 25), language: "en" });

    // Hafiz is closed: the action reaches the receiver at 05:30, which moves it two hours on.
    const osId = nativeLaterTap(at(TODAY, 5, 30), "notification", morning);
    expect(osId).not.toBeNull();
    expect(fake.scheduled.find((item) => item.osId === osId)?.data.at).toBe(at(TODAY, 7, 30).getTime());
    expect(eveningToday()).toBeUndefined();
    expect(mockLater.gates.get(`wird:${TODAY}`)).toBe(at(TODAY, 8).getTime());
    // One Later a day.
    expect(nativeLaterTap(at(TODAY, 5, 40), "widget")).toBeNull();

    await rescheduleReminders(store.db, { now: at(TODAY, 5, 45), language: "en" });
    // Reconciled: the receiver's notification is kept as it is, under its own log row.
    expect(fake.scheduled.filter((item) => item.data.type === "remind_later").map((item) => item.osId)).toEqual([osId]);
    expect(logCount(`id = 'native-log-${osId}' AND type = 'remind_later' AND os_id = '${osId}'`)).toBe(1);
    expect(storedSetting(LOCAL_KEYS.remindLater)).toMatchObject({ at: at(TODAY, 7, 30).toISOString(), local_date: TODAY });
    expect(mockLater.log).toEqual([]);
    // The plan keeps the evening out, so the day's cap of 2 holds after reconciliation.
    expect(eveningToday()).toBeUndefined();
    // The offer is spent for today, and the widget shows when the Later comes.
    expect(JSON.parse(mockLater.offer!)).toMatchObject({
      points: [],
      fallback: null,
      waiting: { at: at(TODAY, 7, 30).getTime(), label: "Later: 7:30 AM" },
    });
    // The post time of the reminder it was asked from counts for the reliability card (3.13).
    expect(store.sql.prepare("SELECT posted_at FROM notification_log WHERE id = ?").get(morning.data.logId)?.posted_at).toBe(
      new Date(morning.data.at + 60_000).toISOString(),
    );
  });

  it("does not count the reminders the receiver dropped for its Later as lost or delivered (GR1-02)", async () => {
    const restoredCount = () =>
      store.sql.prepare("SELECT COUNT(*) AS count FROM engagement_log WHERE kind = 'reminders_restored'").get()?.count;
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const morning = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    const evening = eveningToday()!;
    osFires(at(TODAY, 5, 21));
    fake.presented = [{ osId: morning.osId, data: morning.data }];
    await rescheduleReminders(store.db, { now: at(TODAY, 5, 25), language: "en" });
    // Hafiz is closed: the receiver sets the Later and removes the evening reminder the cap drops.
    expect(nativeLaterTap(at(TODAY, 5, 30), "notification", morning)).not.toBeNull();
    expect(eveningToday()).toBeUndefined();
    await rescheduleReminders(store.db, { now: at(TODAY, 5, 45), language: "en" });
    // Hafiz removed it on purpose: no restore is logged and its row goes, as a replan's cancel does.
    expect(restoredCount()).toBe(0);
    expect(logCount(`id = '${evening.data.logId}'`)).toBe(0);
    expect(eveningToday()).toBeUndefined();
    await rescheduleReminders(store.db, { now: at(TODAY, 5, 50), language: "en" });
    expect(restoredCount()).toBe(0);
  });

  it("does not infer delivery for a dropped reminder whose time passed before Hafiz opened (GR1-02)", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const evening = eveningToday()!;
    // The widget's Later at 09:00, with Hafiz closed until after the evening reminder's time.
    expect(nativeLaterTap(at(TODAY, 9), "widget")).not.toBeNull();
    expect(eveningToday()).toBeUndefined();
    const reopen = new Date(evening.data.at + 30 * 60_000);
    osFires(reopen);
    await rescheduleReminders(store.db, { now: reopen, language: "en" });
    expect(logCount(`id = '${evening.data.logId}' AND delivered_at IS NOT NULL`)).toBe(0);
  });

  it("logs a widget Later for M-08 once, even when the log is handed over again", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    expect(nativeLaterTap(at(TODAY, 9, 5), "widget")).not.toBeNull();
    const entry = { ...mockLater.log[0] };
    await rescheduleReminders(store.db, { now: at(TODAY, 9, 10), language: "en" });
    // A lost acknowledgement hands the same entry over again.
    mockLater.log = [entry];
    await rescheduleReminders(store.db, { now: at(TODAY, 9, 15), language: "en" });
    const rows = store.sql.prepare("SELECT key, data FROM engagement_log WHERE kind = 'widget'").all();
    expect(rows).toEqual([{ key: "later", data: JSON.stringify({ at: at(TODAY, 11, 5).getTime() }) }]);
  });

  it("clears the Later's note and gate once a replan drops that Later", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const evening = eveningToday()!;
    osFires(at(TODAY, 5, 21));
    // Hafiz is closed: the widget's Later 100 minutes before the evening reminder lands after it.
    const tap = new Date(evening.data.at - 100 * 60_000);
    const osId = nativeLaterTap(tap, "widget")!;
    const later = fake.scheduled.find((item) => item.osId === osId)!;
    expect(later.data.at).toBeGreaterThan(evening.data.at);
    await rescheduleReminders(store.db, { now: new Date(tap.getTime() + 5 * 60_000), language: "en" });
    expect(eveningToday()).toBeUndefined();
    expect(mockLater.gates.get(`wird:${TODAY}`)).toBe(later.data.at + 30 * 60_000);

    // Later turned off in settings: the replan cancels it and plans the evening reminder again.
    await writeReminderPref(store.db, { kind: "type", type: "remind_later", value: false });
    await rescheduleReminders(store.db, { now: new Date(tap.getTime() + 10 * 60_000), language: "en" });
    expect(fake.scheduled.some((item) => item.osId === osId)).toBe(false);
    const again = eveningToday()!;
    expect(again.data.gate).toBe(`wird:${TODAY}`);
    expect(mockLater.gates.get(again.data.gate!) ?? 0).toBeLessThanOrEqual(again.data.at);
    expect(JSON.parse(mockLater.offer!).waiting).toBeNull();
  });

  it("shows no Later note once the day is done", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    const osId = nativeLaterTap(at(TODAY, 9, 5), "widget")!;
    expect(fake.scheduled.find((item) => item.osId === osId)?.data.at).toBe(at(TODAY, 11, 5).getTime());
    await seed([TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 10), language: "en" });
    expect(fake.scheduled.some((item) => item.osId === osId)).toBe(false);
    expect(JSON.parse(mockLater.offer!).waiting).toBeNull();
    expect(mockLater.gates.has(`wird:${TODAY}`)).toBe(false);
    expect(mockLater.coverage).toEqual({ date: TODAY, until: at(addDays(TODAY, 1), 0).getTime(), allowMakeUp: false });
  });

  it("gates a done day's reminders until midnight, but not while yesterday's make-up stays open (2.9.2)", async () => {
    await seed([...lastDays(5), TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    const midnight = at(addDays(TODAY, 1), 0).getTime();
    expect(mockLater.coverage).toEqual({ date: TODAY, until: midnight, allowMakeUp: false });
    expect(JSON.parse(mockLater.offer!)).toMatchObject({ points: [], fallback: null });

    // Yesterday missed after a run, today done: yesterday's make-up reminder must still come.
    await store.db.runAsync("DELETE FROM habit_days");
    await seed([...lastDays(5, -2), TODAY]);
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    expect(mockLater.coverage).toEqual({ date: TODAY, until: midnight, allowMakeUp: true });
  });

  it("delivers reminders again after a same-day pause ends", async () => {
    await seed(lastDays(5));
    await putUserSetting(store.db, "habit_pause", JSON.stringify({ start: TODAY, end: addDays(TODAY, 3) }));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    expect(mockLater.coverage?.until).toBe(at(addDays(TODAY, 1), 0).getTime());
    await putUserSetting(store.db, "habit_pause", "null");
    const now = at(TODAY, 3, 5);
    await rescheduleReminders(store.db, { now, language: "en" });
    const morning = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    expect(morning.data.gate).toBe(`wird:${TODAY}`);
    expect(mockLater.coverage).toEqual({ date: TODAY, until: 0, allowMakeUp: false });
    expect(mockLater.gates.get(morning.data.gate!) ?? 0).toBeLessThanOrEqual(morning.data.at);
  });

  it("keeps a closed-app Later before the make-up cutoff, from the make-up reminder at C − 90 (STR-07)", async () => {
    // Yesterday was missed after a run. The reminder time 11:30 is after C − 90, so the make-up
    // reminder comes at 11:00, 90 minutes before the 12:30 cutoff.
    await seed(lastDays(5, -2));
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 11 * 60 + 30 } });
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const cutoff = at(TODAY, 12, 30).getTime();
    const makeUp = fake.scheduled.find((item) => item.data.type === "makeup_window" && item.data.localDate === TODAY)!;
    expect(makeUp.data.at).toBe(at(TODAY, 11).getTime());
    // A Later still lands before the cutoff, so the button stays on.
    expect(makeUp.request.remindLaterAction).toBe(true);
    expect(JSON.parse(mockLater.offer!).makeUp).toEqual({ until: cutoff, latest: cutoff - 30 * 60_000 });
    osFires(at(TODAY, 11));
    fake.presented = [{ osId: makeUp.osId, data: makeUp.data }];
    // Tapped at 11:05: two hours on would be 13:05, after the cutoff, so Later comes at C − 30.
    const osId = nativeLaterTap(at(TODAY, 11, 5), "notification", makeUp);
    const later = fake.scheduled.find((item) => item.osId === osId)!;
    expect(later.data.at).toBe(at(TODAY, 12).getTime());
    await rescheduleReminders(store.db, { now: at(TODAY, 11, 10), language: "en" });
    expect(fake.scheduled.filter((item) => item.data.type === "remind_later").map((item) => item.osId)).toEqual([osId]);
    expect(fake.scheduled.every((item) => item.data.type !== "remind_later" || item.data.at < cutoff)).toBe(true);
  });

  it("offers no closed-app Later in the make-up window once C − 30 is under 30 minutes away", async () => {
    await seed(lastDays(5, -2));
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 11 * 60 + 30 } });
    await rescheduleReminders(store.db, { now: at(TODAY, 11, 35), language: "en" });
    expect(nativeLaterTap(at(TODAY, 11, 35), "widget")).toBeNull();
    // After the cutoff the day's fallback applies again: 13:00 + 2 h.
    const osId = nativeLaterTap(at(TODAY, 13), "widget");
    expect(fake.scheduled.find((item) => item.osId === osId)?.data.at).toBe(at(TODAY, 15).getTime());
  });

  it("keeps a widget Later tapped after the make-up cutoff from an offer written before it", async () => {
    // Yesterday was missed; Hafiz last replanned at 08:00, while the make-up was open.
    await seed(lastDays(5, -2));
    await rescheduleReminders(store.db, { now: at(TODAY, 8), language: "en" });
    expect(JSON.parse(mockLater.offer!).fingerprint).toMatch(/make_up_open$/);
    // At 13:00, after the 12:30 cutoff, the widget's chip is tapped with Hafiz closed.
    const osId = nativeLaterTap(at(TODAY, 13), "widget");
    expect(fake.scheduled.find((item) => item.osId === osId)?.data.at).toBe(at(TODAY, 15).getTime());
    // Hafiz opens at 14:00: the receiver's Later is kept, not skipped as a changed streak state.
    await rescheduleReminders(store.db, { now: at(TODAY, 14), language: "en" });
    expect(fake.scheduled.filter((item) => item.data.type === "remind_later").map((item) => item.osId)).toEqual([osId]);
    expect(storedSetting(LOCAL_KEYS.remindLater)).toMatchObject({ at: at(TODAY, 15).toISOString(), local_date: TODAY });
    expect((storedSetting(LOCAL_KEYS.remindLater) as { fingerprint: string }).fingerprint).not.toMatch(/make_up_open$/);
  });

  it("keeps a reminder's first post time when the receiver reposts it without its Later button", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const morning = fake.scheduled.find((item) => item.data.type === "wird_reminder" && item.data.localDate === TODAY)!;
    const first = morning.data.at + 30_000;
    mockLater.log.push({ logId: "note-1", kind: "posted", fromLogId: morning.data.logId, postedAt: first });
    osFires(at(TODAY, 21, 31));
    // The repost has a new post time, which the tray now reports.
    fake.presented = [{ osId: morning.osId, data: morning.data, postedAt: at(TODAY, 21, 30).getTime() }];
    await rescheduleReminders(store.db, { now: at(TODAY, 21, 35), language: "en" });
    expect(store.sql.prepare("SELECT posted_at FROM notification_log WHERE id = ?").get(morning.data.logId)?.posted_at).toBe(
      new Date(first).toISOString(),
    );
    expect(mockLater.log).toEqual([]);
  });

  it("schedules a native Later the receiver logged but was stopped before scheduling", async () => {
    // On the slow emulator a cold widget tap ran past Android's 10-second broadcast deadline: the
    // receiver logged the Later, then Android stopped the process before the alarm was set.
    await seed(lastDays(5));
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 18 * 60 + 10 } });
    await rescheduleReminders(store.db, { now: at(TODAY, 17, 55), language: "en" });
    osFires(at(TODAY, 18, 11));
    const osId = nativeLaterTap(at(TODAY, 18, 17), "widget");
    fake.scheduled = fake.scheduled.filter((item) => item.osId !== osId);
    await rescheduleReminders(store.db, { now: at(TODAY, 18, 35), language: "en" });
    expect(fake.scheduled.filter((item) => item.data.type === "remind_later").map((item) => item.data.at)).toEqual([
      at(TODAY, 20, 20).getTime(),
    ]);
  });

  it("clears the offer when reminders are turned off", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    expect(mockLater.offer).not.toBeNull();
    await writeReminderPref(store.db, { kind: "enabled", value: false });
    await rescheduleReminders(store.db, { now: at(TODAY, 9, 5), language: "en" });
    expect(mockLater.offer).toBeNull();
  });
});

describe("Hide reminder text on the lock screen (3.18)", () => {
  it("keeps every reminder off a secure lock screen, and replaces the ones already set", async () => {
    await seed(lastDays(5));
    await rescheduleReminders(store.db, { now: at(TODAY, 3), language: "en" });
    const evening = () => fake.scheduled.find((item) => item.data.type === "streak_at_risk" && item.data.localDate === TODAY)!;
    expect(evening().data.sensitive).toBeUndefined();
    expect(evening().data.lockHidden).toBeUndefined();
    const before = evening().osId;
    await putUserSetting(store.db, LOCAL_KEYS.lockText, "true");
    await rescheduleReminders(store.db, { now: at(TODAY, 3, 5), language: "en" });
    // A private notification shows its text on a default Android lock screen, so the switch asks the
    // patch for VISIBILITY_SECRET instead of the public title.
    expect(evening().data.lockHidden).toBe(true);
    expect(evening().data.sensitive).toBeUndefined();
    expect(evening().osId).not.toBe(before);
  });

  it("keeps the receiver's Later off the lock screen too", async () => {
    mockLater.supported = true;
    await seed(lastDays(5));
    await putUserSetting(store.db, LOCAL_KEYS.lockText, "true");
    await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
    expect(JSON.parse(mockLater.offer!).lockHidden).toBe(true);
    const osId = nativeLaterTap(at(TODAY, 9, 5), "widget");
    expect(fake.scheduled.find((item) => item.osId === osId)?.data.lockHidden).toBe(true);
  });
});

describe("a cheer on the reminders (3.17)", () => {
  it("rides one reminder, and a replan after that reminder fires puts it on no other", async () => {
    const { useAuthStore } = jest.requireActual("@/lib/auth/store") as typeof import("@/lib/auth/store");
    useAuthStore.setState({ user: { id: "user-a" } as never });
    try {
      await seed(lastDays(5));
      // A 10:00 reminder, then the evening one.
      await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 10 * 60 } });
      const waveAt = at(TODAY, 8).toISOString();
      await putUserSetting(
        store.db,
        "device_engagement_links",
        JSON.stringify({
          mode: "account",
          userId: "user-a",
          fetchedAt: at(TODAY, 8, 30).toISOString(),
          links: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              kind: "buddy",
              role: "buddy",
              name: "Maryam",
              child: false,
              otherKeptToday: false,
              recitedToday: null,
              together: null,
              otherStreak: null,
              shareKept: true,
              shareTogether: true,
              cheersIn: [{ kind: "wave", localDate: TODAY, at: waveAt }],
              cheersSent: [],
              createdAt: "2026-11-01T10:00:00.000Z",
            },
          ],
        }),
      );
      const carrying = () =>
        fake.scheduled.filter((item) => item.data.localDate === TODAY && item.request.body.includes("Maryam"));
      await rescheduleReminders(store.db, { now: at(TODAY, 9), language: "en" });
      expect(carrying()).toHaveLength(1);
      const first = carrying()[0].data.at;
      // A later reminder today is still to come after the one that carried the cheer.
      expect(fake.scheduled.some((item) => item.data.localDate === TODAY && item.data.at > first)).toBe(true);
      // The background replan after that reminder fired.
      await rescheduleReminders(store.db, { now: new Date(first + 60_000), language: "en" });
      expect(carrying().filter((item) => item.data.at > first + 60_000)).toEqual([]);
    } finally {
      useAuthStore.setState({ user: null });
    }
  });
});
