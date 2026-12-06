import { z } from "zod";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { hashSeed } from "@/lib/engagement/select";

/**
 * Engagement spec v4, 9.6 and 9.4: the on-device experiments. They run only for someone who joined
 * the study with an enrollment code and agreed to its consent screen; everyone else has no arms and
 * nothing here changes their app.
 *
 * The study is a stepped wedge of 12 weeks from the enrollment date. Each participant starts on the
 * baseline and switches to v4 after 2, 4 or 6 weeks. From the switch, Zayt's voice or the plain pool
 * is assigned once (D-45), and so is the fade arm (D-49): "lead" keeps the learned evening cue and
 * never offers the fallback slot, "fallback" offers it as the release does when its condition holds.
 * Two day-level factors vary by date: the expressive evening (off means the calm kind on every
 * surface that day, so the mood family agrees) and Zayt's sounds.
 *
 * An arm only ever takes something away: it can make the evening calm, Zayt plain, the sounds quiet
 * or hold back the fade offer, never the reverse of a choice the person made. A fallback slot the
 * person accepted before the arm applied stays theirs. Grace rules, caps and the profile
 * protections are never randomized (9.6). The baseline weeks hold every factor at its control level.
 *
 * Arms are assigned by hash(participant ID, experiment ID) for a person and hash(participant ID,
 * date, experiment ID) for a day. The participant ID is the random token made at enrollment and kept
 * on this device, so the arms need no install salt and change when someone leaves and joins again.
 */

export const STUDY_WEEKS = 12;
export const STUDY_DAYS = STUDY_WEEKS * 7;
/**
 * The consent screen's version. A new field list needs a new version and a new consent. It stays 1
 * with the fade arm and the questionnaires (GR2-04), because version 1 has reached no participant.
 */
export const STUDY_CONSENT_VERSION = 1;

export type ExperimentUnit = "person" | "day";

export type Experiment = Readonly<{
  id: StudyExperimentId;
  arms: readonly string[];
  unit: ExperimentUnit;
  /** "study": from enrollment; "v4": from the participant's switch to v4. */
  from: "study" | "v4";
  /** The pre-registered outcome (9.1). */
  outcome: string;
  /**
   * The pre-registered margin or minimum effect, in percentage points of the outcome: for "switch"
   * the version difference the study is powered for, for "voice" and "expressive" the
   * non-inferiority margins of the 9.4 decision rule, for "sounds" the day-level difference.
   */
  margin: number;
  /**
   * The harm metrics watched for this factor at each weekly look (9.4, 9.7). The harm stop compares
   * the arm against its control on each, with the alpha-spending boundary (scripts/study/analysis.py).
   */
  harm: readonly HarmMetric[];
  /**
   * The control level: the arm the baseline weeks hold, and the arm a harm stop falls back to. The
   * switch has none; its harm stop compares the v4 phase with the baseline and ends the study.
   */
  control: string | null;
}>;

export type StudyExperimentId = "switch" | "voice" | "expressive" | "sounds" | "fade";

/** The pre-registered harm metrics (docs/study/pre-registration.md, Harm stops). */
export type HarmMetric = "M-01" | "M-01b" | "M-07" | "M-09" | "M-10" | "M-22" | "guilt";

const ALL_HARMS: readonly HarmMetric[] = ["M-01", "M-01b", "M-07", "M-09", "M-10", "M-22", "guilt"];

/**
 * 9.4 as a registry. scripts/study/registry.json is this list for the analysis, and
 * tests/unit/study-boundaries.test.ts keeps the two equal. The fade arm (D-49) matters only for
 * someone who reaches the fade condition; it is assigned to everyone so assignment never depends on
 * behavior, and the analysis compares those who reached it (M-23).
 */
export const STUDY_EXPERIMENTS: readonly Experiment[] = [
  {
    id: "switch",
    arms: ["2", "4", "6"],
    unit: "person",
    from: "study",
    outcome: "M-01",
    margin: 10,
    harm: ALL_HARMS,
    control: null,
  },
  {
    id: "voice",
    arms: ["zayt", "plain"],
    unit: "person",
    from: "v4",
    outcome: "M-01",
    margin: 3,
    harm: ALL_HARMS,
    control: "plain",
  },
  {
    id: "expressive",
    arms: ["on", "off"],
    unit: "day",
    from: "v4",
    outcome: "M-01",
    margin: 2,
    harm: ["M-01", "M-01b", "M-10", "M-22", "guilt"],
    control: "off",
  },
  {
    id: "sounds",
    arms: ["on", "off"],
    unit: "day",
    from: "v4",
    outcome: "M-01",
    margin: 5,
    harm: ["M-01", "M-10", "M-09"],
    control: "off",
  },
  {
    id: "fade",
    arms: ["lead", "fallback"],
    unit: "person",
    from: "v4",
    outcome: "M-23",
    margin: 3,
    harm: ["M-01", "M-01b", "M-09"],
    control: "lead",
  },
];

function experiment(id: StudyExperimentId): Experiment {
  return STUDY_EXPERIMENTS.find((entry) => entry.id === id)!;
}

/** 9.6: a person-level arm by hash(seed, experiment) or a day-level arm by hash(seed, date, experiment). */
export function assignArm(entry: Experiment, seed: string, date?: LocalDate): string {
  const key = entry.unit === "person" ? `${seed}|${entry.id}` : `${seed}|${date ?? ""}|${entry.id}`;
  return entry.arms[hashSeed(key) % entry.arms.length]!;
}

// ─── Study state on this device ────────────────────────────────

/** Device-only: the study membership. "Clear my engagement data" keeps it; leaving is how it ends. */
export const STUDY_KEY = "device_engagement_study";
/**
 * Device-only: the participant token this device made for an enrollment that has not yet been
 * confirmed. Every retry sends the same one, so a reply lost after the server enrolled it never
 * costs the code a second use. Removed once enrollment succeeds.
 */
export const STUDY_PENDING_KEY = "device_engagement_study_pending";
/**
 * Device-only: the participant's own choices and Show my streak as last seen on each date, so a
 * record sent days later reports that date's values (9.4). Kept by "Clear my engagement data" with
 * the membership, and forgotten with it.
 */
export const STUDY_CHOICES_KEY = "device_engagement_study_choices";
/**
 * Device-only: the local date the last opt-in summary (9.5) was sent. Kept by "Clear my engagement
 * data", so clearing never shortens the 30 days between summaries.
 */
export const SUMMARY_SENT_KEY = "device_engagement_summary_sent";
/**
 * Device-only: each questionnaire wave's record until the server accepts it, then only that it was
 * sent (lib/engagement/questionnaire.ts). Kept by "Clear my engagement data" with the membership,
 * and forgotten with it.
 */
export const STUDY_FORMS_KEY = "device_engagement_study_forms";

const studyStateSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  enrolledOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  consent: z.number().int().min(1),
  /** The last date whose record the server accepted, or null before the first. */
  uploadedThrough: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  /** Leave was asked while the server could not be reached; uploads and arms stop at once. */
  leaving: z.boolean().optional(),
  /** The study number to quote to the researcher: the first 8 hex digits of the stored hash. */
  number: z
    .string()
    .regex(/^[0-9A-F]{8}$/)
    .optional(),
});

export type StudyState = z.infer<typeof studyStateSchema>;

export function parseStudyState(raw: string | null | undefined): StudyState | null {
  if (!raw) return null;
  try {
    const parsed = studyStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The study day of `date`: 0 on the enrollment date, up to STUDY_DAYS − 1; null outside the study. */
export function studyDayOf(state: StudyState, date: LocalDate): number | null {
  const day = diffDays(state.enrolledOn, date);
  return day >= 0 && day < STUDY_DAYS ? day : null;
}

/** The last date of the study. */
export function studyLastDate(state: StudyState): LocalDate {
  return addDays(state.enrolledOn, STUDY_DAYS - 1);
}

export type StudyArms = Readonly<{
  phase: "baseline" | "v4";
  switchWeek: 2 | 4 | 6;
  voice: "zayt" | "plain" | null;
  expressive: "on" | "off" | null;
  sounds: "on" | "off" | null;
  /** D-49: "lead" holds back the fallback-slot offer; null in the baseline weeks (held at lead). */
  fade: "lead" | "fallback" | null;
}>;

/** The arms on `date`, or null outside the study, after leaving, or without a membership. */
export function studyArmsOn(state: StudyState | null, date: LocalDate): StudyArms | null {
  if (!state || state.leaving) return null;
  const day = studyDayOf(state, date);
  if (day === null) return null;
  const switchWeek = Number(assignArm(experiment("switch"), state.token)) as 2 | 4 | 6;
  if (day < switchWeek * 7)
    return { phase: "baseline", switchWeek, voice: null, expressive: null, sounds: null, fade: null };
  return {
    phase: "v4",
    switchWeek,
    voice: assignArm(experiment("voice"), state.token) as "zayt" | "plain",
    expressive: assignArm(experiment("expressive"), state.token, date) as "on" | "off",
    sounds: assignArm(experiment("sounds"), state.token, date) as "on" | "off",
    fade: assignArm(experiment("fade"), state.token) as "lead" | "fallback",
  };
}

export type StudyLimits = Readonly<{
  calmEvenings: boolean;
  plainVoice: boolean;
  quietSounds: boolean;
  /** D-49 "lead": Home never offers the fallback slot. A slot already accepted is kept. */
  noFadeOffer: boolean;
}>;

/** What the arms take away on a date. The baseline holds every factor at its control level. */
export function studyLimitsOf(arms: StudyArms | null): StudyLimits {
  if (!arms) return { calmEvenings: false, plainVoice: false, quietSounds: false, noFadeOffer: false };
  if (arms.phase === "baseline") return { calmEvenings: true, plainVoice: true, quietSounds: true, noFadeOffer: true };
  return {
    calmEvenings: arms.expressive === "off",
    plainVoice: arms.voice === "plain",
    quietSounds: arms.sounds === "off",
    noFadeOffer: arms.fade === "lead",
  };
}

/** The person's own choices, which the arms can only narrow. */
export type OwnChoices = Readonly<{ calmEvenings: boolean; zaytTalks: boolean; zaytSounds: boolean }>;

/** The choices in force on `date`: the person's own, narrowed by that date's arms. */
export function choicesOn(own: OwnChoices, state: StudyState | null, date: LocalDate): OwnChoices {
  const limits = studyLimitsOf(studyArmsOn(state, date));
  return {
    calmEvenings: own.calmEvenings || limits.calmEvenings,
    zaytTalks: own.zaytTalks && !limits.plainVoice,
    zaytSounds: own.zaytSounds && !limits.quietSounds,
  };
}
