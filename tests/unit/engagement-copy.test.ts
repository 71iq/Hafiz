/**
 * Engagement spec v4 WP-15: the copy bank against every 8.0 lint rule (the 8.13 checker in Jest), the
 * keys 8.12 deletes, the Arabic address variants, and rendered lines at the counts, address forms,
 * months and names 8.0 lists.
 */
import fs from "node:fs";
import path from "node:path";
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { lintCopy, motifCounts, RELIGIOUS_TEXT_ALLOWED, type LintLine } from "@/lib/engagement/copy-lint";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { earnBackPathFor, type EarnBackPathKey } from "@/lib/engagement/earn-back-path";
import { strings } from "@/lib/i18n/strings";

const EN = strings.en as Readonly<Record<string, string>>;
const AR = strings.ar as Readonly<Record<string, string>>;

function bankLines(): LintLine[] {
  return Object.entries(COPY_META).map(([key, meta]) => ({
    key,
    en: EN[key],
    ar: AR[key],
    ...(AR[`${key}__f`] !== undefined ? { arF: AR[`${key}__f`] } : {}),
    meta: meta as CopyMeta,
  }));
}

describe("the copy bank (8.0, 8.13)", () => {
  const lines = bankLines();

  it("has every bank key in both locales", () => {
    const missing = lines.filter((line) => !line.en || !line.ar).map((line) => line.key);
    expect(missing).toEqual([]);
  });

  it("passes every lint rule", () => {
    expect(lintCopy(lines)).toEqual([]);
  });

  it("keeps each motif to 12 Zayt lines per locale", () => {
    for (const [motif, counts] of Object.entries(motifCounts(lines))) {
      expect({ motif, ok: counts.en <= 12 && counts.ar <= 12 }).toEqual({ motif, ok: true });
    }
  });
});

/** 8.12: deleted keys, which the key-parity test alone cannot catch when a key is left in both locales. */
const DELETED_KEYS = [
  "habitMilestoneLine",
  "habitMilestoneSmall",
  "habitExtraDone",
  "habitExtraConnect",
  "habitEarnBack",
  "notifTitleRemindLater",
  // The deployed banks in their deployed numbering.
  ...Array.from({ length: 13 }, (_, i) => `notifTWird${i + 1}`),
  ...Array.from({ length: 12 }, (_, i) => `notifTRisk${i + 1}`),
  ...Array.from({ length: 8 }, (_, i) => `notifTLater${i + 1}`),
  ...Array.from({ length: 8 }, (_, i) => `notifTLate${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `notifTMakeUp${i + 1}`),
  ...Array.from({ length: 8 }, (_, i) => `notifTGrace${i + 1}`),
  ...Array.from({ length: 8 }, (_, i) => `notifTEarn${i + 1}`),
  ...["notifTKahf5", "notifTKahf6", "notifTKahf7", "notifTKahf8"],
  ...Array.from({ length: 11 }, (_, i) => `notifTBack${i + 1}`),
  // Every deployed widget line, headline and detail (widget.ts:9-54), replaced by 8.7.
  ...[
    "FreshStartHeadline",
    "OpenHeadline",
    "MakeUpHeadline",
    "EarnBackHeadline",
    "EarnBackHeadlinePlain",
    "EarnBackDoneHeadline",
    "EarnBackDoneHeadlinePlain",
    "SafeHeadline",
    "KeptHeadline",
    "PausedHeadline",
    "BeginDetail",
    "FreshStartDetail",
    "EveningDetail",
    "EarnBackDetail",
    "EarnBackDetailPlain",
    "EarnBackDoneDetail",
    "EarnBackDoneDetailPlain",
    "SafeDetail",
    "KeptDetail",
    "PausedDetail",
    "GraceUsedNote",
    "LineBegin",
    "LineCalm",
    "LineDay",
    "LineSteady",
    "LineNudge",
    "LineNudgePlain",
    "LineNudge2",
    "LineNudge2Plain",
    "LineUrgent",
    "LineUrgentPlain",
    "LineUrgent2",
    "LineCritical",
    "LineCritical2",
    "LineCritical2Plain",
    "LineLast",
    "LineLast2",
    "LineLast2Plain",
    "LineMakeUpLast",
    "LineFresh",
    "LineFresh2",
    "LineSafe",
    "LineDone",
  ].map((name) => `widget${name}`),
  // Unreferenced deployed strings (baseline D24).
  "habitStreakDays",
  "habitMinimumProgress",
  "habitExcuseRemove",
  "habitWirdComplete",
  "habitStrengthenNow",
  "habitCalendarTitle",
  "habitSteadyWeeks",
  "habitCurrent",
  "habitWirdDaysMonth",
  "notifPrayerTimesMissing",
];

describe("8.12 deployed strings", () => {
  it("leaves no deleted key in either locale", () => {
    expect(DELETED_KEYS.filter((key) => key in EN || key in AR)).toEqual([]);
  });

  it("allow-lists religious text for exactly the four D-23 keys and the khatm du'a", () => {
    expect([...RELIGIOUS_TEXT_ALLOWED].sort()).toEqual(
      ["habitExcuseHadith", "habitExcuseShifa", "habitMenstruationNote", "habitStruggleReward", "se.khatm.dua"].sort(),
    );
    for (const key of RELIGIOUS_TEXT_ALLOWED)
      expect({ key, present: key in EN && key in AR }).toEqual({ key, present: true });
  });

  it("lints the rewritten deployed habit, reminder and widget lines too", () => {
    const deployed = [
      "habitKeptToday",
      "habitMinimumMet",
      "habitBreakSubtitle",
      "habitSettingsMinimumHint",
      "notifTypeGraceHint",
      "habitMadeUp",
      "habitMilestoneTitle",
      "habitExcusedToday",
      "habitGraceUsed",
      "habitFreshStart",
      "habitFreshStartMonday",
      "habitSettingsZaytHint",
      "habitRestSuggestion",
      "habitWeakSpotNote",
      "habitSettingsWeakSpotsHint",
      "notifTypeRemindLater",
      "notifActionRemindLater",
      "notifTypeLate",
      "notifTypeLateHint",
      "notifPermissionReasonPrayer",
      "notifPermissionReasonClock",
      "notifLimitsNote",
      "progressCurrentConsistency",
      "progressHelpLongestConsistency",
    ].map((key) => ({
      key,
      en: EN[key],
      ar: AR[key],
      meta: { surface: "settings", family: key, voice: "plain" } as CopyMeta,
    }));
    expect(lintCopy(deployed, [...bankLines(), ...deployed])).toEqual([]);
    // 8.0 gender: no fatha on a second-person verb, and حفظ means memorization only.
    for (const key of ["habitRestSuggestion", "habitWeakSpotNote", "habitSettingsWeakSpotsHint"])
      expect(AR[key]).not.toMatch(/تَ/);
    for (const key of [
      "habitKeptToday",
      "habitMinimumMet",
      "habitBreakSubtitle",
      "habitExcusedToday",
      "habitGraceUsed",
    ]) {
      expect(AR[key]).not.toMatch(/محفوظة|يحفظ|حفظ/);
    }
  });
});

describe("the Arabic address variants (8.0 ar_f)", () => {
  it("ships key__f exactly where the bank marks [f]", () => {
    const marked = Object.entries(COPY_META)
      .filter(([, meta]) => (meta as CopyMeta).feminine)
      .map(([key]) => key)
      .sort();
    const variants = Object.keys(AR)
      .filter((key) => key.endsWith("__f"))
      .map((key) => key.slice(0, -3))
      .sort();
    expect(variants).toEqual(marked);
    expect(marked).toEqual(["home.hijri.unsure", "se.z.tier"]);
  });

  it("picks the variant for the address form f, and the default otherwise", () => {
    expect(renderCopy("se.z.tier", {}, { language: "ar", address: "f" })).toBe("حركة جديدة: انظري إليّ الآن.");
    expect(renderCopy("se.z.tier", {}, { language: "ar", address: "m" })).toBe("حركة جديدة: انظر إليّ الآن.");
    expect(renderCopy("se.z.tier", {}, { language: "ar" })).toBe("حركة جديدة: انظر إليّ الآن.");
    expect(renderCopy("se.z.tier", {}, { language: "en", address: "f" })).toBe("New trick unlocked: watch this.");
  });
});

describe("rendering values (8.0 variables)", () => {
  const ar = { language: "ar" } as const;
  const en = { language: "en" } as const;

  it("words a count in the case its line names", () => {
    expect(renderCopy("se.goal.option", { days: 1 }, ar)).toBe("أنوي المواظبة على وِردي يومًا واحدًا إن شاء الله");
    expect(renderCopy("se.goal.option", { days: 2 }, ar)).toBe("أنوي المواظبة على وِردي يومين إن شاء الله");
    expect(renderCopy("se.goal.option", { days: 11 }, ar)).toBe("أنوي المواظبة على وِردي ١١ يومًا إن شاء الله");
    expect(renderCopy("home.eve", { milestoneDays: 2 }, ar)).toBe("غدًا قد تبلغ سلسلتك يومين.");
  });

  it("joins بـ to a value that starts with a letter and keeps it before a digit", () => {
    expect(renderCopy("rules.minimum", { minimum: { unit: "pages", pages: 1 } }, ar)).toBe(
      "يُحتسب اليوم بصفحةٍ واحدة، والزيادة خير وليست لازمة.",
    );
    expect(renderCopy("rules.minimum", { minimum: { unit: "pages", pages: 2 } }, ar)).toBe(
      "يُحتسب اليوم بصفحتين، والزيادة خير وليست لازمة.",
    );
    expect(renderCopy("rules.minimum", { minimum: { unit: "minutes", minutes: 5 } }, ar)).toBe(
      "يُحتسب اليوم بـ٥ دقائق، والزيادة خير وليست لازمة.",
    );
    expect(renderCopy("rules.minimum", { minimum: { unit: "pages", pages: 0.5 } }, ar)).toBe(
      "يُحتسب اليوم بنصف صفحة، والزيادة خير وليست لازمة.",
    );
  });

  it("aliases n and days, lifetime and lifetimeN, and needs every value", () => {
    expect(renderCopy("notifTEarnP1", { days: 12, path: "Your wird today, and it's back." }, en)).toBe(
      "Your 12-day streak is on hold. Your wird today, and it's back.",
    );
    expect(renderCopy("notifTEarnP1", { days: 12, path: "الوِرد اليوم، وتعود السلسلة." }, ar)).toBe(
      "سلسلتك التي بلغت ١٢ يومًا معلّقة. الوِرد اليوم، وتعود السلسلة.",
    );
    expect(renderCopy("notifTEarnP1", { days: 12 }, en)).toBeNull();
    expect(renderCopy("home.lifetime", { lifetime: 214 }, en)).toBe("214 wird days");
    expect(renderCopy("home.lifetime", { lifetime: 1 }, en)).toBe("1 wird day");
    expect(renderCopy("home.lifetime", { lifetime: 214 }, ar)).toBe("أيام الوِرد: ٢١٤");
  });

  it("keeps a name apart from the line's direction and cuts it to 20 characters", () => {
    const line = renderCopy("home.buddy.row", { buddy: "Fatima Abdulrahman Al-Hashimi" }, ar)!;
    expect(line).toBe("⁨Fatima Abdulrahman A⁩: احتُسب اليوم");
  });

  it("keeps the user's reason whole up to the reason card's 80 characters", () => {
    expect(renderCopy("home.reason", { reason: EN["se.reason.s2"] }, en)).toBe(
      "Your reason: \u2068To recite it in my prayer\u2069",
    );
    const long = "x".repeat(85);
    expect(renderCopy("home.reason", { reason: long }, en)).toBe(`Your reason: \u2068${"x".repeat(80)}\u2069`);
  });

  it("puts the two ذو months in the genitive after a construct head", () => {
    expect(renderCopy("home.month.new", { month: 12, target: 24 }, ar)).toBe(
      "يبدأ اليوم شهر ذي الحجة، وهدفه ٢٤ من أيام الوِرد.",
    );
    expect(renderCopy("home.month.new", { month: 7, target: 24 }, ar)).toBe(
      "يبدأ اليوم شهر رجب، وهدفه ٢٤ من أيام الوِرد.",
    );
    expect(renderCopy("home.month.new", { month: 11, target: 24 }, en)).toBe(
      "Dhul-Qadah starts today. This month's goal: 24 wird days.",
    );
  });
});

/**
 * The rendered review set (8.0): every bank line with counted values at 0, 1, 2, 3, 11, 100 and 101,
 * both address forms, both Show streak forms, every Hijri month and female and male names, in both
 * locales. tests/fixtures/engagement-copy/copy-rendered.json is the set the native editor signs off;
 * UPDATE_COPY_FIXTURE=1 rewrites it after a deliberate copy change.
 */
describe("rendered review set (8.0)", () => {
  const COUNTS = [0, 1, 2, 3, 11, 100, 101];
  const COUNTED =
    /\{\{(days|nextDays|longestDays|milestoneDays|nextMilestoneDays|kDays|needDays|lifetime|lifetimeN|lifetimeMilestone|lifetimeMilestoneN|n|g|count|need|target|weeks|minutes|lines|dayOrd|togetherDays)(:\w+)?\}\}/;
  const NAMES = ["Fatima", "Ahmad", "Maryam bint Abdullah"];
  /** A reason longer than a name, which 8.0 does not cut to 20 characters. */
  const LONG_REASON = { en: "To recite it in my prayer and teach my children", ar: "لأقرأ به في صلاتي وأعلّمه أولادي" };
  const STEPS = [
    { unit: "pages", pages: 1 },
    { unit: "pages", pages: 2 },
    { unit: "pages", pages: 0.5 },
    { unit: "lessThanPage" },
    { unit: "minutes", minutes: 10 },
    { unit: "newLines", lines: 3 },
    { unit: "fewCards" },
  ] as const;

  /** Values already in each interface language: names of things, times and the earn-back path. */
  const TEXT: Readonly<Record<"en" | "ar", CopyValues>> = {
    en: {
      surah: "Surah al-Mulk",
      surahList: ["al-Mulk", "al-Qalam", "al-Haqqah"],
      prayer: "Maghrib",
      time: "12:30 PM",
      cutoff: "12:30 PM",
      date: "Dec 28",
      end: "Mar 21",
      weekday: "Wednesday",
      season: "Ramadan",
      range: "al-Mulk 1-5",
      path: "Your wird today, and it's back.",
      "path.short": "Today, and it's back",
      nextSitting: "tomorrow after Maghrib",
      current: "after Maghrib",
      anchorEvent: "breakfast",
      answer: "No",
      code: "K7Q2MX",
    },
    ar: {
      surah: "سورة الملك",
      surahList: ["الملك", "القلم", "الحاقة"],
      prayer: "المغرب",
      time: "١٢:٣٠ م",
      cutoff: "١٢:٣٠ م",
      date: "٢٨ ديسمبر",
      end: "٢١ مارس",
      weekday: "الأربعاء",
      season: "رمضان",
      range: "الملك ١-٥",
      path: "الوِرد اليوم، وتعود السلسلة.",
      "path.short": "اليوم وتعود السلسلة",
      nextSitting: "غدًا بعد المغرب",
      current: "بعد المغرب",
      anchorEvent: "الفطور",
      answer: "لا",
      code: "K7Q2MX",
    },
  };

  function valuesFor(
    count: number,
    step: (typeof STEPS)[number],
    name: string,
    month: number,
    language: "en" | "ar",
    longReason = false,
  ): CopyValues {
    return {
      days: count,
      nextDays: count + 1,
      longestDays: count,
      milestoneDays: count,
      nextMilestoneDays: count,
      kDays: count,
      needDays: count,
      togetherDays: count,
      lifetime: count,
      lifetimeMilestone: count,
      g: count,
      count,
      target: count,
      weeks: count,
      minutes: count,
      lines: count,
      dayOrd: Math.min(Math.max(count, 1), 7),
      doneN: count,
      m: count,
      k: count,
      year: 1448,
      percent: 80,
      juz: 30,
      page: 562,
      covered: count,
      dayN: count,
      month,
      step,
      makeUpStep: step,
      lighterStep: step,
      fullStep: step,
      minimum: step,
      pages: step,
      left: step,
      done: step,
      total: step,
      strengthened: step,
      buddy: name,
      listener: name,
      reason: longReason ? LONG_REASON[language] : name,
      ...TEXT[language],
    };
  }

  const STEP_VARIABLE =
    /\{\{(step|makeUpStep|lighterStep|fullStep|minimum|pages|left|done|total|strengthened)(:\w+)?\}\}/;

  /** Each axis varies alone around a base (count 1, one page, the first name, Ramadan), so the set stays reviewable. */
  function renderedSet(): Record<string, Record<string, string | null>> {
    const out: Record<string, Record<string, string | null>> = {};
    for (const key of Object.keys(COPY_META)) {
      const template = EN[key] + AR[key];
      const base = { count: 1, step: STEPS[0] as (typeof STEPS)[number], name: NAMES[0], month: 9 };
      const variations: (typeof base & { label: string; longReason?: boolean })[] = [];
      if (COUNTED.test(template)) for (const count of COUNTS) variations.push({ ...base, count, label: `${count}` });
      if (STEP_VARIABLE.test(template))
        for (const step of STEPS) variations.push({ ...base, step, label: JSON.stringify(step) });
      if (/\{\{(buddy|listener|reason)\}\}/.test(template))
        for (const name of NAMES) variations.push({ ...base, name, label: name });
      if (/\{\{reason\}\}/.test(template)) variations.push({ ...base, longReason: true, label: "long reason" });
      if (/\{\{month(:\w+)?\}\}/.test(template)) {
        for (let month = 1; month <= 12; month += 1) variations.push({ ...base, month, label: `month ${month}` });
      }
      if (variations.length === 0) variations.push({ ...base, label: "" });
      const forms: Record<string, string | null> = {};
      for (const { label, count, step, name, month, longReason } of variations) {
        const enValues = valuesFor(count, step, name, month, "en", longReason);
        const arValues = valuesFor(count, step, name, month, "ar", longReason);
        forms[`en ${label}`.trim()] = renderCopy(key, enValues, { language: "en" });
        forms[`ar ${label}`.trim()] = renderCopy(key, arValues, { language: "ar" });
        if (`${key}__f` in AR) {
          forms[`ar f ${label}`.trim()] = renderCopy(key, arValues, {
            language: "ar",
            address: "f",
          });
        }
      }
      out[key] = forms;
    }
    return out;
  }

  it("matches the reviewed rendering byte for byte", () => {
    const file = path.resolve(__dirname, "../fixtures/engagement-copy/copy-rendered.json");
    const rendered = `${JSON.stringify(renderedSet(), null, 1)}\n`;
    if (process.env.UPDATE_COPY_FIXTURE) fs.writeFileSync(file, rendered);
    expect(fs.readFileSync(file, "utf8")).toBe(rendered);
  });

  it("fills every placeholder of every bank line at every count", () => {
    for (const [key, forms] of Object.entries(renderedSet())) {
      for (const [form, text] of Object.entries(forms)) {
        expect({ key, form, filled: text !== null && !text.includes("{{") }).toEqual({ key, form, filled: true });
        if (form.startsWith("ar")) {
          expect({ key, form, latin: /[0-9]/.test(text!.replace(/K7Q2MX|\u2068[^\u2069]*\u2069/g, "")) }).toEqual({
            key,
            form,
            latin: false,
          });
        }
      }
    }
  });
});

describe("each lint rule catches its violation", () => {
  const meta = (overrides: Partial<CopyMeta> = {}): CopyMeta => ({
    surface: "home",
    family: "test",
    voice: "zayt",
    ...overrides,
  });
  const line = (key: string, en: string, ar: string, overrides: Partial<CopyMeta> = {}): LintLine => ({
    key,
    en,
    ar,
    meta: meta(overrides),
  });
  const rules = (lines: LintLine[]) => [...new Set(lintCopy(lines).map((issue) => issue.rule))].sort();

  it.each([
    ["banned", line("a", "I miss you.", "مرحبًا.")],
    ["banned", line("a", "Hello.", "اشتقت إليك.")],
    ["waiting", line("a", "I kept your seat warm.", "مرحبًا.")],
    ["misreading", line("a", "Hello.", "السماح متاح.")],
    ["misreading", line("a", "Hello.", "القضاء متاح.")],
    ["misreading", line("a", "Hello.", "ذاب الزيت.")],
    ["memorization", line("a", "Your streak is safe.", "سلسلتك محفوظة.")],
    ["stake-words", line("a", "Or it starts over.", "وإلا تبدأ من جديد.")],
    ["grace-words", line("a", "Your grace day stays.", "يبقى يوم السماح.")],
    ["english-step-position", line("a", "{{step}} keeps it going.", "يكفي {{step}}.")],
    ["arabic-step-position", line("a", "Do {{step}} now.", "في {{step}} الآن.")],
    ["deadline-word", line("a", "Do it by {{cutoff}}.", "قبل {{cutoff}}.")],
    ["variable-parity", line("a", "Streak: {{days}}.", "السلسلة.")],
    ["word-limit", line("a", "One two three four five six seven eight nine ten eleven twelve thirteen.", "مرحبًا.")],
    ["character-limit", line("w.x", "A widget line that is far too long to fit", "قصير", { surface: "widget" })],
    ["predicate-text", line("a", "wb: Welcome back.", "مرحبًا.")],
    ["exclamation", line("a", "Hi! Hello!", "مرحبًا.")],
    ["second-person-fatha", line("a", "You reviewed.", "راجعتَ.")],
    ["arabic-digits", line("a", "Day 4.", "اليوم 4.")],
    ["religious-text", line("a", "As in Bukhari 1.", "مرحبًا.")],
    ["feminine-variant", { ...line("a", "Look.", "انظر."), meta: meta({ feminine: true }) }],
    [
      "step-before-loss",
      line("a", "After that it starts over. Do {{step}}.", "وبعده تبدأ من جديد: {{step}}.", {
        preds: ["stake.streak"],
      }),
    ],
  ] as const)("%s", (rule, bad) => {
    expect(rules([bad])).toContain(rule);
  });

  it("cross-surface-repeat and motif-cap read the whole bank", () => {
    const twin = [line("a", "Same joke.", "نكتة واحدة."), line("b", "Same joke!", "نكتة واحدة!")];
    expect(rules(twin)).toContain("cross-surface-repeat");
    const hops = Array.from({ length: 13 }, (_, i) =>
      line(`h${i}`, `Hop number ${i}.`, `قفزة ${i}.`.replace(/\d+/, "")),
    );
    expect(lintCopy(hops).some((issue) => issue.rule === "motif-cap")).toBe(true);
  });

  it("checks a title and its body open differently", () => {
    const lines = [
      line("notifTitleWird", "Today's wird", "وِرد اليوم", { surface: "notificationTitle", voice: "plain" }),
      line("x", "Today's wird is ready.", "جاهز.", { surface: "notification", family: "wird", voice: "plain" }),
    ];
    expect(rules(lines)).toContain("title-opening");
  });
});

describe("earn-back paths (8.2.9)", () => {
  type Action = Readonly<{ offset: number; full: boolean }>;
  /** What each path asks for, as days from today and whether each needs the full wird. */
  const ACTIONS: Readonly<Record<EarnBackPathKey, readonly (readonly Action[])[]>> = {
    "path.either3": [
      [
        { offset: 0, full: false },
        { offset: 1, full: false },
        { offset: 2, full: false },
      ],
      [
        { offset: 0, full: true },
        { offset: 1, full: true },
      ],
    ],
    "path.todayTomorrow": [
      [
        { offset: 0, full: false },
        { offset: 1, full: false },
      ],
    ],
    "path.tomorrowNext": [
      [
        { offset: 1, full: false },
        { offset: 2, full: false },
      ],
    ],
    "path.today1": [[{ offset: 0, full: false }]],
    "path.tomorrow1": [[{ offset: 1, full: false }]],
    "path.full2": [
      [
        { offset: 0, full: true },
        { offset: 1, full: true },
      ],
    ],
    "path.fullToday": [[{ offset: 0, full: true }]],
    "path.fullTomorrow": [[{ offset: 1, full: true }]],
  };

  type State = Readonly<{
    needed: number;
    fullNeeded: number;
    daysLeft: number;
    todayCounted: boolean;
    todayFull: boolean;
  }>;

  /** Doing exactly these days brings the streak back, and each day is still open for it. */
  function works(state: State, actions: readonly Action[]): boolean {
    for (const { offset, full } of actions) {
      if (offset >= state.daysLeft) return false;
      if (offset === 0 && (full ? state.todayFull : state.todayCounted)) return false;
    }
    const wird = actions.filter((action) => !(action.offset === 0 && state.todayCounted)).length;
    const full = actions.filter((action) => action.full).length;
    return wird >= state.needed || full >= state.fullNeeded;
  }

  it("names a path for every window state that can still succeed, and only a true one", () => {
    let checked = 0;
    for (const needed of [1, 2, 3]) {
      for (const fullNeeded of [1, 2]) {
        for (const daysLeft of [1, 2, 3]) {
          for (const todayCounted of [false, true]) {
            for (const todayFull of todayCounted ? [false, true] : [false]) {
              const state = { needed, fullNeeded, daysLeft, todayCounted, todayFull };
              // Only states a 3-day window can reach: days done fit in the days before today plus today.
              const past = 3 - daysLeft;
              const done = 3 - needed;
              const fullDone = 2 - fullNeeded;
              const reachable =
                done <= past + (todayCounted ? 1 : 0) &&
                (!todayCounted || done >= 1) &&
                fullDone <= Math.min(done, past + (todayFull ? 1 : 0)) &&
                (!todayFull || fullDone >= 1);
              if (!reachable) continue;
              const path = earnBackPathFor(state, "2026-11-23");
              const possible = Object.values(ACTIONS).some((ways) => ways.some((actions) => works(state, actions)));
              if (path === null) expect({ state, possible }).toEqual({ state, possible: false });
              else
                expect({
                  state,
                  key: path.key,
                  true: ACTIONS[path.key].some((actions) => works(state, actions)),
                }).toEqual({ state, key: path.key, true: true });
              checked += 1;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(15);
  });

  it("names the weekday after tomorrow for path.tomorrowNext, and renders every path in both locales", () => {
    const path = earnBackPathFor(
      { needed: 2, fullNeeded: 2, daysLeft: 3, todayCounted: true, todayFull: false },
      "2026-11-23",
    )!;
    expect(path).toEqual({ key: "path.tomorrowNext", shortKey: "path.tomorrowNext.short", weekdayDate: "2026-11-25" });
    expect(renderCopy(path.key, { weekday: "Wednesday" }, { language: "en" })).toBe(
      "Your wird tomorrow and on Wednesday.",
    );
    expect(renderCopy(path.shortKey, { weekday: "الأربعاء" }, { language: "ar" })).toBe("غدًا ويوم الأربعاء");
    for (const key of Object.keys(ACTIONS) as EarnBackPathKey[]) {
      for (const language of ["en", "ar"] as const) {
        expect(renderCopy(key, { weekday: "x" }, { language })).not.toBeNull();
        expect(renderCopy(`${key}.short`, { weekday: "x" }, { language })).not.toBeNull();
      }
    }
  });
});
