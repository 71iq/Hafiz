import { toArabicNumber } from "@/lib/arabic";
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import type { StepAmount } from "@/lib/engagement/step";
import { weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { notificationsStrings, type NotificationStringKey } from "@/lib/i18n/features/notifications";
import { strings } from "@/lib/i18n/strings";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import type { PrayerName } from "@/lib/prayer/times";
import type { NotificationType, PlannedSlot } from "@/lib/notifications/types";

/**
 * Engagement spec v4, 8.1 and 8.2: the reminder bank for the deployed reminder types. A slot's family
 * picks its pool (the start, morning, gain evening, bedtime, make-up, grace note, earn-back, Later,
 * comeback tier or al-Kahf), and a template is eligible only when every value and predicate it
 * needs holds, so copy never mentions a surah, a streak, a grace day or a prayer it cannot stand
 * behind. Zayt lines need Show Zayt.
 *
 * Kinds that need the planner's evening kinds and stakes (WP-09) are not in this bank yet: the
 * grace-stake, streak, month, milestone, buddy and first-week evenings, and the `stake.streak`,
 * `stake.grace`, `restart` and `hold` lines. Those lines are never eligible here.
 *
 * Template values (PlannedSlot.vars) are raw: counts as numbers, prayers and cutoffs as keys or
 * "HH:MM", steps encoded by encodeStep, the earn-back path as its 8.2.9 key with `pathWeekday`.
 * Flags are 1 when true:
 * - streakShown: Show streak is on (lines with the `streak` predicate).
 * - zayt: Show Zayt is on.
 * - am, pm: the slot is before 12:00, or from 12:00 to 17:00.
 * - graceCovers: a held grace day covers yesterday if it is not made up (8.2.6 `grace` lines).
 * - graceYesterday: the grace day a grace note reports was yesterday, so a line may say "yesterday".
 * - hasPlan: a hifz plan is saved, so a line may say the plan is set.
 * - awake: the slot comes at a time the user chose, or after W, the wake time after last night
 *   (2.3), so a line may say "today". Before W the night still belongs to yesterday. A family's `*`
 *   line never needs it, because 8.0 keeps the `*` line eligible when predicates remove the rest.
 * - reviewLeft: today's review is known to be left (REMIND-07).
 */
export type TemplateVar =
  | "days"
  | "nextDays"
  | "g"
  | "surah"
  | "prayer"
  | "cutoff"
  | "step"
  | "makeUpStep"
  | "lifetime"
  | "path"
  | "pathWeekday"
  | "streakShown"
  | "zayt"
  | "am"
  | "pm"
  | "graceCovers"
  | "graceYesterday"
  | "hasPlan"
  | "awake"
  | "ramadan"
  | "reviewLeft";

/** The pool a slot draws from. */
export type TemplateFamily =
  | "wird"
  | "start"
  | "gain"
  | "bedtime"
  | "makeUp"
  | "graceUsed"
  | "earnBack"
  | "later"
  | "comebackShort"
  | "comeback7"
  | "comeback14"
  | "comeback30"
  | "season"
  | "kahf"
  | "review";

export type NotificationTemplate = Readonly<{
  /** The string key, also stored as the notification log's template_id. */
  id: string;
  type: NotificationType;
  family: TemplateFamily;
  key: NotificationStringKey;
  needs: readonly TemplateVar[];
  /** Flags that must be absent (8.2.6: a make-up line without `grace` is for a day no grace day covers). */
  without: readonly TemplateVar[];
  zayt: boolean;
  /** The family's `*` line. */
  fallback: boolean;
}>;

/** Which type each family belongs to. */
const FAMILY_TYPE: Readonly<Record<TemplateFamily, NotificationType>> = {
  wird: "wird_reminder",
  start: "wird_reminder",
  gain: "streak_at_risk",
  bedtime: "late_reminder",
  makeUp: "makeup_window",
  graceUsed: "grace_used",
  earnBack: "earnback_open",
  later: "remind_later",
  comebackShort: "comeback",
  comeback7: "comeback",
  comeback14: "comeback",
  comeback30: "comeback",
  season: "comeback",
  kahf: "friday_kahf",
  review: "review_reminder",
};

/** The default family of a type, when the planner names none. */
export const TYPE_FAMILY: Readonly<Record<NotificationType, TemplateFamily>> = {
  wird_reminder: "wird",
  streak_at_risk: "gain",
  remind_later: "later",
  late_reminder: "bedtime",
  makeup_window: "makeUp",
  grace_used: "graceUsed",
  earnback_open: "earnBack",
  friday_kahf: "kahf",
  comeback: "comebackShort",
  review_reminder: "review",
};

/** Variables a line can print, mapped to the planner's value; aliases (8.0) share one value. */
const VARIABLE_VALUE: Readonly<Record<string, TemplateVar>> = {
  days: "days",
  n: "days",
  nextDays: "nextDays",
  g: "g",
  surah: "surah",
  prayer: "prayer",
  cutoff: "cutoff",
  step: "step",
  makeUpStep: "makeUpStep",
  lifetime: "lifetime",
  lifetimeN: "lifetime",
  path: "path",
};

/** Predicates the planner can prove today, and the flag or value each needs. */
const PREDICATE_NEEDS: Readonly<Record<string, readonly TemplateVar[]>> = {
  am: ["am"],
  pm: ["pm"],
  S: ["surah"],
  prayer: ["prayer"],
  streak: ["streakShown"],
  "L3+": ["lifetime"],
  grace: ["graceCovers"],
  cond: [],
};

const GAP_TIER = /^gap (2-6|7-13|14-29|30\+)$/;

function templateFromMeta(key: string, meta: CopyMeta): NotificationTemplate | null {
  if (meta.surface !== "notification") return null;
  const family = meta.family as TemplateFamily;
  if (!(family in FAMILY_TYPE)) return null;
  const needs = new Set<TemplateVar>();
  for (const pred of meta.preds ?? []) {
    if (GAP_TIER.test(pred)) continue;
    const required = PREDICATE_NEEDS[pred];
    // A predicate the planner cannot prove yet (P, N, hz, best, wb, light, stakes) keeps the line out.
    if (!required) return null;
    for (const name of required) needs.add(name);
  }
  const en = notificationsStrings.en[key as NotificationStringKey];
  for (const match of en.matchAll(/\{\{([^}:]+)(?::\w+)?\}\}/g)) {
    const value = VARIABLE_VALUE[match[1]];
    if (!value) return null;
    needs.add(value);
  }
  if (/\bplan\b/i.test(en)) needs.add("hasPlan");
  const sayToday = /\btoday/i.test(en) || /اليوم/.test(notificationsStrings.ar[key as NotificationStringKey]);
  if (sayToday && meta.fallback !== true) needs.add("awake");
  // 8.2.7 lines that say "yesterday" are true only on the day after the grace day.
  if (family === "graceUsed" && /yesterday/i.test(en)) needs.add("graceYesterday");
  const zayt = meta.voice === "zayt";
  if (zayt) needs.add("zayt");
  // A season line is the Ramadan invitation, which a dormant user gets on its first day (6.3).
  if (family === "season") needs.add("ramadan");
  const without: TemplateVar[] = [];
  if (family === "makeUp" && !needs.has("graceCovers")) without.push("graceCovers");
  return {
    id: key,
    type: FAMILY_TYPE[family],
    family,
    key: key as NotificationStringKey,
    needs: [...needs],
    without,
    zayt,
    fallback: meta.fallback === true,
  };
}

/** REMIND-07's second sitting keeps its deployed lines (8.12); 6 to 8 only today, when review is known to be left. */
const REVIEW_TEMPLATES: readonly NotificationTemplate[] = [1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({
  id: `review_reminder.${index}`,
  type: "review_reminder",
  family: "review",
  key: `notifTReview${index}` as NotificationStringKey,
  needs: index >= 6 ? ["reviewLeft"] : [],
  without: [],
  zayt: false,
  fallback: index === 1,
}));

export const NOTIFICATION_TEMPLATES: readonly NotificationTemplate[] = [
  ...Object.entries(COPY_META).flatMap(([key, meta]) => templateFromMeta(key, meta as CopyMeta) ?? []),
  ...REVIEW_TEMPLATES,
];

const BY_ID = new Map(NOTIFICATION_TEMPLATES.map((template) => [template.id, template]));

export function templateById(id: string): NotificationTemplate | undefined {
  return BY_ID.get(id);
}

/** NOT-12: a template is not repeated within 15 days for the same type. */
export const NO_REPEAT_DAYS = 15;
const DAY_MS = 86_400_000;

export type TemplateUse = Readonly<{ templateId: string; at: Date }>;
export type TemplateVars = Readonly<Partial<Record<TemplateVar, string | number>>>;

function present(vars: TemplateVars, name: TemplateVar): boolean {
  const value = vars[name];
  return value !== undefined && value !== null && value !== "";
}

function eligible(template: NotificationTemplate, vars: TemplateVars): boolean {
  return template.needs.every((name) => present(vars, name)) && template.without.every((name) => !present(vars, name));
}

function eligiblePool(
  type: NotificationType,
  family: TemplateFamily | undefined,
  vars: TemplateVars,
): NotificationTemplate[] {
  const name = family ?? TYPE_FAMILY[type];
  return NOTIFICATION_TEMPLATES.filter(
    (template) => template.type === type && template.family === name && eligible(template, vars),
  );
}

/** Whether a slot of this type and family has a line it can stand behind with these values. */
export function hasTemplate(type: NotificationType, family: TemplateFamily | undefined, vars: TemplateVars): boolean {
  return eligiblePool(type, family, vars).length > 0;
}

/**
 * Picks a template of the slot's family: at random among eligible templates not used in the last 15
 * days, falling back to the least recently used eligible template. With Show Zayt on, Zayt lines and
 * plain lines share the pool; off, only plain lines are eligible. Returns null when no template of
 * the family has what it needs.
 */
export function chooseTemplate(input: {
  type: NotificationType;
  family?: TemplateFamily;
  at: Date;
  vars: TemplateVars;
  history: readonly TemplateUse[];
  random: () => number;
  preferredId?: string | null;
}): NotificationTemplate | null {
  const { at, vars, history, random } = input;
  const usable = eligiblePool(input.type, input.family, vars);
  if (usable.length === 0) return null;

  const preferred = input.preferredId ? usable.find((template) => template.id === input.preferredId) : undefined;
  if (preferred) return preferred;

  const lastUse = new Map<string, number>();
  for (const use of history) {
    const time = use.at.getTime();
    if (time > at.getTime()) continue;
    lastUse.set(use.templateId, Math.max(lastUse.get(use.templateId) ?? -Infinity, time));
  }
  const fresh = usable.filter((template) => {
    const last = lastUse.get(template.id);
    return last === undefined || at.getTime() - last >= NO_REPEAT_DAYS * DAY_MS;
  });
  if (fresh.length > 0) {
    const index = Math.min(fresh.length - 1, Math.floor(random() * fresh.length));
    return fresh[index];
  }
  return [...usable].sort((a, b) => (lastUse.get(a.id) ?? -Infinity) - (lastUse.get(b.id) ?? -Infinity))[0];
}

const PRAYER_KEYS: Readonly<Record<PrayerName, NotificationStringKey>> = {
  fajr: "notifPrayerFajr",
  dhuhr: "notifPrayerDhuhr",
  asr: "notifPrayerAsr",
  maghrib: "notifPrayerMaghrib",
  isha: "notifPrayerIsha",
};

export type Language = "en" | "ar";

export function prayerLabel(prayer: PrayerName, language: Language): string {
  return notificationsStrings[language][PRAYER_KEYS[prayer]];
}

/** Digits for display: Arabic-Indic in Arabic. */
export function localizeDigits(value: string | number, language: Language): string {
  const text = String(value);
  return language === "ar" ? text.replace(/\d/g, (digit) => toArabicNumber(Number(digit))) : text;
}

export type SurahNames = (surah: number, language: Language) => string | null;

/** A step amount as a template value: "pages:1", "minutes:5", "newLines:3", "lessThanPage", "fewCards". */
export function encodeStep(amount: StepAmount): string {
  switch (amount.unit) {
    case "pages":
      return `pages:${amount.pages}`;
    case "minutes":
      return `minutes:${amount.minutes}`;
    case "newLines":
      return `newLines:${amount.lines}`;
    case "lessThanPage":
    case "fewCards":
      return amount.unit;
  }
}

export function decodeStep(value: string | number | undefined): StepAmount | null {
  if (typeof value !== "string") return null;
  const [unit, raw] = value.split(":");
  const n = Number(raw);
  if (unit === "lessThanPage" || unit === "fewCards") return { unit };
  if (!Number.isFinite(n) || n <= 0) return null;
  if (unit === "pages") return { unit, pages: n };
  if (unit === "minutes") return { unit, minutes: n };
  if (unit === "newLines") return { unit, lines: n };
  return null;
}

const WEEKDAY_KEYS = [
  "habitWeekdaySunday",
  "habitWeekdayMonday",
  "habitWeekdayTuesday",
  "habitWeekdayWednesday",
  "habitWeekdayThursday",
  "habitWeekdayFriday",
  "habitWeekdaySaturday",
] as const;

export function weekdayName(date: LocalDate, language: Language): string {
  return strings[language][WEEKDAY_KEYS[weekdayOf(date)]];
}

/** A cutoff or clock value: a prayer key in the prayer's name, "HH:MM" as a short time. */
function timeValue(raw: string | number, language: Language): string {
  const text = String(raw);
  if (text in PRAYER_KEYS) return prayerLabel(text as PrayerName, language);
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (match) return formatClockMinutesForDisplay(Number(match[1]) * 60 + Number(match[2]), language);
  return localizeDigits(text, language);
}

/** The title of a family; the gain evening says the streak only while it is shown (8.1). */
function titleKeyOf(family: TemplateFamily, vars: Readonly<Record<string, string | number>>): string {
  switch (family) {
    case "wird":
    case "graceUsed":
      return "notifTitleWird";
    case "start":
      return "notifTitleStart";
    case "gain":
      return vars.streakShown && vars.days !== undefined ? "notifTitleGain" : "notifTitleTonight";
    case "bedtime":
      return "notifTitleLate";
    case "makeUp":
      return "notifTitleMakeUp";
    case "earnBack":
      return "notifTitleEarnBack";
    case "later":
      return "notifTitleLater";
    case "kahf":
      return "notifTitleKahf";
    case "review":
      return "notifTitleReview";
    case "comebackShort":
    case "comeback7":
    case "comeback14":
    case "comeback30":
    case "season":
      return "notifTitleComeback";
  }
}

/** The slot's values, worded for `language`. */
function copyValues(
  vars: Readonly<Record<string, string | number>>,
  language: Language,
  surahNames: SurahNames,
): CopyValues {
  const values: Record<string, CopyValues[string]> = {};
  for (const [name, raw] of Object.entries(vars)) {
    if (raw === undefined || raw === null) continue;
    switch (name) {
      case "prayer":
        values.prayer = prayerLabel(raw as PrayerName, language);
        break;
      case "cutoff":
        values.cutoff = timeValue(raw, language);
        break;
      case "surah": {
        const surahName = surahNames(Number(raw), language);
        if (surahName) values.surah = surahName;
        break;
      }
      case "step":
      case "makeUpStep": {
        const amount = decodeStep(raw);
        if (amount) values[name] = amount;
        break;
      }
      case "days":
      case "nextDays":
      case "g":
      case "lifetime":
        values[name] = Number(raw);
        break;
      default:
        break;
    }
  }
  if (typeof vars.path === "string") {
    const weekday =
      typeof vars.pathWeekday === "string" ? weekdayName(vars.pathWeekday as LocalDate, language) : undefined;
    const path = renderCopy(vars.path, { weekday }, { language });
    if (path) values.path = path;
  }
  return values;
}

/**
 * The title and body for a planned slot in `language`. A slot whose template is gone (an older plan)
 * or whose values no longer fill it falls back to its family's always-true line.
 */
export function renderNotification(
  slot: Pick<PlannedSlot, "type" | "templateId" | "vars">,
  language: Language,
  surahNames: SurahNames,
): { title: string; body: string } {
  const template = templateById(slot.templateId);
  const family = template?.family ?? TYPE_FAMILY[slot.type];
  const values = copyValues(slot.vars, language, surahNames);
  const options = { language } as const;
  const title =
    renderCopy(titleKeyOf(family, slot.vars), values, options) ?? notificationsStrings[language].notifTitleWird;
  const body = template ? renderCopy(template.key, values, options) : null;
  if (body !== null) return { title, body };
  const fallback = NOTIFICATION_TEMPLATES.find(
    (item) => item.family === family && !item.zayt && eligible(item, slot.vars),
  );
  const fallbackBody = fallback ? renderCopy(fallback.key, values, options) : null;
  return { title, body: fallbackBody ?? notificationsStrings[language].notifTLaterP3 };
}
