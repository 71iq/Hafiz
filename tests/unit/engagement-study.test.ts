/**
 * WP-23 study arms & summary upload (9.4-9.6), engagement/excuse privacy (P-02, D-29),
 * and child profile device-only sync isolation (D-27).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@supabase/supabase-js";
import { observeAuthSession } from "@/lib/auth/commands";
import { fullSync } from "@/lib/database/sync";
import { decodeSyncQueueEntry } from "@/lib/database/sync-payloads";
import { enqueueSync } from "@/lib/database/sync-queue";
import { isSyncableUserSetting, putUserSetting, writeUserSetting } from "@/lib/database/user-settings";
import {
  assignArm, choicesOn, parseStudyState, STUDY_CHOICES_KEY, STUDY_DAYS, STUDY_EXPERIMENTS,
  STUDY_KEY, STUDY_PENDING_KEY, studyArmsOn, SUMMARY_SENT_KEY, type StudyState,
} from "@/lib/engagement/experiments";
import { clearEngagementData, LINE_SALT_KEY, logEngagement, readEngagementLog, storePick } from "@/lib/engagement/log";
import { completeOnboarding } from "@/lib/engagement/onboarding";
import { datesToUpload, figuresOf, roundFigure, summaryArms, summaryNextDate } from "@/lib/engagement/report";
import { enrollInStudy, leaveStudy, loadSummaryPreview, newStudyToken, readStudyState, sendSummary, uploadStudyDays } from "@/lib/engagement/report-load";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { protectExcuseReasons, sharedReason } from "@/lib/habit/excuse-privacy";
import { mergeHabitDays } from "@/lib/habit/merge";
import {
  applyRemoteHabitDay, clearExcusedDay, habitDaySyncData, markExcusedDays,
  readExcusedDays, readHabitDayRow, readHabitDays,
} from "@/lib/habit/queries";
import {
  calmEveningsOn, DEVICE_KEY_ID_KEY, ENGAGEMENT_ADDRESS_KEY, ENGAGEMENT_LISTENER_KEY,
  HABIT_SETTING_KEYS, keepProfileOnDevice, LEGACY_PROFILE_KEY, parseHabitSettings,
  PROFILE_KEY, readHabitSettings, settleMonthCalendar, ZAYT_SOUNDS_KEY, ZAYT_TALKS_KEY,
} from "@/lib/habit/settings";
import { effectiveStatus, type HabitDayRow } from "@/lib/habit/types";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const OLD = "2026-01-01T00:00:00.000Z";
const NEW = "2099-02-01T00:00:00.000Z";

let mockSession: Session | null = null;
const mockRows = new Map<string, Record<string, unknown>[]>();
const mockUpserts: { table: string; row: Record<string, unknown> }[] = [];

class MockQuery {
  private since: string | null = null;
  constructor(private readonly table: string) {}
  select() { return this; }
  eq() { return this; }
  limit() { return this; }
  gt(_col: string, value: string) { this.since = value; return this; }
  order() { return this; }
  async range(start: number, end: number) {
    const rows = (mockRows.get(`${this.table}:${this.since === null ? "restore" : "incremental"}`) ?? []).map((r) => ({ user_id: USER_ID, synced_at: NEW, ...r }));
    return { data: rows.slice(start, end + 1), error: null };
  }
  async upsert(row: Record<string, unknown>) { mockUpserts.push({ table: this.table, row }); return { error: null }; }
  then<T>(onfulfilled?: (v: { data: unknown[]; error: null }) => T) { return Promise.resolve({ data: [] as unknown[], error: null }).then(onfulfilled); }
}

jest.mock("@/lib/auth/store", () => ({ useAuthStore: { getState: () => ({ user: mockSession?.user ?? null, session: mockSession }) } }));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabaseUrl: () => "https://api.example.invalid",
  supabaseAnonKey: () => "public-anon-key",
  supabase: { from: (table: string) => new MockQuery(table) },
}));
jest.mock("@/lib/app-update/build-info", () => ({ installedAppVersion: () => "1.0.25" }));
jest.mock("@/lib/achievements/queries", () => ({
  ...jest.requireActual<typeof import("@/lib/achievements/queries")>("@/lib/achievements/queries"),
  backfillAchievements: async () => 0,
}));

const TOKEN_A = "A".repeat(43);
const studyState = (token: string, extra: Partial<StudyState> = {}): StudyState => ({ token, enrolledOn: "2026-12-01", consent: 1, uploadedThrough: null, ...extra });
const tokens = Array.from({ length: 60 }, (_, i) => `${String(i).padStart(2, "0")}${"t".repeat(41)}`);

describe("WP-23 study arms, payload helpers & device summary/study flow", () => {
  type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown>; credentials?: string };
  const calls: Call[] = [];
  let reply: (call: Call) => { status: number; body: unknown } | "offline" = () => ({ status: 200, body: { ok: true } });
  const origFetch = global.fetch;

  beforeEach(() => {
    calls.length = 0;
    reply = () => ({ status: 200, body: { ok: true } });
    global.fetch = jest.fn(async (url: string, init: { headers: Record<string, string>; body: string; credentials?: string }) => {
      const call = { url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown>, credentials: init.credentials };
      calls.push(call);
      const ans = reply(call);
      if (ans === "offline") throw new TypeError("Network request failed");
      return new Response(JSON.stringify(ans.body), { status: ans.status });
    }) as unknown as typeof fetch;
  });
  afterEach(() => { global.fetch = origFetch; });

  it("assigns deterministic arms, switches after 2/4/6 weeks, narrows choices only, and validates payloads/tokens", () => {
    for (const e of STUDY_EXPERIMENTS) expect(assignArm(e, TOKEN_A, "2026-12-30")).toBe(assignArm(e, TOKEN_A, "2026-12-30"));
    expect([...new Set(tokens.map((t) => studyArmsOn(studyState(t), "2026-12-01")!.switchWeek))].sort()).toEqual([2, 4, 6]);
    for (const t of tokens.slice(0, 12)) {
      const arms = studyArmsOn(studyState(t), "2026-12-01")!;
      expect(arms).toMatchObject({ phase: "baseline", voice: null, expressive: null, sounds: null });
      const lastBase = addDays("2026-12-01", arms.switchWeek * 7 - 1);
      expect(studyArmsOn(studyState(t), lastBase)!.phase).toBe("baseline");
      const first = studyArmsOn(studyState(t), addDays(lastBase, 1))!;
      expect(first.phase).toBe("v4");
      expect(["zayt", "plain"]).toContain(first.voice);
    }
    const wk2 = tokens.find((c) => studyArmsOn(studyState(c), "2026-12-01")!.switchWeek === 2)!;
    const v4Dates = Array.from({ length: 40 }, (_, i) => addDays("2026-12-15", i));
    const v4Arms = v4Dates.map((d) => studyArmsOn(studyState(wk2), d)!);
    expect([new Set(v4Arms.map((a) => a.voice)).size, new Set(v4Arms.map((a) => a.expressive)), new Set(v4Arms.map((a) => a.sounds))]).toEqual([1, new Set(["on", "off"]), new Set(["on", "off"])]);

    expect(studyArmsOn(studyState(TOKEN_A), "2026-11-30")).toBeNull();
    expect(studyArmsOn(studyState(TOKEN_A), addDays("2026-12-01", STUDY_DAYS - 1))).not.toBeNull();
    expect([studyArmsOn(studyState(TOKEN_A), addDays("2026-12-01", STUDY_DAYS)), studyArmsOn(studyState(TOKEN_A, { leaving: true }), "2026-12-05"), studyArmsOn(null, "2026-12-05")]).toEqual([null, null, null]);

    const allOn = { calmEvenings: false, zaytTalks: true, zaytSounds: true };
    const allOff = { calmEvenings: true, zaytTalks: false, zaytSounds: false };
    expect(choicesOn(allOn, studyState(TOKEN_A), "2026-12-01")).toEqual(allOff);
    for (const t of tokens) for (const d of ["2026-12-01", "2026-12-20", "2027-01-20", "2027-02-21"]) expect(choicesOn(allOff, studyState(t), d)).toEqual(allOff);
    expect(choicesOn(allOn, null, "2026-12-01")).toEqual(allOn);

    const settings = parseHabitSettings(new Map([[STUDY_KEY, JSON.stringify(studyState(wk2))]]), null, new Date(2026, 11, 3, 12));
    expect(settings).toMatchObject({ calmEvenings: true, zaytTalks: false, zaytSounds: false, ownChoices: allOn });
    const calm = calmEveningsOn(settings);
    expect(calm("2026-12-03")).toBe(true);
    const v4_30 = Array.from({ length: 30 }, (_, i) => addDays("2026-12-15", i));
    expect(v4_30.map(calm)).toEqual(v4_30.map((d) => studyArmsOn(studyState(wk2), d)!.expressive === "off"));
    expect(parseHabitSettings(new Map([[ZAYT_TALKS_KEY, "false"]]), null, new Date(2026, 11, 3, 12))).toMatchObject({ calmEvenings: false, zaytTalks: false, zaytSounds: true, study: null });
    expect([isSyncableUserSetting(STUDY_KEY), isSyncableUserSetting(SUMMARY_SENT_KEY), parseStudyState("{bad"), parseStudyState(JSON.stringify({ ...studyState(TOKEN_A), token: "short" }))]).toEqual([false, false, null, null]);

    expect([3, 20, 22, 23, 104].map((v) => roundFigure(v, "summary"))).toEqual([3, 20, 20, 25, 105]);
    expect([roundFigure(0.12345, "summary"), roundFigure(23, "study"), roundFigure(0.12345, "study")]).toEqual([0.12, 23, 0.123]);
    expect(figuresOf({ a: 1, b: "text", c: [1], "d e": 2, f: { g: true, h: null } }, "study")).toEqual({ a: 1, f: { g: true, h: null } });

    const last = addDays("2026-12-01", STUDY_DAYS - 1);
    expect([
      datesToUpload(studyState(TOKEN_A), "2026-12-04"), datesToUpload(studyState(TOKEN_A), "2026-12-05"),
      datesToUpload(studyState(TOKEN_A), "2026-12-07"), datesToUpload(studyState(TOKEN_A, { uploadedThrough: "2026-12-03" }), "2026-12-07"),
      datesToUpload(studyState(TOKEN_A), "2027-01-30").length,
      datesToUpload(studyState(TOKEN_A, { uploadedThrough: addDays(last, -1) }), "2027-06-01"),
      datesToUpload(studyState(TOKEN_A, { leaving: true }), "2026-12-04"),
    ]).toEqual([[], ["2026-12-01"], ["2026-12-01", "2026-12-02", "2026-12-03"], [], 14, [last], []]);
    expect([summaryNextDate(null, "2026-12-04"), summaryNextDate("2026-12-04", "2027-01-02"), summaryNextDate("2026-12-04", "2027-01-03")]).toEqual([null, "2027-01-03", null]);
    const days = [{ localDate: "2026-12-01", status: "done" as const, fullMet: false }, { localDate: "2026-12-02", status: "excused" as const, fullMet: false }];
    expect([summaryArms(null, days, "2026-12-04"), summaryArms(studyState(TOKEN_A), days, "2026-12-04")]).toEqual([[], [{ experiment: "phase", arm: "baseline", days: 3, kept: 1 }]]);

    const fromBytes = newStudyToken({ crypto: { getRandomValues: (b) => b.fill(0xfb) } })!;
    expect(fromBytes).toBe(Buffer.alloc(32, 0xfb).toString("base64url"));
    expect(Buffer.from(fromBytes, "base64url")).toEqual(Buffer.alloc(32, 0xfb));
    let next = 0;
    const uuids = ["0123abcd-ef01-4234-9567-89abcdef0123", "456789ab-cdef-4012-a345-6789abcdef01", "fedcba98-7654-4321-bfed-cba987654321"];
    const fromUuids = newStudyToken({ expo: { uuidv4: () => uuids[next++]! } })!;
    expect(Buffer.from(fromUuids, "base64url").toString("hex")).toBe(("0123abcdef01" + "234" + "56789abcdef0123" + "456789abcdef" + "012" + "3456789abcdef01" + "fedcba987654").slice(0, 64));
    expect(fromUuids).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect([newStudyToken({ expo: { uuidv4: () => "not-a-uuid" } }), newStudyToken({})]).toEqual([null, null]);
  });

  describe("on-device summary & study persistence", () => {
    let store: OutboxDatabase;
    const NOW = new Date(2026, 11, 4, 12, 0, 0);
    const SECRETS = { salt: "salt-9f8e7d6c5b4a", keyId: "11111111-2222-4333-8444-555555555555", listener: "Umm Khalid", reason: "illness", zone: "Asia/Riyadh" };
    const leaks = (text: string) => Object.values(SECRETS).filter((s) => text.includes(s));

    beforeEach(async () => {
      store = await openOutboxDatabase();
      await putUserSetting(store.db, LINE_SALT_KEY, SECRETS.salt);
      await putUserSetting(store.db, DEVICE_KEY_ID_KEY, SECRETS.keyId);
      await putUserSetting(store.db, ENGAGEMENT_LISTENER_KEY, SECRETS.listener);
      for (const [date, status] of [["2026-11-29", "done"], ["2026-11-30", "excused"], ["2026-12-01", "done"], ["2026-12-02", "made_up"]] as const) {
        await store.db.runAsync(
          `INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, minimum_met, tz, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
          [date, status, status === "excused" ? null : status, status === "excused" ? "other" : null, status === "excused" ? NOW.toISOString() : null, SECRETS.zone, NOW.toISOString(), NOW.toISOString()],
        );
      }
      await store.db.runAsync("INSERT INTO excuse_detail (local_date, reason, updated_at) VALUES (?, ?, ?)", ["2026-11-30", SECRETS.reason, NOW.toISOString()]);
    });
    afterEach(async () => { await store.close(); });

    it("summary preview, anon send, 30-day cooldown, offline retry, and clearEngagementData retention", async () => {
      const preview = await loadSummaryPreview(store.db, { now: NOW, language: "en" });
      expect(Object.keys(preview.payload).sort()).toEqual(["app", "arms", "lifecycle", "locale", "metrics", "profile", "signals", "v"]);
      expect(preview.payload).toMatchObject({ v: 2, app: "1.0.25", locale: "en", profile: "self", arms: [], metrics: { m01: { count: 3, of: 4, share: 0.75 } } });
      expect([preview.nextDate, leaks(JSON.stringify(preview.payload))]).toEqual([null, []]);

      reply = () => "offline";
      expect(await sendSummary(store.db, preview.payload, { now: NOW })).toBe("offline");
      expect((await loadSummaryPreview(store.db, { now: NOW, language: "ar" })).nextDate).toBeNull();

      calls.length = 0;
      reply = () => ({ status: 200, body: { ok: true } });
      expect(await sendSummary(store.db, preview.payload, { now: NOW })).toBe("sent");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        url: "https://api.example.invalid/functions/v1/summary", credentials: "omit",
        headers: { apikey: "public-anon-key", Authorization: "Bearer public-anon-key", "Content-Type": "application/json" },
        body: JSON.parse(JSON.stringify(preview.payload)),
      });
      const later = new Date(2026, 11, 20, 12);
      expect([(await loadSummaryPreview(store.db, { now: later, language: "en" })).nextDate, await sendSummary(store.db, preview.payload, { now: later }), calls.length]).toEqual(["2027-01-03", "too_soon", 1]);

      await putUserSetting(store.db, STUDY_KEY, JSON.stringify(studyState(TOKEN_A)));
      await putUserSetting(store.db, SUMMARY_SENT_KEY, "2026-12-01");
      await putUserSetting(store.db, HABIT_SETTING_KEYS.calmEvenings, "true");
      await putUserSetting(store.db, ZAYT_SOUNDS_KEY, "false");
      await clearEngagementData(store.db);
      expect(await readStudyState(store.db)).toEqual(studyState(TOKEN_A));
      expect((await store.db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [SUMMARY_SENT_KEY]))?.value).toBe("2026-12-01");
      expect(await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = ?", [ENGAGEMENT_LISTENER_KEY])).toBeNull();
    });

    it("enrolls with retry/validation, uploads settled days without leaks, and handles offline leave", async () => {
      expect(await enrollInStudy(store.db, "abc")).toEqual({ ok: false, error: "bad_code" });
      expect(calls).toEqual([]);
      reply = () => ({ status: 404, body: { ok: false, error: "unknown_code" } });
      expect(await enrollInStudy(store.db, "AB3K7MQX")).toEqual({ ok: false, error: "bad_code" });
      expect(await readStudyState(store.db)).toBeNull();

      calls.length = 0;
      reply = () => "offline";
      expect(await enrollInStudy(store.db, "ab3k-7mqx", { now: new Date(2026, 11, 1, 9) })).toEqual({ ok: false, error: "offline" });
      expect(await readStudyState(store.db)).toBeNull();
      reply = () => ({ status: 200, body: { ok: true, number: "0A1B2C3D" } });
      const enrolled = await enrollInStudy(store.db, "ab3k-7mqx", { now: new Date(2026, 11, 1, 9, 5) });
      const token = calls[0].body.token as string;
      expect([calls.length, calls[1].body]).toEqual([2, calls[0].body]);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(calls[0].body).toEqual({ action: "enroll", code: "AB3K7MQX", consent: 1, token });
      expect(enrolled).toEqual({ ok: true, state: { ...studyState(token), number: "0A1B2C3D" } });
      expect(await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = ?", [STUDY_PENDING_KEY])).toBeNull();

      calls.length = 0;
      let failOn: string | null = "2026-12-02";
      reply = (c) => (c.body.day === failOn ? "offline" : { status: 200, body: { ok: true } });
      const UPLOAD_NOW = new Date(2026, 11, 7, 12, 0, 0);
      expect(await uploadStudyDays(store.db, { now: UPLOAD_NOW, language: "ar" })).toBe(1);
      expect([calls.map((c) => c.body.day), (await readStudyState(store.db))!.uploadedThrough]).toEqual([["2026-12-01", "2026-12-02"], "2026-12-01"]);

      failOn = null;
      calls.length = 0;
      expect(await uploadStudyDays(store.db, { now: UPLOAD_NOW, language: "ar" })).toBe(2);
      expect(calls.map((c) => c.body.day)).toEqual(["2026-12-02", "2026-12-03"]);
      const recs = calls.map((c) => c.body.record as Record<string, unknown>);
      expect(recs.map((r) => r.status)).toEqual(["made_up", "grace"]);
      expect(recs[0]).toMatchObject({ v: 2, locale: "ar", profile: "self", study_day: 1, arms: { phase: "baseline" }, metrics: { m01: { count: 3, of: 3, share: 1 } } });
      expect(recs[0].day).toHaveProperty("m05");
      for (const c of calls) {
        expect(Object.keys(c.body).sort()).toEqual(["action", "day", "record", "token"]);
        expect([leaks(JSON.stringify(c.body)), c.headers.Authorization]).toEqual([[], "Bearer public-anon-key"]);
      }
      expect(await uploadStudyDays(store.db, { now: UPLOAD_NOW, language: "ar" })).toBe(0);

      // Pending offline leave, then confirmed leave & new token on re-enroll
      calls.length = 0;
      reply = () => "offline";
      expect(await leaveStudy(store.db)).toBe("pending");
      const pend = await readStudyState(store.db);
      expect([pend?.leaving, studyArmsOn(pend, "2026-12-04"), calls.map((c) => c.body)]).toEqual([true, null, [{ action: "leave", token }]]);
      calls.length = 0;
      reply = () => ({ status: 200, body: { ok: true } });
      expect(await uploadStudyDays(store.db, { now: NOW, language: "en" })).toBe(0);
      expect([calls.map((c) => c.body), await readStudyState(store.db)]).toEqual([[{ action: "leave", token }], null]);
      expect(await store.db.getAllAsync("SELECT key FROM user_settings WHERE key IN (?, ?)", [STUDY_KEY, STUDY_CHOICES_KEY])).toEqual([]);
      calls.length = 0;
      await enrollInStudy(store.db, "XY3K7MQX", { now: new Date(2026, 11, 2, 9) });
      expect(calls[0].body.token).not.toBe(token);
    });

    it("waits until settled statuses are final and snapshots daily own choices", async () => {
      await putUserSetting(store.db, STUDY_KEY, JSON.stringify(studyState(TOKEN_A)));
      const at = (d: number, h: number) => new Date(2026, 11, d, h, 0, 0);
      const putDay = (date: string, status: "made_up" | "excused", t: Date) => store.db.runAsync(
        `INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, minimum_met, tz, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [date, status, status === "excused" ? null : status, status === "excused" ? "other" : null, status === "excused" ? t.toISOString() : null, status === "excused" ? 0 : 1, SECRETS.zone, t.toISOString(), t.toISOString()],
      );
      expect(await uploadStudyDays(store.db, { now: at(4, 7), language: "en" })).toBe(0);
      expect(calls).toEqual([]);
      await putDay("2026-12-03", "made_up", at(4, 9));
      expect(await uploadStudyDays(store.db, { now: at(7, 8), language: "en" })).toBe(3);
      await putDay("2026-12-04", "excused", at(7, 9));
      expect(await uploadStudyDays(store.db, { now: at(8, 8), language: "en" })).toBe(1);
      expect(calls.map((c) => [c.body.day, (c.body.record as { status: string }).status])).toEqual([
        ["2026-12-01", "same_day"], ["2026-12-02", "made_up"], ["2026-12-03", "made_up"], ["2026-12-04", "excused"],
      ]);

      // Choice log snapshots on fresh study
      await store.db.runAsync("DELETE FROM user_settings WHERE key IN (?, ?)", [STUDY_KEY, STUDY_CHOICES_KEY]);
      await putUserSetting(store.db, STUDY_KEY, JSON.stringify(studyState(TOKEN_A)));
      calls.length = 0;
      expect(await uploadStudyDays(store.db, { now: at(2, 8), language: "en" })).toBe(0);
      reply = () => "offline";
      await putUserSetting(store.db, HABIT_SETTING_KEYS.showStreak, "false");
      await putUserSetting(store.db, ZAYT_TALKS_KEY, "false");
      await uploadStudyDays(store.db, { now: at(5, 20), language: "en" });
      calls.length = 0;
      reply = () => ({ status: 200, body: { ok: true } });
      expect(await uploadStudyDays(store.db, { now: at(9, 8), language: "en" })).toBe(5);
      expect(calls.map((c) => { const r = c.body.record as { own: { show_streak: boolean; zayt_talks: boolean } }; return [c.body.day, r.own.show_streak, r.own.zayt_talks]; })).toEqual([
        ["2026-12-01", true, true], ["2026-12-02", true, true], ["2026-12-03", true, true], ["2026-12-04", true, true], ["2026-12-05", false, false],
      ]);
      expect(await uploadStudyDays(store.db, { now: at(9, 18), language: "en" })).toBe(0);
      const kept = await store.db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [STUDY_CHOICES_KEY]);
      expect(Object.keys(JSON.parse(kept!.value) as object)).toEqual(["2026-12-05", "2026-12-09"]);
    });
  });
});

describe("engagement & excuse privacy (P-02, D-29)", () => {
  const NOW = new Date("2026-11-20T10:00:00.000Z");
  const TODAY = localDateOf(NOW);
  const serverWrite = (stored: HabitDayRow | null, upload: HabitDayRow): HabitDayRow => {
    const merged = stored ? mergeHabitDays(stored, upload) : { ...upload, status: effectiveStatus(upload.earned_status, upload.reason) };
    return { ...merged, reason: sharedReason(merged.reason) };
  };
  const queuedUploads = async (s: OutboxDatabase): Promise<HabitDayRow[]> =>
    (await s.db.getAllAsync<{ data: string }>("SELECT data FROM sync_queue WHERE table_name = 'habit_days' ORDER BY id")).map((r) => {
      const d = JSON.parse(r.data) as Record<string, unknown>;
      return { ...(d as unknown as HabitDayRow), minimum_met: d.minimum_met ? 1 : 0, full_met: d.full_met ? 1 : 0, manzil_cycle_completed: d.manzil_cycle_completed ? 1 : 0 };
    });

  it("blocks device keys/tables from sync, isolates excuse reasons across sync/restore/upgrade/clear", async () => {
    for (const key of [ENGAGEMENT_ADDRESS_KEY, "device_engagement_reason", "device_engagement_listener", "device_engagement_salt", "device_engagement_arms", "device_engagement_learned"]) {
      expect({ key, syncs: isSyncableUserSetting(key) }).toEqual({ key, syncs: false });
    }
    expect(isSyncableUserSetting(HABIT_SETTING_KEYS.calmEvenings)).toBe(true);
    for (const table of ["engagement_log", "engagement_lock", "excuse_detail"]) {
      expect(() => decodeSyncQueueEntry({ id: 1, table_name: table, operation: "UPDATE", row_id: "x", data: "{}", status: "pending", created_at: NOW.toISOString() }, "user-1")).toThrow();
    }

    const withDb = async (fn: (s: OutboxDatabase) => Promise<void>) => { const s = await openOutboxDatabase(); try { await fn(s); } finally { await s.close(); } };

    await withDb(async (s) => {
      await markExcusedDays(s.db, { from: TODAY, to: addDays(TODAY, 2), reason: "illness", now: NOW });
      expect(await readHabitDayRow(s.db, TODAY)).toMatchObject({ status: "excused", reason: "other" });
      const [first, second, third] = await queuedUploads(s);
      expect([first.reason, second.reason, third.reason]).toEqual(["other", "other", "other"]);
      expect(habitDaySyncData({ ...(await readHabitDayRow(s.db, TODAY))!, reason: "menstruation" }).reason).toBe("other");
      expect((await readExcusedDays(s.db, TODAY, addDays(TODAY, 1))).map((d) => d.reason)).toEqual(["illness", "illness"]);

      await applyRemoteHabitDay(s.db, serverWrite(null, first));
      expect((await readExcusedDays(s.db, TODAY, TODAY))[0]?.reason).toBe("illness");
      const later = new Date(NOW.getTime() + 60_000).toISOString();
      await applyRemoteHabitDay(s.db, serverWrite(second, { ...second, reason: "other", excuse_updated_at: later, updated_at: later }));
      expect((await readExcusedDays(s.db, addDays(TODAY, 1), addDays(TODAY, 1)))[0]?.reason).toBe("other");
      await applyRemoteHabitDay(s.db, serverWrite(third, { ...third, status: null, reason: null, excuse_updated_at: later, updated_at: later }));
      expect(await readHabitDayRow(s.db, addDays(TODAY, 2))).toMatchObject({ status: null, reason: null });
      expect(await s.db.getAllAsync("SELECT local_date FROM excuse_detail ORDER BY local_date")).toEqual([{ local_date: TODAY }]);
    });

    await withDb(async (s) => {
      await markExcusedDays(s.db, { from: TODAY, to: TODAY, reason: "menstruation", now: NOW });
      const [upload] = await queuedUploads(s);
      const onServer = serverWrite(serverWrite(null, { ...upload, reason: "travel", excuse_updated_at: "2026-11-19T08:00:00.000Z", updated_at: "2026-11-19T08:00:00.000Z" }), upload);
      expect(onServer).toMatchObject({ status: "excused", reason: "other", excuse_updated_at: upload.excuse_updated_at });
      await applyRemoteHabitDay(s.db, onServer);
      expect((await readExcusedDays(s.db, TODAY, TODAY))[0]).toMatchObject({ reason: "menstruation", covered: true });
      await withDb(async (fresh) => {
        await applyRemoteHabitDay(fresh.db, onServer);
        expect(await readHabitDays(fresh.db)).toEqual([{ localDate: TODAY, status: "excused", fullMet: false }]);
        expect((await readExcusedDays(fresh.db, TODAY, TODAY))[0]).toMatchObject({ reason: "other", covered: true });
      });

      // Another account's excuse at a different timestamp drops local detail; withdrawal also drops detail
      await s.db.runAsync("DELETE FROM habit_days");
      const other = "2026-11-18T07:00:00.000Z";
      await applyRemoteHabitDay(s.db, { local_date: TODAY, status: "excused", earned_status: null, reason: "other", excuse_updated_at: other, minimum_met: 0, full_met: 0, manzil_cycle_completed: 0, source_session_id: null, credited_through: null, tz: null, created_at: other, updated_at: other });
      expect([(await readExcusedDays(s.db, TODAY, TODAY))[0]?.reason, await s.db.getFirstAsync("SELECT COUNT(*) AS n FROM excuse_detail")]).toEqual(["other", { n: 0 }]);
    });

    await withDb(async (s) => {
      await markExcusedDays(s.db, { from: TODAY, to: TODAY, reason: "travel", now: NOW });
      await clearExcusedDay(s.db, { date: TODAY, now: new Date(NOW.getTime() + 1000) });
      expect(await s.db.getFirstAsync("SELECT COUNT(*) AS n FROM excuse_detail")).toEqual({ n: 0 });
      expect((await queuedUploads(s)).every((r) => r.reason === null || r.reason === "other")).toBe(true);
    });

    await withDb(async (s) => {
      await markExcusedDays(s.db, { from: TODAY, to: TODAY, reason: "illness", now: NOW });
      await logEngagement(s.db, { kind: "motivation", data: { answer: "a1", automaticity: 5 }, now: NOW });
      await storePick(s.db, { surface: "home", date: TODAY, slot: "open:calm", key: "home.open", now: NOW });
      await s.db.withTransactionAsync(async (tx) => {
        await putUserSetting(tx, ENGAGEMENT_ADDRESS_KEY, "f");
        await putUserSetting(tx, "device_engagement_listener", "Ustadh Ahmad");
        await putUserSetting(tx, "device_engagement_learned", "{}");
        await putUserSetting(tx, HABIT_SETTING_KEYS.calmEvenings, "true");
        await putUserSetting(tx, "hifz_plan", "{}");
      });
      const queuedBefore = await s.db.getFirstAsync("SELECT COUNT(*) AS n FROM sync_queue");
      await clearEngagementData(s.db);
      expect([await readEngagementLog(s.db), await s.db.getFirstAsync("SELECT COUNT(*) AS n FROM excuse_detail")]).toEqual([[], { n: 0 }]);
      expect((await s.db.getAllAsync<{ key: string }>("SELECT key FROM user_settings ORDER BY key")).map((r) => r.key)).toEqual([ENGAGEMENT_ADDRESS_KEY, HABIT_SETTING_KEYS.calmEvenings, "hifz_plan"]);
      expect(await readHabitDays(s.db)).toEqual([{ localDate: TODAY, status: "excused", fullMet: false }]);
      expect([(await readExcusedDays(s.db, TODAY, TODAY))[0]?.reason, await s.db.getFirstAsync("SELECT COUNT(*) AS n FROM sync_queue")]).toEqual(["other", queuedBefore]);
    });

    // Legacy upgrade migration
    const legacy = await openOutboxDatabase((sql) => {
      sql.exec(`
        CREATE TABLE habit_days (local_date TEXT PRIMARY KEY, status TEXT, earned_status TEXT, reason TEXT, excuse_updated_at TEXT, minimum_met INTEGER NOT NULL DEFAULT 0, full_met INTEGER NOT NULL DEFAULT 0, manzil_cycle_completed INTEGER NOT NULL DEFAULT 0, source_session_id TEXT, credited_through TEXT, tz TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, created_at, updated_at) VALUES
          ('2026-11-10', 'excused', NULL, 'travel', '2026-11-09T08:00:00.000Z', '2026-11-09T08:00:00.000Z', '2026-11-09T08:00:00.000Z'),
          ('2026-11-11', 'done', 'done', 'illness', '2026-11-09T08:00:00.000Z', '2026-11-09T08:00:00.000Z', '2026-11-11T08:00:00.000Z'),
          ('2026-11-12', 'done', 'done', NULL, NULL, '2026-11-12T08:00:00.000Z', '2026-11-12T08:00:00.000Z');
        CREATE TABLE sync_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT NOT NULL, operation TEXT NOT NULL, row_id TEXT NOT NULL, data TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, synced_at TEXT);
        INSERT INTO sync_queue (table_name, operation, row_id, data, created_at) VALUES
          ('habit_days', 'UPDATE', '2026-11-10', '{"local_date":"2026-11-10","reason":"travel","status":"excused"}', '2026-11-09T08:00:00.000Z'),
          ('habit_days', 'UPDATE', '2026-11-12', '{"local_date":"2026-11-12","reason":null,"status":"done"}', '2026-11-12T08:00:00.000Z');
      `);
    });
    try {
      const before = await legacy.db.getAllAsync("SELECT local_date, status, excuse_updated_at, updated_at FROM habit_days ORDER BY local_date");
      await legacy.db.withTransactionAsync((tx) => protectExcuseReasons(tx));
      await legacy.db.withTransactionAsync((tx) => protectExcuseReasons(tx));
      expect(await legacy.db.getAllAsync("SELECT local_date, reason FROM habit_days ORDER BY local_date")).toEqual([
        { local_date: "2026-11-10", reason: "other" }, { local_date: "2026-11-11", reason: "other" }, { local_date: "2026-11-12", reason: null },
      ]);
      expect(await legacy.db.getAllAsync("SELECT local_date, status, excuse_updated_at, updated_at FROM habit_days ORDER BY local_date")).toEqual(before);
      expect(await legacy.db.getAllAsync("SELECT local_date, reason, updated_at FROM excuse_detail ORDER BY local_date")).toEqual([
        { local_date: "2026-11-10", reason: "travel", updated_at: "2026-11-09T08:00:00.000Z" },
        { local_date: "2026-11-11", reason: "illness", updated_at: "2026-11-09T08:00:00.000Z" },
      ]);
      expect((await legacy.db.getAllAsync<{ data: string }>("SELECT data FROM sync_queue ORDER BY id")).map((r) => (JSON.parse(r.data) as { reason: string | null }).reason)).toEqual(["other", null]);
      await applyRemoteHabitDay(legacy.db, { local_date: "2026-11-10", status: "excused", earned_status: null, reason: "travel", excuse_updated_at: "2026-11-09T08:00:00Z", minimum_met: 0, full_met: 0, manzil_cycle_completed: 0, source_session_id: null, credited_through: null, tz: null, created_at: "2026-11-09T08:00:00.000Z", updated_at: "2026-11-09T08:00:00.000Z" });
      expect((await readExcusedDays(legacy.db, "2026-11-10", "2026-11-11")).map((d) => d.reason)).toEqual(["travel", "illness"]);
      expect(await readHabitDayRow(legacy.db, "2026-11-10")).toMatchObject({ reason: "other" });
    } finally {
      await legacy.close();
    }
  });
});

describe("child profile stays device-only (D-27)", () => {
  let store: OutboxDatabase;
  let dir: string;
  let dbPath: string;
  const setting = (k: string) => (store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(k) as { value: string } | undefined)?.value;
  const profile = async () => (await readHabitSettings(store.db)).profile;
  const profileUploads = () => mockUpserts.filter(({ table, row }) => table === "user_settings" && String(row.key).includes("profile"));
  const queuedProfileRows = () => store.sql.prepare("SELECT operation, row_id, data FROM sync_queue WHERE row_id LIKE '%profile%' ORDER BY id").all() as { operation: string; row_id: string; data: string }[];
  const putRaw = (k: string, v: string) => store.sql.prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)").run(k, v, OLD);
  const markRestored = () => {
    for (const k of [`sync_account_restore_${USER_ID}_20260614_account_restore_v1`, `sync_initial_backfill_${USER_ID}_20260525_sync_v1`, `sync_user_settings_backfill_${USER_ID}_20260528_user_settings_v1`, `sync_habit_backfill_${USER_ID}_20261113_habit_v1`]) putRaw(k, "true");
    putRaw("last_pull_at", OLD);
  };
  const restart = async () => { await store.close(); store = await openOutboxDatabase(undefined, dbPath); await store.db.withTransactionAsync((tx) => keepProfileOnDevice(tx)); };
  const remoteSetting = (key: string, value: string, extra: Record<string, unknown> = {}) => ({ key, value, updated_at: NEW, deleted_at: null, ...extra });

  beforeEach(async () => {
    mockRows.clear();
    mockUpserts.length = 0;
    observeAuthSession(null);
    const payload = Buffer.from(JSON.stringify({ sub: USER_ID, session_id: "10000000-0000-4000-8000-000000000001" })).toString("base64url");
    mockSession = { user: { id: USER_ID, aud: "authenticated", created_at: OLD, app_metadata: {}, user_metadata: {} }, access_token: `e30.${payload}.c2ln`, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600 };
    observeAuthSession(mockSession);
    jest.spyOn(console, "warn").mockImplementation(() => {});
    dir = mkdtempSync(join(tmpdir(), "hafiz-child-profile-"));
    dbPath = join(dir, "user.db");
    store = await openOutboxDatabase(undefined, dbPath);
  });
  afterEach(async () => {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
    mockSession = null;
    observeAuthSession(null);
    jest.restoreAllMocks();
  });

  it("never uploads profile, tombstones legacy queued key, ignores remote pulls/restores, and survives restarts", async () => {
    await completeOnboarding(store.db, "child", null);
    await writeUserSetting(store.db, PROFILE_KEY, "self");
    await writeUserSetting(store.db, PROFILE_KEY, "child");
    markRestored();
    await fullSync(store.db);
    expect([mockUpserts.some(({ row }) => row.key === "onboarding_completed"), profileUploads(), await profile(), isSyncableUserSetting(PROFILE_KEY), isSyncableUserSetting(LEGACY_PROFILE_KEY)]).toEqual([true, [], "child", false, false]);

    // Parent choice wins over remote pull
    mockRows.set("user_settings:incremental", [remoteSetting(LEGACY_PROFILE_KEY, "self"), remoteSetting(PROFILE_KEY, "", { deleted_at: NEW })]);
    await fullSync(store.db);
    expect(await profile()).toBe("child");
    await restart();
    expect(await profile()).toBe("child");

    // Legacy queued upload becomes tombstone only
    mockUpserts.length = 0;
    putRaw(LEGACY_PROFILE_KEY, "child");
    await enqueueSync(store.db, "user_settings", "UPDATE", LEGACY_PROFILE_KEY, remoteSetting(LEGACY_PROFILE_KEY, "child"));
    expect(() => decodeSyncQueueEntry(store.sql.prepare("SELECT * FROM sync_queue WHERE row_id = ?").get(LEGACY_PROFILE_KEY), USER_ID)).toThrow("Invalid synced user_settings payload");
    await restart();
    expect(queuedProfileRows().map((r) => `${r.operation}:${r.row_id}`)).toEqual([`DELETE:${LEGACY_PROFILE_KEY}`]);
    markRestored();
    await fullSync(store.db);
    expect(profileUploads()).toEqual([{ table: "user_settings", row: expect.objectContaining({ key: LEGACY_PROFILE_KEY, value: "", deleted_at: expect.any(String) }) }]);
    expect(await profile()).toBe("child");
  });

  it("ignores remote profile on pull/restore and keeps device choice across restarts + account restore", async () => {
    markRestored();
    mockRows.set("user_settings:incremental", [remoteSetting(LEGACY_PROFILE_KEY, "child"), remoteSetting(PROFILE_KEY, "child"), remoteSetting("habit_month_goal", "20")]);
    await fullSync(store.db);
    expect([setting("habit_month_goal"), setting(LEGACY_PROFILE_KEY), setting(PROFILE_KEY), await profile()]).toEqual(["20", undefined, undefined, "self"]);
    await restart();
    expect([await profile(), queuedProfileRows()]).toEqual(["self", []]);

    // Fresh restore ignores remote legacy profile
    await store.close();
    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), "hafiz-child-profile-"));
    dbPath = join(dir, "user.db");
    store = await openOutboxDatabase(undefined, dbPath);
    mockUpserts.length = 0;
    mockRows.set("user_settings:restore", [remoteSetting(LEGACY_PROFILE_KEY, "child"), remoteSetting("habit_month_goal", "20")]);
    expect((await fullSync(store.db)).accountRestored).toBe(true);
    expect([setting("habit_month_goal"), setting(LEGACY_PROFILE_KEY)]).toEqual(["20", undefined]);
    await restart();
    expect(await profile()).toBe("self");

    // Device choice survives restarts and a subsequent account restore
    await store.close();
    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), "hafiz-child-profile-"));
    dbPath = join(dir, "user.db");
    store = await openOutboxDatabase(undefined, dbPath);
    await writeUserSetting(store.db, PROFILE_KEY, "child");
    await restart();
    expect(await profile()).toBe("child");
    await writeUserSetting(store.db, PROFILE_KEY, "self");
    await restart();
    expect(await profile()).toBe("self");
    await writeUserSetting(store.db, PROFILE_KEY, "child");
    mockUpserts.length = 0;
    mockRows.set("user_settings:restore", [remoteSetting("habit_month_goal", "20")]);
    expect((await fullSync(store.db)).accountRestored).toBe(true);
    expect(setting("habit_month_goal")).toBe("20");
    await restart();
    expect([await profile(), queuedProfileRows(), profileUploads()]).toEqual(["child", [], []]);
  });

  it("settled month calendar never beats an older explicit choice, while an explicit local choice wins (GR2-01)", async () => {
    const KEY = HABIT_SETTING_KEYS.monthCalendar;
    const CHOSEN_AT = "2026-06-01T10:00:00.000Z";
    const calUploads = () => mockUpserts.filter(({ table, row }) => table === "user_settings" && row.key === KEY);

    markRestored();
    expect(await settleMonthCalendar(store.db, parseHabitSettings(new Map()), "en")).toBe("gregorian");
    mockRows.set("user_settings:incremental", [{ key: KEY, value: "hijri", updated_at: CHOSEN_AT, deleted_at: null }]);
    await fullSync(store.db);
    const uploads = calUploads();
    expect(uploads.length).toBeLessThanOrEqual(1);
    for (const { row } of uploads) expect(String(row.updated_at) < CHOSEN_AT).toBe(true);
    expect((await readHabitSettings(store.db)).monthCalendar).toBe("hijri");

    // Explicit local write after settle beats older remote choice
    await store.close();
    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), "hafiz-month-calendar-"));
    dbPath = join(dir, "user.db");
    store = await openOutboxDatabase(undefined, dbPath);
    mockUpserts.length = 0;
    markRestored();
    await settleMonthCalendar(store.db, parseHabitSettings(new Map()), "en");
    await writeUserSetting(store.db, KEY, "hijri");
    mockRows.set("user_settings:incremental", [{ key: KEY, value: "gregorian", updated_at: CHOSEN_AT, deleted_at: null }]);
    await fullSync(store.db);
    expect((await readHabitSettings(store.db)).monthCalendar).toBe("hijri");
    expect(calUploads().at(-1)?.row).toEqual(expect.objectContaining({ key: KEY, value: "hijri" }));
  });
});

describe("summary & study-daily prototype pollution rejection", () => {
  const vm = require("node:vm") as typeof import("node:vm");
  const ts = require("typescript") as typeof import("typescript");
  const { readSource } = require("@/tests/jest/source-contract") as typeof import("@/tests/jest/source-contract");

  function runEdge(file: string) {
    let handler: ((req: Request) => Promise<Response>) | null = null;
    const sent: string[] = [];
    const script = ts.transpileModule(readSource(file), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(script, {
      Deno: {
        serve: (fn: (req: Request) => Promise<Response>) => void (handler = fn),
        env: { get: (k: string) => ({ SUPABASE_URL: "https://api.example.invalid", SUPABASE_SERVICE_ROLE_KEY: "sk" }[k]) },
      },
      AbortSignal,
      crypto: globalThis.crypto,
      TextEncoder,
      Uint8Array,
      Set,
      Object,
      Array,
      Number,
      Math,
      JSON,
      String,
      Response,
      fetch: async (url: string) => {
        sent.push(url);
        return Response.json({ ok: true });
      },
    });
    return {
      sent,
      callRaw: async (raw: string) => {
        const res = await handler!({ method: "POST", text: async () => raw } as unknown as Request);
        return res.status;
      },
    };
  }

  it("rejects __proto__, constructor, and prototype keys in summary and study-daily trees", async () => {
    const summary = runEdge("supabase/functions/summary/index.ts");
    const studyDaily = runEdge("supabase/functions/study-daily/index.ts");
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const summaryRaw = `{"v":1,"app":"1.0.25","locale":"en","profile":"self","lifecycle":"LS-1","metrics":{"${key}":1},"arms":[]}`;
      expect(await summary.callRaw(summaryRaw)).toBe(400);

      const signalsRaw = `{"v":2,"app":"1.0.25","locale":"en","profile":"self","lifecycle":"LS-1","metrics":{},"arms":[],"signals":{"templates":{"${key}":{"w1":{"pick":1,"open":0}}},"homeCards":{},"links":{"cheersSent":0,"cheersReceived":0,"wavesSent":0,"wavesReceived":0,"together":null}}}`;
      expect(await summary.callRaw(signalsRaw)).toBe(400);

      const studyRaw = `{"action":"post","token":"${TOKEN_A}","day":"2026-12-01","record":{"v":1,"app":"1.0.25","locale":"en","profile":"self","lifecycle":"LS-1","study_day":1,"arms":{"phase":"baseline","switch_week":2,"voice":null,"expressive":null,"sounds":null},"own":{"calm_evenings":false,"zayt_talks":true,"zayt_sounds":true,"show_streak":true},"status":"same_day","evening":null,"day":{"${key}":1},"metrics":{}}}`;
      expect(await studyDaily.callRaw(studyRaw)).toBe(400);
    }
    expect(summary.sent).toEqual([]);
    expect(studyDaily.sent).toEqual([]);
  });
});
