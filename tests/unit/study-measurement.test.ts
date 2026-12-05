import { putUserSetting } from "@/lib/database/user-settings";
import { addDays } from "@/lib/habit/dates";
import {
  assignArm,
  STUDY_EXPERIMENTS,
  STUDY_FORMS_KEY,
  STUDY_KEY,
  studyArmsOn,
  studyLimitsOf,
  type StudyState,
} from "@/lib/engagement/experiments";
import { clearEngagementData, type EngagementEvent } from "@/lib/engagement/log";
import {
  codeRecall,
  emptyAnswers,
  openWave,
  parseStoredForms,
  questionnaireRecord,
  scoreAnswers,
} from "@/lib/engagement/questionnaire";
import { STUDY_RECORD_VERSION, studyRecord, summaryArms } from "@/lib/engagement/report";
import { leaveStudy, readStoredForms, saveQuestionnaire, uploadStudyDays } from "@/lib/engagement/report-load";
import { summarySignals, togetherBand, weekBack } from "@/lib/engagement/summary-signals";
import type { LinkCache } from "@/lib/engagement/links";
import { computeMetrics } from "@/lib/engagement/metrics";
import { fadeDueFor } from "@/lib/engagement/timing-load";
import { deviceClock } from "@/lib/notifications/clock";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * GR2-04 (engagement spec 9.4, 9.5): the measurement loop on the device. The fade (D-49) is a
 * randomized person-level arm that only holds back the offer; the questionnaires go once per wave
 * with item answers and a recall code, never text; the summary's signals are counts by key and week.
 */
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabaseUrl: () => "https://api.example.invalid",
  supabaseAnonKey: () => "public-anon-key",
}));
jest.mock("@/lib/app-update/build-info", () => ({ installedAppVersion: () => "1.0.25" }));

type Call = { url: string; body: Record<string, unknown> };
const calls: Call[] = [];
let reply: (call: Call) => { status: number; body: unknown } | "offline" = () => ({ status: 200, body: { ok: true } });

beforeEach(() => {
  calls.length = 0;
  reply = () => ({ status: 200, body: { ok: true } });
  global.fetch = jest.fn(async (url: string, init: { body: string }) => {
    const call = { url, body: JSON.parse(init.body) as Record<string, unknown> };
    calls.push(call);
    const answer = reply(call);
    if (answer === "offline") throw new TypeError("Network request failed");
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as unknown as typeof fetch;
});

const tokenOf = (index: number) => `${index}`.padStart(43, "T");
const state = (token: string, extra: Partial<StudyState> = {}): StudyState => ({
  token,
  enrolledOn: "2026-12-01",
  consent: 1,
  uploadedThrough: null,
  ...extra,
});

describe("the fade arm (D-49)", () => {
  const fade = STUDY_EXPERIMENTS.find((entry) => entry.id === "fade")!;

  it("is a person-level factor from the switch with lead as its control and a harm stop", () => {
    expect(fade).toMatchObject({
      arms: ["lead", "fallback"],
      unit: "person",
      from: "v4",
      outcome: "M-23",
      control: "lead",
    });
    expect(fade.harm).toEqual(expect.arrayContaining(["M-01", "M-01b"]));
    // Every factor names the harm metrics its stop watches.
    for (const entry of STUDY_EXPERIMENTS) expect(entry.harm.length).toBeGreaterThan(0);
  });

  it("assigns about half of 400 people to each arm, the same on every date, independent of the voice", () => {
    const tokens = Array.from({ length: 400 }, (_, index) => tokenOf(index));
    const arms = tokens.map((token) => assignArm(fade, token));
    const fallback = arms.filter((arm) => arm === "fallback").length;
    expect(fallback).toBeGreaterThan(160);
    expect(fallback).toBeLessThan(240);
    const voice = STUDY_EXPERIMENTS.find((entry) => entry.id === "voice")!;
    const both = tokens.filter((token) => assignArm(fade, token) === "fallback" && assignArm(voice, token) === "zayt");
    expect(both.length).toBeGreaterThan(60);
    expect(both.length).toBeLessThan(140);
    for (const token of tokens.slice(0, 20)) {
      const v4Day = addDays("2026-12-01", 6 * 7);
      expect(studyArmsOn(state(token), v4Day)!.fade).toBe(studyArmsOn(state(token), addDays(v4Day, 20))!.fade);
    }
  });

  it("holds the offer back in lead and in the baseline weeks, and offers it in fallback", () => {
    const token = Array.from({ length: 50 }, (_, index) => tokenOf(index)).find(
      (candidate) => assignArm(fade, candidate) === "lead",
    )!;
    const other = Array.from({ length: 50 }, (_, index) => tokenOf(index)).find(
      (candidate) => assignArm(fade, candidate) === "fallback",
    )!;
    const v4Day = addDays("2026-12-01", 6 * 7);
    expect(studyArmsOn(state(token), "2026-12-01")!.fade).toBeNull();
    expect(studyLimitsOf(studyArmsOn(state(token), "2026-12-01")).noFadeOffer).toBe(true);
    expect(studyLimitsOf(studyArmsOn(state(token), v4Day)).noFadeOffer).toBe(true);
    expect(studyLimitsOf(studyArmsOn(state(other), v4Day)).noFadeOffer).toBe(false);
    // Outside the study nothing is held back.
    expect(studyLimitsOf(null).noFadeOffer).toBe(false);
  });

  it("puts the fade arm in the daily record (version 2) and in the summary's per-arm counts", () => {
    const token = tokenOf(3);
    const date = addDays("2026-12-01", 6 * 7);
    const metrics = computeMetrics({
      now: new Date(2027, 0, 20),
      clock: deviceClock,
      days: [],
      setupDate: "2026-12-01",
      sessions: [],
      notifications: [],
      events: [],
      sleepMinutes: 23 * 60,
    });
    const record = studyRecord({
      state: state(token),
      date,
      version: "1.0.25",
      locale: "en",
      profile: "self",
      lifecycle: "LS-3",
      own: { calmEvenings: false, zaytTalks: true, zaytSounds: true },
      showStreak: true,
      status: "same_day",
      evening: null,
      day: {},
      metrics,
    })!;
    expect(record.v).toBe(STUDY_RECORD_VERSION);
    expect(record.arms.fade).toBe(assignArm(fade, token));
    const arms = summaryArms(state(token), [], addDays(date, 1)).filter((arm) => arm.experiment === "fade");
    expect(arms).toHaveLength(1);
    expect(arms[0]).toMatchObject({ arm: assignArm(fade, token), kept: 0 });
    // One fade day for each v4 day before today.
    const v4 = summaryArms(state(token), [], addDays(date, 1)).find(
      (arm) => arm.experiment === "phase" && arm.arm === "v4",
    )!;
    expect(arms[0]!.days).toBe(v4.days);
  });
});

describe("questionnaire waves (9.4)", () => {
  it("opens each wave for 14 days from study day 0, 42 and 84, until it is answered or skipped", () => {
    const member = state(tokenOf(1));
    expect(openWave(member, "2026-12-01", {})).toBe(0);
    expect(openWave(member, addDays("2026-12-01", 13), {})).toBe(0);
    expect(openWave(member, addDays("2026-12-01", 14), {})).toBeNull();
    expect(openWave(member, addDays("2026-12-01", 42), {})).toBe(42);
    expect(openWave(member, addDays("2026-12-01", 42), { "42": { sent: true } })).toBeNull();
    // Day 84 is the day after the 12 weeks.
    expect(openWave(member, addDays("2026-12-01", 84), {})).toBe(84);
    expect(openWave(member, addDays("2026-12-01", 98), {})).toBeNull();
    expect(openWave(state(tokenOf(1), { leaving: true }), "2026-12-01", {})).toBeNull();
    expect(openWave(null, "2026-12-01", {})).toBeNull();
  });

  it("codes recall to whether it names Zayt, in either script, and keeps nothing else", () => {
    for (const text of ["Zayt", "zayt the olive", "I think it was Zait?", "زيت", "اسمه زَيْت", "ZEYT"]) {
      expect(codeRecall(text)).toBe(true);
    }
    for (const text of ["an olive", "a bird", "zaytoon", "Hafiz"]) expect(codeRecall(text)).toBe(false);
    expect(codeRecall("   ")).toBeNull();
  });

  it("codes an Arabic description of oil or olives as false, as it does in English", () => {
    for (const text of ["زيت.", "أظنه زيت", "زيت، قطرة صغيرة", "كان اسمه زيت؟"]) expect(codeRecall(text)).toBe(true);
    for (const text of [
      "زيتونة",
      "زيتونة صغيرة",
      "زيتون",
      "حبة زيتون",
      "قطرة زيت",
      "قطرة زَيت خضراء",
      "زيت زيتون",
      "زيت الزيتون",
      "الزيت",
      "زيتي",
      "شخصية زيتية",
    ]) {
      expect({ text, coded: codeRecall(text) }).toEqual({ text, coded: false });
    }
  });

  it("scores SRBAI, relative autonomy, guilt and rule answers from the items answered", () => {
    const scores = scoreAnswers({
      srbai: [6, 7, null, 5],
      autonomy: [7, 6, 5, 2, 1, null],
      guilt: [1, 2, 3],
      rules: [true, false, null],
      recall: null,
    });
    expect(scores).toEqual({
      srbai: 6,
      autonomous: 6,
      controlled: 1.5,
      rai: 4.5,
      guilt: 2,
      rulesRight: 1,
      rulesOf: 2,
    });
    expect(scoreAnswers(emptyAnswers())).toMatchObject({ srbai: null, rai: null, rulesOf: 0 });
  });

  it("sends recall only at day 84 and a skipped wave as empty", () => {
    const answers = { ...emptyAnswers(), recall: true };
    const base = { studyDay: 1, version: "1.0.25", locale: "en" as const, profile: "self" as const };
    expect(questionnaireRecord({ ...base, wave: 0, answers }).recall).toBeNull();
    expect(questionnaireRecord({ ...base, wave: 84, studyDay: 85, answers }).recall).toBe(true);
    // The study function takes study days wave to wave + 13 only. An answer sent just after midnight
    // on the last open day, or after a time zone change, stays inside its wave.
    expect(questionnaireRecord({ ...base, wave: 0, studyDay: 14, answers }).study_day).toBe(13);
    expect(questionnaireRecord({ ...base, wave: 42, studyDay: 41, answers }).study_day).toBe(42);
    expect(questionnaireRecord({ ...base, wave: 42, studyDay: 50, answers }).study_day).toBe(50);
    expect(questionnaireRecord({ ...base, wave: 0, answers: null })).toMatchObject({
      skipped: true,
      srbai: [null, null, null, null],
      recall: null,
    });
  });
});

describe("questionnaires on the device", () => {
  let store: OutboxDatabase;
  const TOKEN = tokenOf(7);

  beforeEach(async () => {
    store = await openOutboxDatabase();
    await putUserSetting(store.db, STUDY_KEY, JSON.stringify(state(TOKEN, { uploadedThrough: "2026-12-01" })));
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await store.close();
  });

  it("sends an answered wave through the study upload once, under the participant token, with no text", async () => {
    const answers = { ...emptyAnswers(), srbai: [5, 5, 4, null], rules: [true, true, true] };
    expect(await saveQuestionnaire(store.db, 0, answers, { now: new Date(2026, 11, 3, 10), language: "ar" })).toBe(
      "sent",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.example.invalid/functions/v1/study-daily");
    expect(calls[0].body).toMatchObject({ action: "survey", token: TOKEN });
    expect(calls[0].body.record).toMatchObject({ v: 1, wave: 0, study_day: 2, locale: "ar", srbai: [5, 5, 4, null] });
    expect(await readStoredForms(store.db)).toEqual({ "0": { sent: true } });
    // Answering again does nothing: the wave is closed.
    expect(await saveQuestionnaire(store.db, 0, answers, { now: new Date(2026, 11, 3, 11), language: "ar" })).toBe(
      "sent",
    );
    expect(calls).toHaveLength(1);
  });

  it("keeps a wave answered offline and sends it with the next upload run, before the daily records", async () => {
    reply = () => "offline";
    expect(await saveQuestionnaire(store.db, 0, null, { now: new Date(2026, 11, 3, 10), language: "en" })).toBe(
      "saved",
    );
    const stored = await readStoredForms(store.db);
    expect(stored["0"]).toMatchObject({ sent: false, record: { skipped: true } });

    reply = () => ({ status: 200, body: { ok: true } });
    calls.length = 0;
    await uploadStudyDays(store.db, { now: new Date(2026, 11, 7, 12), language: "en" });
    expect(calls[0].body.action).toBe("survey");
    expect(calls.slice(1).every((call) => call.body.action === "post")).toBe(true);
    expect(await readStoredForms(store.db)).toEqual({ "0": { sent: true } });
  });

  it("sends a wave answered after midnight on its last open day inside the wave's window", async () => {
    // Enrolled 2026-12-01, so study day 13 is 2026-12-14 and 00:01 on 2026-12-15 is study day 14.
    expect(await saveQuestionnaire(store.db, 0, null, { now: new Date(2026, 11, 15, 0, 1), language: "en" })).toBe(
      "sent",
    );
    expect(calls[0].body.record).toMatchObject({ wave: 0, study_day: 13 });
  });

  it("marks a refused wave as final and goes on to later waves instead of retrying it forever", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await putUserSetting(
      store.db,
      STUDY_FORMS_KEY,
      JSON.stringify({
        "0": {
          sent: false,
          record: questionnaireRecord({
            wave: 0,
            studyDay: 3,
            version: "1.0.25",
            locale: "en",
            profile: "self",
            answers: null,
          }),
        },
      }),
    );
    reply = (call) =>
      (call.body.record as { wave: number }).wave === 0
        ? { status: 400, body: { ok: false, error: "bad_request" } }
        : { status: 200, body: { ok: true } };
    expect(await saveQuestionnaire(store.db, 42, null, { now: new Date(2027, 0, 13, 10), language: "en" })).toBe(
      "sent",
    );
    expect(calls.map((call) => (call.body.record as { wave: number }).wave)).toEqual([0, 42]);
    expect(await readStoredForms(store.db)).toEqual({ "0": { sent: false, refused: true }, "42": { sent: true } });

    // The refused wave stays closed and is not sent again.
    calls.length = 0;
    await uploadStudyDays(store.db, { now: new Date(2026, 11, 7, 12), language: "en" });
    expect(calls.some((call) => call.body.action === "survey")).toBe(false);
    expect(openWave(state(TOKEN), "2026-12-05", await readStoredForms(store.db))).toBeNull();
  });

  it("reports a wave the function refuses as refused, and one held back by a failure as saved", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    reply = () => ({ status: 400, body: { ok: false, error: "bad_request" } });
    expect(await saveQuestionnaire(store.db, 0, null, { now: new Date(2026, 11, 3, 10), language: "en" })).toBe(
      "refused",
    );
    reply = () => ({ status: 503, body: { ok: false, error: "busy" } });
    await store.db.runAsync("DELETE FROM user_settings WHERE key = ?", [STUDY_FORMS_KEY]);
    expect(await saveQuestionnaire(store.db, 0, null, { now: new Date(2026, 11, 3, 10), language: "en" })).toBe(
      "saved",
    );
    expect((await readStoredForms(store.db))["0"]).toMatchObject({ sent: false, record: { wave: 0 } });
  });

  it("forgets the questionnaires with the membership, and keeps them when engagement data is cleared", async () => {
    reply = () => "offline";
    await saveQuestionnaire(store.db, 0, null, { now: new Date(2026, 11, 3, 10), language: "en" });
    await clearEngagementData(store.db);
    expect(
      parseStoredForms(
        (
          await store.db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [
            STUDY_FORMS_KEY,
          ])
        )?.value,
      ),
    ).not.toEqual({});
    reply = () => ({ status: 200, body: { ok: true } });
    expect(await leaveStudy(store.db)).toBe("left");
    expect(await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = ?", [STUDY_FORMS_KEY])).toBeNull();
  });
});

describe("summary signals (9.5)", () => {
  const event = (kind: EngagementEvent["kind"], localDate: string, key: string | null, data = {}): EngagementEvent => ({
    id: `${kind}:${localDate}:${key}:${Math.random()}`,
    kind,
    localDate,
    at: `${localDate}T10:00:00.000Z`,
    surface: kind === "pick" ? "notif" : null,
    slot: null,
    key,
    data,
  });

  it("buckets dates into the four weeks before today and bands days kept together", () => {
    expect(weekBack("2026-12-20", "2026-12-20")).toBeNull();
    expect(weekBack("2026-12-19", "2026-12-20")).toBe(1);
    expect(weekBack("2026-12-13", "2026-12-20")).toBe(1);
    expect(weekBack("2026-12-12", "2026-12-20")).toBe(2);
    expect(weekBack("2026-11-22", "2026-12-20")).toBe(4);
    expect(weekBack("2026-11-21", "2026-12-20")).toBeNull();
    expect([null, 0, 3, 7, 29, 30, 99, 365].map(togetherBand)).toEqual([null, 0, 1, 7, 7, 30, 30, 100]);
  });

  it("counts picks and opens by template key and week, Home cards and link outcomes, with no text or dates", () => {
    const today = "2026-12-20";
    const events = [
      event("pick", "2026-12-19", "notifTWirdZ1"),
      event("pick", "2026-12-18", "notifTWirdZ1"),
      event("pick", "2026-12-10", "notifTWirdZ1"),
      event("pick", "2026-12-19", "free text the row should never hold"),
      event("pick", "2026-12-19", "notUnknownKey"),
      event("home_card", "2026-12-19", "streak", { action: "shown" }),
      event("home_card", "2026-12-18", "streak", { action: "shown" }),
      event("home_card", "2026-12-18", "streak", { action: "tap" }),
      event("home_card", "2026-12-20", "streak", { action: "shown" }),
      event("home_card", "2026-12-18", "promo", { action: "shown" }),
      event("link", "2026-12-17", "sent", { cheer: "cheer" }),
      event("link", "2026-12-16", "sent", { cheer: "wave" }),
      event("link", "2026-12-15", "received", { cheer: "together" }),
      event("link", "2026-12-15", "received", { cheer: "wave" }),
      event("link", "2026-12-14", "received", { cheer: "wave" }),
      event("link", "2026-10-01", "received", { cheer: "cheer" }),
    ];
    const opens = [
      { template_id: "notifTWirdZ1", local_date: "2026-12-18", opened_at: "2026-12-18T07:00:00Z" },
      { template_id: "notifTWirdZ1", local_date: "2026-12-17", opened_at: null },
    ];
    const links = {
      mode: "account",
      userId: "u1",
      fetchedAt: "2026-12-20T00:00:00Z",
      links: [
        { id: "l1", kind: "buddy", together: { days: 12, through: "2026-12-19", onHold: false } },
        { id: "l2", kind: "teacher", together: null },
      ],
    } as unknown as LinkCache;

    const signals = summarySignals({ today, events, opens, links });

    expect(signals.templates).toEqual({
      notifTWirdZ1: { w1: { pick: 2, open: 1 }, w2: { pick: 1, open: 0 } },
    });
    expect(signals.homeCards).toEqual({ streak: { shown: 2, tapped: 1 } });
    expect(signals.links).toEqual({ cheersSent: 1, cheersReceived: 1, wavesSent: 1, wavesReceived: 2, together: 7 });
    expect(JSON.stringify(signals)).not.toMatch(/2026|free text|promo/);
  });
});

describe("the fade offer under the study (D-49)", () => {
  const fade = STUDY_EXPERIMENTS.find((entry) => entry.id === "fade")!;
  const tokens = Array.from({ length: 50 }, (_, index) => tokenOf(index));
  const lead = tokens.find((token) => assignArm(fade, token) === "lead")!;
  const fallback = tokens.find((token) => assignArm(fade, token) === "fallback")!;
  const v4Day = addDays("2026-12-01", 6 * 7);

  it("offers the slot as the release does outside the study and in the fallback arm, never in lead or the baseline", () => {
    const due = (study: StudyState | null, today: string, selfStarted: boolean, answerAsks = false) =>
      fadeDueFor({ study, today, selfStarted, answerAsks });
    expect(due(null, v4Day, true)).toBe("starts");
    expect(due(null, v4Day, false, true)).toBe("answer");
    expect(due(null, v4Day, false)).toBeNull();
    expect(due(state(fallback), v4Day, true)).toBe("starts");
    expect(due(state(fallback), v4Day, false, true)).toBe("answer");
    expect(due(state(lead), v4Day, true)).toBeNull();
    expect(due(state(lead), v4Day, false, true)).toBeNull();
    expect(due(state(fallback), "2026-12-02", true)).toBeNull();
    // After the study, or after leaving, the release's behavior returns.
    expect(due(state(lead), addDays("2026-12-01", 90), true)).toBe("starts");
    expect(due(state(lead, { leaving: true }), v4Day, true)).toBe("starts");
  });
});
