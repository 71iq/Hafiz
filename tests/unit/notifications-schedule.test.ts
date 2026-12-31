import { router } from "expo-router";
import { putUserSetting } from "@/lib/database/user-settings";
import { activeCopyPackLines, setCopyPackLines } from "@/lib/engagement/copy-pack-registry";
import { COPY_PACKS_CACHE_KEY } from "@/lib/engagement/copy-packs-load";
import { buildHomeCard, loadHomeCardContext } from "@/lib/engagement/home-load";
import { logEngagement, storePick } from "@/lib/engagement/log";
import { saveRamadanPlan } from "@/lib/engagement/long-term-load";
import { lateDeliveries } from "@/lib/engagement/reliability";
import { readBackgroundStandby } from "@/lib/engagement/standby-store";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import { loadHabitOverview, putHabitDay } from "@/lib/habit/queries";
import type { HabitDayRow } from "@/lib/habit/types";
import { declareMemorizedPages, loadTodayWird } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN, writeHifzPlan } from "@/lib/hifz/plan";
import { loadReviewLeft } from "@/lib/hifz/review-left";
import { dismissReminderBanner, loadReminderBanner } from "@/lib/notifications/banner";
import { exportWirdCalendar } from "@/lib/notifications/calendar";
import { saveCalendarFile } from "@/lib/notifications/calendar-file";
import { projectHabit } from "@/lib/notifications/habit-projection";
import { readPostedReminders } from "@/lib/notifications/log";
import {
  answerPermissionPrompt,
  readOptInPrompts,
  readPermissionPrompt,
  requestNotificationPermission,
} from "@/lib/notifications/permission";
import { planNotifications } from "@/lib/notifications/planner";
import { reminderPlatform } from "@/lib/notifications/platform";
import type {
  PermissionState,
  PresentedReminder,
  ReminderData,
  ReminderRequest,
  ScheduledReminder,
} from "@/lib/notifications/platform-types";
import { openReminderRoute, resolveReminderHref } from "@/lib/notifications/reminder-route";
import { loadReviewSittingAhead } from "@/lib/notifications/review-today";
import {
  diffReminders,
  loadReminderContext,
  previewReminders,
  reconcileReminders,
  recordReminderOpened,
  requestHomeLater,
  requestRemindLater,
  rescheduleReminders,
  rescheduleRemindersHoldingLock,
} from "@/lib/notifications/schedule";
import { LOCAL_KEYS, readReminderPrefs, REVIEW_ANCHOR_KEY, writeReminderPref } from "@/lib/notifications/settings";
import { sha256Hex } from "@/lib/sha256";
import { loadStudyState } from "@/lib/study/resolve";
import { deferred } from "@/tests/jest/async";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("expo-router", () => ({ router: { push: jest.fn(), navigate: jest.fn() } }));
jest.mock("@/lib/hifz/review-left", () => ({ loadReviewLeft: jest.fn() }));
jest.mock("@/lib/notifications/calendar-file", () => ({ saveCalendarFile: jest.fn(async () => {}) }));

const mockSignals: { current: import("@/lib/engagement/reliability").ReliabilitySignals | null } = { current: null };
jest.mock("@/lib/notifications/reliability-platform", () => ({
  readReliability: async () => mockSignals.current,
  openExactAlarmSettings: async () => false,
}));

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
    get supported() { return mockLater.supported; },
    setOffer: async (json: string | null, readAt: number) => {
      mockLater.offer = json;
      mockLater.readAt = readAt;
      const offer = json ? (JSON.parse(json) as { date: string; gateMs: number; waiting: { at: number } | null }) : null;
      const key = offer ? `wird:${offer.date}` : null;
      const held = key ? mockLater.gates.get(key) : undefined;
      if (offer && key && held) {
        if (!offer.waiting) mockLater.gates.delete(key);
        else mockLater.gates.set(key, Math.min(held, offer.waiting.at + offer.gateMs));
      }
    },
    readLog: async () => JSON.stringify(mockLater.log),
    ackLog: async (ids: readonly string[]) => { mockLater.log = mockLater.log.filter((e) => !ids.includes(e.logId)); },
    setDayCoverage: async (date: string, until: number, allowMakeUp: boolean) => { mockLater.coverage = { date, until, allowMakeUp }; },
  },
}));

const mockFake = {
  supportsScheduling: true,
  badgeOnDelivery: false,
  permission: { status: "granted", canAskAgain: true } as PermissionState,
  requested: { status: "granted", canAskAgain: true } as PermissionState,
  scheduled: [] as (ScheduledReminder & { request: ReminderRequest })[],
  presented: [] as PresentedReminder[],
  dismissed: [] as string[],
  badge: null as number | null,
  nextId: 1,
};
jest.mock("@/lib/notifications/platform", () => ({
  reminderPlatform: {
    get supportsScheduling() { return mockFake.supportsScheduling; },
    get badgeOnDelivery() { return mockFake.badgeOnDelivery; },
    getPermission: async () => mockFake.permission,
    requestPermission: async () => { mockFake.permission = mockFake.requested; return mockFake.requested; },
    configure: async () => {},
    listScheduled: async () => mockFake.scheduled.map(({ osId, data }) => ({ osId, data })),
    listPresented: async () => mockFake.presented,
    schedule: async (request: ReminderRequest) => {
      const osId = `os-${mockFake.nextId++}`;
      mockFake.scheduled.push({ osId, data: request.data, request });
      return osId;
    },
    cancel: async (ids: readonly string[]) => { mockFake.scheduled = mockFake.scheduled.filter((i) => !ids.includes(i.osId)); },
    dismiss: async (ids: readonly string[]) => {
      mockFake.dismissed.push(...ids);
      mockFake.presented = mockFake.presented.filter((i) => !ids.includes(i.osId));
    },
    setBadge: async (count: number) => { mockFake.badge = count; },
    openSystemSettings: jest.fn(async () => {}),
    subscribeResponses: () => () => {},
    takeLaunchResponse: async () => null,
  },
}));

let store: OutboxDatabase;
const TODAY = "2026-11-12";
const at = (date: string, hours: number, minutes = 0) => atLocalTime(date, hours * 60 + minutes);
const lastDays = (count: number, endOffset = -1) => Array.from({ length: count }, (_, i) => addDays(TODAY, endOffset - i));
const day = (date: string, status: "done" | "grace" = "done"): HabitDayRow => {
  const stamp = at(date, 20).toISOString();
  return { local_date: date, status, earned_status: status, reason: null, excuse_updated_at: null, minimum_met: status === "done" ? 1 : 0, full_met: 0, manzil_cycle_completed: 0, source_session_id: null, credited_through: null, tz: "UTC", created_at: stamp, updated_at: stamp };
};
const seed = (dates: string[], status: "done" | "grace" = "done") =>
  store.db.withTransactionAsync(async (tx) => { for (const d of dates) await putHabitDay(tx, day(d, status)); });
const excuseDay = (date: string, reason: "illness" | "travel" | "menstruation" | "other" = "travel") =>
  putHabitDay(store.db, { ...day(date), status: "excused", earned_status: null, reason, minimum_met: 0 });
const setSetting = (key: string, value: string) =>
  store.db.runAsync("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)", [key, value, new Date().toISOString()]);
const replan = (now: Date, language: "en" | "ar" = "en") => rescheduleReminders(store.db, { now, language });
const osFires = (until: Date) => { mockFake.scheduled = mockFake.scheduled.filter((i) => i.data.at > until.getTime()); };
const logRow = (id: string) => store.sql.prepare("SELECT delivered_at, cancelled_at FROM notification_log WHERE id = ?").get(id);
const storedSetting = (key: string): unknown => {
  const row = store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key);
  return row ? JSON.parse(String(row.value)) : null;
};
const rawSetting = (key: string) => store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key)?.value ?? null;
const scheduledTypes = () => mockFake.scheduled.map((i) => `${i.data.localDate} ${i.data.type}`).sort();
const findSlot = (type: string, date = TODAY) => mockFake.scheduled.find((i) => i.data.type === type && i.data.localDate === date);
const logCount = (where = "1 = 1") => Number(store.sql.prepare(`SELECT COUNT(*) AS count FROM notification_log WHERE ${where}`).get()?.count);
const restoredCount = () => Number(store.sql.prepare("SELECT COUNT(*) AS count FROM engagement_log WHERE kind = 'reminders_restored'").get()?.count);

const insertSession = async (id: string, started: Date) => {
  const s = started.toISOString();
  await store.db.runAsync(
    `INSERT INTO review_sessions (id, kind, deck_id, started_at, ended_at, duration_ms, local_date, tz, cards_reviewed,
      pages_reviewed, new_lines, clean_pages, errors, minimum_met, full_met, source, created_at, updated_at, deleted_at)
     VALUES (?, 'cards', NULL, ?, ?, 60000, ?, 'UTC', 3, 0, 0, 0, 0, 0, 0, 'app', ?, ?, NULL)`,
    [id, s, s, localDateOf(started), s, s],
  );
};
const addLogRow = (id: string, type: string, scheduled: Date, delivered: Date | null = null) =>
  store.db.runAsync(
    `INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for, os_id, delivered_at, opened_at, converted, cancelled_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, 0, NULL)`,
    [id, type, `${type}.1`, localDateOf(scheduled), scheduled.toISOString(), delivered?.toISOString() ?? null],
  );

async function homeCardAt(now: Date) {
  const overview = await loadHabitOverview(store.db, { now });
  const [study, wird, homeContext] = await Promise.all([loadStudyState(store.db, now), loadTodayWird(store.db, now), loadHomeCardContext(store.db, overview)]);
  const card = buildHomeCard({
    snapshot: overview, days: overview.days, settings: overview.settings, context: homeContext, now, language: "en",
    step: study.step, planUnit: wird!.plan.unit, wirdLeft: true, planLeft: null,
    newLinesLeft: Math.max(0, wird!.newLines - wird!.memorizeLinesToday), hasMemorized: (wird?.memorizedPages ?? 0) > 0,
    showZayt: false, hijri: () => null,
  });
  return { overview, wird, card };
}

beforeEach(async () => {
  store = await openOutboxDatabase();
  Object.assign(mockFake, {
    supportsScheduling: true, badgeOnDelivery: false,
    permission: { status: "granted", canAskAgain: true }, requested: { status: "granted", canAskAgain: true },
    scheduled: [], presented: [], dismissed: [], badge: null, nextId: 1,
  });
  Object.assign(mockLater, { supported: false, offer: null, readAt: 0, log: [], gates: new Map(), coverage: null, usedDay: 0 });
  mockSignals.current = null;
  jest.mocked(loadReviewLeft).mockResolvedValue({ hasPlan: false, left: false });
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await store.db.getFirstAsync("SELECT 1");
  await store.close();
  jest.restoreAllMocks();
});

// ─── Core rescheduling, intentions, patch fields, multi-device, parity & reliability ─

describe("rescheduleReminders core, devices, Home parity & reliability", () => {
  it("applies intention titles, patch fields, hide-Zayt, Arabic copy & lock-screen hiding", async () => {
    await seed(lastDays(5));
    const now = at(TODAY, 3);
    await replan(now);
    const orig = findSlot("wird_reminder")!;
    const count = mockFake.scheduled.length;
    await logEngagement(store.db, { kind: "intent", key: "event:breakfast", data: { for: TODAY }, now });
    await replan(now);
    expect(findSlot("wird_reminder")!.request).toMatchObject({ title: "Your breakfast plan", body: orig.request.body });
    expect(findSlot("wird_reminder")!.data).toMatchObject({ at: orig.data.at, sensitive: true });
    expect(mockFake.scheduled).toHaveLength(count);
    expect(mockFake.scheduled.filter((i) => i.request.title === "Your breakfast plan")).toHaveLength(1);
    await logEngagement(store.db, { kind: "intent", key: "unsure", data: { for: TODAY }, now: new Date(now.getTime() + 1000) });
    await replan(new Date(now.getTime() + 2000));
    expect(findSlot("wird_reminder")!.request.title).toBe(orig.request.title);

    // Lock-screen hiding (3.18)
    const eve = findSlot("streak_at_risk")!;
    expect([eve.data.sensitive, eve.data.lockHidden]).toEqual([undefined, undefined]);
    await putUserSetting(store.db, LOCAL_KEYS.lockText, "true");
    await replan(at(TODAY, 3, 5));
    expect(findSlot("streak_at_risk")!.data).toMatchObject({ lockHidden: true });
    expect(findSlot("streak_at_risk")!.data.sensitive).toBeUndefined();
    expect(findSlot("streak_at_risk")!.osId).not.toBe(eve.osId);

    // Arabic copy when ui_language = ar
    await setSetting("ui_language", "ar");
    await rescheduleReminders(store.db, { now: at(TODAY, 3, 10) });
    expect(findSlot("wird_reminder")!.request.title).toBe("أسبوعك الأول");
  });

  it("sets patch gate/largeIcon/publicTitle on sensitive make-up and clears largeIcon with hide_zayt", async () => {
    await seed(lastDays(5, -2));
    await replan(at(TODAY, 3));
    expect(findSlot("makeup_window")!.data).toMatchObject({ gate: `wird:${TODAY}`, largeIcon: "zayt_n_warm", sensitive: true, publicTitle: "Hafiz: today's wird" });
    const eve = mockFake.scheduled.find((i) => i.data.type === "streak_at_risk")!;
    expect([eve.data.gate, eve.data.sensitive, eve.data.publicTitle]).toEqual([`wird:${eve.data.localDate}`, undefined, undefined]);
    await setSetting("habit_hide_zayt", "true");
    await replan(at(TODAY, 3));
    expect(mockFake.scheduled.every((i) => i.data.largeIcon === undefined)).toBe(true);
  });

  it("arbitrates reminder ownership across named & most-recent active devices (D-59)", async () => {
    await seed(lastDays(5));
    await setSetting("habit_reminder_device", "other-device");
    await replan(at(TODAY, 3));
    expect(mockFake.scheduled.some((i) => i.data.type === "wird_reminder")).toBe(true);
    await setSetting("habit_device_other-device", JSON.stringify({ date: TODAY, version: "1.0.24", platform: "android" }));
    await replan(at(TODAY, 3));
    expect(mockFake.scheduled.filter((i) => i.data.type !== "review_reminder" && i.data.type !== "friday_kahf")).toEqual([]);
    await setSetting("device_install_key_id", "other-device");
    await replan(at(TODAY, 3));
    expect(mockFake.scheduled.some((i) => i.data.type === "wird_reminder")).toBe(true);

    await store.db.runAsync("DELETE FROM user_settings WHERE key LIKE 'habit_%' OR key = 'device_install_key_id'");
    await setSetting("device_install_key_id", "this-phone-01");
    await setSetting("habit_device_this-phone-01", JSON.stringify({ date: addDays(TODAY, -1), version: "1.0.24", platform: "android" }));
    await setSetting("habit_device_tablet-00001", JSON.stringify({ date: TODAY, version: "1.0.24", platform: "android" }));
    await replan(at(TODAY, 3));
    expect(mockFake.scheduled.some((i) => i.data.type === "wird_reminder")).toBe(false);
    await setSetting("habit_device_this-phone-01", JSON.stringify({ date: TODAY, version: "1.0.24", platform: "android" }));
    await setSetting("habit_device_tablet-00001", JSON.stringify({ date: addDays(TODAY, -2), version: "1.0.24", platform: "android" }));
    const ctx = await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });
    expect([ctx.input.reminderDevice, ctx.input.multiDevice]).toEqual([true, true]);
  });

  it("matches Home's streak card step on make-up days for memorize and review plans (GR2-01)", async () => {
    await seed(lastDays(4, -2));
    await writeHifzPlan(store.db, DEFAULT_HIFZ_PLAN);
    const now = at(TODAY, 9);
    for (const [idx, id] of ["chunk:madani15:582:1-2", "chunk:madani15:582:3-3"].entries()) {
      const s = new Date(now.getTime() - (idx + 1) * 60_000).toISOString();
      await store.db.runAsync(`INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, tz) VALUES (?, 3, 1, ?, 1, 5, 0, 1, ?, ?, 'UTC')`, [id, s, s, TODAY]);
    }
    const ctx1 = await loadReminderContext(store.db, { now, language: "en" });
    const h1 = await homeCardAt(now);
    expect(h1.overview.streak.makeUpPending).toBe(true);
    expect(h1.card.view.step).toMatchObject({ key: "memorize", step: { unit: "newLines", lines: 4 } });
    expect(ctx1.input.todayStep).toEqual(h1.card.view.step);
    expect(ctx1.input.forecastPlan).toEqual({ method: DEFAULT_HIFZ_PLAN.method, unit: DEFAULT_HIFZ_PLAN.unit, newPerDay: DEFAULT_HIFZ_PLAN.newPerDay, studyDays: DEFAULT_HIFZ_PLAN.studyDays });
    expect(ctx1.input.hasMemorized).toBe(false);

    await store.close();
    store = await openOutboxDatabase();
    await seed(lastDays(4, -2));
    await writeHifzPlan(store.db, { ...DEFAULT_HIFZ_PLAN, newPerDay: 0, method: "review_only", cycleDays: 10 });
    await declareMemorizedPages(store.db, { pages: [1, 2, 3], cycleDays: 10, now: at(addDays(TODAY, -20), 10) });
    const stamp = new Date(now.getTime() - 60_000).toISOString();
    await store.db.runAsync(`INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, local_date, tz, makeup_for) VALUES ('half:madani15:1:a', 3, 2, ?, 10, 5, 20, 10, ?, ?, 'UTC', ?)`, [stamp, stamp, TODAY, addDays(TODAY, -1)]);
    const ctx2 = await loadReminderContext(store.db, { now, language: "en" });
    const h2 = await homeCardAt(now);
    expect(h2.card.view.step).toMatchObject({ key: "review", step: { unit: "pages", pages: 0.5 } });
    expect(ctx2.input.todayStep).toEqual(h2.card.view.step);
    expect(ctx2.input.hasMemorized).toBe((h2.wird?.memorizedPages ?? 0) > 0);
  });

  it("maps channels, replaces alarms on exact-grant change, honors Restricted/background standby & records posted_at/late deliveries", async () => {
    await seed(lastDays(5));
    await writeReminderPref(store.db, { kind: "type", type: "friday_kahf", value: true });
    mockSignals.current = { notificationsEnabled: true, exactAlarms: false, backgroundRestricted: false, standbyBucket: "active", sdk: 34 };
    await replan(at(TODAY, 3));
    const ch = new Map(mockFake.scheduled.map((i) => [i.data.type, i.request.channel]));
    expect([ch.get("wird_reminder"), ch.get("streak_at_risk"), ch.get("friday_kahf")]).toEqual(["wird", "wird", "extras"]);
    const before = mockFake.scheduled.map((i) => i.osId);
    await replan(at(TODAY, 3));
    expect(mockFake.scheduled.map((i) => i.osId)).toEqual(before);
    mockSignals.current = { ...mockSignals.current, exactAlarms: true };
    await replan(at(TODAY, 3));
    expect(mockFake.scheduled.some((i) => before.includes(i.osId))).toBe(false);
    expect(mockFake.scheduled.length).toBe(before.length);

    mockSignals.current = { notificationsEnabled: true, exactAlarms: true, backgroundRestricted: false, standbyBucket: "restricted", sdk: 34 };
    await rescheduleRemindersHoldingLock(store.db, { now: at(TODAY, 3), language: "en" });
    expect(await readBackgroundStandby(store.db, TODAY)).toBe("restricted");
    const perDate = new Map<string, number>();
    for (const i of mockFake.scheduled) perDate.set(i.data.localDate, (perDate.get(i.data.localDate) ?? 0) + 1);
    expect([...perDate.values()].every((c) => c === 1)).toBe(true);
    expect(mockFake.scheduled.some((i) => i.data.type === "streak_at_risk")).toBe(false);
    mockSignals.current = { ...mockSignals.current, standbyBucket: "active" };
    await replan(at(TODAY, 9));
    expect(await readBackgroundStandby(store.db, TODAY)).toBe("restricted");
  });

  it("records posted_at once from tray (3.13)", async () => {
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    const first = findSlot("wird_reminder")!;
    const postedAt = first.data.at + 70 * 60_000;
    mockFake.presented = [{ osId: first.osId, data: first.data, postedAt }];
    osFires(new Date(first.data.at));
    await replan(new Date(postedAt + 5 * 60_000));
    mockFake.presented = [{ osId: first.osId, data: first.data, postedAt: postedAt + 60_000 }];
    await replan(new Date(postedAt + 10 * 60_000));
    expect((store.sql.prepare("SELECT posted_at FROM notification_log WHERE id = ?").get(first.data.logId) as { posted_at: string }).posted_at).toBe(new Date(postedAt).toISOString());
  });

  it("counts late tapped and Later reminders that left the tray (3.13)", async () => {
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    const [first, second] = [...mockFake.scheduled].sort((a, b) => a.data.at - b.data.at);
    const t1 = first.data.at + 60 * 60_000;
    osFires(new Date(t1));
    await recordReminderOpened(store.db, { data: first.data, postedAt: t1 }, new Date(t1 + 60_000));
    const t2 = second.data.at + 62 * 60_000;
    osFires(new Date(t2));
    await requestRemindLater(store.db, { data: second.data, action: "remind_later", osId: second.osId, postedAt: t2 }, { now: new Date(t2 + 60_000) });
    mockFake.presented = [];
    await replan(new Date(t2 + 5 * 60_000));
    expect(lateDeliveries(await readPostedReminders(store.db, new Date(t2 + 10 * 60_000)))).toBe(2);
  });

  it("schedules 14 days with day-6 quiet notice, idempotency, lost-alarm restore, force-stop log & intentional-cancel exclusion", async () => {
    await seed(lastDays(5));
    const first = await replan(at(TODAY, 3));
    expect(first.status).toBe("scheduled");
    expect(scheduledTypes().slice(0, 2)).toEqual([`${TODAY} streak_at_risk`, `${TODAY} wird_reminder`]);
    const dates = new Set(mockFake.scheduled.map((i) => i.data.localDate));
    for (let o = 0; o < 4; o += 1) expect(dates.has(addDays(TODAY, o))).toBe(true);
    expect(mockFake.scheduled.filter((i) => i.data.type === "quiet_notice").map((i) => [i.data.localDate, i.request.body])).toEqual([
      [addDays(TODAY, 5), "Reminders will come every other day for now. One session brings them back to daily."],
    ]);
    for (const d of Array.from({ length: 7 }, (_, i) => addDays(TODAY, i)).filter((d) => !dates.has(d))) {
      expect(first.plan?.skipped.filter((i) => i.localDate === d).every((i) => i.reason === "backoff")).toBe(true);
    }
    expect(logCount()).toBe(mockFake.scheduled.length);
    const am = findSlot("wird_reminder")!;
    expect([am.data.at, am.request.remindLaterAction, am.request.title]).toEqual([at(TODAY, 5, 20).getTime(), true, "Your first week"]);

    const ids = mockFake.scheduled.map((i) => i.osId).sort();
    expect(await replan(at(TODAY, 3, 5))).toMatchObject({ created: 0, cancelled: 0, kept: first.created });
    expect(mockFake.scheduled.map((i) => i.osId).sort()).toEqual(ids);

    // Lost OS alarms -> restored + logged once
    mockFake.scheduled = [];
    expect(await replan(at(TODAY, 3, 10))).toMatchObject({ kept: 0, created: first.created });
    expect(logCount()).toBe(first.created);
    expect(store.sql.prepare("SELECT data FROM engagement_log WHERE kind = 'reminders_restored'").all().map((r) => JSON.parse(String(r.data)))).toEqual([{ count: first.created }]);
    await replan(at(TODAY, 3, 15));
    expect(restoredCount()).toBe(1);

    // Intentional disable -> re-enable logs no restore
    await writeReminderPref(store.db, { kind: "enabled", value: false });
    expect((await replan(at(TODAY, 3, 20))).status).toBe("disabled");
    expect([mockFake.scheduled.length, logCount()]).toEqual([0, 0]);
    await writeReminderPref(store.db, { kind: "enabled", value: true });
    expect((await replan(at(TODAY, 3, 25))).created).toBeGreaterThan(0);
    expect(restoredCount()).toBe(1);

    // Force-stops reported once per timestamp
    const stops = [at(addDays(TODAY, -3), 9).getTime(), at(addDays(TODAY, -1), 22).getTime()];
    mockSignals.current = { notificationsEnabled: true, exactAlarms: true, backgroundRestricted: false, standbyBucket: "active", sdk: 31, stoppedAt: stops };
    await replan(at(TODAY, 3, 30));
    await replan(at(TODAY, 3, 35));
    expect(store.sql.prepare("SELECT key, local_date, at FROM engagement_log WHERE kind = 'reminders_restored' AND key LIKE 'stop:%' ORDER BY at").all()).toEqual(
      stops.map((s) => ({ key: `stop:${s}`, local_date: localDateOf(new Date(s)), at: new Date(s).toISOString() })),
    );

    mockFake.permission = { status: "denied", canAskAgain: false };
    expect((await replan(at(TODAY, 3, 40))).status).toBe("no_permission");
    expect(mockFake.scheduled).toEqual([]);
  });

  it("keeps bedtime near L, tidies done-day & disabled/denied trays, handles merged al-Kahf & badges (iOS/Android)", async () => {
    await seed([...lastDays(5, -6), ...lastDays(3)]);
    await seed([addDays(TODAY, -5), addDays(TODAY, -4)], "grace");
    await writeReminderPref(store.db, { kind: "type", type: "late_reminder", value: true });
    await replan(at(TODAY, 22));
    const lateId = findSlot("late_reminder")!.osId;
    osFires(at(TODAY, 22, 20));
    await replan(at(TODAY, 22, 20));
    expect(mockFake.scheduled.filter((i) => i.data.type === "late_reminder" && i.data.localDate === TODAY).map((i) => i.osId)).toEqual([lateId]);

    // Merged al-Kahf: Later + badge + dismissed on done day
    const friday = addDays(TODAY, 1);
    await store.db.runAsync("DELETE FROM habit_days");
    await seed(lastDays(6, 0));
    await writeReminderPref(store.db, { kind: "type", type: "friday_kahf", value: true });
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 480 } });
    await writeReminderPref(store.db, { kind: "badge", value: true });
    mockFake.badgeOnDelivery = true;
    await replan(at(friday, 3));
    const merged = findSlot("friday_kahf", friday)!;
    expect(merged.request.body).toContain("Surah al-Kahf, then today's wird");
    expect({ later: merged.request.remindLaterAction, badge: merged.request.badge }).toEqual({ later: true, badge: true });
    osFires(at(friday, 8));
    mockFake.presented = [{ osId: merged.osId, data: merged.data }];
    await seed([friday]);
    await replan(at(friday, 8, 30));
    expect(mockFake.dismissed).toContain(merged.osId);
  });

  it.each(["disabled", "denied"] as const)("clears yesterday's tray notification when reminders are %s (NOT-06)", async (state) => {
    await seed(lastDays(5, -2));
    const yesterday = addDays(TODAY, -1);
    mockFake.presented = [{ osId: "synthetic-yesterday", data: { source: "hafiz-reminder", logId: "l", type: "wird_reminder", localDate: yesterday, route: "wird", at: at(yesterday, 9).getTime(), contentKey: "synthetic" } }];
    if (state === "disabled") await writeReminderPref(store.db, { kind: "enabled", value: false });
    else mockFake.permission = { status: "denied", canAskAgain: false };
    await replan(at(TODAY, 7));
    expect(mockFake.presented).toEqual([]);
  });

  it("handles done-day tray tidy, day_done logging, earn-back/make-up headlines & iOS/Android badges", async () => {
    const dayDone = () => store.sql.prepare("SELECT local_date, at FROM engagement_log WHERE kind = 'day_done' ORDER BY at").all();
    await seed(lastDays(5));
    await addLogRow("yesterday-row", "wird_reminder", at(addDays(TODAY, -1), 5, 20));
    await store.db.runAsync("UPDATE notification_log SET os_id = 'os-yesterday' WHERE id = 'yesterday-row'");
    await replan(at(TODAY, 3));
    expect(mockFake.badge).toBe(0);
    await writeReminderPref(store.db, { kind: "badge", value: true });
    expect(await replan(at(TODAY, 3))).toMatchObject({ created: 0, cancelled: 0 });
    expect(mockFake.badge).toBe(1);
    expect(mockFake.scheduled.every((i) => !i.request.badge)).toBe(true);

    const morning = findSlot("wird_reminder")!;
    osFires(at(TODAY, 7));
    await replan(at(TODAY, 7));
    expect([mockFake.dismissed, dayDone()]).toEqual([[], []]);

    mockFake.presented = [
      { osId: "shown-today", data: { ...mockFake.scheduled[0].data, localDate: TODAY, type: "wird_reminder" } },
      { osId: "shown-yesterday", data: { ...mockFake.scheduled[0].data, localDate: addDays(TODAY, -1), type: "wird_reminder" } },
    ];
    await seed([TODAY]);
    await replan(at(TODAY, 8));
    expect(mockFake.dismissed.sort()).toEqual([morning.osId, "shown-today", "shown-yesterday"].sort());
    await replan(at(TODAY, 9));
    expect(mockFake.scheduled.some((i) => i.data.localDate === TODAY)).toBe(false);
    expect(mockFake.badge).toBe(0);
    expect(dayDone()).toEqual([{ local_date: TODAY, at: at(TODAY, 8).toISOString() }]);
    expect(logCount(`local_date = '${TODAY}' AND scheduled_for > '${at(TODAY, 8).toISOString()}'`)).toBe(0);
    expect(logCount(`local_date = '${TODAY}' AND type = 'wird_reminder'`)).toBe(1);

    const tomorrow = addDays(TODAY, 1);
    await excuseDay(tomorrow);
    await replan(at(tomorrow, 9));
    expect(dayDone()).toHaveLength(1);

    // Web also records day_done
    mockFake.supportsScheduling = false;
    const d2 = addDays(TODAY, 2);
    await seed([d2]);
    expect((await replan(at(d2, 10))).status).toBe("unsupported");
    expect(dayDone().at(-1)).toEqual({ local_date: d2, at: at(d2, 10).toISOString() });
  });

  it("handles iOS delivery badges (wird/quiet_notice/review/make-up) and earn-back vs make-up tray clearing", async () => {
    await seed(lastDays(5));
    mockFake.badgeOnDelivery = true;
    await replan(at(TODAY, 3));
    expect(mockFake.scheduled.every((i) => !i.request.badge)).toBe(true);
    await writeReminderPref(store.db, { kind: "badge", value: true });
    expect((await replan(at(TODAY, 3))).kept).toBe(1); // quiet_notice kept without badge
    expect(mockFake.scheduled.every((i) => i.request.badge === (i.data.type !== "quiet_notice"))).toBe(true);

    jest.mocked(loadReviewLeft).mockResolvedValue({ hasPlan: true, left: true });
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: { kind: "clock", minutes: 1140 } });
    await seed([TODAY]);
    await replan(at(TODAY, 9));
    expect(mockFake.scheduled.filter((i) => i.data.localDate === TODAY).map((i) => ({ type: i.data.type, badge: i.request.badge }))).toEqual([{ type: "review_reminder", badge: false }]);
  });

  it("clears badge & wird while keeping make-up on done day, and clears tray & badge during earn-back (NOT-04, STR-07)", async () => {
    mockFake.badgeOnDelivery = true;
    await writeReminderPref(store.db, { kind: "badge", value: true });
    await seed(lastDays(5, -2));
    await replan(at(TODAY, 3));
    const mu = findSlot("makeup_window")!;
    expect({ badge: mu.request.badge, app: mockFake.badge }).toEqual({ badge: true, app: 1 });
    await seed([TODAY]);
    const snap = projectHabit((await loadReminderContext(store.db, { now: at(TODAY, 5), language: "en" })).input, TODAY, at(TODAY, 5)).snapshot;
    expect([snap.streak.todayStatus, snap.headline.kind]).toEqual(["done", "make_up_open"]);
    await replan(at(TODAY, 5));
    const muAfter = findSlot("makeup_window")!;
    expect({ badge: muAfter.request.badge, app: mockFake.badge }).toEqual({ badge: false, app: 0 });
    const wird: PresentedReminder = { osId: "synthetic-wird", data: { ...muAfter.data, logId: "sw", type: "wird_reminder", route: "wird" } };
    mockFake.scheduled = mockFake.scheduled.filter((i) => i.osId !== muAfter.osId);
    mockFake.presented = [{ osId: muAfter.osId, data: muAfter.data }, wird];
    await replan(at(TODAY, 9));
    expect(mockFake.presented.map((i) => i.data.type)).toEqual(["makeup_window"]);
  });

  it("clears tray & badge once today's wird is done during an earn-back (NOT-04)", async () => {
    for (let o = -3; o > -13; o -= 1) await excuseDay(addDays(TODAY, o), "illness");
    await writeReminderPref(store.db, { kind: "badge", value: true });
    await replan(at(TODAY, 3));
    const alarm = findSlot("wird_reminder")!;
    osFires(at(TODAY, 7));
    mockFake.presented = [{ osId: alarm.osId, data: alarm.data }];
    await seed([TODAY]);
    const ebSnap = projectHabit((await loadReminderContext(store.db, { now: at(TODAY, 7), language: "en" })).input, TODAY, at(TODAY, 7)).snapshot;
    expect([ebSnap.streak.todayStatus, ebSnap.headline.kind]).toEqual(["done", "earn_back"]);
    await replan(at(TODAY, 7));
    expect({ presented: mockFake.presented.length, badge: mockFake.badge }).toEqual({ presented: 0, badge: 0 });
  });
});

// ─── Remind-later, conversions, delayed/late alarms & back-off persistence ───

describe("remind-later, delayed/late alarms, conversions & back-off persistence", () => {
  it("schedules +2h Later, respects make-up cutoff, Home Later, quiet/midnight/cap/failure guards & concurrency", async () => {
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    const orig = findSlot("wird_reminder")!;
    osFires(at(TODAY, 5, 21));
    mockFake.presented = [{ osId: orig.osId, data: orig.data }];

    // Refuses scheduling failure without removing original
    const failSpy = jest.spyOn(reminderPlatform, "schedule").mockRejectedValueOnce(new Error("Synthetic scheduling failure"));
    expect(await requestRemindLater(store.db, { data: orig.data, action: "remind_later", osId: orig.osId }, { now: at(TODAY, 5, 30) })).toBe(false);
    failSpy.mockRestore();
    expect(mockFake.presented.some((i) => i.osId === orig.osId)).toBe(true);
    await store.db.runAsync("DELETE FROM user_settings WHERE key = ?", [LOCAL_KEYS.remindLater]);
    await store.db.runAsync("DELETE FROM notification_log WHERE type = 'remind_later'");

    // Refuses quiet hours / yesterday's reminder
    expect(await requestRemindLater(store.db, { data: orig.data, action: "remind_later" }, { now: at(TODAY, 22, 30) })).toBe(false);
    expect(await requestRemindLater(store.db, { data: { ...orig.data, localDate: addDays(TODAY, -1) }, action: "remind_later" }, { now: at(TODAY, 9) })).toBe(false);

    // Succeeds: +2h, removes original from tray, kept when overdue while open, cleared when done
    expect(await requestRemindLater(store.db, { data: orig.data, action: "remind_later", osId: orig.osId }, { now: at(TODAY, 5, 30) })).toBe(true);
    const fu = findSlot("remind_later")!;
    expect(fu.data.at).toBe(at(TODAY, 7, 30).getTime());
    expect(mockFake.presented.some((i) => i.osId === orig.osId)).toBe(false);
    await replan(at(TODAY, 7, 45));
    expect(findSlot("remind_later")?.osId).toBe(fu.osId);
    await seed([TODAY]);
    await replan(at(TODAY, 7, 50));
    expect(findSlot("remind_later")).toBeUndefined();
    expect(rawSetting(LOCAL_KEYS.remindLater)).toBeNull();
  });

  it.each(["done", "excused", "paused"] as const)("cancels overdue follow-up when today becomes %s", async (cover) => {
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    const orig = findSlot("wird_reminder")!;
    osFires(at(TODAY, 5, 21));
    expect(await requestRemindLater(store.db, { data: orig.data, action: "remind_later" }, { now: at(TODAY, 5, 30) })).toBe(true);
    if (cover === "done") await seed([TODAY]);
    else if (cover === "excused") await excuseDay(TODAY, "illness");
    else await putUserSetting(store.db, "habit_pause", JSON.stringify({ start: TODAY, end: addDays(TODAY, 3) }));
    await replan(at(TODAY, 7, 45));
    expect(findSlot("remind_later")).toBeUndefined();
  });

  it("handles make-up Later before cutoff, Home Later limits, 2-fired cap & concurrent reschedule", async () => {
    await seed(lastDays(5, -2));
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 690 } });
    await replan(at(TODAY, 3));
    const mu = findSlot("makeup_window")!;
    expect(mu.data.at).toBe(at(TODAY, 11).getTime());
    osFires(at(TODAY, 11));
    expect(await requestRemindLater(store.db, { data: mu.data, action: "remind_later", osId: mu.osId }, { now: at(TODAY, 11, 2) })).toBe(true);
    expect(findSlot("remind_later")!.data.at).toBe(at(TODAY, 12).getTime());

    // Home Later: once/day, refuses past time & disabled reminders
    await store.db.runAsync("DELETE FROM habit_days");
    await store.db.runAsync("DELETE FROM user_settings");
    await store.db.runAsync("DELETE FROM notification_log");
    mockFake.scheduled = [];
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    expect(await requestHomeLater(store.db, at(TODAY, 9), { now: at(TODAY, 7) })).toBe(true);
    expect(findSlot("remind_later")?.data.at).toBe(at(TODAY, 9).getTime());
    expect(await requestHomeLater(store.db, at(TODAY, 10), { now: at(TODAY, 7, 5) })).toBe(false);
    expect(await requestHomeLater(store.db, at(TODAY, 6), { now: at(TODAY, 7, 5) })).toBe(false);
    expect(mockFake.scheduled.filter((i) => i.data.type === "remind_later")).toHaveLength(1);
    await writeReminderPref(store.db, { kind: "enabled", value: false });
    expect(await requestHomeLater(store.db, at(TODAY, 9), { now: at(TODAY, 7) })).toBe(false);

    // Refuses follow-up once 2 wird reminders fired today
    await store.db.runAsync("DELETE FROM user_settings");
    await store.db.runAsync("DELETE FROM notification_log");
    mockFake.scheduled = [];
    await replan(at(TODAY, 3));
    const orig = findSlot("wird_reminder")!;
    await addLogRow("comeback-1", "comeback", at(TODAY, 9));
    osFires(at(TODAY, 10));
    mockFake.presented = [{ osId: orig.osId, data: orig.data }];
    expect(await requestRemindLater(store.db, { data: orig.data, action: "remind_later", osId: orig.osId }, { now: at(TODAY, 10) })).toBe(false);
    expect(mockFake.presented.some((i) => i.osId === orig.osId)).toBe(true);

    // Concurrent reschedule reading yesterday's spent follow-up keeps today's new follow-up
    await store.db.runAsync("DELETE FROM notification_log");
    mockFake.scheduled = [];
    await replan(at(TODAY, 3));
    const orig2 = findSlot("wird_reminder")!;
    const yesterday = addDays(TODAY, -1);
    await putUserSetting(store.db, LOCAL_KEYS.remindLater, JSON.stringify({ at: at(yesterday, 20).toISOString(), local_date: yesterday, fingerprint: "synthetic-old" }));
    const gate = deferred(), paused = deferred();
    jest.spyOn(reminderPlatform, "getPermission").mockImplementationOnce(async () => { paused.resolve(); await gate.promise; return mockFake.permission; });
    const run = replan(at(TODAY, 5, 30));
    await paused.promise;
    const req = requestRemindLater(store.db, { data: orig2.data, action: "remind_later" }, { now: at(TODAY, 5, 30) });
    await new Promise((r) => setTimeout(r, 20));
    gate.resolve();
    await run;
    expect(await req).toBe(true);
    expect(findSlot("remind_later")?.data.at).toBe(at(TODAY, 7, 30).getTime());
  });

  it.each([true, false])("tracks delayed delivery (inTray=%s), conversions, late held alarms & imminent-cancel semantics", async (inTray) => {
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    const wird = findSlot("wird_reminder")!;
    await replan(at(TODAY, 9));
    mockFake.scheduled = mockFake.scheduled.filter((i) => i.osId !== wird.osId);
    mockFake.presented = inTray ? [{ osId: wird.osId, data: wird.data }] : [];
    await replan(at(TODAY, 10, 1));
    expect(storedSetting(LOCAL_KEYS.backoff)).toMatchObject({ consecutive_ignored: 0, cursor: null });
    await insertSession("s-after-delivery", at(TODAY, 10, 10));
    await replan(at(TODAY, 10, 15));
    expect(logCount(`id = '${wird.data.logId}' AND converted = 1`)).toBe(1);
  });

  it("keeps held late alarms & soon-to-fire alarms intact, logs cancelled alarms cleanly, and converts within 2h", async () => {
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    const orig = findSlot("wird_reminder")!;

    // Soon-to-fire (within 1 min) is left alone
    for (const now of [at(TODAY, 5, 19), new Date(at(TODAY, 5, 19).getTime() + 30_000)]) {
      expect((await replan(now)).created).toBe(0);
      expect(mockFake.scheduled.filter((i) => i.data.type === "wird_reminder" && i.data.localDate === TODAY).map((i) => i.osId)).toEqual([orig.osId]);
    }
    // Held late alarm at 05:30 stays pending until OS lets go
    await replan(at(TODAY, 5, 30));
    expect(findSlot("wird_reminder")?.osId).toBe(orig.osId);
    expect(logRow(orig.data.logId)).toEqual({ delivered_at: null, cancelled_at: null });
    const lateCtx = await loadReminderContext(store.db, { now: at(TODAY, 5, 30), language: "en", stillScheduled: new Set([orig.data.logId]) });
    expect([lateCtx.input.delivered.filter((i) => i.localDate === TODAY), lateCtx.input.late?.map((i) => i.type)]).toEqual([[], ["wird_reminder"]]);
    expect(scheduledTypes()).toContain(`${TODAY} streak_at_risk`);

    // OS fires at 05:31 + session at 06:00 converts it
    osFires(at(TODAY, 5, 31));
    await insertSession("s1", at(TODAY, 6));
    await replan(at(TODAY, 6, 5));
    const afterCtx = await loadReminderContext(store.db, { now: at(TODAY, 6, 5), language: "en", stillScheduled: new Set() });
    expect(afterCtx.input.delivered.map((i) => `${i.localDate} ${i.type}`)).toContain(`${TODAY} wird_reminder`);
    expect(logCount("converted = 1 AND type = 'wird_reminder'")).toBe(1);

    // Cancelling a late or imminent alarm on a done day sets cancelled_at, never delivered_at
    const d1 = addDays(TODAY, 1);
    await seed([TODAY]);
    await replan(at(d1, 3));
    const d1Wird = findSlot("wird_reminder", d1)!;
    await seed([d1]);
    await replan(at(d1, 5, 19));
    expect(findSlot("wird_reminder", d1)).toBeUndefined();
    expect(logRow(d1Wird.data.logId)).toEqual({ delivered_at: null, cancelled_at: at(d1, 5, 19).toISOString() });
    expect((await loadReminderContext(store.db, { now: at(d1, 9), language: "en" })).input.delivered.filter((i) => i.localDate === d1)).toEqual([]);

    const d2 = addDays(TODAY, 2);
    await replan(at(d2, 3));
    const d2Wird = findSlot("wird_reminder", d2)!;
    await seed([d2]);
    await replan(at(d2, 5, 30));
    expect(logRow(d2Wird.data.logId)).toEqual({ delivered_at: null, cancelled_at: at(d2, 5, 30).toISOString() });
  });

  it("persists back-off & quietAnnounced across 90-day log prunes and resets on session (NOT-09, 3.10)", async () => {
    await writeReminderPref(store.db, { kind: "enabled", value: false });
    const backoff = () => storedSetting(LOCAL_KEYS.backoff) as { consecutive_ignored: number; level: number; announced?: number };
    for (let i = 0; i < 7; i += 1) { const t = at(addDays("2026-08-01", i), 5, 20); await addLogRow(`old-${i}`, "wird_reminder", t, t); }
    await replan(at("2026-08-10", 3));
    expect(backoff()).toMatchObject({ consecutive_ignored: 7, level: 1 });
    await replan(at("2026-11-10", 3));
    expect(logCount("id LIKE 'old-%'")).toBe(0);
    for (let i = 0; i < 7; i += 1) { const t = at(addDays("2026-11-11", i), 5, 20); await addLogRow(`new-${i}`, "wird_reminder", t, t); }
    await replan(at("2026-11-19", 3));
    expect(backoff()).toMatchObject({ consecutive_ignored: 14, level: 2 });
    await replan(at("2026-11-20", 3));
    expect(backoff().consecutive_ignored).toBe(14);
    await replan(at("2027-02-25", 3));
    expect((await loadReminderContext(store.db, { now: at("2027-02-26", 3), language: "en" })).input.backoff).toBe(2);
    await insertSession("s-back", at("2027-02-26", 6));
    expect((await loadReminderContext(store.db, { now: at("2027-02-26", 7), language: "en" })).input.backoff).toBe(0);

    // quietAnnounced persists across log delete and resets on session
    await writeReminderPref(store.db, { kind: "enabled", value: true });
    for (let i = 0; i < 7; i += 1) { const t = at(addDays("2027-03-01", i), 5, 20); await addLogRow(`q-${i}`, "wird_reminder", t, t); }
    const nAt = at("2027-03-09", 5, 20).toISOString();
    await store.db.runAsync(`INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for, os_id, delivered_at, opened_at, converted, cancelled_at) VALUES ('ease', 'quiet_notice', 'notifTQuietEaseP', '2027-03-09', ?, NULL, ?, NULL, 0, NULL)`, [nAt, nAt]);
    const ctx = () => loadReminderContext(store.db, { now: at("2027-03-10", 3), language: "en" });
    expect((await ctx()).quietAnnounced).toBe(1);
    await replan(at("2027-03-10", 3));
    expect(backoff()).toMatchObject({ level: 1, announced: 1 });
    expect(mockFake.scheduled.filter((i) => i.request.body.startsWith("Reminders will come every other day"))).toEqual([]);
    await store.db.runAsync("DELETE FROM notification_log WHERE id = 'ease'");
    expect((await ctx()).quietAnnounced).toBe(1);
    await insertSession("s-q-reset", at("2027-03-10", 2));
    expect((await ctx()).quietAnnounced).toBe(0);
  });
});

// ─── reconcile, diff, routes, permission prompts, banner & WP-09/NOT-14 ──────

describe("reconcile/diff, routes, permission prompts, banners, LS-1 & hifz facts", () => {
  it("reconciles & diffs reminders including imminent and existingOnly slots", () => {
    const mkS = (osId: string, type: "wird_reminder" | "streak_at_risk" | "late_reminder", time: Date, key = `${osId}-old`) => ({
      osId, data: { source: "hafiz-reminder" as const, logId: osId, type, localDate: TODAY, route: "wird" as const, at: time.getTime(), contentKey: key },
    });
    const mkD = (type: "wird_reminder" | "streak_at_risk" | "late_reminder", time: Date, key = `${type}-new`, existingOnly?: boolean) => ({
      slot: { type, localDate: TODAY, at: time, templateId: `${type}.2`, vars: {}, route: "wird" as const, ...(existingOnly ? { existingOnly } : {}) },
      channel: "wird" as const, title: "", body: "", remindLaterAction: false, badge: false, contentKey: key,
    });
    const r1 = reconcileReminders([mkS("soon", "wird_reminder", at(TODAY, 5, 20)), mkS("evening", "streak_at_risk", at(TODAY, 21))], [mkD("wird_reminder", at(TODAY, 8)), mkD("streak_at_risk", at(TODAY, 21))], at(TODAY, 5, 19));
    expect([r1.keep.map((i) => i.osId), r1.cancel.map((i) => i.osId), r1.create.map((i) => i.slot.type)]).toEqual([["soon"], ["evening"], ["streak_at_risk"]]);

    const late = mkS("late", "late_reminder", at(TODAY, 23, 15));
    const keepOnly = mkD("late_reminder", at(TODAY, 23, 15), "k", true);
    expect(reconcileReminders([late], [keepOnly], at(TODAY, 23, 1))).toMatchObject({ keep: [late], cancel: [], create: [] });
    expect(reconcileReminders([], [keepOnly], at(TODAY, 23, 1)).create).toEqual([]);

    const r3 = reconcileReminders([mkS("soon", "wird_reminder", at(TODAY, 5, 20)), mkS("due", "wird_reminder", at(TODAY, 5, 18))], [], at(TODAY, 5, 19));
    expect([r3.keep, r3.cancel.map((i) => i.osId).sort()]).toEqual([[], ["due", "soon"]]);

    const diff = diffReminders([mkS("1", "wird_reminder", new Date(0), "a"), mkS("2", "wird_reminder", new Date(0), "b")], [mkD("wird_reminder", new Date(0), "a"), mkD("wird_reminder", new Date(0), "c")]);
    expect([diff.keep.map((i) => i.osId), diff.cancel.map((i) => i.osId), diff.create.map((i) => i.contentKey)]).toEqual([["1"], ["2"], ["c"]]);
  });

  it("resolves and opens reminder routes, and manages ONB-02/ONB-03 permission prompts", async () => {
    expect(await resolveReminderHref(store.db, "wird")).toBe("/(tabs)/home");
    await openReminderRoute(store.db, "wird");
    expect(router.navigate).toHaveBeenLastCalledWith("/(tabs)/home");
    expect(router.push).not.toHaveBeenCalled();
    await writeHifzPlan(store.db, { ...DEFAULT_HIFZ_PLAN, unit: "half" });
    expect(await resolveReminderHref(store.db, "wird")).toBe("/hifz/memorize");
    expect(await resolveReminderHref(store.db, "kahf")).toEqual({ pathname: "/open", params: { surah: "18", ayah: "1" } });
    await openReminderRoute(store.db, "wird");
    expect(router.push).toHaveBeenLastCalledWith("/hifz/memorize");
    await openReminderRoute(store.db, "home");
    expect(router.navigate).toHaveBeenLastCalledWith("/(tabs)/home");

    mockFake.permission = { status: "undetermined", canAskAgain: true };
    mockFake.requested = { status: "denied", canAskAgain: true };
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(TODAY, 9) }))).toBe(false);
    await insertSession("s1", at(TODAY, 6));
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(TODAY, 9) }))).toBe(true);
    await answerPermissionPrompt(store.db, { number: 1, action: "request" }, false, { now: at(TODAY, 9) });
    expect(await readOptInPrompts(store.db)).toMatchObject({ count: 1, last_shown_at: at(TODAY, 9).toISOString() });
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(TODAY, 9) }))).toBe(true);
    await answerPermissionPrompt(store.db, { number: 2, action: "request" }, false, { now: at(TODAY, 9) });
    expect([Boolean(await readPermissionPrompt(store.db, { now: at(TODAY, 9) })), Boolean(await readPermissionPrompt(store.db, { now: at(addDays(TODAY, 7), 9) }))]).toEqual([false, true]);

    // Blocked system prompt -> settings on ask 3, error preserves count, concurrent calls run once
    mockFake.permission = { status: "denied", canAskAgain: false };
    await putUserSetting(store.db, LOCAL_KEYS.optInPrompts, JSON.stringify({ count: 2, last_shown_at: at(addDays(TODAY, -7), 8).toISOString() }));
    const p3 = await readPermissionPrompt(store.db, { now: at(TODAY, 9) });
    expect(p3).toEqual({ number: 3, action: "settings" });
    jest.mocked(reminderPlatform.openSystemSettings).mockRejectedValueOnce(new Error("Settings did not open"));
    await expect(answerPermissionPrompt(store.db, p3!, true, { now: at(TODAY, 9) })).rejects.toThrow("Settings did not open");
    expect((await readOptInPrompts(store.db)).count).toBe(2);
    jest.mocked(reminderPlatform.openSystemSettings).mockClear();
    await Promise.all([answerPermissionPrompt(store.db, p3!, true, { now: at(TODAY, 9) }), answerPermissionPrompt(store.db, p3!, true, { now: at(TODAY, 9) })]);
    expect(reminderPlatform.openSystemSettings).toHaveBeenCalledTimes(1);
    expect([(await readOptInPrompts(store.db)).count, await readPermissionPrompt(store.db, { now: at(TODAY, 9) })]).toEqual([3, null]);

    // System-dialog cooldown after accept+deny, never offer blocked ask-1, and schedule on grant
    await store.db.runAsync("DELETE FROM user_settings WHERE key = ?", [LOCAL_KEYS.optInPrompts]);
    expect(Boolean(await readPermissionPrompt(store.db, { now: at(TODAY, 9) }))).toBe(false);
    mockFake.permission = { status: "undetermined", canAskAgain: true };
    await answerPermissionPrompt(store.db, { number: 1, action: "request" }, true, { now: at(TODAY, 9) });
    expect([mockFake.permission.status, Boolean(await readPermissionPrompt(store.db, { now: at(addDays(TODAY, 1), 9) })), Boolean(await readPermissionPrompt(store.db, { now: at(addDays(TODAY, 2), 9) }))]).toEqual(["denied", false, true]);
    mockFake.permission = { status: "undetermined", canAskAgain: true };
    mockFake.requested = { status: "granted", canAskAgain: true };
    await seed(lastDays(5));
    await requestNotificationPermission(store.db, { now: at(TODAY, 3) });
    expect(mockFake.scheduled.length).toBeGreaterThan(0);
  });

  it("loads in-app banners (due, dismissed, cached copy pack, al-Kahf under card & Ramadan/Hijri offer)", async () => {
    mockFake.supportsScheduling = false;
    await seed(lastDays(5));
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 4), language: "en" })).toBeNull();
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 9), language: "en" })).toMatchObject({ kind: "reminder", type: "wird_reminder", route: "wird" });
    const evening = await loadReminderBanner(store.db, { now: at(TODAY, 21, 30), language: "en" });
    expect(evening).toMatchObject({ type: "streak_at_risk" });
    await dismissReminderBanner(store.db, evening!);
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 21, 40), language: "en" })).toBeNull();

    // Cached copy pack loaded on fresh page (D-10, D-38)
    await seed(lastDays(20));
    const text = JSON.stringify({ schema: 1, id: "test", review: { en: { reviewedBy: "Test", reviewedAt: "2026-11-01" }, ar: { reviewedBy: "Test", reviewedAt: "2026-11-01" } }, lines: [{ id: "wird-a", surface: "notification", family: "wird", en: "Sample drop for the test. Today: {{step}}.", ar: "قطرة تجريبية للاختبار. اليوم: {{step}}." }] });
    await putUserSetting(store.db, COPY_PACKS_CACHE_KEY, JSON.stringify({ checkedAt: at(TODAY, 1).toISOString(), attemptedAt: at(TODAY, 1).toISOString(), manifestVersion: 1, packs: [{ id: "test", sha256: sha256Hex(text), text }] }));
    await store.db.runAsync("DELETE FROM engagement_log");
    await storePick(store.db, { surface: "banner", date: TODAY, slot: "wird_reminder", key: "pack.test.wird-a", now: at(TODAY, 8) });
    setCopyPackLines([]);
    try {
      const b = await loadReminderBanner(store.db, { now: at(TODAY, 9), language: "en" });
      expect(b?.kind === "reminder" && b.body).toMatch(/^Sample drop for the test\. Today: /);
      expect(activeCopyPackLines().map((l) => l.key)).toEqual(["pack.test.wird-a"]);
    } finally {
      setCopyPackLines([]);
    }

    // Friday al-Kahf under streakCardShown
    const friday = addDays(TODAY, 1);
    await seed([TODAY]);
    await writeReminderPref(store.db, { kind: "type", type: "friday_kahf", value: true });
    expect(await loadReminderBanner(store.db, { now: at(friday, 21, 10), language: "en" })).toMatchObject({ type: "streak_at_risk" });
    expect(await loadReminderBanner(store.db, { now: at(friday, 21, 10), language: "en", streakCardShown: true })).toMatchObject({ kind: "reminder", type: "friday_kahf", route: "kahf" });

    // Ramadan time offer gating (GR1-01, GR2-01, D-32)
    const first = "2027-02-08";
    await seed(Array.from({ length: 10 }, (_, i) => addDays(first, -(i + 1))));
    expect(await loadReminderBanner(store.db, { now: at(first, 12), language: "en" })).not.toEqual(expect.objectContaining({ kind: "ramadan_offer" }));
    await saveRamadanPlan(store.db, { year: 1448, pages: 0 });
    expect(await loadReminderBanner(store.db, { now: at(first, 12), language: "en" })).toEqual({ kind: "ramadan_offer", hijriYear: 1448, localDate: first, textKey: "notifRamadanOffer" });
    await putUserSetting(store.db, "habit_ramadan_plan", JSON.stringify({ year: 1447, pages: 2 }));
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, 3), 12), language: "en" })).toMatchObject({ kind: "ramadan_offer", hijriYear: 1448, textKey: "notifRamadanOffer" });
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, 6), 12), language: "en" })).toMatchObject({ kind: "ramadan_offer", textKey: "notifRamadanOffer" });
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, 7), 12), language: "en" })).toMatchObject({ kind: "ramadan_offer", textKey: "notifRamadanOfferRest" });
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, 24), 12), language: "en" })).toMatchObject({ kind: "ramadan_offer", textKey: "notifRamadanOfferRest" });
    await putUserSetting(store.db, "habit_hijri_offset", "1");
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, -1), 12), language: "en" })).not.toEqual(expect.objectContaining({ kind: "ramadan_offer" }));
    await saveRamadanPlan(store.db, { year: 1448, pages: 0 });
    expect(await loadReminderBanner(store.db, { now: at(addDays(first, -1), 12), language: "en" })).toMatchObject({ kind: "ramadan_offer", hijriYear: 1448 });
  });

  it("tracks LS-1 start date (with/without permission, plan reset, upgrade, wird day), evening metric, Later bound & hifz surah facts", async () => {
    const startSince = () => rawSetting("notif_start_since");
    mockFake.permission = { status: "denied", canAskAgain: false };
    await replan(at(TODAY, 3));
    expect(startSince()).toBe(JSON.stringify({ since: TODAY }));
    await replan(at(addDays(TODAY, 1), 3));
    expect(startSince()).toBe(JSON.stringify({ since: TODAY }));
    const d31 = await loadReminderContext(store.db, { now: at(addDays(TODAY, 30), 3), language: "en" });
    expect([d31.input.startSince, planNotifications(d31.input).slots.filter((s) => s.type === "wird_reminder" || s.type === "quiet_notice")]).toEqual([TODAY, []]);

    // Resets LS-1 on first saved plan
    const saved = addDays(TODAY, 35);
    await writeHifzPlan(store.db, DEFAULT_HIFZ_PLAN);
    mockFake.permission = { status: "granted", canAskAgain: true };
    await replan(at(saved, 3));
    await replan(at(addDays(saved, 1), 3));
    expect(startSince()).toBe(JSON.stringify({ since: saved, plan: true }));
    const afterPlan = await loadReminderContext(store.db, { now: at(saved, 3), language: "en" });
    expect(planNotifications(afterPlan.input).slots.filter((s) => s.type === "wird_reminder").map((s) => s.localDate)).toEqual(Array.from({ length: 7 }, (_, i) => addDays(saved, i)));

    // Upgraded install reads first log row
    await store.db.runAsync("DELETE FROM user_settings");
    await store.db.runAsync("DELETE FROM notification_log");
    await addLogRow("old-1", "wird_reminder", at(addDays(TODAY, -40), 5, 20), at(addDays(TODAY, -40), 5, 20));
    const upg = await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });
    expect([upg.input.startSince, planNotifications(upg.input).slots.filter((s) => s.type === "wird_reminder")]).toEqual([addDays(TODAY, -40), []]);
  });

  it("logs evening metric once, hides Later near sleep time, omits startSince with wird days, and resolves hifz surah facts (WP-09, NOT-14)", async () => {
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    await replan(at(TODAY, 4));
    expect(rawSetting("notif_start_since")).toBeNull();
    expect(store.sql.prepare("SELECT local_date, key, data FROM engagement_log WHERE kind = 'evening'").all()).toEqual([
      { local_date: TODAY, key: "firstWeek", data: JSON.stringify({ kind: "firstWeek", stakeClass: "none", linked: false }) },
    ]);
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 1300 } });
    await replan(at(TODAY, 4));
    expect(findSlot("wird_reminder")!.request.remindLaterAction).toBe(false);

    // Hifz cards in surah named by reminder copy (NOT-14)
    const old = "2026-01-01T00:00:00.000Z";
    store.sql.prepare("INSERT OR REPLACE INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (?, ?, ?, 286, 'Medinan')").run(2, "سورة البقرة", "The Cow");
    store.sql.prepare("INSERT OR REPLACE INTO surahs (number, name_arabic, name_english, ayah_count, revelation_type) VALUES (?, ?, ?, 200, 'Medinan')").run(3, "سورة آل عمران", "The Family of Imran");
    const ins = store.sql.prepare(`INSERT INTO study_cards (id, deck_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state, last_review, created_at, updated_at, deleted_at) VALUES (?, ?, ?, 1, 5, 0, 0, 0, 1, 0, 1, NULL, ?, ?, NULL)`);
    await setSetting("hifz_plan", JSON.stringify({ ...DEFAULT_HIFZ_PLAN, unit: "ayah" }));
    for (let l = 1; l <= 320; l += 1) ins.run(`chunk:madani15:${l}:1-4`, "hifz-sabaq", old, old, old);
    ins.run("2:255", "default-retention", at(addDays(TODAY, -1), 8).toISOString(), old, old);
    expect((await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" })).input.facts(TODAY)).toEqual({ surah: 2 });

    store.sql.exec("DELETE FROM study_cards");
    await setSetting("hifz_plan", JSON.stringify({ ...DEFAULT_HIFZ_PLAN, unit: "page" }));
    ins.run("2:255", "default-retention", at(addDays(TODAY, -2), 8).toISOString(), old, old);
    ins.run("word:3:7:2", "meanings", at(addDays(TODAY, -1), 8).toISOString(), old, old);
    expect((await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" })).input.facts(TODAY)).toEqual({ surah: 3 });

    store.sql.exec("DELETE FROM study_cards");
    store.sql.exec("INSERT INTO mutashabihat_groups (id, kind, cue, source, sort_order) VALUES ('g', 'similar', 'cue', 'test', 0)");
    store.sql.exec("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah, surah_name_ar) VALUES ('g', 1, 3, 7, 'آل عمران')");
    ins.run("mutashabihat:g:1", "default-mutashabihat", at(addDays(TODAY, -1), 8).toISOString(), old, old);
    expect((await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" })).input.facts(TODAY)).toEqual({});
    store.sql.exec("INSERT INTO mutashabihat_refs (group_id, sort_order, surah, ayah) VALUES ('g', 2, 2, 1)");
    for (const id of ["3:7", "2:1"]) { ins.run(id, "default-retention", old, old, old); store.sql.prepare("UPDATE study_cards SET reps = 1 WHERE id = ?").run(id); }
    expect((await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" })).input.facts(TODAY)).toEqual({ surah: 3 });
  });
});

// ─── Second sitting (REMIND-07) & line memory (3.9, WP-10) ───────────────────

describe("second sitting (REMIND-07), line memory (WP-10) & preview (B3-FIX)", () => {
  const REVIEW = { kind: "clock", minutes: 1140 } as const;
  const setRevLeft = (left: boolean) => jest.mocked(loadReviewLeft).mockResolvedValue({ hasPlan: true, left });

  it("syncs reviewAnchor, schedules/dismisses review reminder, handles banners, calendar export & session-end helper", async () => {
    setRevLeft(true);
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: REVIEW });
    expect((await readReminderPrefs(store.db)).reviewAnchor).toEqual(REVIEW);
    expect(JSON.parse(String(rawSetting(REVIEW_ANCHOR_KEY)))).toEqual(REVIEW);
    expect(Number(store.sql.prepare("SELECT COUNT(*) AS c FROM sync_queue WHERE row_id = ?").get(REVIEW_ANCHOR_KEY)?.c)).toBeGreaterThan(0);

    await seed([...lastDays(5), TODAY]);
    await replan(at(TODAY, 9));
    const rev = findSlot("review_reminder")!;
    expect([rev.data.at, rev.data.route, rev.request.remindLaterAction, rev.request.title]).toEqual([at(TODAY, 19).getTime(), "wird", false, "Second sitting"]);
    osFires(at(TODAY, 19, 5));
    mockFake.presented = [{ osId: rev.osId, data: rev.data }];
    await replan(at(TODAY, 19, 5));
    expect(mockFake.presented.map((i) => i.data.type)).toEqual(["review_reminder"]);
    setRevLeft(false);
    await replan(at(TODAY, 19, 30));
    expect(mockFake.dismissed).toEqual([rev.osId]);

    // Calendar export & loadReviewSittingAhead
    setRevLeft(true);
    await exportWirdCalendar(store.db, { now: at(TODAY, 9), language: "en" });
    const both = jest.mocked(saveCalendarFile).mock.calls.at(-1)![1];
    for (const s of ["UID:daily-wird@hafizquran.app", "UID:daily-review@hafizquran.app", `DTSTART:${TODAY.replace(/-/g, "")}T190000`, "SUMMARY:Review sitting (Hafiz)"]) expect(both).toContain(s);
    expect(await loadReviewSittingAhead(store.db, { now: at(TODAY, 9) })).toEqual(REVIEW);
    expect(await loadReviewSittingAhead(store.db, { now: at(TODAY, 19, 30) })).toBeNull();
    setRevLeft(false);
    expect(await loadReviewSittingAhead(store.db, { now: at(TODAY, 9) })).toBeNull();
    setRevLeft(true);
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: null });
    expect([rawSetting(REVIEW_ANCHOR_KEY), (await readReminderPrefs(store.db)).reviewAnchor, rawSetting("notif_pref_review_reminder"), await loadReviewSittingAhead(store.db, { now: at(TODAY, 9) })]).toEqual(["off", null, null, null]);
    await exportWirdCalendar(store.db, { now: at(TODAY, 9), language: "en" });
    const one = jest.mocked(saveCalendarFile).mock.calls.at(-1)![1];
    expect(one.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(one).not.toContain("daily-review@hafizquran.app");
  });

  it.each(["excused", "paused", "second sitting off", "reminders off"] as const)("clears shown review reminder when %s", async (change) => {
    setRevLeft(true);
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: REVIEW });
    await seed(lastDays(5));
    if (change === "excused") await excuseDay(TODAY);
    else if (change === "paused") await putUserSetting(store.db, "habit_pause", JSON.stringify({ start: TODAY, end: addDays(TODAY, 3) }));
    else if (change === "second sitting off") await writeReminderPref(store.db, { kind: "reviewAnchor", value: null });
    else await writeReminderPref(store.db, { kind: "enabled", value: false });
    mockFake.presented = [{ osId: "shown-review", data: { source: "hafiz-reminder", logId: "sr", type: "review_reminder", localDate: TODAY, route: "wird", at: at(TODAY, 19).getTime(), contentKey: "sr" } }];
    await replan(at(TODAY, 19, 10));
    expect(mockFake.dismissed).toEqual(["shown-review"]);
  });

  it("shows review banner after minimum (incl. 1-day & earn-back) and hides on excused/paused/no-plan/review-done", async () => {
    mockFake.supportsScheduling = false;
    setRevLeft(true);
    await writeReminderPref(store.db, { kind: "reviewAnchor", value: REVIEW });
    await seed(lastDays(1));
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).toMatchObject({ type: "wird_reminder" });
    await seed([TODAY]);
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 18), language: "en" })).toBeNull();
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).toMatchObject({ kind: "reminder", type: "review_reminder", route: "wird", title: "Second sitting" });
    setRevLeft(false);
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 40), language: "en" })).toBeNull();

    setRevLeft(true);
    await store.db.runAsync("DELETE FROM habit_days");
    for (let o = -3; o > -13; o -= 1) await excuseDay(addDays(TODAY, o), "illness");
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).not.toEqual(expect.objectContaining({ type: "review_reminder" }));
    await seed([TODAY]);
    expect(projectHabit((await loadReminderContext(store.db, { now: at(TODAY, 19, 30), language: "en" })).input, TODAY, at(TODAY, 19, 30)).snapshot.headline.kind).toBe("earn_back");
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).toMatchObject({ type: "review_reminder" });

    for (const state of ["excused", "paused", "no plan"] as const) {
      await store.db.runAsync("DELETE FROM habit_days");
      await store.db.runAsync("DELETE FROM user_settings WHERE key = 'habit_pause'");
      setRevLeft(true);
      await seed(state === "excused" ? lastDays(5) : [...lastDays(5), TODAY]);
      if (state === "excused") await excuseDay(TODAY);
      else if (state === "paused") await putUserSetting(store.db, "habit_pause", JSON.stringify({ start: TODAY, end: addDays(TODAY, 3) }));
      else jest.mocked(loadReviewLeft).mockResolvedValue({ hasPlan: false, left: false });
      expect(await loadReminderBanner(store.db, { now: at(TODAY, 19, 30), language: "en" })).not.toEqual(expect.objectContaining({ type: "review_reminder" }));
    }
  });

  it("logs picks/language/pool, preserves salt-independent picks, counts per-language stats, and previews imminent/held alarms", async () => {
    const picks = (surface: string) => store.sql.prepare("SELECT local_date, slot, key, data FROM engagement_log WHERE kind = 'pick' AND surface = ? ORDER BY local_date, slot").all(surface) as { local_date: string; slot: string; key: string; data: string }[];
    await seed(lastDays(5));

    // Preview/load never mints salt; reschedule does once.
    const planned = (await previewReminders(store.db, { now: at(TODAY, 3), language: "en" })).next!;
    await loadReminderContext(store.db, { now: at(TODAY, 3), language: "en" });
    expect(rawSetting("device_line_salt")).toBeNull();

    // Preview names imminent & held-late alarms (B3-FIX H5, B)
    const pNow = new Date(planned.at.getTime() - 15 * 60_000);
    const soon = pNow.getTime() + 60_000, late = pNow.getTime() - 60_000;
    mockFake.scheduled.push({ osId: "old", data: { source: "hafiz-reminder", logId: "old", type: planned.type, localDate: planned.localDate, route: planned.route, at: soon, contentKey: "old" }, request: {} as ReminderRequest });
    const retained = await previewReminders(store.db, { now: pNow, language: "en" });
    expect(retained.next?.at.getTime()).toBe(soon);
    expect(retained.learnedAnchorAt?.getTime()).toBe(soon);
    mockFake.scheduled[0] = { ...mockFake.scheduled[0], data: { ...mockFake.scheduled[0].data, at: pNow.getTime() + 3 * 60_000 } };
    expect((await previewReminders(store.db, { now: pNow, language: "en" })).next?.at.getTime()).toBe(planned.at.getTime());
    mockFake.scheduled[0] = { ...mockFake.scheduled[0], data: { ...mockFake.scheduled[0].data, at: late } };
    expect((await previewReminders(store.db, { now: pNow, language: "en" })).next?.at.getTime()).toBe(late);
    mockFake.scheduled = [];

    // Schedule in Arabic -> logs language/pool/surface & notification picks
    await replan(at(TODAY, 3), "ar");
    const salt = rawSetting("device_line_salt");
    expect(String(salt)).toMatch(/.+/);
    const rows = store.sql.prepare("SELECT type, template_id, local_date, scheduled_for, language, pool, surface FROM notification_log").all() as Record<string, string>[];
    expect(rows.length).toBe(mockFake.scheduled.length);
    for (const r of rows) expect(r).toMatchObject({ language: "ar", pool: r.type === "quiet_notice" ? "plain" : "zayt", surface: "notification" });
    const stored = picks("notification");
    expect(stored.map((p) => `${p.local_date} ${p.slot} ${p.key}`).sort()).toEqual(rows.map((r) => `${r.local_date} ${r.type} ${r.template_id}`).sort());
    for (const p of stored) expect(JSON.parse(p.data)).toEqual({ shownAt: rows.find((r) => r.local_date === p.local_date && r.type === p.slot)!.scheduled_for });

    // Salt change keeps bodies from stored picks
    const bodies = () => mockFake.scheduled.map((i) => `${i.data.localDate} ${i.data.type} ${i.request.body}`).sort();
    const before = bodies();
    mockFake.scheduled = [];
    await store.db.runAsync("DELETE FROM notification_log");
    await store.db.runAsync("UPDATE user_settings SET value = 'another-salt' WHERE key = 'device_line_salt'");
    await replan(at(TODAY, 3, 20), "ar");
    expect(bodies()).toEqual(before);

    // Per-language templateStats from settled rows & cross-language lineHistory
    await store.db.runAsync("DELETE FROM notification_log");
    await store.db.runAsync("DELETE FROM engagement_log");
    const addStat = (id: string, tpl: string, dAgo: number, lang: string | null, conv: number) =>
      store.db.runAsync(`INSERT INTO notification_log (id, type, template_id, local_date, scheduled_for, os_id, delivered_at, opened_at, converted, cancelled_at, language, pool, surface) VALUES (?, 'wird_reminder', ?, ?, ?, NULL, ?, NULL, ?, NULL, ?, 'zayt', 'notification')`, [id, tpl, addDays(TODAY, -dAgo), at(addDays(TODAY, -dAgo), 5).toISOString(), at(addDays(TODAY, -dAgo), 5).toISOString(), conv, lang]);
    await addStat("en-1", "notifTWirdZ3", 3, "en", 1);
    await addStat("en-2", "notifTWirdZ3", 4, "en", 0);
    await addStat("old-1", "notifTWirdZ3", 5, null, 1);
    await addStat("ar-1", "notifTWirdZ3", 6, "ar", 1);
    await addStat("ar-2", "notifTWirdZ13", 7, "ar", 1);
    await addStat("open-1", "notifTWirdZ3", 0, "en", 0);
    const { input } = await loadReminderContext(store.db, { now: at(TODAY, 6), language: "en" });
    expect(Object.fromEntries(input.templateStats ?? [])).toEqual({ notifTWirdZ3: { sends: 3, starts: 2 } });
    expect(input.lineHistory?.map((u) => u.templateId).sort()).toEqual(["notifTWirdZ13", "notifTWirdZ3", "notifTWirdZ3", "notifTWirdZ3", "notifTWirdZ3", "notifTWirdZ3"].sort());

    // Banner keeps its own pick independent of notifications
    mockFake.supportsScheduling = false;
    const b1 = await loadReminderBanner(store.db, { now: at(TODAY, 9), language: "en" });
    expect(picks("banner")).toEqual([expect.objectContaining({ local_date: TODAY, slot: "wird_reminder" })]);
    await store.db.runAsync("UPDATE user_settings SET value = 'third-salt' WHERE key = 'device_line_salt'");
    expect(await loadReminderBanner(store.db, { now: at(TODAY, 11), language: "en" })).toEqual(b1);
    expect(picks("notification")).toEqual([]);
  });
});

// ─── Native Later receiver (2.8.1, D-40) & cheer on reminders (3.17) ─────────

function nativeLaterTap(now: Date, source: "notification" | "widget", from?: ScheduledReminder): string | null {
  type Choice = { at: number; title: string; body: string; templateId: string; key: string; prayer: string | null; largeIcon: string | null; publicTitle: string | null; drops: string[] };
  type Offer = { date: string; from: number; until: number; fingerprint: string; language: string; gateMs: number; makeUp: { until: number; latest: number } | null; lockHidden: boolean; points: Choice[]; fallback: (Omit<Choice, "at" | "key" | "prayer"> & { marks: { at: number; key: string }[] }) | null };
  if (!mockLater.offer) return null;
  const offer = JSON.parse(mockLater.offer) as Offer;
  const ms = now.getTime();
  if (ms < offer.from || ms >= offer.until || mockLater.usedDay === offer.from) return null;
  if (from && from.data.localDate !== offer.date) return null;
  const limit = offer.makeUp && ms < offer.makeUp.until ? offer.makeUp.latest : Infinity;
  const point = offer.points.find((i) => i.at > ms && i.at <= limit);
  const marks = offer.fallback?.marks ?? [];
  let mark = point ? null : marks.find((i) => i.at >= ms + 2 * 3_600_000);
  if (!point && limit !== Infinity && (!mark || mark.at > limit)) {
    const last = marks.filter((i) => i.at <= limit).at(-1);
    mark = last && last.at >= ms + 30 * 60_000 ? last : undefined;
  }
  const choice: Choice | null = point ?? (mark && offer.fallback ? { ...offer.fallback, at: mark.at, key: mark.key, prayer: null } : null);
  if (!choice) return null;
  const osId = `native-${mockFake.nextId++}`;
  const logId = `native-log-${osId}`;
  const data: ReminderData = {
    source: "hafiz-reminder", logId, type: "remind_later", localDate: offer.date, route: "wird", at: choice.at, contentKey: choice.key,
    ...(choice.largeIcon ? { largeIcon: choice.largeIcon } : {}),
    ...(choice.publicTitle ? { sensitive: true, publicTitle: choice.publicTitle } : {}),
    ...(offer.lockHidden ? { lockHidden: true } : {}),
  };
  mockFake.scheduled = mockFake.scheduled.filter((i) => !choice.drops.includes(i.osId));
  mockFake.scheduled.push({ osId, data, request: { title: choice.title, body: choice.body, data, remindLaterAction: false, badge: false, channel: "wird" } });
  if (from) mockFake.presented = mockFake.presented.filter((i) => i.osId !== from.osId);
  mockLater.usedDay = offer.from;
  const gate = `wird:${offer.date}`;
  mockLater.gates.set(gate, Math.max(mockLater.gates.get(gate) ?? 0, choice.at + offer.gateMs));
  mockLater.log.push({ logId, osId, at: choice.at, date: offer.date, templateId: choice.templateId, fingerprint: offer.fingerprint, ...(choice.prayer ? { prayer: choice.prayer } : {}), language: offer.language, source, tappedAt: ms, ...(from ? { fromLogId: from.data.logId, postedAt: from.data.at + 60_000 } : {}), drops: choice.drops });
  return osId;
}

describe("native Later (2.8.1, D-40) & cheers on reminders (3.17)", () => {
  beforeEach(() => { mockLater.supported = true; });
  const eveningToday = () => findSlot("streak_at_risk");

  it("reconciles notification Later, caps evening without restore/delivery noise, logs posted_at & clears on disable", async () => {
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    const morning = findSlot("wird_reminder")!;
    const evening = eveningToday()!;
    expect([morning.request.remindLaterAction, evening.request.remindLaterAction]).toEqual([true, false]);
    osFires(at(TODAY, 5, 21));
    mockFake.presented = [{ osId: morning.osId, data: morning.data }];
    await replan(at(TODAY, 5, 25));

    const osId = nativeLaterTap(at(TODAY, 5, 30), "notification", morning)!;
    expect(mockFake.scheduled.find((i) => i.osId === osId)?.data.at).toBe(at(TODAY, 7, 30).getTime());
    expect([eveningToday(), mockLater.gates.get(`wird:${TODAY}`), nativeLaterTap(at(TODAY, 5, 40), "widget")]).toEqual([undefined, at(TODAY, 8).getTime(), null]);

    await replan(at(TODAY, 5, 45));
    expect(mockFake.scheduled.filter((i) => i.data.type === "remind_later").map((i) => i.osId)).toEqual([osId]);
    expect(logCount(`id = 'native-log-${osId}' AND type = 'remind_later' AND os_id = '${osId}'`)).toBe(1);
    expect(storedSetting(LOCAL_KEYS.remindLater)).toMatchObject({ at: at(TODAY, 7, 30).toISOString(), local_date: TODAY });
    expect([mockLater.log, eveningToday(), restoredCount(), logCount(`id = '${evening.data.logId}'`)]).toEqual([[], undefined, 0, 0]);
    expect(JSON.parse(mockLater.offer!)).toMatchObject({ points: [], fallback: null, waiting: { at: at(TODAY, 7, 30).getTime(), label: "Later: 7:30\u00A0AM" } });
    expect(store.sql.prepare("SELECT posted_at FROM notification_log WHERE id = ?").get(morning.data.logId)?.posted_at).toBe(new Date(morning.data.at + 60_000).toISOString());

    await writeReminderPref(store.db, { kind: "enabled", value: false });
    await replan(at(TODAY, 5, 50));
    expect(mockLater.offer).toBeNull();
  });

  it("handles dropped-past-time, duplicate widget ack, Later-off gate reset, done-day/pause coverage, repost & unscheduled recovery", async () => {
    await seed(lastDays(5));
    await replan(at(TODAY, 3));
    const eve = eveningToday()!;
    expect(nativeLaterTap(at(TODAY, 9), "widget")).not.toBeNull();
    const dup = { ...mockLater.log[0] };
    const reopen = new Date(eve.data.at + 30 * 60_000);
    osFires(reopen);
    await replan(reopen);
    mockLater.log = [dup];
    await replan(new Date(reopen.getTime() + 60_000));
    expect(logCount(`id = '${eve.data.logId}' AND delivered_at IS NOT NULL`)).toBe(0);
    expect(store.sql.prepare("SELECT key, data FROM engagement_log WHERE kind = 'widget'").all()).toEqual([{ key: "later", data: JSON.stringify({ at: at(TODAY, 11).getTime() }) }]);

    // Later turned off clears gate/waiting and restores evening
    const d1 = addDays(TODAY, 1);
    mockLater.usedDay = 0;
    await seed([TODAY]);
    await replan(at(d1, 3));
    const eve1 = findSlot("streak_at_risk", d1)!;
    osFires(at(d1, 5, 21));
    const tap = new Date(eve1.data.at - 100 * 60_000);
    const id1 = nativeLaterTap(tap, "widget")!;
    const lat1 = mockFake.scheduled.find((i) => i.osId === id1)!;
    expect(lat1.data.at).toBeGreaterThan(eve1.data.at);
    await replan(new Date(tap.getTime() + 5 * 60_000));
    expect(mockLater.gates.get(`wird:${d1}`)).toBe(lat1.data.at + 30 * 60_000);
    await writeReminderPref(store.db, { kind: "type", type: "remind_later", value: false });
    await replan(new Date(tap.getTime() + 10 * 60_000));
    expect(mockFake.scheduled.some((i) => i.osId === id1)).toBe(false);
    const again = findSlot("streak_at_risk", d1)!;
    expect(mockLater.gates.get(again.data.gate!) ?? 0).toBeLessThanOrEqual(again.data.at);
    expect(JSON.parse(mockLater.offer!).waiting).toBeNull();

    // Done-day & make-up coverage, same-day pause end, lockHidden on receiver
    await writeReminderPref(store.db, { kind: "type", type: "remind_later", value: true });
    await putUserSetting(store.db, LOCAL_KEYS.lockText, "true");
    const d2 = addDays(TODAY, 2);
    mockLater.usedDay = 0;
    await seed([d1]);
    await replan(at(d2, 9));
    expect(JSON.parse(mockLater.offer!).lockHidden).toBe(true);
    const id2 = nativeLaterTap(at(d2, 9, 5), "widget")!;
    expect(mockFake.scheduled.find((i) => i.osId === id2)?.data.lockHidden).toBe(true);
    await seed([d2]);
    await replan(at(d2, 10));
    expect(mockFake.scheduled.some((i) => i.osId === id2)).toBe(false);
    expect([JSON.parse(mockLater.offer!).waiting, mockLater.gates.has(`wird:${d2}`)]).toEqual([null, false]);
    const midnight3 = at(addDays(TODAY, 3), 0).getTime();
    expect(mockLater.coverage).toEqual({ date: d2, until: midnight3, allowMakeUp: false });
  });

  it("handles make-up day coverage, same-day pause end, and repost preserving first posted_at", async () => {
    const d1 = addDays(TODAY, 1);
    await seed([...lastDays(5, -2), TODAY]);
    await replan(at(TODAY, 9));
    expect(mockLater.coverage).toEqual({ date: TODAY, until: at(d1, 0).getTime(), allowMakeUp: true });

    await store.db.runAsync("DELETE FROM habit_days");
    await store.db.runAsync("DELETE FROM notification_log");
    mockFake.scheduled = [];
    await seed(lastDays(5));
    await putUserSetting(store.db, "habit_pause", JSON.stringify({ start: TODAY, end: addDays(TODAY, 3) }));
    await replan(at(TODAY, 3));
    expect(mockLater.coverage?.until).toBe(at(d1, 0).getTime());
    await putUserSetting(store.db, "habit_pause", "null");
    await replan(at(TODAY, 3, 5));
    expect(mockLater.coverage).toEqual({ date: TODAY, until: 0, allowMakeUp: false });

    const am = findSlot("wird_reminder")!;
    expect(am.data.gate).toBe(`wird:${TODAY}`);
    expect(mockLater.gates.get(am.data.gate!) ?? 0).toBeLessThanOrEqual(am.data.at);
    const firstPost = am.data.at + 30_000;
    mockLater.log.push({ logId: "note-1", kind: "posted", fromLogId: am.data.logId, postedAt: firstPost });
    osFires(at(TODAY, 21, 31));
    mockFake.presented = [{ osId: am.osId, data: am.data, postedAt: at(TODAY, 21, 30).getTime() }];
    await replan(at(TODAY, 21, 35));
    expect(store.sql.prepare("SELECT posted_at FROM notification_log WHERE id = ?").get(am.data.logId)?.posted_at).toBe(new Date(firstPost).toISOString());
    expect(mockLater.log).toEqual([]);
  });

  it("handles closed-app Later around make-up cutoff, post-cutoff widget tap, and unscheduled receiver recovery", async () => {
    await seed(lastDays(5, -2));
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 690 } });
    await replan(at(TODAY, 3));
    const cutoff = at(TODAY, 12, 30).getTime();
    const mu = findSlot("makeup_window")!;
    expect([mu.data.at, mu.request.remindLaterAction, JSON.parse(mockLater.offer!).makeUp]).toEqual([at(TODAY, 11).getTime(), true, { until: cutoff, latest: cutoff - 30 * 60_000 }]);
    osFires(at(TODAY, 11));
    mockFake.presented = [{ osId: mu.osId, data: mu.data }];
    const id1 = nativeLaterTap(at(TODAY, 11, 5), "notification", mu)!;
    expect(mockFake.scheduled.find((i) => i.osId === id1)!.data.at).toBe(at(TODAY, 12).getTime());
    await replan(at(TODAY, 11, 10));
    expect(mockFake.scheduled.filter((i) => i.data.type === "remind_later").map((i) => i.osId)).toEqual([id1]);
    expect(mockFake.scheduled.every((i) => i.data.type !== "remind_later" || i.data.at < cutoff)).toBe(true);

    // Under 30 min before C-30 -> null; after cutoff -> +2h kept across replan despite pre-cutoff fingerprint
    await store.db.runAsync("DELETE FROM user_settings");
    await store.db.runAsync("DELETE FROM notification_log");
    mockFake.scheduled = [];
    mockLater.usedDay = 0;
    mockLater.gates.clear();
    mockLater.log = [];
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 690 } });
    await replan(at(TODAY, 11, 35));
    expect(nativeLaterTap(at(TODAY, 11, 35), "widget")).toBeNull();
    expect(JSON.parse(mockLater.offer!).fingerprint).toMatch(/make_up_open$/);
    const id2 = nativeLaterTap(at(TODAY, 13), "widget")!;
    expect(mockFake.scheduled.find((i) => i.osId === id2)?.data.at).toBe(at(TODAY, 15).getTime());
    await replan(at(TODAY, 14));
    expect(mockFake.scheduled.filter((i) => i.data.type === "remind_later").map((i) => i.osId)).toEqual([id2]);
    expect((storedSetting(LOCAL_KEYS.remindLater) as { fingerprint: string }).fingerprint).not.toMatch(/make_up_open$/);

    // Receiver logged Later but process died before scheduling
    await store.db.runAsync("DELETE FROM habit_days");
    await store.db.runAsync("DELETE FROM user_settings");
    await store.db.runAsync("DELETE FROM notification_log");
    mockFake.scheduled = [];
    mockLater.usedDay = 0;
    mockLater.gates.clear();
    mockLater.log = [];
    await seed(lastDays(5));
    await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 1090 } });
    await replan(at(TODAY, 17, 55));
    osFires(at(TODAY, 18, 11));
    const dropped = nativeLaterTap(at(TODAY, 18, 17), "widget");
    mockFake.scheduled = mockFake.scheduled.filter((i) => i.osId !== dropped);
    await replan(at(TODAY, 18, 35));
    expect(mockFake.scheduled.filter((i) => i.data.type === "remind_later").map((i) => i.data.at)).toEqual([at(TODAY, 20, 20).getTime()]);
  });

  it("places a cheer on one reminder and puts it on no later reminder once that one fires (3.17)", async () => {
    const { useAuthStore } = jest.requireActual("@/lib/auth/store") as typeof import("@/lib/auth/store");
    useAuthStore.setState({ user: { id: "user-a" } as never });
    try {
      await seed(lastDays(5));
      await writeReminderPref(store.db, { kind: "anchor", value: { kind: "clock", minutes: 600 } });
      await putUserSetting(store.db, "device_engagement_links", JSON.stringify({
        mode: "account", userId: "user-a", fetchedAt: at(TODAY, 8, 30).toISOString(),
        links: [{
          id: "00000000-0000-4000-8000-000000000001", kind: "buddy", role: "buddy", name: "Maryam", child: false,
          otherKeptToday: false, recitedToday: null, together: null, otherStreak: null, shareKept: true, shareTogether: true,
          cheersIn: [{ kind: "wave", localDate: TODAY, at: at(TODAY, 8).toISOString() }], cheersSent: [], createdAt: "2026-11-01T10:00:00.000Z",
        }],
      }));
      const carrying = () => mockFake.scheduled.filter((i) => i.data.localDate === TODAY && i.request.body.includes("Maryam"));
      await replan(at(TODAY, 9));
      expect(carrying()).toHaveLength(1);
      const first = carrying()[0].data.at;
      expect(mockFake.scheduled.some((i) => i.data.localDate === TODAY && i.data.at > first)).toBe(true);
      await replan(new Date(first + 60_000));
      expect(carrying().filter((i) => i.data.at > first + 60_000)).toEqual([]);
    } finally {
      useAuthStore.setState({ user: null });
    }
  });
});
