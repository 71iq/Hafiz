import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import vm from "node:vm";
import ts from "typescript";
import { STUDY_CONSENT_FIELDS } from "@/components/habit/RhythmReports";
import { putUserSetting } from "@/lib/database/user-settings";
import { EVENING_KINDS } from "@/lib/engagement/evening";
import {
  assignArm,
  STUDY_CONSENT_VERSION,
  STUDY_EXPERIMENTS,
  STUDY_FORMS_KEY,
  STUDY_KEY,
  STUDY_WEEKS,
  studyArmsOn,
  studyLimitsOf,
  type StudyState,
} from "@/lib/engagement/experiments";
import type { LinkCache } from "@/lib/engagement/links";
import { clearEngagementData, type EngagementEvent } from "@/lib/engagement/log";
import { computeMetrics } from "@/lib/engagement/metrics";
import {
  codeRecall,
  emptyAnswers,
  openWave,
  parseStoredForms,
  questionnaireRecord,
  scoreAnswers,
} from "@/lib/engagement/questionnaire";
import { STUDY_RECORD_VERSION, studyRecord, summaryArms, summaryPayload } from "@/lib/engagement/report";
import { leaveStudy, readStoredForms, saveQuestionnaire, uploadStudyDays } from "@/lib/engagement/report-load";
import { HOME_CARD_IDS, summarySignals, togetherBand, weekBack, type SummarySignals } from "@/lib/engagement/summary-signals";
import { fadeDueFor } from "@/lib/engagement/timing-load";
import { addDays } from "@/lib/habit/dates";
import { deviceClock } from "@/lib/notifications/clock";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { expectSource, readSource } from "@/tests/jest/source-contract";

const yaml = require("js-yaml") as { load: (text: string) => unknown };

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabaseUrl: () => "https://api.example.invalid",
  supabaseAnonKey: () => "public-anon-key",
}));
jest.mock("@/lib/app-update/build-info", () => ({ installedAppVersion: () => "1.0.25" }));

const sha256 = (value: string) => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const tokenOf = (index: number) => `${index}`.padStart(43, "T");
const makeState = (token: string, extra: Partial<StudyState> = {}): StudyState => ({
  token,
  enrolledOn: "2026-12-01",
  consent: 1,
  uploadedThrough: null,
  ...extra,
});

function runAlphaSpending(looks: number, alpha: number) {
  const output = execFileSync(process.execPath, ["scripts/study/alpha-spending.cjs", String(looks), String(alpha)], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  return {
    raw: output.trim().split("\n"),
    rows: output.trim().split("\n").map((line) => {
      const [look, fraction, spent, z] = line.split("\t").map(Number);
      return { look, fraction, spent, z };
    }),
  };
}

describe("study boundaries & pre-registration (9.4)", () => {
  const doc = readSource("docs/study/pre-registration.md").replace(/ {2,}/g, " ");

  it("matches published 5-look OBF values, spends 0.05 monotonically over 12 looks, and matches pre-registration & registry", () => {
    const z5 = runAlphaSpending(5, 0.025).rows.map((r) => r.z);
    [4.877, 3.357, 2.68, 2.29, 2.031].forEach((expected, i) => expect(z5[i]).toBeCloseTo(expected, 2));

    const { raw, rows } = runAlphaSpending(STUDY_WEEKS, 0.05);
    expect(rows.at(-1)!.spent).toBeCloseTo(0.05, 6);
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i].spent).toBeGreaterThanOrEqual(rows[i - 1].spent);
      expect(rows[i].z).toBeLessThan(rows[i - 1].z);
    }
    for (const line of raw) expect(doc).toContain(`| ${line.split("\t").join(" | ")} |`);

    expect(JSON.parse(readSource("scripts/study/registry.json"))).toEqual({
      weeks: STUDY_WEEKS,
      alpha: 0.05,
      experiments: JSON.parse(JSON.stringify(STUDY_EXPERIMENTS)),
    });
    expectSource(doc, {
      contain: [
        "scripts/study/analysis.py",
        "scripts/study/synthetic.py",
        "scripts/study/requirements.txt",
        "components/habit/StudyForm.tsx",
        "lib/engagement/questionnaire.ts",
        "Status: ready to file",
        "## Filing steps",
        "3 percentage points",
        "2 points",
        ...STUDY_EXPERIMENTS.map((e) => `\`${e.id}\``),
        ...STUDY_CONSENT_FIELDS.map((k) => `\`${k}\``),
      ],
    });
  });
});

describe("fade arm, questionnaire logic & summary signals (D-49, 9.4, 9.5)", () => {
  const fade = STUDY_EXPERIMENTS.find((e) => e.id === "fade")!;
  const v4Day = addDays("2026-12-01", 6 * 7);

  it("assigns fade deterministically and independently, gates offer in lead/baseline, and records v2 arms", () => {
    expect(fade).toMatchObject({ arms: ["lead", "fallback"], unit: "person", from: "v4", outcome: "M-23", control: "lead" });
    expect(fade.harm).toEqual(expect.arrayContaining(["M-01", "M-01b"]));
    for (const e of STUDY_EXPERIMENTS) expect(e.harm.length).toBeGreaterThan(0);

    const tokens = Array.from({ length: 400 }, (_, i) => tokenOf(i));
    const fallbackCount = tokens.filter((t) => assignArm(fade, t) === "fallback").length;
    expect(fallbackCount).toBeGreaterThan(160);
    expect(fallbackCount).toBeLessThan(240);
    const voice = STUDY_EXPERIMENTS.find((e) => e.id === "voice")!;
    const both = tokens.filter((t) => assignArm(fade, t) === "fallback" && assignArm(voice, t) === "zayt").length;
    expect(both).toBeGreaterThan(60);
    expect(both).toBeLessThan(140);
    for (const t of tokens.slice(0, 20)) {
      expect(studyArmsOn(makeState(t), v4Day)!.fade).toBe(studyArmsOn(makeState(t), addDays(v4Day, 20))!.fade);
    }

    const lead = tokens.find((t) => assignArm(fade, t) === "lead")!;
    const fallback = tokens.find((t) => assignArm(fade, t) === "fallback")!;
    expect(studyArmsOn(makeState(lead), "2026-12-01")!.fade).toBeNull();
    expect(studyLimitsOf(studyArmsOn(makeState(lead), "2026-12-01")).noFadeOffer).toBe(true);
    expect(studyLimitsOf(studyArmsOn(makeState(lead), v4Day)).noFadeOffer).toBe(true);
    expect(studyLimitsOf(studyArmsOn(makeState(fallback), v4Day)).noFadeOffer).toBe(false);
    expect(studyLimitsOf(null).noFadeOffer).toBe(false);

    const due = (s: StudyState | null, today: string, selfStarted: boolean, answerAsks = false) =>
      fadeDueFor({ study: s, today, selfStarted, answerAsks });
    expect(due(null, v4Day, true)).toBe("starts");
    expect(due(null, v4Day, false, true)).toBe("answer");
    expect(due(null, v4Day, false)).toBeNull();
    expect(due(makeState(fallback), v4Day, true)).toBe("starts");
    expect(due(makeState(fallback), v4Day, false, true)).toBe("answer");
    expect(due(makeState(lead), v4Day, true)).toBeNull();
    expect(due(makeState(lead), v4Day, false, true)).toBeNull();
    expect(due(makeState(fallback), "2026-12-02", true)).toBeNull();
    expect(due(makeState(lead), addDays("2026-12-01", 90), true)).toBe("starts");
    expect(due(makeState(lead, { leaving: true }), v4Day, true)).toBe("starts");

    const tok = tokenOf(3);
    const metrics = computeMetrics({ now: new Date(2027, 0, 20), clock: deviceClock, days: [], setupDate: "2026-12-01", sessions: [], notifications: [], events: [], sleepMinutes: 23 * 60 });
    const rec = studyRecord({ state: makeState(tok), date: v4Day, version: "1.0.25", locale: "en", profile: "self", lifecycle: "LS-3", own: { calmEvenings: false, zaytTalks: true, zaytSounds: true }, showStreak: true, status: "same_day", evening: null, day: {}, metrics })!;
    expect(rec.v).toBe(STUDY_RECORD_VERSION);
    expect(rec.arms.fade).toBe(assignArm(fade, tok));
    const allArms = summaryArms(makeState(tok), [], addDays(v4Day, 1));
    const fadeArms = allArms.filter((a) => a.experiment === "fade");
    expect(fadeArms).toHaveLength(1);
    expect(fadeArms[0]).toMatchObject({ arm: assignArm(fade, tok), kept: 0, days: allArms.find((a) => a.experiment === "phase" && a.arm === "v4")!.days });
  });

  it("opens waves 0/42/84 for 14 days, codes en/ar recall, scores scales, and bounds study_day", () => {
    const member = makeState(tokenOf(1));
    expect(openWave(member, "2026-12-01", {})).toBe(0);
    expect(openWave(member, addDays("2026-12-01", 13), {})).toBe(0);
    expect(openWave(member, addDays("2026-12-01", 14), {})).toBeNull();
    expect(openWave(member, addDays("2026-12-01", 42), {})).toBe(42);
    expect(openWave(member, addDays("2026-12-01", 42), { "42": { sent: true } })).toBeNull();
    expect(openWave(member, addDays("2026-12-01", 84), {})).toBe(84);
    expect(openWave(member, addDays("2026-12-01", 98), {})).toBeNull();
    expect(openWave(makeState(tokenOf(1), { leaving: true }), "2026-12-01", {})).toBeNull();
    expect(openWave(null, "2026-12-01", {})).toBeNull();

    for (const t of ["Zayt", "zayt the olive", "I think it was Zait?", "زيت", "اسمه زَيْت", "ZEYT", "زيت.", "أظنه زيت", "زيت، قطرة صغيرة", "كان اسمه زيت؟"]) {
      expect(codeRecall(t)).toBe(true);
    }
    for (const t of ["an olive", "a bird", "zaytoon", "Hafiz", "زيتونة", "زيتونة صغيرة", "زيتون", "حبة زيتون", "قطرة زيت", "قطرة زَيت خضراء", "زيت زيتون", "زيت الزيتون", "الزيت", "زيتي", "شخصية زيتية"]) {
      expect({ t, coded: codeRecall(t) }).toEqual({ t, coded: false });
    }
    expect(codeRecall("   ")).toBeNull();

    expect(scoreAnswers({ srbai: [6, 7, null, 5], autonomy: [7, 6, 5, 2, 1, null], guilt: [1, 2, 3], rules: [true, false, null], recall: null })).toEqual({
      srbai: 6, autonomous: 6, controlled: 1.5, rai: 4.5, guilt: 2, rulesRight: 1, rulesOf: 2,
    });
    expect(scoreAnswers(emptyAnswers())).toMatchObject({ srbai: null, rai: null, rulesOf: 0 });

    const answers = { ...emptyAnswers(), recall: true };
    const base = { studyDay: 1, version: "1.0.25", locale: "en" as const, profile: "self" as const };
    expect(questionnaireRecord({ ...base, wave: 0, answers }).recall).toBeNull();
    expect(questionnaireRecord({ ...base, wave: 84, studyDay: 85, answers }).recall).toBe(true);
    expect(questionnaireRecord({ ...base, wave: 0, studyDay: 14, answers }).study_day).toBe(13);
    expect(questionnaireRecord({ ...base, wave: 42, studyDay: 41, answers }).study_day).toBe(42);
    expect(questionnaireRecord({ ...base, wave: 42, studyDay: 50, answers }).study_day).toBe(50);
    expect(questionnaireRecord({ ...base, wave: 0, answers: null })).toMatchObject({ skipped: true, srbai: [null, null, null, null], recall: null });
  });

  it("buckets summary signals by week and together-band with no text or dates", () => {
    expect([
      weekBack("2026-12-20", "2026-12-20"),
      weekBack("2026-12-19", "2026-12-20"),
      weekBack("2026-12-13", "2026-12-20"),
      weekBack("2026-12-12", "2026-12-20"),
      weekBack("2026-11-22", "2026-12-20"),
      weekBack("2026-11-21", "2026-12-20"),
    ]).toEqual([null, 1, 1, 2, 4, null]);
    expect([null, 0, 3, 7, 29, 30, 99, 365].map(togetherBand)).toEqual([null, 0, 1, 7, 7, 30, 30, 100]);

    const ev = (kind: EngagementEvent["kind"], localDate: string, key: string | null, data = {}): EngagementEvent => ({
      id: `${kind}:${localDate}:${key}:${Math.random()}`,
      kind,
      localDate,
      at: `${localDate}T10:00:00.000Z`,
      surface: kind === "pick" ? "notif" : null,
      slot: null,
      key,
      data,
    });
    const signals = summarySignals({
      today: "2026-12-20",
      events: [
        ev("pick", "2026-12-19", "notifTWirdZ1"),
        ev("pick", "2026-12-18", "notifTWirdZ1"),
        ev("pick", "2026-12-10", "notifTWirdZ1"),
        ev("pick", "2026-12-19", "free text the row should never hold"),
        ev("pick", "2026-12-19", "notUnknownKey"),
        ev("home_card", "2026-12-19", "streak", { action: "shown" }),
        ev("home_card", "2026-12-18", "streak", { action: "shown" }),
        ev("home_card", "2026-12-18", "streak", { action: "tap" }),
        ev("home_card", "2026-12-20", "streak", { action: "shown" }),
        ev("home_card", "2026-12-18", "promo", { action: "shown" }),
        ev("link", "2026-12-17", "sent", { cheer: "cheer" }),
        ev("link", "2026-12-16", "sent", { cheer: "wave" }),
        ev("link", "2026-12-15", "received", { cheer: "together" }),
        ev("link", "2026-12-15", "received", { cheer: "wave" }),
        ev("link", "2026-12-14", "received", { cheer: "wave" }),
        ev("link", "2026-10-01", "received", { cheer: "cheer" }),
      ],
      opens: [
        { template_id: "notifTWirdZ1", local_date: "2026-12-18", opened_at: "2026-12-18T07:00:00Z" },
        { template_id: "notifTWirdZ1", local_date: "2026-12-17", opened_at: null },
      ],
      links: {
        mode: "account",
        userId: "u1",
        fetchedAt: "2026-12-20T00:00:00Z",
        links: [
          { id: "l1", kind: "buddy", together: { days: 12, through: "2026-12-19", onHold: false } },
          { id: "l2", kind: "teacher", together: null },
        ],
      } as unknown as LinkCache,
    });
    expect(signals).toEqual({
      templates: { notifTWirdZ1: { w1: { pick: 2, open: 1 }, w2: { pick: 1, open: 0 } } },
      homeCards: { streak: { shown: 2, tapped: 1 } },
      links: { cheersSent: 1, cheersReceived: 1, wavesSent: 1, wavesReceived: 2, together: 7 },
    });
    expect(JSON.stringify(signals)).not.toMatch(/2026|free text|promo/);
  });
});

describe("questionnaires on the device (SQLite + fetch)", () => {
  type Call = { url: string; body: Record<string, unknown> };
  const calls: Call[] = [];
  const origFetch = global.fetch;
  let reply: (call: Call) => { status: number; body: unknown } | "offline" = () => ({ status: 200, body: { ok: true } });
  let store: OutboxDatabase;
  const TOKEN = tokenOf(7);

  beforeEach(async () => {
    calls.length = 0;
    reply = () => ({ status: 200, body: { ok: true } });
    global.fetch = jest.fn(async (url: string, init: { body: string }) => {
      const call = { url, body: JSON.parse(init.body) as Record<string, unknown> };
      calls.push(call);
      const ans = reply(call);
      if (ans === "offline") throw new TypeError("Network request failed");
      return new Response(JSON.stringify(ans.body), { status: ans.status });
    }) as unknown as typeof fetch;
    store = await openOutboxDatabase();
    await putUserSetting(store.db, STUDY_KEY, JSON.stringify(makeState(TOKEN, { uploadedThrough: "2026-12-01" })));
  });
  afterEach(async () => {
    global.fetch = origFetch;
    jest.restoreAllMocks();
    await store.close();
  });

  it("uploads once under participant token, clamps midnight day-14, and flushes offline surveys before daily posts", async () => {
    const answers = { ...emptyAnswers(), srbai: [5, 5, 4, null], rules: [true, true, true] };
    expect(await saveQuestionnaire(store.db, 0, answers, { now: new Date(2026, 11, 3, 10), language: "ar" })).toBe("sent");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.example.invalid/functions/v1/study-daily");
    expect(calls[0].body).toMatchObject({ action: "survey", token: TOKEN });
    expect(calls[0].body.record).toMatchObject({ v: 1, wave: 0, study_day: 2, locale: "ar", srbai: [5, 5, 4, null] });
    expect(await readStoredForms(store.db)).toEqual({ "0": { sent: true } });
    expect(await saveQuestionnaire(store.db, 0, answers, { now: new Date(2026, 11, 3, 11), language: "ar" })).toBe("sent");
    expect(calls).toHaveLength(1);

    await store.db.runAsync("DELETE FROM user_settings WHERE key = ?", [STUDY_FORMS_KEY]);
    calls.length = 0;
    expect(await saveQuestionnaire(store.db, 0, null, { now: new Date(2026, 11, 15, 0, 1), language: "en" })).toBe("sent");
    expect(calls[0].body.record).toMatchObject({ wave: 0, study_day: 13 });

    await store.db.runAsync("DELETE FROM user_settings WHERE key = ?", [STUDY_FORMS_KEY]);
    reply = () => "offline";
    expect(await saveQuestionnaire(store.db, 0, null, { now: new Date(2026, 11, 3, 10), language: "en" })).toBe("saved");
    expect((await readStoredForms(store.db))["0"]).toMatchObject({ sent: false, record: { skipped: true } });

    reply = () => ({ status: 200, body: { ok: true } });
    calls.length = 0;
    await uploadStudyDays(store.db, { now: new Date(2026, 11, 7, 12), language: "en" });
    expect(calls[0].body.action).toBe("survey");
    expect(calls.slice(1).every((c) => c.body.action === "post")).toBe(true);
    expect(await readStoredForms(store.db)).toEqual({ "0": { sent: true } });
  });

  it("finalizes refused waves, retries 503s, preserves forms across engagement clear, and deletes on leave", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    await putUserSetting(store.db, STUDY_FORMS_KEY, JSON.stringify({
      "0": { sent: false, record: questionnaireRecord({ wave: 0, studyDay: 3, version: "1.0.25", locale: "en", profile: "self", answers: null }) },
    }));
    reply = (call) =>
      (call.body.record as { wave: number }).wave === 0
        ? { status: 400, body: { ok: false, error: "bad_request" } }
        : { status: 200, body: { ok: true } };
    expect(await saveQuestionnaire(store.db, 42, null, { now: new Date(2027, 0, 13, 10), language: "en" })).toBe("sent");
    expect(calls.map((c) => (c.body.record as { wave: number }).wave)).toEqual([0, 42]);
    expect(await readStoredForms(store.db)).toEqual({ "0": { sent: false, refused: true }, "42": { sent: true } });

    calls.length = 0;
    await uploadStudyDays(store.db, { now: new Date(2026, 11, 7, 12), language: "en" });
    expect(calls.some((c) => c.body.action === "survey")).toBe(false);
    expect(openWave(makeState(TOKEN), "2026-12-05", await readStoredForms(store.db))).toBeNull();

    await store.db.runAsync("DELETE FROM user_settings WHERE key = ?", [STUDY_FORMS_KEY]);
    reply = () => ({ status: 400, body: { ok: false, error: "bad_request" } });
    expect(await saveQuestionnaire(store.db, 0, null, { now: new Date(2026, 11, 3, 10), language: "en" })).toBe("refused");
    await store.db.runAsync("DELETE FROM user_settings WHERE key = ?", [STUDY_FORMS_KEY]);
    reply = () => ({ status: 503, body: { ok: false, error: "busy" } });
    expect(await saveQuestionnaire(store.db, 0, null, { now: new Date(2026, 11, 3, 10), language: "en" })).toBe("saved");
    expect((await readStoredForms(store.db))["0"]).toMatchObject({ sent: false, record: { wave: 0 } });

    await clearEngagementData(store.db);
    const row = await store.db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [STUDY_FORMS_KEY]);
    expect(parseStoredForms(row?.value)).not.toEqual({});
    reply = () => ({ status: 200, body: { ok: true } });
    expect(await leaveStudy(store.db)).toBe("left");
    expect(await store.db.getFirstAsync("SELECT value FROM user_settings WHERE key = ?", [STUDY_FORMS_KEY])).toBeNull();
  });
});

describe("summary & study-daily Edge Functions & access-log exclusion (9.4, 9.5)", () => {
  type Handler = (request: Request) => Promise<Response>;
  type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
  const TOKEN = "Q".repeat(43);
  const STATE: StudyState = { token: TOKEN, enrolledOn: "2026-12-01", consent: 1, uploadedThrough: null };
  const NOW = new Date(2026, 11, 20, 10, 0, 0);
  const SIGNALS: SummarySignals = {
    templates: { notifTWirdZ1: { w1: { pick: 6, open: 2 }, w3: { pick: 23, open: 0 } }, "se.done": { w2: { pick: 3, open: 0 } } },
    homeCards: { streak: { shown: 26, tapped: 4 }, timing: { shown: 1, tapped: 1 } },
    links: { cheersSent: 2, cheersReceived: 5, wavesSent: 1, wavesReceived: 0, together: 7 },
  };
  const compiled = {
    summary: ts.transpileModule(readSource("supabase/functions/summary/index.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    "study-daily": ts.transpileModule(readSource("supabase/functions/study-daily/index.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
  };
  function startFn(name: "summary" | "study-daily", answer: (rpc: string, body: Record<string, unknown>) => unknown) {
    let handler: Handler | null = null;
    const sent: Sent[] = [];
    const logged: unknown[] = [];
    const env: Record<string, string> = { SUPABASE_URL: "https://api.example.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-key" };
    vm.runInNewContext(compiled[name], {
      Deno: { serve: (next: Handler) => void (handler = next), env: { get: (k: string) => env[k] } },
      AbortSignal, crypto: crypto.webcrypto, TextEncoder, Uint8Array, String, Array, Object, Number, Math, JSON, Set, Response, btoa,
      console: { log: (...a: unknown[]) => logged.push(a), warn: (...a: unknown[]) => logged.push(a), error: (...a: unknown[]) => logged.push(a) },
      fetch: async (url: string, init: { headers: Record<string, string>; body: string }) => {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        sent.push({ url, headers: init.headers, body });
        const r = answer(url.split("/rpc/")[1] ?? "", body);
        return r instanceof Response ? r : Response.json(r);
      },
    });
    const call = async (body: unknown, method = "POST") => {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      const res = await handler!({ method, text: async () => text } as unknown as Request);
      return { status: res.status, body: res.status === 204 ? null : await res.json() };
    };
    return { call, sent, logged };
  }
  const makeMetrics = () => computeMetrics({
    now: NOW, clock: deviceClock,
    days: [{ localDate: "2026-12-18", status: "done", fullMet: false }, { localDate: "2026-12-19", status: "made_up", fullMet: false }],
    setupDate: "2026-12-01",
    sessions: [{ startedAt: new Date(2026, 11, 18, 20, 0).toISOString(), localDate: "2026-12-18", minimumMet: true }],
    notifications: [], events: [], sleepMinutes: 23 * 60,
  });
  const makeSummary = () => summaryPayload({
    version: "1.0.25", locale: "ar", profile: "self", lifecycle: "LS-3",
    metrics: makeMetrics(), arms: [{ experiment: "phase", arm: "baseline", days: 14, kept: 9 }], signals: SIGNALS,
  });
  const makeRecord = (date = "2026-12-19", evening = "gain") => studyRecord({
    state: STATE, date, version: "1.0.25", locale: "en", profile: "child", lifecycle: "LS-2",
    own: { calmEvenings: false, zaytTalks: true, zaytSounds: true }, showStreak: true, status: "made_up", evening,
    day: { m05: { delivered: 1, started: 1, minimum: 0 } }, metrics: makeMetrics(),
  })!;

  it("summary: accepts v1/v2 payloads with rounded signals, enforces strict schema, and maps busy/upstream", async () => {
    const fn = startFn("summary", () => ({ ok: true }));
    const payload = makeSummary();
    expect(payload.signals).toEqual({
      templates: { notifTWirdZ1: { w1: { pick: 6, open: 2 }, w3: { pick: 25, open: 0 } }, "se.done": { w2: { pick: 3, open: 0 } } },
      homeCards: { streak: { shown: 25, tapped: 4 }, timing: { shown: 1, tapped: 1 } },
      links: { cheersSent: 2, cheersReceived: 5, wavesSent: 1, wavesReceived: 0, together: 7 },
    });
    expect(await fn.call(payload)).toEqual({ status: 200, body: { ok: true } });
    expect(fn.sent).toHaveLength(1);
    expect(fn.sent[0].url).toBe("https://api.example.invalid/rest/v1/rpc/summary_submit");
    expect(fn.sent[0].headers.Authorization).toBe("Bearer synthetic-service-key");
    expect(fn.sent[0].body).toEqual({ report: JSON.parse(JSON.stringify(payload)) });
    expect(fn.logged).toEqual([]);

    const { signals: _s, ...withoutSignals } = payload;
    const v1 = { ...withoutSignals, v: 1 };
    expect(await fn.call(v1)).toEqual({ status: 200, body: { ok: true } });
    expect(fn.sent[1].body).toEqual({ report: JSON.parse(JSON.stringify(v1)) });

    const listedCards = /const HOME_CARDS = new Set\(\[([^\]]*)\]\)/.exec(readSource("supabase/functions/summary/index.ts"))![1].match(/"[^"]+"/g)!;
    expect(listedCards.map((e) => JSON.parse(e))).toEqual([...HOME_CARD_IDS]);

    const strict = startFn("summary", () => ({ ok: true }));
    const sig = payload.signals as unknown as SummarySignals;
    const badBodies: unknown[] = [
      { ...payload, user_id: "00000000-0000-4000-8000-000000000001" },
      { ...payload, device: "abc" },
      { ...payload, tz: "Asia/Riyadh" },
      { ...payload, salt: "salt_123" },
      { ...payload, metrics: { ...payload.metrics, m01: { count: 1, of: 2, note: "my reason" } } },
      { ...payload, metrics: { ...payload.metrics, m10: [1, 2] } },
      { ...payload, metrics: { "user@example.com": 1 } },
      { ...payload, arms: [{ experiment: "voice", arm: "loud", days: 1, kept: 0 }] },
      { ...payload, arms: [{ experiment: "voice", arm: "zayt", days: 1, kept: 2 }] },
      { ...payload, app: "1.0.25 (Pixel 8)" },
      { ...v1, signals: payload.signals },
      withoutSignals,
      { ...payload, v: 3 },
      "not json",
      ...[
        { ...sig, templates: { notifTWirdZ1: { "2026-12-14": { pick: 1, open: 0 } } } },
        { ...sig, templates: { notifTWirdZ1: { w5: { pick: 1, open: 0 } } } },
        { ...sig, templates: { "Assalamu alaikum, Amina": { w1: { pick: 1, open: 0 } } } },
        { ...sig, templates: { notifTWirdZ1: { w1: { pick: 1, open: 0, text: 1 } } } },
        { ...sig, templates: { notifTWirdZ1: { w1: { pick: 1.5, open: 0 } } } },
        { ...sig, homeCards: { promo: { shown: 1, tapped: 0 } } },
        { ...sig, links: { ...sig.links, together: 12 } },
        { ...sig, links: { ...sig.links, buddy: 1 } },
        { ...sig, extra: {} },
      ].map((signals) => ({ ...payload, signals })),
    ];
    for (const body of badBodies) expect((await strict.call(body)).status).toBe(400);
    expect((await strict.call({ big: "x".repeat(70_000) })).status).toBe(413);
    expect(strict.sent).toEqual([]);

    expect((await startFn("summary", () => ({ ok: false, error: "busy" })).call(payload)).body).toEqual({ ok: false, error: "busy" });
    expect(await startFn("summary", () => new Response("no", { status: 500 })).call(payload)).toEqual({ status: 502, body: { ok: false, error: "upstream" } });
  });

  it("study-daily: hashes token/code on enroll, post, survey and leave, and rejects malformed payloads", async () => {
    const enrollFn = startFn("study-daily", () => ({ ok: true }));
    expect(await enrollFn.call({ action: "enroll", code: "ab3k-7mqx-p2", consent: STUDY_CONSENT_VERSION, token: TOKEN })).toEqual({
      status: 200,
      body: { ok: true, number: sha256(TOKEN).slice(0, 8).toUpperCase() },
    });
    expect(enrollFn.sent[0].url).toBe("https://api.example.invalid/rest/v1/rpc/study_enroll");
    expect(enrollFn.sent[0].body).toEqual({ code_hash: sha256("AB3K7MQXP2"), participant_hash: sha256(TOKEN), consent_version: 1 });
    expect(JSON.stringify(enrollFn.sent)).not.toContain(TOKEN);

    const retry = { action: "enroll", code: "AB3K7MQX", consent: 1, token: TOKEN };
    expect(await enrollFn.call(retry)).toEqual(await enrollFn.call(retry));
    expect(enrollFn.sent[2].body).toEqual(enrollFn.sent[1].body);
    expect(await startFn("study-daily", () => ({ ok: false, error: "unknown_code" })).call(retry)).toEqual({ status: 404, body: { ok: false, error: "unknown_code" } });

    const badEnroll = startFn("study-daily", () => ({ ok: true }));
    for (const body of [
      { action: "enroll", code: "AB3K7MQX", consent: 2, token: TOKEN },
      { action: "enroll", code: "AB3K7MQX", consent: 1, token: TOKEN, email: "a@b.c" },
      { action: "enroll", code: "short", consent: 1, token: TOKEN },
      { action: "enroll", code: "AB3K7MQX", consent: 1 },
      { action: "enroll", code: "AB3K7MQX", consent: 1, token: "short" },
    ]) expect((await badEnroll.call(body)).status).toBe(400);
    expect(badEnroll.sent).toEqual([]);

    const postFn = startFn("study-daily", () => ({ ok: true }));
    const day = makeRecord();
    expect(day.v).toBe(2);
    expect(day.arms).toHaveProperty("fade");
    expect(await postFn.call({ action: "post", token: TOKEN, day: "2026-12-19", record: day })).toEqual({ status: 200, body: { ok: true } });
    expect(postFn.sent[0].url).toBe("https://api.example.invalid/rest/v1/rpc/study_post_day");
    expect(postFn.sent[0].body).toEqual({ participant_hash: sha256(TOKEN), day: "2026-12-19", record: JSON.parse(JSON.stringify(day)) });
    expect(JSON.stringify(postFn.sent)).not.toContain(TOKEN);

    const { fade: _f, ...oldArms } = day.arms;
    const oldDay = { ...day, v: 1, arms: oldArms };
    expect((await postFn.call({ action: "post", token: TOKEN, day: "2026-12-19", record: oldDay })).status).toBe(200);
    expect(postFn.sent[1].body.record).toEqual(JSON.parse(JSON.stringify(oldDay)));

    const evFn = startFn("study-daily", () => ({ ok: true }));
    for (const kind of EVENING_KINDS) {
      const r = makeRecord("2026-12-19", kind);
      expect(r.evening).toBe(kind);
      expect((await evFn.call({ action: "post", token: TOKEN, day: "2026-12-19", record: r })).status).toBe(200);
    }
    expect(evFn.sent.map((s) => (s.body.record as { evening: string }).evening)).toEqual([...EVENING_KINDS]);
    expect(makeRecord("2026-12-19", "Gain Evening").evening).toBeNull();
    expect(makeRecord("2026-12-19", "unknown_kind").evening).toBeNull();
    const listedKinds = /const EVENING_KINDS = new Set\(\[([^\]]*)\]\)/.exec(readSource("supabase/functions/study-daily/index.ts"))![1].match(/"[^"]+"/g)!;
    expect(listedKinds.map((e) => JSON.parse(e))).toEqual([...EVENING_KINDS]);

    const badPost = startFn("study-daily", () => ({ ok: true }));
    for (const r of [
      { ...day, user_id: "u1" }, { ...day, tz: "Europe/London" }, { ...day, evening: "Gain Evening" },
      { ...day, evening: "streak_stake" }, { ...day, status: "felt bad" }, { ...day, own: { ...day.own, listener: true } },
      { ...day, arms: { ...day.arms, phase: "baseline", voice: "zayt" } }, { ...day, day: { note: "text" } },
      { ...oldDay, arms: day.arms }, { ...day, arms: oldArms },
      { ...day, arms: { ...day.arms, phase: "baseline", voice: null, expressive: null, sounds: null, fade: "lead" } },
      { ...day, arms: { ...day.arms, fade: "sometimes" } },
    ]) expect((await badPost.call({ action: "post", token: TOKEN, day: "2026-12-19", record: r })).status).toBe(400);
    expect((await badPost.call({ action: "post", token: "short", day: "2026-12-19", record: day })).status).toBe(400);
    expect(badPost.sent).toEqual([]);

    const surveyFn = startFn("study-daily", () => ({ ok: true }));
    const form84 = questionnaireRecord({ wave: 84, studyDay: 86, version: "1.0.25", locale: "ar", profile: "self", answers: { ...emptyAnswers(), srbai: [5, 6, null, 4], guilt: [1, 2, 1], rules: [true, false, null], recall: true } });
    expect(await surveyFn.call({ action: "survey", token: TOKEN, record: form84 })).toEqual({ status: 200, body: { ok: true } });
    expect(surveyFn.sent[0].url).toBe("https://api.example.invalid/rest/v1/rpc/study_post_survey");
    expect(surveyFn.sent[0].body).toEqual({ participant_hash: sha256(TOKEN), wave: 84, answers: JSON.parse(JSON.stringify(form84)) });
    expect(JSON.stringify(surveyFn.sent)).not.toContain(TOKEN);
    expect((await surveyFn.call({ action: "survey", token: TOKEN, record: questionnaireRecord({ wave: 0, studyDay: 0, version: "1.0.25", locale: "en", profile: "child", answers: null }) })).status).toBe(200);

    const badSurvey = startFn("study-daily", () => ({ ok: true }));
    const form42 = questionnaireRecord({ wave: 42, studyDay: 43, version: "1.0.25", locale: "en", profile: "self", answers: emptyAnswers() });
    for (const r of [
      { ...form42, recall: "Zayt" }, { ...form42, recall: true }, { ...form42, srbai: [8, null, null, null] },
      { ...form42, guilt: [6, null, null] }, { ...form42, autonomy: [1, 2, 3] }, { ...form42, rules: ["a", null, null] },
      { ...form42, wave: 7 }, { ...form42, study_day: 60 }, { ...form42, note: "felt tired" },
      { ...form42, skipped: true, srbai: [3, null, null, null] },
    ]) expect((await badSurvey.call({ action: "survey", token: TOKEN, record: r })).status).toBe(400);
    expect((await badSurvey.call({ action: "survey", token: TOKEN, record: form42, extra: 1 })).status).toBe(400);
    expect(badSurvey.sent).toEqual([]);

    const leaveFn = startFn("study-daily", () => ({ ok: true }));
    expect(await leaveFn.call({ action: "leave", token: TOKEN })).toEqual({ status: 200, body: { ok: true } });
    expect(leaveFn.sent[0]).toMatchObject({ url: "https://api.example.invalid/rest/v1/rpc/study_leave", body: { participant_hash: sha256(TOKEN) } });
    expect((await startFn("study-daily", () => ({ ok: false, error: "not_enrolled" })).call({ action: "post", token: TOKEN, day: "2026-12-19", record: day })).body).toEqual({ ok: false, error: "not_enrolled" });
  });

  it("excludes summary & study-daily routes from Caddy and Envoy access logs and mounts the Envoy template", () => {
    const lines = readSource("deploy/hetzner/Caddyfile").split("\n").map((l) => l.trim());
    const pathsOf = (prefix: string) => (lines.find((l) => l.startsWith(prefix)) ?? "").split(/\s+/).slice(2);
    expect(pathsOf("@client_api path ")).toEqual(expect.arrayContaining(["/functions/v1/summary", "/functions/v1/study-daily"]));
    expect(pathsOf("@private_reports path ")).toEqual(["/functions/v1/summary", "/functions/v1/summary/*", "/functions/v1/study-daily", "/functions/v1/study-daily/*"]);
    expect(lines).toContain("log_skip @private_reports");

    const template = yaml.load(readSource("deploy/hetzner/envoy-lds.template.yaml")) as {
      resources: { filter_chains: { filters: { typed_config: { access_log: { filter: { and_filter: { filters: { header_filter: { header: Record<string, unknown> } }[] } } }[] } }[] }[] }[];
    };
    const logs = template.resources[0].filter_chains[0].filters[0].typed_config.access_log;
    expect(logs).toHaveLength(1);
    const headers = logs[0].filter.and_filter.filters.map((e) => e.header_filter.header);
    expect(headers.map((h) => h.name)).toEqual(["x-envoy-original-path", ":path"]);
    const logged = (original: string, current: string) =>
      headers.every((h) => {
        const value = h.name === ":path" ? current : original;
        const matches = new RegExp(`^(?:${(h.string_match as { safe_regex: { regex: string } }).safe_regex.regex})$`).test(value);
        return h.invert_match === true && h.treat_missing_header_as_empty === true ? !matches : matches;
      });
    for (const [orig, cur, expected] of [
      ["/functions/v1/summary", "/summary", false],
      ["/functions/v1/study-daily", "/study-daily", false],
      ["/functions/v1/study-daily?x=1", "/study-daily?x=1", false],
      ["", "/functions/v1/summary", false],
      ["/functions/v1/qf-content", "/qf-content", true],
      ["/functions/v1/summaryx", "/summaryx", true],
      ["", "/rest/v1/profiles", true],
    ] as const) expect(logged(orig, cur)).toBe(expected);

    const compose = readSource("deploy/hetzner/docker-compose.private.yml");
    const gateway = compose.slice(compose.indexOf("  api-gw:"), compose.indexOf("\n  db:"));
    expect(gateway).toContain("    volumes:\n      - /etc/hafiz/envoy-lds.template.yaml:/etc/envoy/lds.template.yaml:ro\n");
  });
});
