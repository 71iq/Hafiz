import { addDays } from "@/lib/habit/dates";
import { isSyncableUserSetting, putUserSetting } from "@/lib/database/user-settings";
import {
  assignArm,
  choicesOn,
  parseStudyState,
  STUDY_CHOICES_KEY,
  STUDY_DAYS,
  STUDY_EXPERIMENTS,
  STUDY_KEY,
  STUDY_PENDING_KEY,
  studyArmsOn,
  SUMMARY_SENT_KEY,
  type StudyState,
} from "@/lib/engagement/experiments";
import { clearEngagementData, LINE_SALT_KEY } from "@/lib/engagement/log";
import { datesToUpload, figuresOf, roundFigure, summaryArms, summaryNextDate } from "@/lib/engagement/report";
import {
  enrollInStudy,
  leaveStudy,
  loadSummaryPreview,
  newStudyToken,
  readStudyState,
  sendSummary,
  uploadStudyDays,
} from "@/lib/engagement/report-load";
import {
  calmEveningsOn,
  DEVICE_KEY_ID_KEY,
  ENGAGEMENT_LISTENER_KEY,
  HABIT_SETTING_KEYS,
  parseHabitSettings,
  ZAYT_SOUNDS_KEY,
  ZAYT_TALKS_KEY,
} from "@/lib/habit/settings";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * WP-23 (engagement spec 9.4, 9.5, 9.6): the study's arms only ever narrow a person's own choices,
 * nothing leaves the device without the person's action, neither payload carries an identifier,
 * the summary goes at most once per 30 days, and leaving the study deletes its records (on the
 * server, through the function; here, the device forgets the membership only once that is confirmed).
 */
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabaseUrl: () => "https://api.example.invalid",
  supabaseAnonKey: () => "public-anon-key",
}));
jest.mock("@/lib/app-update/build-info", () => ({ installedAppVersion: () => "1.0.25" }));

type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown>; credentials?: string };
const calls: Call[] = [];
let reply: (call: Call) => { status: number; body: unknown } | "offline" = () => ({ status: 200, body: { ok: true } });

beforeEach(() => {
  calls.length = 0;
  reply = () => ({ status: 200, body: { ok: true } });
  global.fetch = jest.fn(
    async (url: string, init: { headers: Record<string, string>; body: string; credentials?: string }) => {
      const call = {
        url,
        headers: init.headers,
        body: JSON.parse(init.body) as Record<string, unknown>,
        credentials: init.credentials,
      };
      calls.push(call);
      const answer = reply(call);
      if (answer === "offline") throw new TypeError("Network request failed");
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    },
  ) as unknown as typeof fetch;
});

const TOKEN_A = "A".repeat(43);
const state = (token: string, extra: Partial<StudyState> = {}): StudyState => ({
  token,
  enrolledOn: "2026-12-01",
  consent: 1,
  uploadedThrough: null,
  ...extra,
});
const tokens = Array.from({ length: 60 }, (_, index) => `${String(index).padStart(2, "0")}${"t".repeat(41)}`);

describe("arms (9.4, 9.6)", () => {
  it("assigns each arm by a fixed hash, so a replan or restart gives the same arms", () => {
    for (const entry of STUDY_EXPERIMENTS) {
      expect(assignArm(entry, TOKEN_A, "2026-12-30")).toBe(assignArm(entry, TOKEN_A, "2026-12-30"));
    }
    const switches = new Set(tokens.map((token) => studyArmsOn(state(token), "2026-12-01")!.switchWeek));
    expect([...switches].sort()).toEqual([2, 4, 6]);
  });

  it("starts every participant on the baseline and switches after 2, 4 or 6 weeks", () => {
    for (const token of tokens.slice(0, 12)) {
      const arms = studyArmsOn(state(token), "2026-12-01")!;
      expect(arms).toMatchObject({ phase: "baseline", voice: null, expressive: null, sounds: null });
      const lastBaseline = addDays("2026-12-01", arms.switchWeek * 7 - 1);
      expect(studyArmsOn(state(token), lastBaseline)!.phase).toBe("baseline");
      const first = studyArmsOn(state(token), addDays(lastBaseline, 1))!;
      expect(first.phase).toBe("v4");
      expect(["zayt", "plain"]).toContain(first.voice);
    }
  });

  it("keeps the voice for the person and varies the expressive evening and sounds by date", () => {
    const token = tokens.find((candidate) => studyArmsOn(state(candidate), "2026-12-01")!.switchWeek === 2)!;
    const v4Dates = Array.from({ length: 40 }, (_, index) => addDays("2026-12-15", index));
    const arms = v4Dates.map((date) => studyArmsOn(state(token), date)!);
    expect(new Set(arms.map((arm) => arm.voice)).size).toBe(1);
    expect(new Set(arms.map((arm) => arm.expressive))).toEqual(new Set(["on", "off"]));
    expect(new Set(arms.map((arm) => arm.sounds))).toEqual(new Set(["on", "off"]));
  });

  it("has no arms before enrollment, after the 12 weeks, after leaving or without a membership", () => {
    expect(studyArmsOn(state(TOKEN_A), "2026-11-30")).toBeNull();
    expect(studyArmsOn(state(TOKEN_A), addDays("2026-12-01", STUDY_DAYS - 1))).not.toBeNull();
    expect(studyArmsOn(state(TOKEN_A), addDays("2026-12-01", STUDY_DAYS))).toBeNull();
    expect(studyArmsOn(state(TOKEN_A, { leaving: true }), "2026-12-05")).toBeNull();
    expect(studyArmsOn(null, "2026-12-05")).toBeNull();
  });

  it("only ever narrows the person's own choices", () => {
    const allOn = { calmEvenings: false, zaytTalks: true, zaytSounds: true };
    const allOff = { calmEvenings: true, zaytTalks: false, zaytSounds: false };
    // The baseline holds every factor at its control level.
    expect(choicesOn(allOn, state(TOKEN_A), "2026-12-01")).toEqual(allOff);
    for (const token of tokens) {
      for (const date of ["2026-12-01", "2026-12-20", "2027-01-20", "2027-02-21"]) {
        // Nothing the person turned off is ever turned back on.
        expect(choicesOn(allOff, state(token), date)).toEqual(allOff);
      }
    }
    expect(choicesOn(allOn, null, "2026-12-01")).toEqual(allOn);
  });

  it("applies today's arms to the settings, keeps the person's own choices for Settings, and plans calm by date", () => {
    const token = tokens.find((candidate) => studyArmsOn(state(candidate), "2026-12-01")!.switchWeek === 2)!;
    const values = new Map([[STUDY_KEY, JSON.stringify(state(token))]]);
    const settings = parseHabitSettings(values, null, new Date(2026, 11, 3, 12));
    expect(settings).toMatchObject({ calmEvenings: true, zaytTalks: false, zaytSounds: false });
    expect(settings.ownChoices).toEqual({ calmEvenings: false, zaytTalks: true, zaytSounds: true });
    const calm = calmEveningsOn(settings);
    expect(calm("2026-12-03")).toBe(true);
    const v4Dates = Array.from({ length: 30 }, (_, index) => addDays("2026-12-15", index));
    expect(v4Dates.map(calm)).toEqual(v4Dates.map((date) => studyArmsOn(state(token), date)!.expressive === "off"));
    // Without a membership the settings are the person's own.
    const plain = parseHabitSettings(new Map([[ZAYT_TALKS_KEY, "false"]]), null, new Date(2026, 11, 3, 12));
    expect(plain).toMatchObject({ calmEvenings: false, zaytTalks: false, zaytSounds: true, study: null });
  });

  it("never syncs the membership or the summary date", () => {
    expect(isSyncableUserSetting(STUDY_KEY)).toBe(false);
    expect(isSyncableUserSetting(SUMMARY_SENT_KEY)).toBe(false);
    expect(parseStudyState("{bad")).toBeNull();
    expect(parseStudyState(JSON.stringify({ ...state(TOKEN_A), token: "short" }))).toBeNull();
  });
});

describe("payload helpers", () => {
  it("rounds summary counts above 20 to the nearest 5 and fractions to two places", () => {
    expect([3, 20, 22, 23, 104].map((value) => roundFigure(value, "summary"))).toEqual([3, 20, 20, 25, 105]);
    expect(roundFigure(0.12345, "summary")).toBe(0.12);
    expect(roundFigure(23, "study")).toBe(23);
    expect(roundFigure(0.12345, "study")).toBe(0.123);
    expect(figuresOf({ a: 1, b: "text", c: [1], "d e": 2, f: { g: true, h: null } }, "study")).toEqual({
      a: 1,
      f: { g: true, h: null },
    });
  });

  it("lists the settled dates still to send, 14 at most, never a date that can still change and never past the study", () => {
    // A date can still be made up, excused or earned back for 3 days after it.
    expect(datesToUpload(state(TOKEN_A), "2026-12-04")).toEqual([]);
    expect(datesToUpload(state(TOKEN_A), "2026-12-05")).toEqual(["2026-12-01"]);
    expect(datesToUpload(state(TOKEN_A), "2026-12-07")).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(datesToUpload(state(TOKEN_A, { uploadedThrough: "2026-12-03" }), "2026-12-07")).toEqual([]);
    expect(datesToUpload(state(TOKEN_A), "2027-01-30")).toHaveLength(14);
    const last = addDays("2026-12-01", STUDY_DAYS - 1);
    expect(datesToUpload(state(TOKEN_A, { uploadedThrough: addDays(last, -1) }), "2027-06-01")).toEqual([last]);
    expect(datesToUpload(state(TOKEN_A, { leaving: true }), "2026-12-04")).toEqual([]);
  });

  it("allows one summary per 30 days", () => {
    expect(summaryNextDate(null, "2026-12-04")).toBeNull();
    expect(summaryNextDate("2026-12-04", "2027-01-02")).toBe("2027-01-03");
    expect(summaryNextDate("2026-12-04", "2027-01-03")).toBeNull();
  });

  it("counts days and wird days per arm for a participant, and nothing for anyone else", () => {
    const days = [
      { localDate: "2026-12-01", status: "done" as const, fullMet: false },
      { localDate: "2026-12-02", status: "excused" as const, fullMet: false },
    ];
    expect(summaryArms(null, days, "2026-12-04")).toEqual([]);
    expect(summaryArms(state(TOKEN_A), days, "2026-12-04")).toEqual([
      { experiment: "phase", arm: "baseline", days: 3, kept: 1 },
    ]);
  });
});

describe("summary and study on the device", () => {
  let store: OutboxDatabase;
  const NOW = new Date(2026, 11, 4, 12, 0, 0);
  const SECRETS = {
    salt: "salt-9f8e7d6c5b4a",
    keyId: "11111111-2222-4333-8444-555555555555",
    listener: "Umm Khalid",
    reason: "illness",
    zone: "Asia/Riyadh",
  };

  beforeEach(async () => {
    store = await openOutboxDatabase();
    await putUserSetting(store.db, LINE_SALT_KEY, SECRETS.salt);
    await putUserSetting(store.db, DEVICE_KEY_ID_KEY, SECRETS.keyId);
    await putUserSetting(store.db, ENGAGEMENT_LISTENER_KEY, SECRETS.listener);
    for (const [date, status] of [
      ["2026-11-29", "done"],
      ["2026-11-30", "excused"],
      ["2026-12-01", "done"],
      ["2026-12-02", "made_up"],
    ] as const) {
      await store.db.runAsync(
        `INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, minimum_met, tz, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        [
          date,
          status,
          status === "excused" ? null : status,
          status === "excused" ? "other" : null,
          status === "excused" ? NOW.toISOString() : null,
          SECRETS.zone,
          NOW.toISOString(),
          NOW.toISOString(),
        ],
      );
    }
    await store.db.runAsync("INSERT INTO excuse_detail (local_date, reason, updated_at) VALUES (?, ?, ?)", [
      "2026-11-30",
      SECRETS.reason,
      NOW.toISOString(),
    ]);
  });

  afterEach(async () => {
    await store.close();
  });

  const leaks = (text: string) => Object.values(SECRETS).filter((secret) => text.includes(secret));

  it("shows the exact summary it sends, with no identifier, as anon, and then waits 30 days", async () => {
    const preview = await loadSummaryPreview(store.db, { now: NOW, language: "en" });
    expect(Object.keys(preview.payload).sort()).toEqual([
      "app",
      "arms",
      "lifecycle",
      "locale",
      "metrics",
      "profile",
      "signals",
      "v",
    ]);
    expect(preview.payload).toMatchObject({ v: 2, app: "1.0.25", locale: "en", profile: "self", arms: [] });
    expect(preview.nextDate).toBeNull();
    // M-01 over the 28 days before today: 4 counted days (the excused one is left out), 3 kept.
    expect(preview.payload.metrics.m01).toEqual({ count: 3, of: 4, share: 0.75 });
    expect(leaks(JSON.stringify(preview.payload))).toEqual([]);

    expect(await sendSummary(store.db, preview.payload, { now: NOW })).toBe("sent");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.example.invalid/functions/v1/summary");
    expect(calls[0].headers).toEqual({
      apikey: "public-anon-key",
      Authorization: "Bearer public-anon-key",
      "Content-Type": "application/json",
    });
    expect(calls[0].credentials).toBe("omit");
    expect(calls[0].body).toEqual(JSON.parse(JSON.stringify(preview.payload)));

    const later = new Date(2026, 11, 20, 12);
    expect((await loadSummaryPreview(store.db, { now: later, language: "en" })).nextDate).toBe("2027-01-03");
    expect(await sendSummary(store.db, preview.payload, { now: later })).toBe("too_soon");
    expect(calls).toHaveLength(1);
  });

  it("says a summary was not sent when offline, and lets the person try again", async () => {
    reply = () => "offline";
    const { payload } = await loadSummaryPreview(store.db, { now: NOW, language: "ar" });
    expect(await sendSummary(store.db, payload, { now: NOW })).toBe("offline");
    expect((await loadSummaryPreview(store.db, { now: NOW, language: "ar" })).nextDate).toBeNull();
  });

  it("enrolls, sends one record per finished day without identifiers, and resumes after a failure", async () => {
    reply = (call) =>
      call.body.action === "enroll"
        ? { status: 200, body: { ok: true, number: "0A1B2C3D" } }
        : { status: 200, body: { ok: true } };
    const enrolled = await enrollInStudy(store.db, "ab3k-7mqx", { now: new Date(2026, 11, 1, 9) });
    const token = calls[0].body.token as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(enrolled).toEqual({ ok: true, state: { ...state(token), number: "0A1B2C3D" } });
    expect(calls[0].body).toEqual({ action: "enroll", code: "AB3K7MQX", consent: 1, token });

    calls.length = 0;
    let failOn: string | null = "2026-12-02";
    reply = (call) => (call.body.day === failOn ? "offline" : { status: 200, body: { ok: true } });
    const UPLOAD_NOW = new Date(2026, 11, 7, 12, 0, 0);
    expect(await uploadStudyDays(store.db, { now: UPLOAD_NOW, language: "ar" })).toBe(1);
    expect(calls.map((call) => call.body.day)).toEqual(["2026-12-01", "2026-12-02"]);
    expect((await readStudyState(store.db))!.uploadedThrough).toBe("2026-12-01");

    failOn = null;
    calls.length = 0;
    expect(await uploadStudyDays(store.db, { now: UPLOAD_NOW, language: "ar" })).toBe(2);
    expect(calls.map((call) => call.body.day)).toEqual(["2026-12-02", "2026-12-03"]);
    const records = calls.map((call) => call.body.record as Record<string, unknown>);
    // 3 December was missed with grace held, so by the time it goes, settle has covered it.
    expect(records.map((record) => record.status)).toEqual(["made_up", "grace"]);
    expect(records[0]).toMatchObject({
      v: 2,
      locale: "ar",
      profile: "self",
      study_day: 1,
      arms: { phase: "baseline" },
    });
    // The metrics as they stood at the end of 2 December: 29 Nov, 1 and 2 Dec kept of 3 counted days.
    expect((records[0].metrics as Record<string, unknown>).m01).toEqual({ count: 3, of: 3, share: 1 });
    expect(records[0].day).toHaveProperty("m05");
    for (const call of calls) {
      expect(Object.keys(call.body).sort()).toEqual(["action", "day", "record", "token"]);
      expect(leaks(JSON.stringify(call.body))).toEqual([]);
      expect(call.headers.Authorization).toBe("Bearer public-anon-key");
    }
    expect(await uploadStudyDays(store.db, { now: UPLOAD_NOW, language: "ar" })).toBe(0);
  });

  it("sends a date only once it can no longer be made up, excused or covered, so its final status reaches the server", async () => {
    await putUserSetting(store.db, STUDY_KEY, JSON.stringify(state(TOKEN_A)));
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0, 0);
    const putDay = (date: string, status: "made_up" | "excused", now: Date) =>
      store.db.runAsync(
        `INSERT INTO habit_days (local_date, status, earned_status, reason, excuse_updated_at, minimum_met, tz, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          date,
          status,
          status === "excused" ? null : status,
          status === "excused" ? "other" : null,
          status === "excused" ? now.toISOString() : null,
          status === "excused" ? 0 : 1,
          SECRETS.zone,
          now.toISOString(),
          now.toISOString(),
        ],
      );
    // 3 December is missed. On the 4th at 07:00, before the make-up cutoff, nothing about it goes.
    expect(await uploadStudyDays(store.db, { now: at(4, 7), language: "en" })).toBe(0);
    expect(calls).toEqual([]);
    // It is made up at 09:00, and on the 7th 4 December is excused, 3 days back.
    await putDay("2026-12-03", "made_up", at(4, 9));
    expect(await uploadStudyDays(store.db, { now: at(7, 8), language: "en" })).toBe(3);
    await putDay("2026-12-04", "excused", at(7, 9));
    expect(await uploadStudyDays(store.db, { now: at(8, 8), language: "en" })).toBe(1);
    const statuses = calls.map((call) => [call.body.day, (call.body.record as { status: string }).status]);
    expect(statuses).toEqual([
      ["2026-12-01", "same_day"],
      ["2026-12-02", "made_up"],
      ["2026-12-03", "made_up"],
      ["2026-12-04", "excused"],
    ]);
  });

  it("reports each date's own choices and streak setting as seen that day, not as they are when it is sent", async () => {
    await putUserSetting(store.db, STUDY_KEY, JSON.stringify(state(TOKEN_A)));
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0, 0);
    const own = () =>
      calls.map((call) => {
        const record = call.body.record as { own: { show_streak: boolean; zayt_talks: boolean } };
        return [call.body.day, record.own.show_streak, record.own.zayt_talks];
      });
    expect(await uploadStudyDays(store.db, { now: at(2, 8), language: "en" })).toBe(0);
    // Offline for a few days; on the 5th the streak and Zayt's talk are turned off.
    reply = () => "offline";
    await putUserSetting(store.db, HABIT_SETTING_KEYS.showStreak, "false");
    await putUserSetting(store.db, ZAYT_TALKS_KEY, "false");
    await uploadStudyDays(store.db, { now: at(5, 20), language: "en" });
    calls.length = 0;
    reply = () => ({ status: 200, body: { ok: true } });
    expect(await uploadStudyDays(store.db, { now: at(9, 8), language: "en" })).toBe(5);
    expect(own()).toEqual([
      ["2026-12-01", true, true],
      ["2026-12-02", true, true],
      ["2026-12-03", true, true],
      ["2026-12-04", true, true],
      ["2026-12-05", false, false],
    ]);
    // At the next run, dates already sent drop out of the log, but the latest of them stays for the
    // dates after it.
    expect(await uploadStudyDays(store.db, { now: at(9, 18), language: "en" })).toBe(0);
    const kept = await store.db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
      STUDY_CHOICES_KEY,
    ]);
    expect(Object.keys(JSON.parse(kept!.value) as object)).toEqual(["2026-12-05", "2026-12-09"]);
  });

  it("forgets the choice log with the membership", async () => {
    await putUserSetting(store.db, STUDY_KEY, JSON.stringify(state(TOKEN_A)));
    await uploadStudyDays(store.db, { now: new Date(2026, 11, 2, 8), language: "en" });
    expect(await leaveStudy(store.db)).toBe("left");
    const rows = await store.db.getAllAsync("SELECT key FROM user_settings WHERE key IN (?, ?)", [
      STUDY_KEY,
      STUDY_CHOICES_KEY,
    ]);
    expect(rows).toEqual([]);
  });

  it("retries an enrollment whose reply was lost with the same token, and makes a new one only after it succeeds", async () => {
    // The server enrolls the participant, but the reply never arrives.
    reply = () => "offline";
    expect(await enrollInStudy(store.db, "AB3K7MQX", { now: new Date(2026, 11, 1, 9) })).toEqual({
      ok: false,
      error: "offline",
    });
    expect(await readStudyState(store.db)).toBeNull();
    reply = () => ({ status: 200, body: { ok: true, number: "0A1B2C3D" } });
    const retried = await enrollInStudy(store.db, "AB3K7MQX", { now: new Date(2026, 11, 1, 9, 5) });
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toEqual(calls[0].body);
    expect(retried).toEqual({ ok: true, state: { ...state(calls[0].body.token as string), number: "0A1B2C3D" } });
    const pending = await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = ?", [STUDY_PENDING_KEY]);
    expect(pending).toBeNull();
    // Leaving and joining again is a new participant.
    expect(await leaveStudy(store.db)).toBe("left");
    await enrollInStudy(store.db, "XY3K7MQX", { now: new Date(2026, 11, 2, 9) });
    expect(calls[3].body.token).not.toBe(calls[0].body.token);
  });

  it("makes a 32-byte token from a secure source only", () => {
    const fromBytes = newStudyToken({ crypto: { getRandomValues: (bytes) => bytes.fill(0xfb) } })!;
    expect(fromBytes).toBe(Buffer.alloc(32, 0xfb).toString("base64url"));
    expect(Buffer.from(fromBytes, "base64url")).toEqual(Buffer.alloc(32, 0xfb));
    let next = 0;
    const uuids = [
      "0123abcd-ef01-4234-9567-89abcdef0123",
      "456789ab-cdef-4012-a345-6789abcdef01",
      "fedcba98-7654-4321-bfed-cba987654321",
    ];
    const fromUuids = newStudyToken({ expo: { uuidv4: () => uuids[next++]! } })!;
    expect(Buffer.from(fromUuids, "base64url").toString("hex")).toBe(
      ("0123abcdef01" + "234" + "56789abcdef0123" + "456789abcdef" + "012" + "3456789abcdef01" + "fedcba987654").slice(
        0,
        64,
      ),
    );
    expect(fromUuids).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newStudyToken({ expo: { uuidv4: () => "not-a-uuid" } })).toBeNull();
    expect(newStudyToken({})).toBeNull();
  });

  it("refuses a malformed code without asking the server, and reports an unknown one", async () => {
    expect(await enrollInStudy(store.db, "abc")).toEqual({ ok: false, error: "bad_code" });
    expect(calls).toEqual([]);
    reply = () => ({ status: 404, body: { ok: false, error: "unknown_code" } });
    expect(await enrollInStudy(store.db, "AB3K7MQX")).toEqual({ ok: false, error: "bad_code" });
    expect(await readStudyState(store.db)).toBeNull();
  });

  it("leaving stops the arms at once and forgets the membership only after the server deletes the records", async () => {
    await putUserSetting(store.db, STUDY_KEY, JSON.stringify(state(TOKEN_A)));
    reply = () => "offline";
    expect(await leaveStudy(store.db)).toBe("pending");
    const pending = await readStudyState(store.db);
    expect(pending).toMatchObject({ leaving: true });
    expect(studyArmsOn(pending, "2026-12-04")).toBeNull();
    expect(calls.map((call) => call.body)).toEqual([{ action: "leave", token: TOKEN_A }]);

    // The next run finishes the leave and sends no record.
    calls.length = 0;
    reply = () => ({ status: 200, body: { ok: true } });
    expect(await uploadStudyDays(store.db, { now: NOW, language: "en" })).toBe(0);
    expect(calls.map((call) => call.body)).toEqual([{ action: "leave", token: TOKEN_A }]);
    expect(await readStudyState(store.db)).toBeNull();
  });

  it("keeps the membership and the summary date when engagement data is cleared", async () => {
    await putUserSetting(store.db, STUDY_KEY, JSON.stringify(state(TOKEN_A)));
    await putUserSetting(store.db, SUMMARY_SENT_KEY, "2026-12-01");
    await putUserSetting(store.db, HABIT_SETTING_KEYS.calmEvenings, "true");
    await putUserSetting(store.db, ZAYT_SOUNDS_KEY, "false");
    await clearEngagementData(store.db);
    expect(await readStudyState(store.db)).toEqual(state(TOKEN_A));
    const kept = await store.db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
      SUMMARY_SENT_KEY,
    ]);
    expect(kept?.value).toBe("2026-12-01");
    // The listener is engagement data and goes.
    const listener = await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = ?", [
      ENGAGEMENT_LISTENER_KEY,
    ]);
    expect(listener).toBeNull();
  });
});
