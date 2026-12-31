import { toArabicNumber } from "@/lib/arabic";
import { copyTemplate, renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { activeCopyPackLines, copyPackVersion } from "@/lib/engagement/copy-pack-registry";
import { pooledStats, selectLine, type LineStats, type LineUse } from "@/lib/engagement/select";
import type { StepAmount } from "@/lib/engagement/step";
import { weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { notificationsStrings, type NotificationStringKey } from "@/lib/i18n/features/notifications";
import { strings } from "@/lib/i18n/strings";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import type { PrayerName } from "@/lib/prayer/times";
import { COUNTED_FOR_BACKOFF, WIRD_TYPES, type NotificationType, type PlannedSlot } from "@/lib/notifications/types";

/**
 * Engagement spec v4, D-57 and 3.9: premise arcs. Some Zayt premises move on as Zayt grows, so a line
 * that belongs to an earlier stage of the story leaves the eligible set before the weights apply.
 */
type ArcStage = Readonly<{ lifetimeTier: number }>;

const ARC_RULES: Readonly<Record<string, (stage: ArcStage) => boolean>> = {
  notifTGainZ4: (stage) => stage.lifetimeTier < 3,
};

/** Whether a line fits the arc's stage. A line outside every arc always fits. */
export function premiseArcAllows(key: string, stage: ArcStage | null): boolean {
  const rule = ARC_RULES[key];
  return rule === undefined || stage === null || rule(stage);
}

/** The keys an arc governs, for tests. */
export const ARC_KEYS: readonly string[] = Object.keys(ARC_RULES);

/**
 * Engagement spec v4, 8.1 and 8.2: the reminder bank for the deployed reminder types. A slot's family
 * picks its pool (the start, morning, gain evening, bedtime, make-up, grace note, earn-back, Later,
 * comeback tier or al-Kahf), and a template is eligible only when every value and predicate it
 * needs holds, so copy never mentions a surah, a streak, a grace day or a prayer it cannot stand
 * behind. Zayt lines need Show Zayt.
 *
 * The evening cue draws from the family of its evening kind (2.5.1): first week, calm, grace stake,
 * streak, milestone, month, buddy or gain. Stake lines need the planner's proof: `stake.streak` lines need
 * loss words allowed at the slot (lossWords) and the matching `restart` or `hold`; `stake.grace`
 * lines need grace-stake words (graceStakeWords). The buddy lines need the buddy's name (`buddy`), and
 * notifTBuddyZ4 the days kept together (`togetherDays`). Lines tagged `adult` need an adult profile. The morning follows the lifecycle
 * (2.6): the first-week family in LS-2 and the returning family in LS-9.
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
 * - adult: the profile is not a child (8.0 child eligibility).
 * - lossWords, graceStakeWords: realDeadline allows the streak ending, or the grace stake, at the slot.
 * - restart, hold: what happens after the deadline (2.4 afterDeadline).
 * - dayOrd: the first-week day tonight would make, or the earn-back window day; fwDay its number.
 * - first: the current run is the first (firstRun); one: a one-page minimum on a page plan.
 * - kDays, milestoneDays, lifetimeMilestone: the milestone evening's distance and target, by kind.
 * - needDays, count, target: the month ring's wird days still needed, so far and its target.
 * - yW: yesterday is a wird day.
 * - season: the season of an invitation (3.1), "ramadan" or "muharram"; a line names its own.
 * - l3: 8 wird days or more before the date, the LS-3 entry (`L3+`, 3.3).
 * - multiDevice: another device was active in the last 7 days (2.9.3), so the evening kinds,
 *   bedtime, make-up and earn-back families use only their `cond` lines.
 * - best, longestDays: the best streak is not the run that just ended (`best`), and the best streak
 *   when it is 7 days or more and the streak is shown (`longest ≥ 7`).
 * - ramadan: the date is in Ramadan, for `!ramadan` lines.
 * - lifetimeTier: the lifetime tier before the date (D-35), for the premise arcs (D-57).
 * - occasion: which landmark (8.2.12: month, year, eid, anniversary, week) or quiet notice (8.2.16:
 *   ease, weekly, stopStart, stop) a slot is; a line of those families names its own.
 * - month: the Hijri month a landmark starts, 1 to 12, for {{month}} and {{month:gen}}.
 * - weekday: the week-start weekday (0 is Sunday) the weekly quiet notice names.
 * - buddy, togetherDays: the buddy evening's linked person (D-51) and, when both share it, the days
 *   kept together (notifTBuddyZ4, `together shown`).
 */
type TemplateVar =
  | "days"
  | "nextDays"
  | "g"
  | "surah"
  | "prayer"
  | "cutoff"
  | "step"
  | "makeUpStep"
  | "fullStep"
  | "hz"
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
  | "reviewLeft"
  | "adult"
  | "lossWords"
  | "graceStakeWords"
  | "restart"
  | "hold"
  | "dayOrd"
  | "first"
  | "one"
  | "kDays"
  | "milestoneDays"
  | "lifetimeMilestone"
  | "needDays"
  | "count"
  | "target"
  | "yW"
  | "season"
  | "l3"
  | "multiDevice"
  | "best"
  | "longestDays"
  | "lifetimeTier"
  | "occasion"
  | "month"
  | "weekday"
  | "buddy"
  | "togetherDays"
  | "page"
  | "pageCount";

/** The pool a slot draws from. */
export type TemplateFamily =
  | "wird"
  | "start"
  | "firstWeekMorning"
  | "returning"
  | "gain"
  | "firstWeekEvening"
  | "calm"
  | "graceStake"
  | "streakEvening"
  | "milestone"
  | "monthEvening"
  | "buddyEvening"
  | "bedtime"
  | "makeUp"
  | "graceUsed"
  | "earnBack"
  | "earnBackDay"
  | "later"
  | "comebackShort"
  | "comeback7"
  | "comeback14"
  | "comeback30"
  | "landmark"
  | "season"
  | "kahf"
  | "kahfMerged"
  | "quiet"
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
  /** Values a number must take: the first-week day (`day 4 to 6`) or the milestone distance (`k = 1`). */
  values: Readonly<Partial<Record<TemplateVar, readonly number[]>>>;
  /** A `stake.streak` line: the notification carries notifTitleStreak (8.2.5, 8.2.6). */
  stakeStreak: boolean;
  zayt: boolean;
  /** The family's `*` line. */
  fallback: boolean;
  /** A season line names its season (8.2.15), so it needs the slot's season to be that one. */
  season?: string;
  /** A landmark or quiet-notice line names its occasion (8.2.12, 8.2.16), so it needs the slot's. */
  occasion?: string;
  /** A `cond` line reads true even if today was done on another device (2.9.3). */
  cond: boolean;
}>;

/** Which type each family belongs to. */
const FAMILY_TYPE: Readonly<Record<TemplateFamily, NotificationType>> = {
  wird: "wird_reminder",
  start: "wird_reminder",
  firstWeekMorning: "wird_reminder",
  returning: "wird_reminder",
  gain: "streak_at_risk",
  firstWeekEvening: "streak_at_risk",
  calm: "streak_at_risk",
  graceStake: "streak_at_risk",
  streakEvening: "streak_at_risk",
  milestone: "streak_at_risk",
  monthEvening: "streak_at_risk",
  buddyEvening: "streak_at_risk",
  bedtime: "late_reminder",
  makeUp: "makeup_window",
  graceUsed: "grace_used",
  earnBack: "earnback_open",
  earnBackDay: "wird_reminder",
  later: "remind_later",
  comebackShort: "comeback",
  comeback7: "comeback",
  comeback14: "comeback",
  comeback30: "comeback",
  landmark: "comeback",
  season: "season",
  kahf: "friday_kahf",
  kahfMerged: "friday_kahf",
  quiet: "quiet_notice",
  review: "review_reminder",
};

/** The default family of a type, when the planner names none. */
const TYPE_FAMILY: Readonly<Record<NotificationType, TemplateFamily>> = {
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
  quiet_notice: "quiet",
  season: "season",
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
  fullStep: "fullStep",
  lifetime: "lifetime",
  lifetimeN: "lifetime",
  path: "path",
  dayOrd: "dayOrd",
  kDays: "kDays",
  k: "kDays",
  milestone: "milestoneDays",
  milestoneDays: "milestoneDays",
  lifetimeMilestone: "lifetimeMilestone",
  lifetimeMilestoneN: "lifetimeMilestone",
  needDays: "needDays",
  need: "needDays",
  count: "count",
  target: "target",
  longestDays: "longestDays",
  month: "month",
  weekday: "weekday",
  buddy: "buddy",
  togetherDays: "togetherDays",
};

/** Predicates the planner can prove today, and the flag or value each needs. */
const PREDICATE_NEEDS: Readonly<Record<string, readonly TemplateVar[]>> = {
  am: ["am"],
  pm: ["pm"],
  hz: ["hz", "fullStep"],
  S: ["surah"],
  prayer: ["prayer"],
  streak: ["streakShown"],
  "L3+": ["l3"],
  grace: ["graceCovers"],
  cond: [],
  // No cheer prefix exists yet (3.17), so a line that never takes one is always eligible.
  noPrefix: [],
  first: ["first"],
  yW: ["yW"],
  one: ["one"],
  "stake.streak": ["lossWords"],
  "stake.grace": ["graceStakeWords"],
  restart: ["restart"],
  hold: ["hold"],
  // The milestone evening's lifetime lines (8.2.4); the planner sets the value only for that kind.
  lifetime: ["lifetimeMilestone"],
  best: ["best"],
  "longest ≥ 7": ["longestDays"],
  "together shown": ["togetherDays"],
  // GR1-06: a seasonal copy-pack line for dates in Ramadan only.
  ramadan: ["ramadan"],
};

/** Predicates that fix a number: the first-week day and the milestone distance (8.2.4). */
const PREDICATE_VALUES: readonly Readonly<{ pattern: RegExp; name: TemplateVar }>[] = [
  { pattern: /^day (\d)(?: to (\d))?$/, name: "dayOrd" },
  // 8.2.3: the first-week morning names the next wird day's number, which the planner puts in dayOrd.
  { pattern: /^next (\d)(?: to (\d))?$/, name: "dayOrd" },
  { pattern: /^k (?:= )?(\d)(?: to (\d))?$/, name: "kDays" },
];

function predicateValues(pred: string): { name: TemplateVar; values: number[] } | null {
  for (const { pattern, name } of PREDICATE_VALUES) {
    const match = pattern.exec(pred);
    if (!match) continue;
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    return { name, values: Array.from({ length: to - from + 1 }, (_, index) => from + index) };
  }
  return null;
}

/** Bank keys a second family shares (8.2.4: notifTEveP1 and notifTEveP2c exist once in lib/i18n). */
type SharedFamily = Readonly<{ family: TemplateFamily; fallback: boolean; without?: TemplateVar }>;
const SHARED_FAMILIES: Readonly<Record<string, readonly SharedFamily[]>> = {
  // The ordinary step remains eligible on a short return with the streak hidden.
  notifTWirdP1: [{ family: "comebackShort", fallback: true, without: "streakShown" }],
  notifTEveP1: [
    { family: "firstWeekEvening", fallback: true },
    { family: "calm", fallback: true },
  ],
  notifTEveP2c: [{ family: "calm", fallback: false }],
};

const GAP_TIER = /^gap (2-6|7-13|14-29|30\+)$/;

/** 8.2.15: each season line and the season it names. */
const SEASON_OF_KEY: Readonly<Record<string, string>> = {
  notifTSeasonRamadan: "ramadan",
  notifTSeasonMuharram: "muharram",
  notifTSeasonShawwal: "shawwal",
  notifTSeasonDhulHijjah: "dhulHijjah",
};

/** 8.2.12 and 8.2.16: each landmark and quiet-notice line and the occasion it is for. */
const OCCASION_OF_KEY: Readonly<Record<string, string>> = {
  notifTLandHijriZ: "month",
  notifTLandHijriP: "month",
  notifTLandWeekZ: "week",
  notifTLandWeekP: "week",
  notifTLandYearZ: "year",
  notifTLandYearP: "year",
  notifTLandEidZ: "eid",
  notifTLandEidP: "eid",
  notifTLandAnnivZ: "anniversary",
  notifTLandAnnivP: "anniversary",
  notifTQuietEaseP: "ease",
  notifTQuietWeeklyP: "weekly",
  notifTQuietStopStartP: "stopStart",
  notifTQuietStopP: "stop",
};
const OCCASION_FAMILIES: ReadonlySet<TemplateFamily> = new Set<TemplateFamily>(["landmark", "quiet"]);

function templateFromMeta(key: string, meta: CopyMeta): NotificationTemplate | null {
  if (meta.surface !== "notification") return null;
  const family = meta.family as TemplateFamily;
  if (!(family in FAMILY_TYPE)) return null;
  const needs = new Set<TemplateVar>();
  const values: Partial<Record<TemplateVar, readonly number[]>> = {};
  const without: TemplateVar[] = [];
  for (const pred of meta.preds ?? []) {
    if (GAP_TIER.test(pred)) continue;
    // 8.2.3 twins: a day-2 line for a first week that follows a broken first run.
    if (pred === "not first") {
      without.push("first");
      continue;
    }
    if (pred === "!ramadan") {
      without.push("ramadan");
      continue;
    }
    const fixed = predicateValues(pred);
    if (fixed) {
      needs.add(fixed.name);
      values[fixed.name] = fixed.values;
      continue;
    }
    const required = PREDICATE_NEEDS[pred];
    // A predicate the planner cannot prove yet (P, N, best, wb, light, stakes) keeps the line out.
    if (!required) return null;
    for (const name of required) needs.add(name);
  }
  const en = copyTemplate(key, { language: "en" }) ?? "";
  for (const match of en.matchAll(/\{\{([^}:]+)(?::\w+)?\}\}/g)) {
    const value = VARIABLE_VALUE[match[1]];
    if (!value) return null;
    needs.add(value);
  }
  if (/\bplan\b/i.test(en)) needs.add("hasPlan");
  const sayToday = /\btoday/i.test(en) || /اليوم/.test(copyTemplate(key, { language: "ar" }) ?? "");
  if (sayToday && meta.fallback !== true) needs.add("awake");
  // 8.2.7 lines that say "yesterday" are true only on the day after the grace day.
  if (family === "graceUsed" && /yesterday/i.test(en)) needs.add("graceYesterday");
  const zayt = meta.voice === "zayt";
  if (zayt) needs.add("zayt");
  if (meta.adult) needs.add("adult");
  // A season line names its season, so it needs the slot to be that season's invitation (8.2.15).
  const season = family === "season" ? SEASON_OF_KEY[key] : undefined;
  if (family === "season") {
    if (!season) return null;
    needs.add("season");
  }
  const occasion = OCCASION_FAMILIES.has(family) ? OCCASION_OF_KEY[key] : undefined;
  if (OCCASION_FAMILIES.has(family)) {
    if (!occasion) return null;
    needs.add("occasion");
  }
  if (family === "makeUp" && !needs.has("graceCovers")) without.push("graceCovers");
  return {
    id: key,
    type: FAMILY_TYPE[family],
    family,
    key: key as NotificationStringKey,
    needs: [...needs],
    without,
    values,
    stakeStreak: (meta.preds ?? []).includes("stake.streak"),
    zayt,
    fallback: meta.fallback === true,
    ...(season ? { season } : {}),
    ...(occasion ? { occasion } : {}),
    cond: (meta.preds ?? []).includes("cond"),
  };
}

function sharedTemplates(key: string, template: NotificationTemplate): NotificationTemplate[] {
  return (SHARED_FAMILIES[key] ?? []).map(({ family, fallback, without }) => ({
    ...template,
    without: without ? [...template.without, without] : template.without,
    id: `${key}@${family}`,
    type: FAMILY_TYPE[family],
    family,
    fallback,
  }));
}

/** REMIND-07's second sitting keeps its deployed lines (8.12); 6 to 8 only today, when review is known to be left. */
const REVIEW_TEMPLATES: readonly NotificationTemplate[] = [1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({
  id: `review_reminder.${index}`,
  type: "review_reminder",
  family: "review",
  key: `notifTReview${index}` as NotificationStringKey,
  needs: index >= 6 ? ["reviewLeft"] : [],
  without: [],
  values: {},
  stakeStreak: false,
  zayt: false,
  fallback: index === 1,
  cond: false,
}));

export const NOTIFICATION_TEMPLATES: readonly NotificationTemplate[] = [
  ...Object.entries(COPY_META).flatMap(([key, meta]) => {
    const template = templateFromMeta(key, meta as CopyMeta);
    return template ? [template, ...sharedTemplates(key, template)] : [];
  }),
  ...REVIEW_TEMPLATES,
];

const BY_ID = new Map(NOTIFICATION_TEMPLATES.map((template) => [template.id, template]));

function indexByTypeFamily(list: readonly NotificationTemplate[]): Map<string, NotificationTemplate[]> {
  const map = new Map<string, NotificationTemplate[]>();
  for (const template of list) {
    const key = `${template.type}|${template.family}`;
    const bucket = map.get(key);
    if (bucket) bucket.push(template);
    else map.set(key, [template]);
  }
  return map;
}

function indexByFamilyKeys(list: readonly NotificationTemplate[]): Map<TemplateFamily, Set<string>> {
  const map = new Map<TemplateFamily, Set<string>>();
  for (const template of list) {
    let set = map.get(template.family);
    if (!set) {
      set = new Set<string>();
      map.set(template.family, set);
    }
    set.add(template.key);
  }
  return map;
}

const BY_TYPE_FAMILY = indexByTypeFamily(NOTIFICATION_TEMPLATES);
const BY_FAMILY_KEYS = indexByFamilyKeys(NOTIFICATION_TEMPLATES);

let packTemplates: Readonly<{
  version: number;
  list: readonly NotificationTemplate[];
  byId: ReadonlyMap<string, NotificationTemplate>;
  byTypeFamily: ReadonlyMap<string, readonly NotificationTemplate[]>;
  byFamilyKeys: ReadonlyMap<TemplateFamily, ReadonlySet<string>>;
}> = {
  version: -1,
  list: [],
  byId: new Map(),
  byTypeFamily: BY_TYPE_FAMILY,
  byFamilyKeys: BY_FAMILY_KEYS,
};

/**
 * The bundled templates and the active copy-pack lines (D-38, 3.9: downloaded lines join their
 * family's pool). Rebuilt only when the active pack lines change.
 */
function syncPackTemplates(): void {
  const version = copyPackVersion();
  if (packTemplates.version === version) return;
  const list = activeCopyPackLines().flatMap((line) => {
    const template = templateFromMeta(line.key, line.meta);
    return template ? [template] : [];
  });
  let byTypeFamily: ReadonlyMap<string, readonly NotificationTemplate[]> = BY_TYPE_FAMILY;
  let byFamilyKeys: ReadonlyMap<TemplateFamily, ReadonlySet<string>> = BY_FAMILY_KEYS;
  if (list.length > 0) {
    const merged = new Map<string, NotificationTemplate[]>();
    for (const [key, bucket] of BY_TYPE_FAMILY) merged.set(key, [...bucket]);
    const mergedKeys = new Map<TemplateFamily, Set<string>>();
    for (const [family, keys] of BY_FAMILY_KEYS) mergedKeys.set(family, new Set(keys));
    for (const template of list) {
      const key = `${template.type}|${template.family}`;
      const bucket = merged.get(key);
      if (bucket) bucket.push(template);
      else merged.set(key, [template]);
      let set = mergedKeys.get(template.family);
      if (!set) {
        set = new Set<string>();
        mergedKeys.set(template.family, set);
      }
      set.add(template.key);
    }
    byTypeFamily = merged;
    byFamilyKeys = mergedKeys;
  }
  packTemplates = {
    version,
    list,
    byId: new Map(list.map((template) => [template.id, template])),
    byTypeFamily,
    byFamilyKeys,
  };
}

function familyTemplates(type: NotificationType, family: TemplateFamily | undefined): readonly NotificationTemplate[] {
  syncPackTemplates();
  const name = family ?? TYPE_FAMILY[type];
  return packTemplates.byTypeFamily.get(`${type}|${name}`) ?? [];
}

function familyKeySet(family: TemplateFamily): ReadonlySet<string> {
  syncPackTemplates();
  return packTemplates.byFamilyKeys.get(family) ?? EMPTY_KEYS;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

export function templateById(id: string): NotificationTemplate | undefined {
  const bundled = BY_ID.get(id);
  if (bundled) return bundled;
  syncPackTemplates();
  return packTemplates.byId.get(id);
}

/**
 * 3.4: al-Kahf merged with the morning wird reminder (notifTKahfMerged) keeps the friday_kahf type
 * but stands in for the morning wird cue, so it is treated as a wird reminder.
 */
export function isMergedKahf(type: string, templateId: string | null | undefined): boolean {
  return type === "friday_kahf" && !!templateId && templateById(templateId)?.family === "kahfMerged";
}

/** About today's wird (WIRD_TYPES), the merged al-Kahf notification included. */
export function isWirdNotification(type: string, templateId: string | null | undefined): boolean {
  return WIRD_TYPES.has(type as NotificationType) || isMergedKahf(type, templateId);
}

/** Counted as ignored for back-off (NOT-09), the merged al-Kahf notification included. */
export function countsForBackoff(type: string, templateId: string | null | undefined): boolean {
  return COUNTED_FOR_BACKOFF.has(type as NotificationType) || isMergedKahf(type, templateId);
}

/**
 * A line this surface showed: a delivered notification, a stored pick whose instant passed, or an
 * earlier slot of the same plan.
 */
export type TemplateUse = Readonly<{ templateId: string; at: Date }>;
export type TemplateVars = Readonly<Partial<Record<TemplateVar, string | number>>>;
/** 3.16: sends and 2-hour session starts per template id, in the reminder's language, over 90 days. */
export type TemplateStats = ReadonlyMap<string, LineStats>;

/** The notification log's `pool` column: which voice a template speaks in (8.0). */
export type TemplatePool = "zayt" | "plain";

export function poolOf(template: NotificationTemplate): TemplatePool {
  return template.zayt ? "zayt" : "plain";
}

function present(vars: TemplateVars, name: TemplateVar): boolean {
  const value = vars[name];
  return value !== undefined && value !== null && value !== "";
}

/**
 * 2.9.3: families whose lines may name today as still open; under multiDevice only their `cond`
 * lines are eligible, because another device may have finished the day before this one syncs.
 */
const COND_FAMILIES: ReadonlySet<TemplateFamily> = new Set<TemplateFamily>([
  "gain",
  "firstWeekEvening",
  "calm",
  "graceStake",
  "streakEvening",
  "milestone",
  "monthEvening",
  "buddyEvening",
  "bedtime",
  "makeUp",
  "earnBack",
  "earnBackDay",
]);

const valueChecksCache = new WeakMap<NotificationTemplate, readonly (readonly [TemplateVar, readonly number[]])[]>();

function getValueChecks(template: NotificationTemplate): readonly (readonly [TemplateVar, readonly number[]])[] {
  let checks = valueChecksCache.get(template);
  if (!checks) {
    const entries = Object.entries(template.values) as [TemplateVar, readonly number[]][];
    checks = entries;
    valueChecksCache.set(template, checks);
  }
  return checks;
}

function eligible(template: NotificationTemplate, vars: TemplateVars): boolean {
  if (present(vars, "multiDevice") && COND_FAMILIES.has(template.family) && !template.cond) return false;
  const tier = vars.lifetimeTier;
  if (!premiseArcAllows(template.key, typeof tier === "number" ? { lifetimeTier: tier } : null)) return false;
  if (template.season !== undefined && vars.season !== template.season) return false;
  if (template.occasion !== undefined && vars.occasion !== template.occasion) return false;
  const needs = template.needs;
  for (let i = 0; i < needs.length; i += 1) {
    if (!present(vars, needs[i])) return false;
  }
  const without = template.without;
  for (let i = 0; i < without.length; i += 1) {
    if (present(vars, without[i])) return false;
  }
  const checks = getValueChecks(template);
  for (let i = 0; i < checks.length; i += 1) {
    const [name, allowed] = checks[i];
    if (!allowed.includes(Number(vars[name]))) return false;
  }
  return true;
}

function eligiblePool(
  type: NotificationType,
  family: TemplateFamily | undefined,
  vars: TemplateVars,
): NotificationTemplate[] {
  const templates = familyTemplates(type, family);
  const out: NotificationTemplate[] = [];
  for (let i = 0; i < templates.length; i += 1) {
    if (eligible(templates[i], vars)) out.push(templates[i]);
  }
  return out;
}

/** Whether a slot of this type and family has a line it can stand behind with these values. */
export function hasTemplate(type: NotificationType, family: TemplateFamily | undefined, vars: TemplateVars): boolean {
  const templates = familyTemplates(type, family);
  for (let i = 0; i < templates.length; i += 1) {
    if (eligible(templates[i], vars)) return true;
  }
  return false;
}

/**
 * The pool a slot draws from (8.0, 3.9): with Show Zayt on, the family's eligible Zayt lines, else
 * its plain lines. A family with no eligible Zayt line (al-Kahf, quiet notices, the second sitting,
 * or predicates that leave none) uses its plain lines. Each pool holds its family's `*` line.
 */
function poolFor(usable: readonly NotificationTemplate[], vars: TemplateVars): NotificationTemplate[] {
  const wantZayt = present(vars, "zayt");
  if (wantZayt) {
    const zayt: NotificationTemplate[] = [];
    for (let i = 0; i < usable.length; i += 1) if (usable[i].zayt) zayt.push(usable[i]);
    if (zayt.length > 0) return zayt;
  }
  const plain: NotificationTemplate[] = [];
  for (let i = 0; i < usable.length; i += 1) if (!usable[i].zayt) plain.push(usable[i]);
  return plain;
}

/** Stats by string key: two ids that share a key (8.2.4 shared lines) are one line to the reader. */
export function statsByTemplateKey(stats: TemplateStats | undefined): Map<string, LineStats> {
  const byKey = new Map<string, LineStats>();
  if (!stats) return byKey;
  for (const [id, line] of stats) {
    const key = templateById(id)?.key ?? id;
    const known = byKey.get(key);
    byKey.set(key, known ? { sends: known.sends + line.sends, starts: known.starts + line.starts } : line);
  }
  return byKey;
}

/**
 * 3.9: the template for a slot. The stored pick (`preferredId`) is kept while it is still in the
 * slot's pool, so a replan with no state change keeps the words. Otherwise selectLine draws from the
 * pool: no line shown on this surface in the last 10 days, then the month-2 variety rule, weighted by
 * the line's local success rate against its family's (capped to 0.8 to 1.25), a 15-day recency
 * penalty and a novelty bonus. `history` is this surface's (see TemplateUse); `random` is seeded per
 * date and slot by the caller. Returns null when no template of the family has what it needs.
 */
export function chooseTemplate(input: {
  familiar?: boolean;
  type: NotificationType;
  family?: TemplateFamily;
  at: Date;
  vars: TemplateVars;
  history: readonly TemplateUse[];
  /** Optional pre-resolved line history (avoids re-mapping history across all slots of a plan). */
  precomputedHistory?: readonly LineUse[];
  /** Optional pre-indexed stats by key (avoids rebuilding statsByKey per slot). */
  precomputedStats?: ReadonlyMap<string, LineStats>;
  random: () => number;
  preferredId?: string | null;
  stats?: TemplateStats;
}): NotificationTemplate | null {
  const { at, vars } = input;
  const pool = poolFor(eligiblePool(input.type, input.family, vars), vars);
  if (pool.length === 0) return null;

  if (input.preferredId) {
    for (let i = 0; i < pool.length; i += 1) {
      if (pool[i].id === input.preferredId) return pool[i];
    }
  }

  const history: readonly LineUse[] =
    input.precomputedHistory ??
    input.history.map((use) => ({
      key: templateById(use.templateId)?.key ?? use.templateId,
      at: use.at.getTime(),
    }));
  const stats = input.precomputedStats ?? statsByTemplateKey(input.stats);
  const actions = input.familiar
    ? pool.filter(
        (item) =>
          item.needs.includes("step") &&
          !item.stakeStreak &&
          !history.some((h) => h.key === item.key && +at - h.at < 10 * 86400000),
      )
    : [];
  const familyName = input.family ?? TYPE_FAMILY[input.type];
  const familyKeys = familyKeySet(familyName);
  return selectLine({
    candidates: actions.length ? actions : pool,
    keyOf: (template) => template.key,
    at,
    history,
    random: input.random,
    stats,
    family: pooledStats(familyKeys, stats),
  });
}

/** 8.1 notifTitleSeason: the season's name. */
const SEASON_LABEL: Readonly<Record<string, NotificationStringKey>> = {
  ramadan: "notifSeasonRamadan",
  muharram: "notifSeasonMuharram",
  shawwal: "notifSeasonShawwal",
  dhulHijjah: "notifSeasonDhulHijjah",
};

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
    case "ayahs": return `ayahs:${amount.ayahs}`;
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
  if (unit === "ayahs" && Number.isInteger(n)) return { unit, ayahs: n };
  if (unit === "pages") return { unit, pages: n };
  if (unit === "minutes") return { unit, minutes: n };
  if (unit === "newLines") return { unit, lines: n };
  return null;
}

export const WEEKDAY_KEYS = [
  "habitWeekdaySunday",
  "habitWeekdayMonday",
  "habitWeekdayTuesday",
  "habitWeekdayWednesday",
  "habitWeekdayThursday",
  "habitWeekdayFriday",
  "habitWeekdaySaturday",
] as const;

function weekdayName(date: LocalDate, language: Language): string {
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

const FAMILY_TITLE_KEYS: Readonly<Record<TemplateFamily, readonly string[]>> = {
  wird: ["notifTitleWird"],
  graceUsed: ["notifTitleWird"],
  earnBackDay: ["notifTitleWird"],
  start: ["notifTitleStart"],
  firstWeekMorning: ["notifTitleFirstWeek"],
  returning: ["notifTitleReturning"],
  monthEvening: ["notifTitleMonth"],
  buddyEvening: ["notifTitleBuddy", "notifTitleTonight"],
  gain: ["notifTitleTonight"],
  firstWeekEvening: ["notifTitleFirstWeekDay", "notifTitleEvening"],
  calm: ["notifTitleEvening"],
  graceStake: ["notifTitleGrace"],
  streakEvening: ["notifTitleStreak", "notifTitleTonight"],
  milestone: ["notifTitleMilestone"],
  bedtime: ["notifTitleLate"],
  makeUp: ["notifTitleMakeUp"],
  earnBack: ["notifTitleEarnBack"],
  later: ["notifTitleLater"],
  kahf: ["notifTitleKahf"],
  kahfMerged: ["notifTitleKahf"],
  quiet: ["notifTitleQuiet"],
  review: ["notifTitleReview"],
  season: ["notifTitleSeason", "notifTitleComeback"],
  comebackShort: ["notifTitleComeback"],
  comeback7: ["notifTitleComeback"],
  comeback14: ["notifTitleComeback"],
  comeback30: ["notifTitleComeback"],
  landmark: ["notifTitleComeback"],
};

const NUMERIC_COPY_VARS: ReadonlySet<string> = new Set([
  "days",
  "nextDays",
  "g",
  "lifetime",
  "dayOrd",
  "kDays",
  "milestoneDays",
  "lifetimeMilestone",
  "needDays",
  "count",
  "target",
  "longestDays",
  "month",
  "togetherDays",
]);

/**
 * The titles of a slot in the order tried (8.1): the gain evening says the streak only while it is
 * shown, and a `stake.streak` make-up or bedtime line carries notifTitleStreak, falling back to its
 * family's own title when the streak has no value.
 */
function titleKeysOf(
  family: TemplateFamily,
  template: NotificationTemplate | undefined,
  vars: Readonly<Record<string, string | number>>,
): readonly string[] {
  if (family === "gain" && vars.streakShown && vars.days !== undefined) return ["notifTitleGain"];
  if ((family === "bedtime" || family === "makeUp") && template?.stakeStreak) {
    return ["notifTitleStreak", ...FAMILY_TITLE_KEYS[family]];
  }
  return FAMILY_TITLE_KEYS[family];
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
    if (NUMERIC_COPY_VARS.has(name)) {
      values[name] = Number(raw);
    } else if (name === "prayer") {
      values.prayer = prayerLabel(raw as PrayerName, language);
    } else if (name === "cutoff") {
      values.cutoff = timeValue(raw, language);
    } else if (name === "surah") {
      const surahName = surahNames(Number(raw), language);
      if (surahName) values.surah = surahName;
    } else if (name === "step" || name === "fullStep" || name === "makeUpStep") {
      const amount = decodeStep(raw);
      if (amount) values[name] = amount;
    } else if (name === "buddy") {
      values.buddy = String(raw);
    } else if (name === "weekday") {
      const weekday = Number(raw);
      if (Number.isInteger(weekday) && weekday >= 0 && weekday <= 6) values.weekday = strings[language][WEEKDAY_KEYS[weekday]];
    } else if (name === "season") {
      const label = SEASON_LABEL[String(raw)];
      if (label) values.season = notificationsStrings[language][label];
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
 * 3.17, 8.2.17: a cheer's body, its prefix in the receiver's language and the slot's own clause,
 * or null when either cannot be filled, so the slot keeps its own line.
 */
function cheerBody(
  cheer: NonNullable<PlannedSlot["cheer"]>,
  values: CopyValues,
  options: Readonly<{ language: Language }>,
): string | null {
  const prefix = renderCopy(`cheer.${cheer.kind}.prefix`, { buddy: cheer.buddy }, options);
  const clause = renderCopy(cheer.clause, values, options);
  return prefix !== null && clause !== null ? `${prefix} ${clause}` : null;
}

/** GR1-05: the reminders whose surah line also names the page it starts on and the day's amount. */
const DUE_PAGE_TYPES: ReadonlySet<NotificationType> = new Set<NotificationType>([
  "wird_reminder",
  "makeup_window",
  "streak_at_risk",
]);

/**
 * GR1-05 (the LR-2 and LR-5 fallback): a wird, make-up or evening line that names the surah gets the
 * page that review starts on and the day's page count after it, from lib/engagement/due-page.ts.
 * The planner sets `page` and `pageCount` only together with the surah of that same page.
 */
function withDuePage(
  body: string,
  slot: Pick<PlannedSlot, "type" | "vars">,
  template: NotificationTemplate,
  language: Language,
): string {
  if (!template.needs.includes("surah") || !DUE_PAGE_TYPES.has(slot.type)) return body;
  const page = Number(slot.vars.page);
  const count = Number(slot.vars.pageCount);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(count) || count < 1) return body;
  const clause =
    count === 1
      ? renderCopy("notifDuePageOne", { page }, { language })
      : renderCopy("notifDuePage", { page, pages: count }, { language });
  return clause ? `${body} ${clause}` : body;
}

/**
 * The title and body for a planned slot in `language`. A slot whose template is gone (an older plan)
 * or whose values no longer fill it falls back to its family's always-true line.
 */
export function renderNotification(
  slot: Pick<PlannedSlot, "type" | "templateId" | "vars" | "cheer" | "intention">,
  language: Language,
  surahNames: SurahNames,
): { title: string; body: string } {
  const template = templateById(slot.templateId);
  const family = template?.family ?? TYPE_FAMILY[slot.type];
  const values = copyValues(slot.vars, language, surahNames);
  const options = { language } as const;
  const cheered = slot.cheer ? cheerBody(slot.cheer, values, options) : null;
  // One notification names one person: when a cheer takes the body, a title that names a person
  // (the buddy evening's "With {{buddy}}") names the cheer's sender, not the slot's buddy.
  const titleValues = cheered !== null && slot.cheer ? { ...values, buddy: slot.cheer.buddy } : values;
  const title = slot.intention ? notificationsStrings[language][`notifCue_${slot.intention}`] :
    titleKeysOf(family, template, slot.vars)
      .map((key) => renderCopy(key, titleValues, options))
      .find((text) => text !== null) ?? notificationsStrings[language].notifTitleWird;
  if (cheered !== null) return { title, body: cheered };
  const body = template ? renderCopy(template.key, values, options) : null;
  if (body !== null && template) return { title, body: withDuePage(body, slot, template, language) };
  const fallback = NOTIFICATION_TEMPLATES.find(
    (item) => item.family === family && !item.zayt && eligible(item, slot.vars),
  );
  const fallbackBody = fallback ? renderCopy(fallback.key, values, options) : null;
  return { title, body: fallbackBody ?? notificationsStrings[language].notifTLaterP3 };
}
