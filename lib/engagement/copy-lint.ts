/**
 * Engagement spec v4, 8.0 and 8.13: the copy lint. A pure module, so the bundled bank (tests/unit/
 * engagement-copy.test.ts) and a downloaded copy pack (WP-28, on the device) are held to one set of
 * rules. It is a guard, not a reader: the native editor's sign-off on rendered snapshots stays the
 * gate for Arabic quality.
 *
 * Each rule returns issues naming the key, the locale and what it found. A line is checked at
 * worst-case values (WORST_EN, WORST_AR), the longest a real user can see.
 */
import type { CopyMeta } from "@/lib/engagement/copy-meta";

export type LintLine = Readonly<{
  key: string;
  en: string;
  ar: string;
  /** The Arabic form addressed to a woman, when the line has one. */
  arF?: string;
  meta: CopyMeta;
}>;

export type LintRule =
  | "banned"
  | "waiting"
  | "misreading"
  | "memorization"
  | "stake-words"
  | "grace-words"
  | "english-step-position"
  | "arabic-step-position"
  | "deadline-word"
  | "variable-parity"
  | "title-opening"
  | "grace-opening"
  | "cross-surface-repeat"
  | "word-limit"
  | "character-limit"
  | "step-first-60"
  | "predicate-text"
  | "exclamation"
  | "motif-cap"
  | "second-person-fatha"
  | "arabic-digits"
  | "religious-text"
  | "feminine-variant"
  | "step-before-loss";

export type LintIssue = Readonly<{ rule: LintRule; key: string; locale?: "en" | "ar"; detail: string }>;

/** Deployed lines that keep religious text on purpose (8.12, D-23) and the khatm du'a. */
export const RELIGIOUS_TEXT_ALLOWED: ReadonlySet<string> = new Set([
  "habitExcuseHadith",
  "habitExcuseShifa",
  "habitMenstruationNote",
  "habitStruggleReward",
  "se.khatm.dua",
]);

/** Lines whose حفظ and محفوظ are about memorization, the only meaning the words may carry (8.0). */
export const MEMORIZATION_ALLOWED: ReadonlySet<string> = new Set([
  "se.khatm.memorized",
  "pr.roadmap.done",
  "pr.roadmap.now",
  "se.reason.s4",
  "se.result.surah",
]);

/** Worst-case values (8.13): the longest text each variable can take for a real user. */
export const WORST_EN: Readonly<Record<string, string>> = {
  step: "less than a page",
  makeUpStep: "30 minutes",
  lighterStep: "less than a page",
  fullStep: "Juz 12",
  minimum: "30 minutes",
  surah: "Surah al-Kahf",
  prayer: "Maghrib",
  cutoff: "12:59 PM",
  time: "12:59 PM",
  days: "9,999 days",
  nextDays: "10,000 days",
  longestDays: "9,999 days",
  milestoneDays: "1,000 days",
  nextMilestoneDays: "1,000 days",
  n: "9,999",
  g: "3",
  count: "30",
  target: "30",
  need: "30",
  k: "3",
  m: "10",
  milestone: "1,000",
  lifetime: "9,999 wird days",
  lifetimeN: "9,999",
  lifetimeMilestone: "1,000 wird days",
  lifetimeMilestoneN: "1,000",
  path: "Your wird on all 3 days, or the full wird on 2 of them.",
  "path.short": "3 days bring it back",
  dayOrd: "4",
  range: "al-Mulk 1-5",
  pages: "12 pages",
  left: "less than a page",
  done: "less than a page",
  doneN: "604",
  total: "604 pages",
  strengthened: "12 pages",
  minutes: "30 minutes",
  lines: "12 lines",
  needDays: "5 wird days",
  kDays: "3 days",
  weekday: "Wednesday",
  date: "Dec 28",
  month: "Jumada al-Akhirah",
  nextSitting: "tomorrow after Maghrib",
  buddy: "⁨ABCDEFGHIJKLMNOPQRST⁩",
  listener: "⁨ABCDEFGHIJKLMNOPQRST⁩",
  reason: "⁨ABCDEFGHIJKLMNOPQRST⁩",
  season: "Ramadan",
  current: "after Maghrib",
  weeks: "11 weeks",
};

export const WORST_AR: Readonly<Record<string, string>> = {
  step: "١٢ سطرًا جديدًا",
  makeUpStep: "٣٠ دقيقة",
  lighterStep: "أقل من صفحة",
  fullStep: "الجزء ١٢",
  minimum: "٣٠ دقيقة",
  surah: "سورة الكهف",
  prayer: "المغرب",
  cutoff: "١٢:٥٩ م",
  time: "١٢:٥٩ م",
  days: "٩٬٩٩٩ يومًا",
  nextDays: "١٠٬٠٠٠ يوم",
  longestDays: "٩٬٩٩٩ يومًا",
  milestoneDays: "١٬٠٠٠ يوم",
  nextMilestoneDays: "١٬٠٠٠ يوم",
  n: "٩٬٩٩٩",
  g: "٣",
  count: "٣٠",
  target: "٣٠",
  need: "٣٠",
  k: "٣",
  m: "١٠",
  milestone: "١٬٠٠٠",
  lifetime: "٩٬٩٩٩",
  lifetimeN: "٩٬٩٩٩",
  lifetimeMilestone: "١٬٠٠٠",
  lifetimeMilestoneN: "١٬٠٠٠",
  path: "الوِرد في الأيام الثلاثة، أو الوِرد كاملًا في يومين منها.",
  "path.short": "٣ أيام وتعود السلسلة",
  dayOrd: "الرابع",
  range: "الملك ١-٥",
  pages: "١٢ صفحة",
  left: "١٢ سطرًا جديدًا",
  done: "١٢ سطرًا جديدًا",
  doneN: "٦٠٤",
  total: "٦٠٤ صفحات",
  strengthened: "١٢ صفحة",
  minutes: "٣٠ دقيقة",
  lines: "١٢ سطرًا",
  needDays: "يوم واحد",
  kDays: "يوم واحد",
  weekday: "الأربعاء",
  date: "٢٨ ديسمبر",
  month: "جمادى الآخرة",
  nextSitting: "غدًا بعد المغرب",
  buddy: "⁨ABCDEFGHIJKLMNOPQRST⁩",
  listener: "⁨ABCDEFGHIJKLMNOPQRST⁩",
  reason: "⁨ABCDEFGHIJKLMNOPQRST⁩",
  season: "رمضان",
  current: "بعد المغرب",
  weeks: "١١ أسبوعًا",
};

const ALIASES: Readonly<Record<string, string>> = {
  n: "days",
  milestone: "milestoneDays",
  need: "needDays",
  k: "kDays",
  lifetimeMilestoneN: "lifetimeMilestone",
  lifetimeN: "lifetime",
};

const PLACEHOLDER = /\{\{([^}]+)\}\}/g;

function variables(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((match) => match[1]);
}

function baseOf(variable: string): string {
  const name = variable.split(":")[0];
  return ALIASES[name] ?? name;
}

/** The text at worst-case values. Unknown variables keep their placeholder, which the limits then count. */
export function atWorst(text: string, locale: "en" | "ar"): string {
  const table = locale === "en" ? WORST_EN : WORST_AR;
  return text.replace(PLACEHOLDER, (whole, variable: string) => table[variable.split(":")[0]] ?? whole);
}

const isZayt = (line: LintLine) => line.meta.voice === "zayt";
const preds = (line: LintLine) => line.meta.preds ?? [];
const hasPred = (line: LintLine, pred: string) => preds(line).includes(pred);
const isStakeStreak = (line: LintLine) => hasPred(line, "stake.streak");
const isNotification = (line: LintLine) => line.meta.surface === "notification";
const arabicForms = (line: LintLine) => (line.arF ? [line.ar, line.arF] : [line.ar]);

function each(line: LintLine, fn: (text: string, locale: "en" | "ar") => void) {
  fn(line.en, "en");
  for (const ar of arabicForms(line)) fn(ar, "ar");
}

export const BANNED_EN: readonly RegExp[] = [
  /miss(es)? you/i,
  /\babandon/i,
  /you made me/i,
  /\bsad\b/i,
  /disappointed/i,
  /ignoring/i,
  /let me down/i,
  /last chance/i,
  /now or never/i,
  /\bforget/i,
  /\bfail/i,
  /\blazy\b/i,
  /double wird/i,
  /two wirds/i,
  /double tomorrow/i,
  /show-off/i,
  /\d[\d,]*\s+days (away|since)/i,
  /\{\{\w+\}\} days (away|since)/i,
];
export const BANNED_AR: readonly RegExp[] = [
  /اشتقت/,
  /أفتقدك/,
  /خذلت/,
  /حزين/,
  /أحزنتني/,
  /تجاهل/,
  /فرصة أخيرة/,
  /ستنسى/,
  /النسيان/,
  /فشل/,
  /كسول/,
  /لا تقطع/,
  /وِردان/,
  /وِردين/,
  /استعراض/,
];

const WAITING_EN: readonly RegExp[] = [
  /\bwait(ing|s|ed)?\b/i,
  /kept your/i,
  /kept the/i,
  /saved you/i,
  /saved for you/i,
  /still here/i,
  /\bguard/i,
  /needs an audience/i,
  /\bfee\b/i,
  /the deal/i,
  /best part of my day/i,
  /favou?rite (day|thing|part)/i,
];
const WAITING_AR: readonly RegExp[] = [
  /أنتظر/,
  /انتظرت/,
  /أبقيتُ لك/,
  /احتفظتُ لك/,
  /ادّخرتُ لك/,
  /أحرس/,
  /ثمن القفزة/,
  /الاتفاق/,
  /ينقصها جمهور/,
  /ما زلت هنا/,
  /أجمل ما في يومي/,
  /أحبّ شيء إليّ/,
];

/** 8.0 readings that embarrass or mislead in Arabic, each with the keys it applies to. */
const MISREADINGS: readonly Readonly<{ pattern: RegExp; applies?: (line: LintLine) => boolean; label: string }>[] = [
  { pattern: /دورت?ي?(?!\s*المراجعة)(?=[\s،.؟!:]|$)|دورة(?!\s*المراجعة)/, label: "دورة outside دورة المراجعة" },
  { pattern: /السلاسل/, label: "السلاسل" },
  { pattern: /(لمّع|صفّف)[^.؟!]*صفحات|صفحات[^.؟!]*(لمّع|صفّف)/, label: "لمّع or صفّف with صفحات" },
  { pattern: /(^|[\s،])(ال)?رفاق/, label: "رفاق" },
  { pattern: /تنبيه/, applies: (line) => line.key.startsWith("link."), label: "تنبيه in a link key" },
  { pattern: /^حافظ$/, applies: (line) => line.meta.surface === "notificationTitle", label: "bare حافظ title" },
  { pattern: /متى جهزت|جهز؟/, label: "Levantine جهز" },
  { pattern: /على أطراف أصابعي/, label: "على أطراف أصابعي" },
  { pattern: /العدو|العدْو/, label: "العدو" },
  { pattern: /تمدّد/, label: "تمدّد" },
  { pattern: /استعراض/, label: "استعراض" },
  { pattern: /أنحني|ركع/, label: "أنحني or ركع" },
  { pattern: /ذاب|أذاب|تُذيب/, applies: isZayt, label: "melting in a Zayt line" },
  { pattern: /ترتعش/, label: "ترتعش" },
  { pattern: /ماكر/, label: "ماكر" },
  { pattern: /(^|[\s،])حرّ($|[\s،.!؟])/, label: "حرّ alone" },
  { pattern: /حلقة/, label: "حلقة" },
  { pattern: /من الصفر/, label: "من الصفر" },
];

/** السماح is a grace day only with يوم or أيام; these permission phrases use it in its plain sense. */
const PERMISSION_SAMAH = /السماح ب|عند السماح|دون السماح|بالسماح له|بالسماح لحافظ/;

/** The rules note explains what a stake means, and the month ring starts over each month, which is not a loss. */
const STAKE_WORDS_FREE = (line: LintLine) => line.meta.surface === "rules" || line.key.startsWith("home.month.");
const STAKE_WORDS_EN = /starts over|goes on hold|restarts/i;
const STAKE_WORDS_AR = /تبدأ من جديد|تبدأ السلسلة من جديد|تُعلَّق/;
const GRACE_WORDS_EN = /grace day stays|keeps your grace day|keep your grace day/i;
const GRACE_WORDS_AR = /يبقى يوم السماح/;

const STEP_VARS = "step|left|pages|lighterStep|makeUpStep|done|range";
const EN_STEP_SUBJECT = new RegExp(
  `\\{\\{(${STEP_VARS})\\}\\}( tonight| now| before bed| today)? (keeps|saves|beats|makes|is|counts|unlocks|works|adds|starts|brings|gets)\\b`,
);
const EN_STEP_START = new RegExp(`(^|[.?!] )\\{\\{(${STEP_VARS})\\}\\}`);
const AR_PREPOSITIONS = /(^|\s)(في|من|إلى|على|عن|بعد|قبل|نحو|منذ|حتى)\s*$/;

export const MOTIFS: readonly Readonly<{ name: string; en: RegExp; ar: RegExp }>[] = [
  { name: "hop", en: /\bhops?\b/i, ar: /قفز/ },
  { name: "ready", en: /\bready\b/i, ar: /مستعد|جاهز/ },
  { name: "warm-up", en: /\bwarm|rehears|practic|stretch/i, ar: /إحماء|أتدرّب|تدرّبت|تمارين|تماري/ },
  { name: "shine", en: /\bshin|\bglow|polish/i, ar: /لامع|لمعان|ألمع|نلمع|ألمّع|لمع/ },
  { name: "leaf", en: /\bleaf|\bleaves/i, ar: /ورقت|ورقتي|ورقتا/ },
];
export const MOTIF_CAP = 12;

const RELIGIOUS = /Bukhari|Muslim \d|Abu Dawud|Tirmidhi|\(\d+:\d+\)|رواه|﴿|May Allah|تقبّل الله|شفاك الله|حديث/i;

function titleKeyFor(line: LintLine): string | null {
  if (!isNotification(line)) return null;
  switch (line.meta.family) {
    case "wird":
    case "graceUsed":
      return "notifTitleWird";
    case "start":
      return "notifTitleStart";
    case "firstWeekMorning":
      return "notifTitleFirstWeek";
    case "returning":
      return "notifTitleReturning";
    case "monthEvening":
      return "notifTitleMonth";
    case "buddyEvening":
      return "notifTitleBuddy";
    case "gain":
      return "notifTitleGain";
    case "firstWeekEvening":
      return "notifTitleFirstWeekDay";
    case "calm":
      return "notifTitleEvening";
    case "graceStake":
      return "notifTitleGrace";
    case "streakEvening":
      return "notifTitleStreak";
    case "milestone":
      return "notifTitleMilestone";
    case "earnBackDay":
      return "notifTitleWird";
    case "kahfMerged":
      return "notifTitleKahf";
    case "quiet":
      return "notifTitleQuiet";
    case "bedtime":
      return isStakeStreak(line) ? "notifTitleStreak" : "notifTitleLate";
    case "makeUp":
      return isStakeStreak(line) ? "notifTitleStreak" : "notifTitleMakeUp";
    case "earnBack":
      return "notifTitleEarnBack";
    case "later":
      return "notifTitleLater";
    case "kahf":
      return "notifTitleKahf";
    case "season":
      return "notifTitleSeason";
    case "landmark":
      return "notifTitleComeback";
    default:
      return line.meta.family.startsWith("comeback") ? "notifTitleComeback" : null;
  }
}

/** Evening, bedtime and make-up families, whose step must show in the collapsed shade (8.0 rule 2). */
const EVENING_STEP_FAMILIES: ReadonlySet<string> = new Set([
  "gain",
  "firstWeekEvening",
  "calm",
  "graceStake",
  "streakEvening",
  "milestone",
  "monthEvening",
  "bedtime",
  "makeUp",
]);

function firstWords(text: string, count: number): string {
  return text
    .replace(/[^\p{L}\p{N}{} ]/gu, "")
    .trim()
    .split(/\s+/)
    .slice(0, count)
    .join(" ")
    .toLowerCase();
}

function wordLimit(line: LintLine): number | null {
  if (!isZayt(line)) return null;
  const surface = line.meta.surface;
  if (surface === "widget" || surface === "widgetNote") return null;
  if (surface === "notification") {
    const long =
      line.en.includes("{{path}}") ||
      (isStakeStreak(line) && (line.meta.family === "bedtime" || line.meta.family === "makeUp"));
    return long ? 22 : 16;
  }
  return 12;
}

/** Widget lines with a value may run over 30 at worst case by this much, because fit-or-fallback (D-61) then shows the family's no-variable line. */
const FIT_OR_FALLBACK_ALLOWANCE = 6;

/** Runs every rule over `lines`. `allLines` defaults to `lines`; cross-line rules (repeats, titles, motifs) read it. */
export function lintCopy(lines: readonly LintLine[], allLines: readonly LintLine[] = lines): LintIssue[] {
  const issues: LintIssue[] = [];
  const add = (rule: LintRule, key: string, detail: string, locale?: "en" | "ar") =>
    issues.push(locale ? { rule, key, locale, detail } : { rule, key, detail });
  const byKey = new Map(allLines.map((line) => [line.key, line]));

  for (const line of lines) {
    const { key, meta } = line;
    const zayt = isZayt(line);

    each(line, (text, locale) => {
      for (const pattern of locale === "en" ? BANNED_EN : BANNED_AR) {
        if (pattern.test(text)) add("banned", key, String(pattern), locale);
      }
      if (/\{\{hours/.test(text) && meta.surface !== "settings")
        add("banned", key, "{{hours}} outside Settings", locale);
      if (zayt && /guilt/i.test(text)) add("banned", key, "guilt in a Zayt line", locale);
      if (meta.family === "bedtime" && /still up|me too/i.test(text))
        add("banned", key, "still up or me too at bedtime", locale);
      if (zayt) {
        for (const pattern of locale === "en" ? WAITING_EN : WAITING_AR) {
          if (pattern.test(text)) add("waiting", key, String(pattern), locale);
        }
      }
      if (/(^|[^{])\b(wb|light|cs|adult): /.test(text) || /\[f\]/.test(text)) add("predicate-text", key, text, locale);
      const bangs = (text.match(/[!！]/g) ?? []).length;
      if (bangs > 1) add("exclamation", key, "more than one exclamation mark", locale);
      const noBang = meta.family.startsWith("comeback") || meta.family === "landmark" || isStakeStreak(line) || hasPred(line, "stake.grace");
      if (noBang && bangs > 0) add("exclamation", key, "exclamation mark in a comeback or stake line", locale);
      if (RELIGIOUS.test(text) && !RELIGIOUS_TEXT_ALLOWED.has(key)) add("religious-text", key, text, locale);
    });

    for (const ar of arabicForms(line)) {
      for (const { pattern, applies, label } of MISREADINGS) {
        if ((!applies || applies(line)) && pattern.test(ar)) add("misreading", key, label, "ar");
      }
      if (/السماح/.test(ar) && !/(يوم|أيام) ?السماح|يوم سماح|أيام سماح/.test(ar.replace(PERMISSION_SAMAH, ""))) {
        if (!PERMISSION_SAMAH.test(ar)) add("misreading", key, "bare السماح", "ar");
      }
      if (/(^|[\s«])القضاء(?!\s*وِرد)/.test(ar) || /نافذة القضاء(?!\s*وِرد)/.test(ar))
        add("misreading", key, "bare القضاء", "ar");
      if (/(^|[\s«،(])(حفظ|محفوظ|محفوظة)([\s،.!؟]|$)/.test(ar) && !MEMORIZATION_ALLOWED.has(key)) {
        add("memorization", key, "حفظ or محفوظ outside memorization", "ar");
      }
      if (/[ت]َ(?=[\s،.!؟:]|$)/.test(ar)) add("second-person-fatha", key, "fatha on a second-person verb", "ar");
      if (/[0-9]/.test(ar.replace(PLACEHOLDER, "").replace(/hafizquran\.app/g, "")))
        add("arabic-digits", key, "Latin digits in Arabic", "ar");
      if (STAKE_WORDS_AR.test(ar) && !isStakeStreak(line) && !STAKE_WORDS_FREE(line))
        add("stake-words", key, "stake words outside stake.streak", "ar");
    }
    if (STAKE_WORDS_EN.test(line.en) && !isStakeStreak(line) && !STAKE_WORDS_FREE(line)) {
      add("stake-words", key, "stake words outside stake.streak", "en");
    }
    const graceKey = hasPred(line, "stake.grace") || hasPred(line, "grace") || meta.family === "graceStake";
    if (!graceKey && GRACE_WORDS_EN.test(line.en))
      add("grace-words", key, "grace-stay words outside a grace key", "en");
    if (!graceKey && arabicForms(line).some((ar) => GRACE_WORDS_AR.test(ar)))
      add("grace-words", key, "grace-stay words outside a grace key", "ar");

    // English position: a step value never starts a sentence and is never the subject of a verb.
    if (EN_STEP_SUBJECT.test(line.en)) add("english-step-position", key, line.en, "en");
    if (EN_STEP_START.test(line.en)) add("english-step-position", key, line.en, "en");
    if (/\bby \{\{(cutoff|time)\}\}/.test(line.en)) add("deadline-word", key, '"by" before a deadline', "en");

    // Arabic agreement: a nominative step never directly follows a preposition, except in join keys.
    for (const ar of arabicForms(line)) {
      for (const match of ar.matchAll(PLACEHOLDER)) {
        const [name, suffix] = match[1].split(":");
        if (!/^(step|pages|left|done|makeUpStep|days)$/.test(name) || suffix) continue;
        const before = ar.slice(0, match.index ?? 0);
        if (AR_PREPOSITIONS.test(before) && !meta.join)
          add("arabic-step-position", key, `{{${match[1]}}} after a preposition`, "ar");
        if (/من\s*$/.test(before)) add("arabic-step-position", key, `{{${match[1]}}} after من needs :gen`, "ar");
      }
      if (/[بلك]ـ\{\{/.test(ar) && !meta.join)
        add("arabic-step-position", key, "prefixed preposition before a value outside a join key", "ar");
    }

    // Variable parity after the alias table, in every Arabic form.
    const enVars = new Set(variables(line.en).map(baseOf));
    for (const ar of arabicForms(line)) {
      const arVars = new Set(variables(ar).map(baseOf));
      const same = enVars.size === arVars.size && [...enVars].every((name) => arVars.has(name));
      if (!same) add("variable-parity", key, `en {${[...enVars].sort()}} ar {${[...arVars].sort()}}`);
    }

    // Title and body openings differ; no grace-stake body opens with "Keep".
    const titleKey = titleKeyFor(line);
    const title = titleKey ? byKey.get(titleKey) : undefined;
    if (title) {
      if (firstWords(title.en, 2) === firstWords(line.en, 2)) add("title-opening", key, `opens like ${titleKey}`, "en");
      if (firstWords(title.ar, 2) === firstWords(line.ar, 2)) add("title-opening", key, `opens like ${titleKey}`, "ar");
    }
    if (hasPred(line, "stake.grace") && /^keep\b/i.test(line.en))
      add("grace-opening", key, 'grace-stake body opens with "Keep"', "en");

    // Word limits at worst case.
    const limit = wordLimit(line);
    if (limit !== null) {
      const words = atWorst(line.en, "en").split(/\s+/).filter(Boolean).length;
      if (words > limit) add("word-limit", key, `${words} words > ${limit}`, "en");
    }

    // Widget character limits at worst case, in JavaScript code units.
    if (meta.surface === "widget" || meta.surface === "widgetNote") {
      const max = meta.surface === "widgetNote" ? 40 : 30;
      each(line, (text, locale) => {
        const length = atWorst(text, locale).length;
        const hasValue = variables(text).length > 0;
        const allowed = hasValue && meta.surface === "widget" ? max + FIT_OR_FALLBACK_ALLOWANCE : max;
        if (length > allowed) add("character-limit", key, `${length} > ${allowed}`, locale);
      });
    }

    // The step shows within the first 60 characters of an evening, bedtime or make-up body.
    if (isNotification(line) && EVENING_STEP_FAMILIES.has(meta.family)) {
      each(line, (text, locale) => {
        const at = text.indexOf("{{step}}");
        if (at < 0) return;
        const before = atWorst(text.slice(0, at), locale).length;
        if (before > 60) add("step-first-60", key, `step at ${before}`, locale);
      });
    }

    // P-04: a stake line says the step before what is lost.
    each(line, (text, locale) => {
      const loss = (locale === "en" ? [STAKE_WORDS_EN, GRACE_WORDS_EN] : [STAKE_WORDS_AR, GRACE_WORDS_AR])
        .map((pattern) => text.search(pattern))
        .filter((index) => index >= 0);
      if (loss.length === 0 || !(isStakeStreak(line) || hasPred(line, "stake.grace"))) return;
      const step = text.search(/\{\{(step|makeUpStep)(:\w+)?\}\}/);
      if (step < 0 || step > Math.min(...loss)) add("step-before-loss", key, "the loss comes before the step", locale);
    });

    if (meta.feminine && !line.arF) add("feminine-variant", key, "marked [f] without an Arabic __f form", "ar");
    if (!meta.feminine && line.arF) add("feminine-variant", key, "an __f form on a line not marked [f]", "ar");
  }

  // No Zayt line repeats on two keys, in either locale.
  const normalize = (text: string) => text.toLowerCase().replace(/[ً-ْـ!؟?.،,:' ]/g, "");
  for (const locale of ["en", "ar"] as const) {
    const seen = new Map<string, string>();
    for (const line of allLines.filter(isZayt)) {
      const text = normalize(line[locale]);
      const other = seen.get(text);
      if (other && other !== line.key && lines.some((item) => item.key === line.key)) {
        add("cross-surface-repeat", line.key, `repeats ${other}`, locale);
      } else if (!other) seen.set(text, line.key);
    }
  }

  // Motif caps over the Zayt lines of the whole bank.
  const zaytLines = allLines.filter(isZayt);
  for (const motif of MOTIFS) {
    const en = zaytLines.filter((line) => motif.en.test(line.en)).length;
    const ar = zaytLines.filter((line) => motif.ar.test(line.ar)).length;
    if (en > MOTIF_CAP) add("motif-cap", motif.name, `${en} English Zayt lines > ${MOTIF_CAP}`, "en");
    if (ar > MOTIF_CAP) add("motif-cap", motif.name, `${ar} Arabic Zayt lines > ${MOTIF_CAP}`, "ar");
  }
  return issues;
}

/** Motif counts per locale, for the 8.13 report. */
export function motifCounts(lines: readonly LintLine[]): Record<string, { en: number; ar: number }> {
  const zaytLines = lines.filter(isZayt);
  return Object.fromEntries(
    MOTIFS.map((motif) => [
      motif.name,
      {
        en: zaytLines.filter((line) => motif.en.test(line.en)).length,
        ar: zaytLines.filter((line) => motif.ar.test(line.ar)).length,
      },
    ]),
  );
}
