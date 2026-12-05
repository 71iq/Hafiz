import { z } from "zod";
import type { DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { installedAppVersion } from "@/lib/app-update/build-info";
import { addDays, isLocalDate, type LocalDate } from "@/lib/habit/dates";
import { loadHabitOverview } from "@/lib/habit/queries";
import { isRestDay } from "@/lib/habit/rest-days";
import { ownChoicesOf, readHabitSettings, type HabitSettings } from "@/lib/habit/settings";
import type { HabitDay } from "@/lib/habit/types";
import { sleepMinutesFor } from "@/lib/engagement/clock";
import { lifecycleFactsOn } from "@/lib/engagement/facts";
import { lifecycleOf, type LifecycleState } from "@/lib/engagement/lifecycle";
import { computeMetrics, loadMetricInputs, type MetricInputs } from "@/lib/engagement/metrics";
import {
  parseStudyState,
  STUDY_CHOICES_KEY,
  STUDY_CONSENT_VERSION,
  STUDY_KEY,
  STUDY_PENDING_KEY,
  SUMMARY_SENT_KEY,
  type StudyState,
} from "@/lib/engagement/experiments";
import {
  choicesOnDate,
  datesToUpload,
  dayOutcome,
  noteChoices,
  studyRecord,
  summaryArms,
  summaryNextDate,
  summaryPayload,
  type ChoiceLog,
  type DayChoices,
  type ReportProfile,
  type SummaryPayload,
} from "@/lib/engagement/report";
import {
  parseStoredForms,
  questionnaireRecord,
  STUDY_FORMS_KEY,
  type QuestionnaireAnswers,
  type QuestionnaireWave,
  type StoredForm,
  type StoredForms,
} from "@/lib/engagement/questionnaire";
import { diffDays } from "@/lib/habit/dates";
import { deviceClock, type DayClock } from "@/lib/notifications/clock";
import { readLinkCache } from "@/lib/engagement/links-read";
import { SIGNAL_WEEKS, summarySignals, type SignalOpen } from "@/lib/engagement/summary-signals";
import { isSupabaseConfigured, supabaseAnonKey, supabaseUrl } from "@/lib/supabase";

/**
 * Engagement spec v4, 9.4 and 9.5: the device side of the opt-in summary and the study. Both call
 * their Edge Function with the public key only, never the signed-in session, so the server cannot
 * tie a summary or a study record to an account. Offline, nothing waits on them (P-01): the summary
 * says it was not sent and the study tries again at the next start, return or background run.
 */

const REQUEST_TIMEOUT_MS = 15_000;

type Language = "en" | "ar";
export type ReportCallResult = Readonly<{ ok: true; body: Record<string, unknown> } | { ok: false; error: string }>;

/** POST to a report function as anon. No Authorization but the public key, no cookies, no session. */
export async function callReportFunction(
  name: "summary" | "study-daily",
  body: Readonly<Record<string, unknown>>,
): Promise<ReportCallResult> {
  if (!isSupabaseConfigured()) return { ok: false, error: "offline" };
  const anon = supabaseAnonKey();
  let response: Response;
  // Hermes has no AbortSignal.timeout.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    response = await fetch(`${supabaseUrl()}/functions/v1/${name}`, {
      method: "POST",
      headers: { apikey: anon, Authorization: `Bearer ${anon}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "omit",
      signal: controller.signal,
    });
  } catch {
    return { ok: false, error: "offline" };
  } finally {
    clearTimeout(timer);
  }
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  const result = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
  if (response.ok && result.ok === true) return { ok: true, body: result };
  return { ok: false, error: typeof result.error === "string" ? result.error : "failed" };
}

// ─── Shared inputs ─────────────────────────────────────────────

type ReportBase = Readonly<{
  settings: HabitSettings;
  days: readonly HabitDay[];
  inputs: MetricInputs;
  profile: ReportProfile;
}>;

async function loadReportBase(db: DatabaseExecutor, now: Date, clock: DayClock): Promise<ReportBase> {
  const overview = await loadHabitOverview(db, { now });
  const settings = overview.settings;
  const inputs = await loadMetricInputs(db, {
    now,
    clock,
    sleepMinutes: sleepMinutesFor(settings.profile, settings.sleepTime),
    setupDate: settings.setupDate,
  });
  const profile: ReportProfile = settings.profile === "child" ? "child" : settings.hafiz ? "hafiz" : "self";
  return { settings, days: overview.days, inputs, profile };
}

/** 2.6: the lifecycle state on a date, from the settled days through it. */
function lifecycleOnDate(base: ReportBase, date: LocalDate): LifecycleState {
  const restDays = (day: LocalDate) => isRestDay(base.settings.restWeekdays, day);
  const facts = lifecycleFactsOn(base.days, date, base.settings.setupDate, restDays);
  const through = new Map(base.days.filter((day) => day.localDate <= date).map((day) => [day.localDate, day]));
  return lifecycleOf({ facts, days: through, hasPlan: base.settings.hasPlan, restDays }).state;
}

// ─── Opt-in summary (9.5) ──────────────────────────────────────

async function readValue(db: DatabaseExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [key],
  );
  return row?.value ?? null;
}

export async function readSummarySent(db: DatabaseExecutor): Promise<LocalDate | null> {
  const value = await readValue(db, SUMMARY_SENT_KEY);
  return value && isLocalDate(value) ? value : null;
}

export type SummaryPreview = Readonly<{ payload: SummaryPayload; nextDate: LocalDate | null }>;

/** The summary as it would be sent now, and the date the next one may go (null: it may go now). */
export async function loadSummaryPreview(
  db: DatabaseExecutor,
  { now = new Date(), clock = deviceClock, language }: { now?: Date; clock?: DayClock; language: Language },
): Promise<SummaryPreview> {
  const base = await loadReportBase(db, now, clock);
  const today = clock.dateOf(now);
  const state = await readStudyState(db);
  const [opens, links] = await Promise.all([
    db.getAllAsync<SignalOpen>(
      "SELECT template_id, local_date, opened_at FROM notification_log WHERE opened_at IS NOT NULL AND local_date >= ?",
      [addDays(today, -SIGNAL_WEEKS * 7)],
    ),
    readLinkCache(db).catch(() => null),
  ]);
  const payload = summaryPayload({
    version: installedAppVersion(),
    locale: language,
    profile: base.profile,
    lifecycle: lifecycleOnDate(base, today),
    metrics: computeMetrics(base.inputs),
    arms: summaryArms(state, base.days, today),
    signals: summarySignals({ today, events: base.inputs.events, opens, links }),
  });
  return { payload, nextDate: summaryNextDate(await readSummarySent(db), today) };
}

export type SummarySendResult = "sent" | "too_soon" | "offline" | "failed";

/** Sends the shown summary once, and only when 30 days have passed since the last one. */
export async function sendSummary(
  db: DatabaseExecutor,
  payload: SummaryPayload,
  { now = new Date(), clock = deviceClock }: { now?: Date; clock?: DayClock } = {},
): Promise<SummarySendResult> {
  const today = clock.dateOf(now);
  if (summaryNextDate(await readSummarySent(db), today) !== null) return "too_soon";
  const result = await callReportFunction("summary", payload);
  if (!result.ok) return result.error === "offline" ? "offline" : "failed";
  await putUserSetting(db, SUMMARY_SENT_KEY, today);
  return "sent";
}

// ─── Study (9.4) ───────────────────────────────────────────────

export async function readStudyState(db: DatabaseExecutor): Promise<StudyState | null> {
  return parseStudyState(await readValue(db, STUDY_KEY));
}

async function writeStudyState(db: DatabaseExecutor, state: StudyState): Promise<void> {
  await putUserSetting(db, STUDY_KEY, JSON.stringify(state));
}

const choiceLogSchema = z.record(
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  z.object({ calmEvenings: z.boolean(), zaytTalks: z.boolean(), zaytSounds: z.boolean(), showStreak: z.boolean() }),
);

async function readChoiceLog(db: DatabaseExecutor): Promise<ChoiceLog> {
  const raw = await readValue(db, STUDY_CHOICES_KEY);
  if (!raw) return {};
  try {
    const parsed = choiceLogSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function dayChoicesOf(settings: HabitSettings): DayChoices {
  return { ...ownChoicesOf(settings), showStreak: settings.showStreak };
}

/** Notes today's own choices for the study's records, which go days later (9.4). */
async function noteStudyChoices(
  db: DatabaseExecutor,
  state: StudyState,
  today: LocalDate,
  settings: HabitSettings,
): Promise<ChoiceLog> {
  const log = await readChoiceLog(db);
  const now = dayChoicesOf(settings);
  const seen = log[today];
  const next = noteChoices(log, today, now, state.uploadedThrough);
  const unchanged =
    seen !== undefined &&
    Object.keys(next).length === Object.keys(log).length &&
    (Object.keys(now) as (keyof DayChoices)[]).every((key) => seen[key] === now[key]);
  if (!unchanged) await putUserSetting(db, STUDY_CHOICES_KEY, JSON.stringify(next));
  return next;
}

async function forgetStudy(db: DatabaseExecutor): Promise<void> {
  await db.runAsync("DELETE FROM user_settings WHERE key IN (?, ?, ?)", [
    STUDY_KEY,
    STUDY_CHOICES_KEY,
    STUDY_FORMS_KEY,
  ]);
}

// ─── Questionnaires (9.4, GR2-04) ──────────────────────────────

export async function readStoredForms(db: DatabaseExecutor): Promise<StoredForms> {
  return parseStoredForms(await readValue(db, STUDY_FORMS_KEY));
}

/**
 * Sends each wave's record the server has not yet accepted. A failure that may pass (offline, busy,
 * the server down) stops the run, and the next upload run tries again. A refused record (bad_request)
 * will be refused every time, so it is marked refused and the run goes on to the next wave. Returns
 * how many went.
 */
async function uploadStudyForms(db: DatabaseExecutor, state: StudyState): Promise<number> {
  const forms = await readStoredForms(db);
  let sent = 0;
  for (const wave of ["0", "42", "84"] as const) {
    const entry = forms[wave];
    if (!entry || !("record" in entry)) continue;
    const result = await callReportFunction("study-daily", {
      action: "survey",
      token: state.token,
      record: entry.record,
    });
    if (!result.ok && result.error === "not_enrolled") {
      await forgetStudy(db);
      break;
    }
    if (!result.ok && result.error !== "bad_request") break;
    const current = await readStudyState(db);
    if (!current || current.leaving || current.token !== state.token) break;
    const latest = await readStoredForms(db);
    const outcome: StoredForm = result.ok ? { sent: true } : { sent: false, refused: true };
    if (!result.ok) console.warn(`[Study] The study function refused questionnaire wave ${wave}.`);
    await putUserSetting(db, STUDY_FORMS_KEY, JSON.stringify({ ...latest, [wave]: outcome }));
    if (result.ok) sent += 1;
  }
  return sent;
}

/** What became of a wave's answers: sent now or before, kept to send later, or refused for good. */
export type QuestionnaireSaveResult = "sent" | "saved" | "refused";

function saveResultOf(entry: StoredForm | undefined): QuestionnaireSaveResult {
  if (entry?.sent) return "sent";
  return entry && "refused" in entry ? "refused" : "saved";
}

/**
 * A wave's form was answered (`answers`) or skipped (null). The record is kept on this device first,
 * so an answer given offline goes with a later upload run, and then sent at once when it can be.
 */
export async function saveQuestionnaire(
  db: DatabaseExecutor,
  wave: QuestionnaireWave,
  answers: QuestionnaireAnswers | null,
  { now = new Date(), clock = deviceClock, language }: { now?: Date; clock?: DayClock; language: Language },
): Promise<QuestionnaireSaveResult> {
  const state = await readStudyState(db);
  if (!state || state.leaving) return "saved";
  const key = String(wave) as "0" | "42" | "84";
  const settings = await readHabitSettings(db);
  const profile: ReportProfile = settings.profile === "child" ? "child" : settings.hafiz ? "hafiz" : "self";
  const record = questionnaireRecord({
    wave,
    studyDay: diffDays(state.enrolledOn, clock.dateOf(now)),
    version: installedAppVersion(),
    locale: language,
    profile,
    answers,
  });
  const forms = await readStoredForms(db);
  if (forms[key]) return saveResultOf(forms[key]);
  await putUserSetting(db, STUDY_FORMS_KEY, JSON.stringify({ ...forms, [key]: { sent: false, record } }));
  await uploadStudyForms(db, state).catch(() => 0);
  // This wave's own outcome: an earlier wave sent in the same run does not make this one sent.
  return saveResultOf((await readStoredForms(db))[key]);
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** 32 bytes as unpadded base64url: 43 characters. */
function base64Url(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const chunk = (bytes[index]! << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    const chars = Math.ceil((Math.min(3, bytes.length - index) * 8) / 6);
    for (let shift = 0; shift < chars; shift += 1) out += BASE64URL[(chunk >> (18 - shift * 6)) & 63];
  }
  return out;
}

type RandomSource = {
  crypto?: { getRandomValues?: (bytes: Uint8Array) => Uint8Array };
  expo?: { uuidv4?: () => string };
};

/**
 * A new participant token: 32 bytes from a cryptographic source, as 43 base64url characters. Web has
 * crypto.getRandomValues; Hermes does not, so native builds use Expo's UUID v4, which comes from the
 * platform's secure generator (SecureRandom on Android), taking the 30 random hex digits of each of
 * three UUIDs. Null when neither exists: enrollment then fails rather than use a weak token.
 */
export function newStudyToken(source: RandomSource = globalThis as RandomSource): string | null {
  const bytes = new Uint8Array(32);
  if (typeof source.crypto?.getRandomValues === "function") {
    source.crypto.getRandomValues(bytes);
    return base64Url(bytes);
  }
  if (typeof source.expo?.uuidv4 === "function") {
    let hex = "";
    for (let count = 0; count < 3; count += 1) {
      const uuid = source.expo.uuidv4().replace(/-/g, "").toLowerCase();
      if (!/^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/.test(uuid)) return null;
      // Leave out the version digit and the variant digit, which are fixed or nearly so.
      hex += uuid.slice(0, 12) + uuid.slice(13, 16) + uuid.slice(17);
    }
    for (let index = 0; index < 32; index += 1) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    return base64Url(bytes);
  }
  return null;
}

export type EnrollResult = Readonly<
  { ok: true; state: StudyState } | { ok: false; error: "bad_code" | "offline" | "failed" }
>;

/** After the consent screen: enrolls a new participant token with the code and keeps it on this device. */
export async function enrollInStudy(
  db: DatabaseExecutor,
  code: string,
  { now = new Date(), clock = deviceClock }: { now?: Date; clock?: DayClock } = {},
): Promise<EnrollResult> {
  const typed = code.toUpperCase().replace(/[\s-]/g, "");
  if (!/^[A-Z2-9]{8,12}$/.test(typed)) return { ok: false, error: "bad_code" };
  // The token is kept before the request, so a retry after a lost reply, or after the app was
  // closed, sends the same one and the server answers ok without using the code again.
  const pending = await readValue(db, STUDY_PENDING_KEY);
  const token = pending && TOKEN_PATTERN.test(pending) ? pending : newStudyToken();
  if (!token) return { ok: false, error: "failed" };
  if (token !== pending) await putUserSetting(db, STUDY_PENDING_KEY, token);
  const result = await callReportFunction("study-daily", {
    action: "enroll",
    code: typed,
    consent: STUDY_CONSENT_VERSION,
    token,
  });
  if (!result.ok) {
    if (result.error === "unknown_code" || result.error === "bad_request") return { ok: false, error: "bad_code" };
    return { ok: false, error: result.error === "offline" ? "offline" : "failed" };
  }
  const number = result.body.number;
  const state: StudyState = {
    token,
    enrolledOn: clock.dateOf(now),
    consent: STUDY_CONSENT_VERSION,
    uploadedThrough: null,
    ...(typeof number === "string" && /^[0-9A-F]{8}$/.test(number) ? { number } : {}),
  };
  await writeStudyState(db, state);
  await db.runAsync("DELETE FROM user_settings WHERE key = ?", [STUDY_PENDING_KEY]);
  await noteStudyChoices(db, state, state.enrolledOn, await readHabitSettings(db));
  return { ok: true, state };
}

/**
 * 9.4: leaving deletes the participant's rows. Arms and uploads stop at once; the membership is
 * forgotten only after the server confirms the deletion, so a leave asked offline is finished on a
 * later run rather than lost with the token.
 */
export async function leaveStudy(db: DatabaseExecutor): Promise<"left" | "pending"> {
  const state = await readStudyState(db);
  if (!state) return "left";
  if (!state.leaving) await writeStudyState(db, { ...state, leaving: true });
  const result = await callReportFunction("study-daily", { action: "leave", token: state.token });
  if (!result.ok) return "pending";
  await forgetStudy(db);
  return "left";
}

/** The day's own figures from the date's notifications and log rows. */
function dayFigures(inputs: MetricInputs, date: LocalDate, clock: DayClock) {
  const metrics = computeMetrics({
    ...inputs,
    now: clock.at(addDays(date, 1), 0),
    notifications: inputs.notifications.filter((row) => row.local_date === date),
    events: inputs.events.filter((event) => event.localDate === date),
  });
  return { m05: metrics.m05, m09: metrics.m09, m10: metrics.m10 };
}

/** The metrics as they stood at the end of `date`: only rows through that date. */
function metricsAtEndOf(inputs: MetricInputs, date: LocalDate, clock: DayClock) {
  return computeMetrics({
    ...inputs,
    now: clock.at(addDays(date, 1), 0),
    days: inputs.days.filter((day) => day.localDate <= date),
    sessions: inputs.sessions.filter((session) => session.localDate <= date),
    notifications: inputs.notifications.filter((row) => row.local_date <= date),
    events: inputs.events.filter((event) => event.localDate <= date),
  });
}

/**
 * 9.4: one record for each finished study date not yet accepted, oldest first, at most 14 a run.
 * Stops at the first failure and tries again next time; finishes a pending leave first.
 */
export async function uploadStudyDays(
  db: DatabaseExecutor,
  { now = new Date(), clock = deviceClock, language }: { now?: Date; clock?: DayClock; language: Language },
): Promise<number> {
  let state = await readStudyState(db);
  if (!state) return 0;
  if (state.leaving) {
    await leaveStudy(db);
    return 0;
  }
  const today = clock.dateOf(now);
  const choices = await noteStudyChoices(db, state, today, await readHabitSettings(db));
  await uploadStudyForms(db, state);
  const refreshed = await readStudyState(db);
  if (!refreshed || refreshed.leaving) return 0;
  const dates = datesToUpload(state, today);
  if (dates.length === 0) return 0;
  const base = await loadReportBase(db, now, clock);
  const byDate = new Map(base.days.map((day) => [day.localDate, day]));
  const choicesNow = dayChoicesOf(base.settings);
  let sent = 0;
  for (const date of dates) {
    const { showStreak, ...own } = choicesOnDate(choices, date, choicesNow);
    const record = studyRecord({
      state,
      date,
      version: installedAppVersion(),
      locale: language,
      profile: base.profile,
      lifecycle: lifecycleOnDate(base, date),
      own,
      showStreak,
      status: dayOutcome(byDate.get(date), date, today, isRestDay(base.settings.restWeekdays, date)),
      evening: base.inputs.events.find((event) => event.kind === "evening" && event.localDate === date)?.key ?? null,
      day: dayFigures(base.inputs, date, clock),
      metrics: metricsAtEndOf(base.inputs, date, clock),
    });
    if (!record) break;
    const result = await callReportFunction("study-daily", { action: "post", token: state.token, day: date, record });
    if (!result.ok) {
      // The server no longer knows this participant (deleted by the researcher): stop the study here.
      if (result.error === "not_enrolled") await forgetStudy(db);
      break;
    }
    // Re-read, so a leave asked while this ran is never overwritten.
    const current = await readStudyState(db);
    if (!current || current.leaving || current.token !== state.token) break;
    state = { ...current, uploadedThrough: date };
    await writeStudyState(db, state);
    sent += 1;
  }
  return sent;
}
