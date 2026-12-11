import * as fc from "fast-check";
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import { engagementTimes } from "@/lib/engagement/clock";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { graceFacts } from "@/lib/engagement/facts";
import { homeLaterPoint } from "@/lib/engagement/home-load";
import {
  EXPLORATION_FLOOR,
  lineSeed,
  lineWeights,
  NO_REPEAT_DAYS,
  NOVELTY_BONUS,
  pooledStats,
  seededRandom,
  selectLine,
  SUCCESS_WEIGHT_MAX,
  SUCCESS_WEIGHT_MIN,
  successWeight,
  VARIETY_MAX_USES,
  VARIETY_WINDOW_DAYS,
  type LineStats,
  type LineUse,
} from "@/lib/engagement/select";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import { DEFAULT_HABIT_RULES, type HabitRules } from "@/lib/habit/rules-date";
import * as settleModule from "@/lib/habit/settle";
import { runStartsThrough, toDayMap } from "@/lib/habit/streak";
import type { DayStatus, HabitDay, HabitPause } from "@/lib/habit/types";
import { notificationsStrings } from "@/lib/i18n/features/notifications";
import type { DayClock } from "@/lib/notifications/clock";
import { buildDayTimes, reviewFitsDay } from "@/lib/notifications/day-times";
import { createHabitProjector, replayHabit, type HabitProjectionInput } from "@/lib/notifications/habit-projection";
import { laterFallbackMarks, laterPointAt, laterPreferredPoints } from "@/lib/notifications/later";
import { buildLaterOffer, laterLabel, parseLaterLog } from "@/lib/notifications/later-offer";
import { advanceIgnoredTally, findConversions, isFired } from "@/lib/notifications/log";
import { canAskNotificationPermission } from "@/lib/notifications/permission";
import { engagementClockOf, laterHasRoom, planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import { isReminderData } from "@/lib/notifications/platform-types";
import { chipAnchor, defaultReviewChip, reviewChipAllowed, SITTING_CHIPS, type SittingDay } from "@/lib/notifications/review-sitting";
import { parseReminderPrefs, REVIEW_ANCHOR_KEY, reviewAnchorValue, typePrefKey } from "@/lib/notifications/settings";
import {
  ARC_KEYS,
  chooseTemplate,
  hasTemplate,
  NOTIFICATION_TEMPLATES,
  premiseArcAllows,
  renderNotification,
  templateById,
  type TemplateFamily,
  type TemplateUse,
  type TemplateVars,
} from "@/lib/notifications/templates";
import { DEFAULT_REMINDER_PREFS, NOTIFICATION_TYPES, type NotificationType, type PlannedSlot, type ReminderAnchor } from "@/lib/notifications/types";
import { createPrayerTimesLookup, type DayPrayerTimes, type PrayerLocation } from "@/lib/prayer/times";
import { zonedClock } from "@/tests/jest/zoned-clock";

jest.mock("@/lib/notifications/platform", () => ({ reminderPlatform: { supportsScheduling: false } }));
jest.mock("@/lib/notifications/schedule", () => ({ rescheduleReminders: jest.fn() }));

const RIYADH = zonedClock("Asia/Riyadh");
const TODAY: LocalDate = "2026-11-12";
const DAY = 86_400_000;
const NOW = RIYADH.at(TODAY, 5 * 60);
const hm = (m: number) => RIYADH.at(TODAY, m);
const keyOf = (id: string) => templateById(id)?.key ?? id;

const streakDays = (count: number): HabitDay[] =>
  Array.from({ length: count }, (_, i) => ({ localDate: addDays(TODAY, -1 - i), status: "done" as DayStatus, fullMet: false })).reverse();

const makePlannerInput = (overrides: Partial<PlannerInput> = {}): PlannerInput => ({
  now: RIYADH.at(TODAY, 3 * 60),
  clock: RIYADH,
  prefs: DEFAULT_REMINDER_PREFS,
  prayers: () => null,
  isRamadan: () => false,
  isRamadanStart: () => false,
  habit: { days: streakDays(5), pause: null },
  minimum: { pages: 1, minutes: 5 },
  weekStart: 1,
  backoff: 0,
  delivered: [],
  remindLater: null,
  facts: () => ({}),
  random: () => 0,
  ...overrides,
});

// ─── Template selection, variety, weights, arcs & child floors (3.9, 8.0) ────

describe("template selection, variety, weights & arcs (3.9, 8.0, D-57)", () => {
  const MORNING: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, am: 1, streakShown: 1, days: 12, l3: 1, lifetime: 40, hasPlan: 1, adult: 1, prayer: "fajr", surah: 67 };
  const CLOCK_MORNING: TemplateVars = { ...MORNING, prayer: undefined, surah: undefined };
  const EVENING: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, streakShown: 1, days: 12, l3: 1, adult: 1 };

  function dailyPicks(type: NotificationType, family: TemplateFamily, vars: TemplateVars, salt: string, count: number) {
    const history: TemplateUse[] = [];
    const picks: { date: LocalDate; key: string }[] = [];
    for (let i = 0; i < count; i += 1) {
      const date = addDays(TODAY, i);
      const at = RIYADH.at(date, 5 * 60);
      const chosen = chooseTemplate({ type, family, at, vars, history, random: seededRandom(lineSeed({ salt, surface: "notification", date, slot: type })) })!;
      history.push({ templateId: chosen.id, at });
      picks.push({ date, key: chosen.key });
    }
    return picks;
  }

  function varietyProblems(picks: readonly { date: LocalDate; key: string }[]): string[] {
    const problems: string[] = [];
    const byKey = new Map<string, LocalDate[]>();
    for (const p of picks) byKey.set(p.key, [...(byKey.get(p.key) ?? []), p.date]);
    for (const [key, dates] of byKey) {
      for (let i = 1; i < dates.length; i += 1) {
        const gap = diffDays(dates[i - 1], dates[i]);
        if (gap < NO_REPEAT_DAYS) problems.push(`${key} again after ${gap}d`);
      }
      for (let i = VARIETY_MAX_USES; i < dates.length; i += 1) {
        const span = diffDays(dates[i - VARIETY_MAX_USES], dates[i]);
        if (span < VARIETY_WINDOW_DAYS) problems.push(`${key} ${VARIETY_MAX_USES + 1}x in ${span + 1}d`);
      }
    }
    return problems;
  }

  it("enforces 10-day rule, 3-in-30 variety, per-surface history, fallbacks, duplicate-instant dedup & no back-to-back family repeats", () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0, max: 0.999999, noNaN: true }), { minLength: 1, maxLength: 40 }), (rolls) => {
        const history: TemplateUse[] = [];
        rolls.forEach((roll, i) => {
          const at = new Date(NOW.getTime() + i * DAY);
          const chosen = chooseTemplate({ type: "wird_reminder", at, vars: MORNING, history, random: () => roll })!;
          const recent = new Set(history.filter((u) => at.getTime() - u.at.getTime() < NO_REPEAT_DAYS * DAY).map((u) => keyOf(u.templateId)));
          const pool = NOTIFICATION_TEMPLATES.filter((t) => t.family === "wird" && t.zayt && t.needs.every((n) => n in MORNING));
          if (pool.some((t) => !recent.has(t.key))) expect(recent.has(chosen.key)).toBe(false);
          history.push({ templateId: chosen.id, at });
        });
      }),
    );

    for (const salt of ["a", "install-2", "x9", "salt-with-more-characters", "7"]) {
      expect({ salt, morning: varietyProblems(dailyPicks("wird_reminder", "wird", MORNING, salt, 90)) }).toEqual({ salt, morning: [] });
      expect({ salt, clock: varietyProblems(dailyPicks("wird_reminder", "wird", CLOCK_MORNING, salt, 90)) }).toEqual({ salt, clock: [] });
      expect({ salt, evening: varietyProblems(dailyPicks("streak_at_risk", "gain", EVENING, salt, 90)) }).toEqual({ salt, evening: [] });
    }

    const kahfPool = NOTIFICATION_TEMPLATES.filter((t) => t.family === "kahf");
    const bannerHist: TemplateUse[] = kahfPool.slice(1).map((t, i) => ({ templateId: t.id, at: new Date(NOW.getTime() - (i + 1) * DAY) }));
    expect(chooseTemplate({ type: "friday_kahf", at: NOW, vars: {}, history: bannerHist, random: () => 0.99 })?.key).toBe(kahfPool[0].key);
    expect(new Set([0, 0.3, 0.6, 0.99].map((r) => chooseTemplate({ type: "friday_kahf", at: NOW, vars: {}, history: [], random: () => r })!.key)).size).toBeGreaterThan(1);

    const lines = ["a", "b", "c", "d"];
    const lineHist: LineUse[] = [];
    for (let i = 0; i < 60; i += 1) {
      const at = new Date(NOW.getTime() + i * DAY);
      const chosen = selectLine({ candidates: lines, keyOf: (l) => l, at, history: lineHist, random: seededRandom(`r${i}`) })!;
      const last = lineHist.at(-1)?.key;
      expect(chosen).not.toBe(last);
      const roomy = lines.filter((l) => l !== last && lineHist.filter((u) => u.key === l && at.getTime() - u.at < VARIETY_WINDOW_DAYS * DAY).length < VARIETY_MAX_USES);
      if (roomy.length > 0) expect(roomy).toContain(chosen);
      lineHist.push({ key: chosen, at: at.getTime() });
    }
    expect(selectLine({ candidates: ["only"], keyOf: (l) => l, at: NOW, history: [{ key: "only", at: NOW.getTime() - DAY }], random: () => 0.5 })).toBe("only");

    // Duplicate showing reported at the same instant counts once.
    const atMs = NOW.getTime();
    const shown = (k: string, ...days: number[]): LineUse[] => days.map((d) => ({ key: k, at: atMs - d * DAY }));
    const dupHist = [...shown("a", 5, 5, 20, 20), ...shown("c", 3, 15, 25), ...shown("b", 1)];
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) expect(selectLine({ candidates: ["a", "b", "c"], keyOf: (l) => l, at: NOW, history: dupHist, random: () => r })).toBe("a");

    // Mixed surface history tracks each family's own last line.
    const mixedHist: LineUse[] = [];
    for (let i = 0; i < 60; i += 1) {
      for (const [pool, hour, slot] of [[["m1", "m2", "m3"], 8, "am"], [["e1", "e2", "e3"], 20, "pm"]] as const) {
        const at = atMs + i * DAY + hour * 3_600_000;
        const chosen = selectLine({ candidates: pool, keyOf: (l) => l, at: new Date(at), history: mixedHist, random: seededRandom(`mixed|${i}|${slot}`) })!;
        expect(chosen).not.toBe([...mixedHist].reverse().find((u) => (pool as readonly string[]).includes(u.key))?.key);
        mixedHist.push({ key: chosen, at });
      }
    }

    const newMorning: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, am: 1, lifetime: 3, hasPlan: 1, adult: 1 };
    const newEvening: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, adult: 1 };
    for (const salt of ["a", "b", "c", "d", "e"]) {
      const hist: TemplateUse[] = [];
      const last = new Map<string, string>();
      for (let i = 0; i < 120; i += 1) {
        const date = addDays(TODAY, i);
        for (const [type, family, vars, mins] of [["wird_reminder", "wird", newMorning, 300], ["streak_at_risk", "gain", newEvening, 1200]] as const) {
          const at = RIYADH.at(date, mins);
          const chosen = chooseTemplate({ type, family, at, vars, history: hist, random: seededRandom(lineSeed({ salt, surface: "notification", date, slot: type })) })!;
          expect({ salt, date, type, key: chosen.key }).not.toEqual({ salt, date, type, key: last.get(type) });
          last.set(type, chosen.key);
          hist.push({ templateId: chosen.id, at });
        }
      }
    }
  });

  it("bounds success weights, respects exploration floor, prefers effective/novel/older lines", () => {
    const statsArb = fc.record({ sends: fc.integer({ min: 0, max: 400 }), starts: fc.integer({ min: 0, max: 400 }) });
    fc.assert(
      fc.property(fc.array(statsArb, { minLength: 2, maxLength: 12 }), fc.array(fc.integer({ min: 0, max: 200 }), { maxLength: 12 }), (lines, ages) => {
        const keys = lines.map((_, i) => `k${i}`);
        const byKey = new Map(keys.map((k, i) => [k, lines[i]] as const));
        const family = pooledStats(keys, byKey);
        for (const k of keys) {
          const w = successWeight(byKey.get(k), family);
          expect(w).toBeGreaterThanOrEqual(SUCCESS_WEIGHT_MIN);
          expect(w).toBeLessThanOrEqual(SUCCESS_WEIGHT_MAX);
        }
        const weights = lineWeights(keys, { at: NOW.getTime(), history: ages.map((a, i) => ({ key: keys[i % keys.length], at: NOW.getTime() - a * DAY })), stats: byKey, family });
        const best = Math.max(...weights);
        expect(best).toBeGreaterThan(0);
        for (const w of weights) expect(w).toBeGreaterThanOrEqual(EXPLORATION_FLOOR * best - 1e-12);
      }),
    );

    const byKey = new Map<string, LineStats>([["works", { sends: 30, starts: 24 }], ["ignored", { sends: 30, starts: 0 }]]);
    const family = pooledStats(byKey.keys(), byKey);
    const [works, ignored] = lineWeights(["works", "ignored"], { at: NOW.getTime(), history: [], stats: byKey, family });
    expect(works / ignored).toBeCloseTo(SUCCESS_WEIGHT_MAX / SUCCESS_WEIGHT_MIN, 5);
    let hits = 0;
    for (let i = 0; i < 2000; i += 1) {
      if (selectLine({ candidates: ["works", "ignored"], keyOf: (l) => l, at: NOW, history: [], random: seededRandom(`s${i}`), stats: byKey, family }) === "works") hits += 1;
    }
    expect(hits / 2000).toBeGreaterThan(0.55);
    expect(hits / 2000).toBeLessThan(0.67);

    const at = NOW.getTime();
    const [never, longAgo] = lineWeights(["never", "longAgo"], { at, history: [{ key: "longAgo", at: at - 300 * DAY }] });
    expect(never / longAgo).toBeCloseTo(NOVELTY_BONUS, 2);
    const [older, recent] = lineWeights(["older", "recent"], { at, history: [{ key: "older", at: at - 40 * DAY }, { key: "recent", at: at - 11 * DAY }] });
    expect(older).toBeGreaterThan(recent);
  });

  it("keeps seeded picks stable across replans, switches pools on state change, and counts passed picks", () => {
    const base = makePlannerInput({ habit: { days: streakDays(20), pause: null }, showZayt: true, salt: "install-a", random: undefined });
    const texts = (p: ReturnType<typeof planNotifications>) => p.slots.map((s) => `${s.localDate} ${s.type} ${renderNotification(s, "en", () => null).body}`);
    const first = planNotifications(base);
    expect(texts(planNotifications(base))).toEqual(texts(first));
    expect(["install-b", "install-c", "install-d"].some((salt) => texts(planNotifications({ ...base, salt })).join("\n") !== texts(first).join("\n"))).toBe(true);

    const stored = new Map(first.slots.map((s) => [`${s.type}|${s.localDate}`, s.templateId] as const));
    const later = { now: RIYADH.at(TODAY, 3 * 60 + 40) };
    expect(texts(planNotifications({ ...base, ...later }))).toEqual(texts(first));
    expect(texts(planNotifications({ ...base, ...later, preferredTemplates: stored, salt: "a-new-salt" }))).toEqual(texts(first));

    expect(first.slots.every((s) => templateById(s.templateId)?.zayt)).toBe(true);
    const plain = planNotifications({ ...base, showZayt: false, preferredTemplates: stored });
    expect(plain.slots.length).toBe(first.slots.length);
    expect(plain.slots.every((s) => templateById(s.templateId)?.zayt === false)).toBe(true);

    const d1 = planNotifications({ ...base, horizonDays: 1 });
    const morning = d1.slots.find((s) => s.type === "wird_reminder")!;
    const tomorrow = addDays(TODAY, 1);
    const next = planNotifications({
      ...base,
      now: RIYADH.at(tomorrow, 3 * 60),
      habit: { days: [{ localDate: TODAY, status: "done", fullMet: false }, ...streakDays(20)], pause: null },
      horizonDays: 1,
      lineHistory: [{ templateId: morning.templateId, at: morning.at }],
    });
    expect(templateById(next.slots.find((s) => s.type === "wird_reminder")!.templateId)?.key).not.toBe(templateById(morning.templateId)?.key);
  });

  it("enforces WP-10 predicates (best streak, !ramadan, adult), premise arcs (D-57), surah+page suffixes, and pool floors", () => {
    const best = templateById("notifTBackSZ5")!;
    expect(best.needs).toEqual(expect.arrayContaining(["best", "longestDays", "streakShown", "zayt"]));
    const baseVars: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, streakShown: 1 };
    const pickBest = (extra: TemplateVars) => chooseTemplate({ type: "comeback", family: "comebackShort", at: NOW, vars: { ...baseVars, ...extra }, history: [], random: () => 0, preferredId: best.id })?.id;
    expect(pickBest({ best: 1, longestDays: 9 })).toBe(best.id);
    expect(pickBest({ longestDays: 9 })).not.toBe(best.id);
    expect(pickBest({ best: 1 })).not.toBe(best.id);
    expect(renderNotification({ type: "comeback", templateId: best.id, vars: { ...baseVars, best: 1, longestDays: 9 } }, "en", () => null).body).toBe(
      "Your best streak, 9 days, is a record worth beating. Today starts the next.",
    );

    const bestHist: HabitDay[] = [
      ...Array.from({ length: 9 }, (_, i) => ({ localDate: addDays(TODAY, -40 - i), status: "done" as DayStatus, fullMet: false })),
      { localDate: addDays(TODAY, -6), status: "done", fullMet: false },
      { localDate: addDays(TODAY, -5), status: "done", fullMet: false },
    ];
    const bestBase = makePlannerInput({ habit: { days: bestHist, pause: null }, showZayt: true, horizonDays: 1, random: undefined });
    const comeback = planNotifications(bestBase).slots.find((s) => s.type === "comeback");
    expect(comeback?.vars).toEqual(expect.objectContaining({ best: 1 }));
    expect(Number(comeback?.vars.longestDays)).toBeGreaterThanOrEqual(9);
    expect(planNotifications({ ...bestBase, showStreak: false }).slots.find((s) => s.type === "comeback")?.vars.longestDays).toBeUndefined();

    const ramadanPlan = planNotifications(makePlannerInput({ isRamadan: () => true, habit: { days: [{ localDate: addDays(TODAY, -1), status: "done", fullMet: false }], pause: null }, horizonDays: 1, random: undefined }));
    expect(ramadanPlan.slots.length).toBeGreaterThan(0);
    for (const s of ramadanPlan.slots) expect(s.vars.ramadan).toBe(1);
    for (const [key, meta] of Object.entries(COPY_META) as [string, CopyMeta][]) {
      if (meta.surface === "notification" && (meta.preds ?? []).includes("!ramadan")) {
        const tpl = templateById(key);
        if (tpl) expect(tpl.without).toContain("ramadan");
      }
    }

    fc.assert(
      fc.property(fc.double({ min: 0, max: 0.999999, noNaN: true }), fc.constantFrom<TemplateFamily>("makeUp", "gain", "calm", "comebackShort"), (roll, family) => {
        const type = NOTIFICATION_TEMPLATES.find((t) => t.family === family)!.type;
        const chosen = chooseTemplate({ type, family, at: NOW, vars: { step: "pages:1", makeUpStep: "pages:2", zayt: 1, awake: 1, streakShown: 1, days: 5, cutoff: "dhuhr", lossWords: 1, restart: 1 }, history: [], random: () => roll });
        if (chosen) expect(chosen.needs).not.toContain("adult");
      }),
    );

    // Premise arcs (D-57)
    expect(ARC_KEYS).toContain("notifTGainZ4");
    const pickArc = (lifetimeTier: number) => chooseTemplate({ type: "streak_at_risk", family: "gain", at: NOW, vars: { ...EVENING, lifetimeTier }, history: [], random: () => 0, preferredId: "notifTGainZ4" })?.id;
    expect([pickArc(0), pickArc(2)]).toEqual(["notifTGainZ4", "notifTGainZ4"]);
    for (const tier of [3, 4, 8, 12]) expect(pickArc(tier)).not.toBe("notifTGainZ4");
    expect(premiseArcAllows("notifTGainZ1", { lifetimeTier: 9 })).toBe(true);

    const arcPlan = planNotifications(makePlannerInput({
      habit: { days: streakDays(120), pause: null }, showZayt: true, horizonDays: 7, random: undefined,
      preferredTemplates: new Map(Array.from({ length: 7 }, (_, i) => [`streak_at_risk|${addDays(TODAY, i)}`, "notifTGainZ4"] as const)),
    }));
    expect(arcPlan.slots.length).toBeGreaterThan(0);
    for (const s of arcPlan.slots) {
      expect(s.vars.lifetimeTier).toBe(3);
      expect(s.templateId).not.toBe("notifTGainZ4");
    }

    // Child eligibility floor & morning pool floor
    const ADULT_FAMILIES = new Set(["graceStake", "streakEvening", "bedtime"]);
    const pools = new Set(NOTIFICATION_TEMPLATES.map((t) => t.family as string));
    const families = new Map<string, [string, CopyMeta][]>();
    for (const [k, m] of Object.entries(COPY_META) as [string, CopyMeta][]) {
      if (m.surface !== "notification" || !pools.has(m.family)) continue;
      families.set(m.family, [...(families.get(m.family) ?? []), [k, m]]);
    }
    for (const [name, lines] of families) {
      const adult = lines.filter(([, m]) => m.adult);
      if (ADULT_FAMILIES.has(name)) { expect({ name, allAdult: adult.length === lines.length }).toEqual({ name, allAdult: true }); continue; }
      if (adult.length === 0) continue;
      const child = lines.filter(([, m]) => !m.adult);
      expect({ name, child: child.length >= 4 }).toEqual({ name, child: true });
      if (lines.some(([, m]) => m.fallback)) expect({ name, childFallback: child.some(([, m]) => m.fallback) }).toEqual({ name, childFallback: true });
    }
    const known = new Set(["zayt", "step", "am", "awake", "hasPlan", "adult", "lifetimeTier"]);
    const morningPool = NOTIFICATION_TEMPLATES.filter((t) => t.type === "wird_reminder" && t.family === "wird" && t.zayt && t.needs.every((n) => known.has(n)) && premiseArcAllows(t.key, { lifetimeTier: 0 }));
    expect(morningPool.length).toBeGreaterThanOrEqual(15);
    expect(morningPool.filter((t) => !t.needs.includes("adult")).length).toBeGreaterThanOrEqual(15);

    // Surah + due page suffix
    const surahNames = (surah: number, lang: "en" | "ar") => (surah === 67 ? (lang === "ar" ? "سورة الملك" : "Surah al-Mulk") : null);
    const pv = { surah: 67, page: 562, pageCount: 3, awake: 1 } as const;
    expect(renderNotification({ type: "wird_reminder", templateId: "notifTWirdP2", vars: pv }, "en", surahNames).body).toBe("Surah al-Mulk is first in today's review. From page 562, 3 pages in all.");
    expect(renderNotification({ type: "wird_reminder", templateId: "notifTWirdP2", vars: pv }, "ar", surahNames).body).toBe("أول مراجعة اليوم: سورة الملك. من صفحة ٥٦٢، والمجموع ٣ صفحات.");
    expect(renderNotification({ type: "streak_at_risk", templateId: "notifTEveP2c", vars: { ...pv, pageCount: 1 } }, "en", surahNames).body).toBe("Surah al-Mulk is first in tonight's review. Page 562.");
    expect(renderNotification({ type: "makeup_window", templateId: "notifTMakeUpZ3", vars: { ...pv, cutoff: "12:00", zayt: 1 } }, "en", surahNames).body).toMatch(/ From page 562, 3 pages in all\.$/);
    expect(renderNotification({ type: "wird_reminder", templateId: "notifTWirdP1", vars: { ...pv, step: "p:1" } }, "en", surahNames).body).not.toMatch(/page 562/);
    expect(renderNotification({ type: "wird_reminder", templateId: "notifTWirdP2", vars: { surah: 67, awake: 1 } }, "en", surahNames).body).toBe("Surah al-Mulk is first in today's review.");
    expect(renderNotification({ type: "comeback", templateId: "notifTBackSP3", vars: pv }, "en", surahNames).body).not.toMatch(/page 562/);

    const pagePlan = planNotifications(makePlannerInput({ habit: { days: [], pause: null }, showZayt: true, facts: () => ({ surah: 67, page: 562, pages: 3 }), salt: "install-a", random: undefined }));
    const named = pagePlan.slots.filter((s) => s.vars.surah === 67);
    expect(named.length).toBeGreaterThan(0);
    for (const s of named) expect(s.vars).toMatchObject({ page: 562, pageCount: 3 });
    for (const s of planNotifications(makePlannerInput({ habit: { days: [], pause: null }, showZayt: true, facts: () => ({ surah: 67 }), salt: "install-a", random: undefined })).slots) {
      expect(s.vars.page).toBeUndefined();
    }
  });
});

// ─── Permission, back-off, templates catalog, settings & CP3 states ──────────

describe("permission re-ask, back-off, template catalog, settings & CP3 states", () => {
  const P_NOW = new Date("2026-11-12T09:00:00.000Z");
  const daysAgo = (d: number) => new Date(P_NOW.getTime() - d * DAY);

  it("enforces permission cadence (0, 2, 7, 14d, max 4) and back-off/conversion tally rules", () => {
    expect([
      canAskNotificationPermission(0, null, P_NOW),
      canAskNotificationPermission(1, daysAgo(1.9), P_NOW),
      canAskNotificationPermission(1, daysAgo(2), P_NOW),
      canAskNotificationPermission(2, daysAgo(6.9), P_NOW),
      canAskNotificationPermission(2, daysAgo(7), P_NOW),
      canAskNotificationPermission(3, daysAgo(13.9), P_NOW),
      canAskNotificationPermission(3, daysAgo(14), P_NOW),
      canAskNotificationPermission(4, daysAgo(400), P_NOW),
    ]).toEqual([true, false, true, false, true, false, true, false]);

    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 1, maxLength: 20 }), (gaps) => {
        let count = 0, last: Date | null = null, now = P_NOW.getTime();
        for (const g of gaps) {
          now += g * DAY;
          if (canAskNotificationPermission(count, last, new Date(now))) { count += 1; last = new Date(now); }
        }
        expect(count).toBeLessThanOrEqual(4);
      }),
    );

    let nextId = 0;
    const row = (type: string, at: Date, cancelled = false) => ({ id: `row-${String(nextId++).padStart(3, "0")}`, type, scheduled_for: at.toISOString(), cancelled_at: cancelled ? at.toISOString() : null });
    const tally = (rows: Parameters<typeof advanceIgnoredTally>[1], session: string | null = null) => advanceIgnoredTally(null, rows, session, P_NOW).count;

    const mixed = [row("wird_reminder", daysAgo(3)), row("streak_at_risk", daysAgo(2.5)), row("wird_reminder", daysAgo(2)), row("wird_reminder", daysAgo(1)), row("friday_kahf", daysAgo(1)), row("streak_at_risk", daysAgo(0.5), true), row("wird_reminder", new Date(P_NOW.getTime() - 3_600_000))];
    expect([tally(mixed), tally(mixed, daysAgo(2.2).toISOString()), tally(mixed, P_NOW.toISOString())]).toEqual([4, 2, 0]);
    expect(tally([{ ...row("friday_kahf", daysAgo(2)), template_id: "notifTKahfMerged" }, { ...row("friday_kahf", daysAgo(1)), template_id: "notifTKahf1" }])).toBe(1);
    const reviewRows = [row("review_reminder", daysAgo(3)), row("review_reminder", daysAgo(2)), row("review_reminder", daysAgo(1))];
    expect([tally(reviewRows), tally([...reviewRows, row("wird_reminder", daysAgo(1.5))])]).toEqual([0, 1]);

    const due = daysAgo(1).toISOString();
    expect([
      isFired({ scheduled_for: due, cancelled_at: null }, P_NOW),
      isFired({ scheduled_for: due, cancelled_at: due, delivered_at: null }, P_NOW),
      isFired({ scheduled_for: due, cancelled_at: due, delivered_at: due }, P_NOW),
      isFired({ scheduled_for: new Date(P_NOW.getTime() + 60_000).toISOString(), cancelled_at: null }, P_NOW),
    ]).toEqual([true, false, true, false]);
    expect(tally([{ id: "a", type: "wird_reminder", scheduled_for: due, cancelled_at: due, delivered_at: null }, { id: "b", type: "wird_reminder", scheduled_for: daysAgo(2).toISOString(), cancelled_at: null, delivered_at: null }])).toBe(1);

    const late = { id: "late", scheduled_for: daysAgo(0.2).toISOString(), cancelled_at: null, delivered_at: null };
    expect([isFired(late, P_NOW, new Set(["late"])), isFired(late, P_NOW, new Set()), isFired({ ...late, delivered_at: P_NOW.toISOString() }, P_NOW, new Set(["late"]))]).toEqual([false, true, true]);
    const lateRows = [{ ...late, type: "wird_reminder" }, row("wird_reminder", daysAgo(0.15))];
    const waiting = advanceIgnoredTally(null, lateRows, null, P_NOW, new Set(["late"]));
    expect(waiting).toEqual({ count: 0, since: null, cursor: null });
    expect(advanceIgnoredTally(waiting, lateRows, null, P_NOW, new Set()).count).toBe(2);

    const old = Array.from({ length: 7 }, (_, i) => row("wird_reminder", daysAgo(100 - i)));
    const first = advanceIgnoredTally(null, old, null, P_NOW);
    expect(first.count).toBe(7);
    expect(advanceIgnoredTally(first, old, null, P_NOW)).toEqual(first);
    const fresh = Array.from({ length: 7 }, (_, i) => row("wird_reminder", daysAgo(10 - i)));
    expect(advanceIgnoredTally(first, fresh, null, P_NOW).count).toBe(14);
    expect(advanceIgnoredTally(first, fresh, daysAgo(6.5).toISOString(), P_NOW).count).toBe(3);

    const at = (t: string) => new Date(`2026-11-12T${t}:00.000Z`);
    const delayed = { id: "delayed", type: "wird_reminder", scheduled_for: at("05:20").toISOString(), cancelled_at: null, delivered_at: at("10:00").toISOString(), converted: 0 };
    const onTime = { id: "on-time", type: "wird_reminder", scheduled_for: at("06:00").toISOString(), cancelled_at: null, delivered_at: at("06:00").toISOString(), converted: 0 };
    const w = advanceIgnoredTally(null, [delayed, onTime], null, at("10:01"));
    expect(w).toEqual({ count: 0, since: null, cursor: null });
    expect(advanceIgnoredTally(w, [delayed, onTime], null, at("11:59")).count).toBe(0);
    expect(advanceIgnoredTally(w, [delayed, onTime], null, at("12:00")).count).toBe(2);
    expect(findConversions([delayed], [at("10:10").toISOString()], at("10:15"))).toEqual(["delayed"]);
    expect(findConversions([delayed], [at("12:05").toISOString()], at("12:10"))).toEqual([]);
    expect(findConversions(
      [{ id: "a", scheduled_for: daysAgo(1).toISOString(), cancelled_at: null, converted: 0 }, { id: "b", scheduled_for: daysAgo(2).toISOString(), cancelled_at: null, converted: 0 }, { id: "c", scheduled_for: daysAgo(3).toISOString(), cancelled_at: null, converted: 1 }],
      [new Date(daysAgo(1).getTime() + 90 * 60_000).toISOString(), new Date(daysAgo(2).getTime() + 3 * 3_600_000).toISOString()],
      P_NOW,
    )).toEqual(["a"]);
  });

  it("validates bilingual template catalog, uniqueness, proof predicates, Arabic rendering, and 2^13 fallback coverage", () => {
    const placeholders = (text: string) =>
      [...new Set([...text.matchAll(/\{\{([^}:]+)(?::\w+)?\}\}/g)].map((m) => ({ n: "days", lifetimeN: "lifetime", milestone: "milestoneDays", lifetimeMilestoneN: "lifetimeMilestone", k: "kDays" } as Record<string, string>)[m[1]] ?? m[1]))].sort();
    for (const type of NOTIFICATION_TYPES) {
      const tpls = NOTIFICATION_TEMPLATES.filter((t) => t.type === type);
      expect({ type, count: tpls.length > 0 }).toEqual({ type, count: true });
      for (const t of tpls) {
        const en = notificationsStrings.en[t.key], ar = notificationsStrings.ar[t.key];
        expect(en.trim().length).toBeGreaterThan(0);
        expect(ar.trim().length).toBeGreaterThan(0);
        expect({ key: t.key, ar: placeholders(ar) }).toEqual({ key: t.key, ar: placeholders(en) });
      }
    }
    expect(new Set(NOTIFICATION_TEMPLATES.map((t) => t.id)).size).toBe(NOTIFICATION_TEMPLATES.length);
    for (const k of ["notifTWirdZ5", "notifTGsP5", "notifTBack7Z2", "notifTBack14Z2"]) expect({ k, planned: templateById(k) !== undefined }).toEqual({ k, planned: false });
    expect(templateById("notifTWirdZ10")?.needs).toEqual(expect.arrayContaining(["hz", "fullStep", "step"]));
    expect(templateById("notifTBackSZ5")?.needs).toEqual(expect.arrayContaining(["best", "longestDays", "streakShown"]));

    for (const k of ["notifTLateZ2", "notifTLateP2", "notifTMakeUpZ5", "notifTMakeUpZ11"]) expect({ k, needs: templateById(k)?.needs }).toEqual({ k, needs: expect.arrayContaining(["lossWords", "restart", "adult"]) });
    for (const k of ["notifTLateZ3", "notifTMakeUpZ6"]) expect({ k, needs: templateById(k)?.needs }).toEqual({ k, needs: expect.arrayContaining(["lossWords", "hold", "adult"]) });
    for (const k of ["notifTMakeUpZ8", "notifTMakeUpZ13"]) expect({ k, needs: templateById(k)?.needs }).toEqual({ k, needs: expect.arrayContaining(["graceStakeWords", "graceCovers"]) });
    for (const t of NOTIFICATION_TEMPLATES.filter((i) => i.family === "graceStake" || i.family === "streakEvening")) expect({ id: t.id, adult: t.needs.includes("adult") }).toEqual({ id: t.id, adult: true });

    for (const lang of ["en", "ar"] as const) {
      for (const t of NOTIFICATION_TEMPLATES) {
        const text = notificationsStrings[lang][t.key];
        expect(text).not.toMatch(/Bukhari|Muslim \d|Abu Dawud|Tirmidhi|رواه|﴿|«|hasanat|حسنات/i);
        if (!t.needs.includes("lossWords")) expect({ id: t.id, text }).not.toEqual({ id: t.id, text: expect.stringMatching(/starts over|goes on hold|\blose\b|تبدأ من جديد|تُعلَّق|تخسر/i) });
      }
    }

    const PLAIN_ALWAYS = { step: "pages:1", makeUpStep: "pages:2", cutoff: "dhuhr", awake: 1 } as const;
    fc.assert(
      fc.property(fc.double({ min: 0, max: 0.999999, noNaN: true }), fc.boolean(), (roll, zayt) => {
        const vars = { ...PLAIN_ALWAYS, ...(zayt ? { zayt: 1 } : {}) };
        const chosen = chooseTemplate({ type: "wird_reminder", at: P_NOW, vars, history: [], random: () => roll })!;
        expect(chosen.needs.every((n) => n in vars)).toBe(true);
        expect(chosen.zayt).toBe(zayt);
      }),
    );
    expect(chooseTemplate({ type: "season", family: "season", at: P_NOW, vars: { ...PLAIN_ALWAYS, season: "ramadan" }, history: [], random: () => 0.5 })?.id).toBe("notifTSeasonRamadan");
    expect(chooseTemplate({ type: "wird_reminder", at: P_NOW, vars: { ...PLAIN_ALWAYS, surah: 67 }, history: [], random: () => 0, preferredId: "notifTWirdP2" })?.id).toBe("notifTWirdP2");

    for (let roll = 0; roll < 1; roll += 0.05) {
      expect(notificationsStrings.en[chooseTemplate({ type: "makeup_window", at: P_NOW, vars: { ...PLAIN_ALWAYS, graceCovers: 1 }, history: [], random: () => roll })!.key]).toMatch(/grace day|today's first session counts for yesterday/i);
      expect(notificationsStrings.en[chooseTemplate({ type: "makeup_window", at: P_NOW, vars: PLAIN_ALWAYS, history: [], random: () => roll })!.key]).not.toMatch(/grace/i);
    }

    const surahNames = (s: number, l: "en" | "ar") => (s === 67 ? (l === "ar" ? "سورة الملك" : "Surah Al-Mulk") : null);
    const makeUpSlot = { type: "makeup_window" as const, templateId: "notifTMakeUpZ4", vars: { days: 12, cutoff: "dhuhr", zayt: 1, streakShown: 1 } };
    expect(renderNotification(makeUpSlot, "ar", surahNames)).toEqual({ title: "قضاء وِرد الأمس", body: "وِرد الأمس مفتوح حتى الظهر، وبه تستمر سلسلتك التي بلغت ١٢ يومًا." });
    expect(renderNotification(makeUpSlot, "en", surahNames).body).toBe("Yesterday's open until Dhuhr, and your streak of 12 days rides on it.");
    expect(renderNotification({ type: "wird_reminder", templateId: "notifTWirdP2", vars: { surah: 67 } }, "en", surahNames).body).toBe("Surah Al-Mulk is first in today's review.");
    expect(renderNotification({ type: "late_reminder", templateId: "notifTLateP1", vars: { step: "pages:1", makeUpStep: "pages:2", cutoff: "12:30" } }, "ar", surahNames).body).toBe("إن لم يتمّ وِرد اليوم: صفحة واحدة قبل النوم، أو صفحتان غدًا قبل ١٢:٣٠ م.");
    const gainSlot = { type: "streak_at_risk" as const, templateId: "notifTGainP1", vars: { step: "minutes:5", nextDays: 13, days: 12, streakShown: 1 } };
    expect(renderNotification(gainSlot, "ar", surahNames)).toEqual({ title: "سلسلتك: ١٢ يومًا", body: "يكفي ٥ دقائق الليلة لتبلغ سلسلتك ١٣ يومًا." });
    expect(renderNotification({ ...gainSlot, vars: { ...gainSlot.vars, streakShown: undefined as unknown as number } }, "en", surahNames).title).toBe("Tonight's wird");
    const legacy = renderNotification({ type: "wird_reminder", templateId: "wird_reminder.4", vars: { step: "pages:1" } }, "en", () => null);
    expect(legacy.title).toBe("Today's wird");
    expect(legacy.body.length).toBeGreaterThan(0);
    expect(legacy.body).not.toContain("{{");

    const optional = ["streakShown", "days", "nextDays", "surah", "prayer", "lifetime", "hasPlan", "awake", "zayt", "am", "pm", "graceCovers", "reviewLeft"] as const;
    const always: Readonly<Record<TemplateFamily, TemplateVars>> = {
      wird: {}, start: {}, gain: {}, later: {}, comebackShort: {}, comeback7: {}, comeback14: {}, comeback30: {}, kahf: {}, review: {}, kahfMerged: {}, calm: {},
      quiet: { hasPlan: 1, occasion: "stopStart" }, landmark: { occasion: "month", month: 9 },
      firstWeekEvening: { dayOrd: 4 }, graceStake: { g: 1, cutoff: "dhuhr", adult: 1, graceStakeWords: 1 }, streakEvening: { cutoff: "dhuhr", adult: 1 },
      milestone: { kDays: 2, lifetimeMilestone: 100 }, earnBackDay: { path: "path.full2", dayOrd: 2 }, bedtime: { cutoff: "dhuhr", adult: 1 },
      makeUp: { cutoff: "dhuhr" }, earnBack: { path: "path.either3" }, season: { season: "ramadan" },
      firstWeekMorning: { dayOrd: 4 }, returning: { dayOrd: 3 }, monthEvening: { needDays: 3, count: 5, target: 8 }, buddyEvening: { buddy: "Maryam" }, graceUsed: { g: 1, graceYesterday: 1 },
    };
    const missing: string[] = [];
    const optionalValues = optional.map((n) => (n === "surah" ? 67 : n === "prayer" ? "fajr" : 1));
    const totalMasks = 1 << optional.length;
    for (const [family, own] of Object.entries(always) as [TemplateFamily, TemplateVars][]) {
      const type = NOTIFICATION_TEMPLATES.find((t) => t.family === family)!.type;
      const vars: Record<string, string | number> = { step: "pages:1", makeUpStep: "pages:2", ...own };
      const owned = new Set(Object.keys(vars));
      // Traverse all 2^13 subsets in Gray-code order so each step flips a single property instead of
      // allocating 229,376 objects and running 3M closures.
      let prev = 0;
      for (let i = 0; i < totalMasks; i += 1) {
        const mask = i ^ (i >> 1);
        const diff = prev ^ mask;
        if (diff !== 0) {
          const bit = 31 - Math.clz32(diff);
          const key = optional[bit];
          if (!owned.has(key)) {
            if (mask & diff) vars[key] = optionalValues[bit];
            else delete vars[key];
          }
          prev = mask;
        }
        if (!hasTemplate(type, family, vars)) {
          missing.push(`${family} {${Object.keys(vars).join(",")}}`);
          break;
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("parses settings keys & CP3 state rules (multi-device, child, season, month, cheer, patch fields)", () => {
    expect([isSyncableUserSetting(typePrefKey("wird_reminder")), isSyncableUserSetting("notif_pref_anchor"), isSyncableUserSetting(REVIEW_ANCHOR_KEY)]).toEqual([true, true, true]);
    for (const k of ["notif_prayer_location", "notif_optin_prompts", "notif_backoff", "notif_remind_later", "notif_group_pending"]) expect(isSyncableUserSetting(k)).toBe(false);

    const prefs = parseReminderPrefs(new Map([
      ["notif_pref_late_reminder", "on"], ["notif_pref_wird_reminder", "off"],
      ["notif_pref_anchor", JSON.stringify({ kind: "prayer", prayer: "isha", offsetMinutes: 500 })],
      ["notif_pref_ramadan_anchor", "before_suhoor"],
    ]));
    expect(prefs).toMatchObject({ enabled: true, ramadanAnchor: "before_suhoor", anchor: { kind: "prayer", prayer: "fajr", offsetMinutes: 20 } });
    expect(prefs.types).toMatchObject({ late_reminder: true, wird_reminder: false, streak_at_risk: true, friday_kahf: false });

    const maghrib = { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 } as const;
    expect([parseReminderPrefs(new Map()).reviewAnchor, parseReminderPrefs(new Map([[REVIEW_ANCHOR_KEY, "off"]])).reviewAnchor, parseReminderPrefs(new Map([[REVIEW_ANCHOR_KEY, "{broken"]])).reviewAnchor]).toEqual([null, null, null]);
    expect(parseReminderPrefs(new Map([[REVIEW_ANCHOR_KEY, reviewAnchorValue(maghrib)]])).reviewAnchor).toEqual(maghrib);
    expect(reviewAnchorValue(null)).toBe("off");
    expect(parseReminderPrefs(new Map([["notif_pref_review_reminder", "off"], [REVIEW_ANCHOR_KEY, reviewAnchorValue(maghrib)]])).reviewAnchor).toEqual(maghrib);
    expect(Object.keys(prefs.types)).not.toContain("review_reminder");

    const data = { source: "hafiz-reminder", logId: "l", type: "review_reminder", localDate: TODAY, route: "wird", at: 0, contentKey: "k" };
    expect(isReminderData(data)).toBe(true);
    expect(isReminderData({ ...data, type: "unknown_type" })).toBe(false);
    expect(isReminderData({ ...data, type: "makeup_window", gate: `wird:${TODAY}`, largeIcon: "zayt_n_warm", sensitive: true, publicTitle: "Hafiz: today's wird" })).toBe(true);
    expect(isReminderData({ ...data, type: "season" })).toBe(true);

    const AT = new Date("2026-11-12T18:00:00.000Z");
    const base = { step: "pages:1", makeUpStep: "pages:2", cutoff: "dhuhr", awake: 1, zayt: 1 } as const;
    const pool = (type: (typeof NOTIFICATION_TYPES)[number], family: TemplateFamily, vars: TemplateVars) =>
      NOTIFICATION_TEMPLATES.filter((t) => t.family === family).filter((t) => Array.from({ length: 40 }, (_, r) => chooseTemplate({ type, family, at: AT, vars, history: [], random: () => r / 40 })?.id).includes(t.id));

    for (const [type, family, own] of [
      ["streak_at_risk", "gain", { days: 12, streakShown: 1, nextDays: 13 }],
      ["streak_at_risk", "graceStake", { g: 1, adult: 1, graceStakeWords: 1 }],
      ["streak_at_risk", "streakEvening", { days: 12, streakShown: 1, adult: 1 }],
      ["streak_at_risk", "firstWeekEvening", { dayOrd: 4 }],
      ["streak_at_risk", "monthEvening", { needDays: 3, count: 5, target: 8 }],
      ["makeup_window", "makeUp", {}],
      ["earnback_open", "earnBack", { path: "path.either3" }],
    ] as const) {
      const chosen = pool(type, family, { ...base, ...own, multiDevice: 1 });
      expect([family, chosen.length > 0, chosen.every((t) => t.cond)]).toEqual([family, true, true]);
    }
    expect(pool("streak_at_risk", "gain", { ...base, days: 12, streakShown: 1, nextDays: 13 }).some((t) => !t.cond)).toBe(true);

    for (const f of ["graceStake", "streakEvening", "bedtime"] as const) expect([f, hasTemplate(f === "bedtime" ? "late_reminder" : "streak_at_risk", f, { ...base, g: 1, days: 12, streakShown: 1, graceStakeWords: 1 })]).toEqual([f, false]);
    for (const f of ["firstWeekEvening", "calm", "comeback7", "returning"] as const) {
      const chosen = pool(NOTIFICATION_TEMPLATES.find((t) => t.family === f)!.type, f, { ...base, dayOrd: 4 });
      expect([f, chosen.length > 0, chosen.some((t) => t.needs.includes("adult"))]).toEqual([f, true, false]);
    }
    expect(pool("season", "season", { ...base, season: "ramadan" }).map((t) => t.id)).toEqual(["notifTSeasonRamadan"]);
    expect(pool("season", "season", { ...base, season: "muharram" }).map((t) => t.id)).toEqual(["notifTSeasonMuharram"]);
    expect(hasTemplate("season", "season", base)).toBe(false);
    expect(pool("streak_at_risk", "monthEvening", base).map((t) => t.id)).toEqual(["notifTMonthZ4"]);
    expect(hasTemplate("streak_at_risk", "monthEvening", { ...base, needDays: 2, count: 20, target: 22 })).toBe(true);

    const cheerSlot = { type: "streak_at_risk" as const, templateId: "notifTGsP1", vars: { step: "pages:1", g: 1 } };
    expect(renderNotification({ ...cheerSlot, cheer: { kind: "cheer", buddy: "Ahmad", clause: "clause.grace" } }, "en", () => null)).toEqual({
      title: "Your grace day", body: "A cheer from ⁨Ahmad⁩. Do 1 page tonight to keep your grace day.",
    });
    expect(renderNotification({ ...cheerSlot, cheer: { kind: "cheer", buddy: " ", clause: "clause.grace" } }, "en", () => null).body).toBe(renderNotification(cheerSlot, "en", () => null).body);
    expect(renderNotification({ ...cheerSlot, cheer: { kind: "together", buddy: "Ahmad", clause: "clause.grace" } }, "ar", () => null).body).toBe(
      "من ⁨Ahmad⁩: «أنهيتُ وِردي اليوم، وأنا معك.» يكفي صفحة واحدة الليلة ليبقى يوم السماح.",
    );
  });
});

// ─── Later point & native Later offer (2.8.1, STR-07, D-40) ──────────────────

describe("Later points, caps & native Later offer (2.8.1, D-40)", () => {
  const WINTER = { fajr: 290, sunrise: 370, dhuhr: 705, asr: 890, maghrib: 1020, isha: 1110 };
  const winterPrayers = (date: LocalDate): DayPrayerTimes => ({
    fajr: RIYADH.at(date, WINTER.fajr), sunrise: RIYADH.at(date, WINTER.sunrise), dhuhr: RIYADH.at(date, WINTER.dhuhr),
    asr: RIYADH.at(date, WINTER.asr), maghrib: RIYADH.at(date, WINTER.maghrib), isha: RIYADH.at(date, WINTER.isha),
  });
  const mins = (d: Date) => RIYADH.minutesOf(d);
  const timesOf = (p: PlannerInput) => engagementTimes(engagementClockOf(p), TODAY);

  it("picks backup -> next prayer+offset -> +2h 5-min marks, bounded by R_day-30, quiet night & make-up cutoff", () => {
    const prayerAnchor = { kind: "prayer", prayer: "fajr", offsetMinutes: 10 } as const;
    const withPrayers = makePlannerInput({ prayers: winterPrayers });
    const when = { now: hm(540), times: timesOf(withPrayers), prayers: withPrayers.prayers(TODAY), anchor: prayerAnchor };
    const backupAt = hm(1080);
    expect(laterPointAt({ ...when, backupAt })).toEqual({ at: backupAt, prayer: null });
    expect(laterPreferredPoints({ ...when, backupAt })[0]).toEqual({ at: backupAt, prayer: null });
    expect(laterPointAt({ ...when, backupAt: hm(480) })).toEqual(laterPointAt(when));
    expect(laterPointAt({ ...when, backupAt: hm(1380) })).toEqual(laterPointAt(when));

    const pt = laterPointAt(when);
    expect(pt && [mins(pt.at), pt.prayer]).toEqual([715, "dhuhr"]);
    expect(laterPreferredPoints(when).map((i) => i.prayer)).toEqual(["dhuhr", "asr", "maghrib", "isha"]);

    const plain = makePlannerInput();
    const p2h = laterPointAt({ now: hm(542), times: timesOf(plain), prayers: null, anchor: DEFAULT_REMINDER_PREFS.anchor });
    expect(p2h && [mins(p2h.at), p2h.prayer]).toEqual([665, null]);
    const late = laterPointAt({ now: hm(1140), times: timesOf(withPrayers), prayers: withPrayers.prayers(TODAY), anchor: prayerAnchor });
    expect(late && [mins(late.at), late.prayer]).toEqual([1260, null]);

    expect(laterPointAt({ now: hm(1231), times: timesOf(plain), prayers: null, anchor: DEFAULT_REMINDER_PREFS.anchor })).toBeNull();
    expect(laterPointAt({ now: hm(1230), times: timesOf(plain), prayers: null, anchor: DEFAULT_REMINDER_PREFS.anchor })?.at).toEqual(hm(1350));
    expect(laterPointAt({ now: hm(120), times: timesOf(plain), prayers: null, anchor: DEFAULT_REMINDER_PREFS.anchor })).toBeNull();
    const marks = laterFallbackMarks(timesOf(plain), hm(542));
    expect([mins(marks[0]), mins(marks.at(-1)!)]).toEqual([665, 1350]);
    expect(marks.every((m, i) => i === 0 || m.getTime() - marks[i - 1].getTime() === 5 * 60_000)).toBe(true);

    // Make-up open (STR-07)
    const muAnchor = { kind: "prayer", prayer: "fajr", offsetMinutes: 15 } as const;
    const muTimes = timesOf(withPrayers);
    expect(mins(muTimes.cutoffToday)).toBe(WINTER.dhuhr);
    const from = { now: hm(615), times: muTimes, prayers: withPrayers.prayers(TODAY), anchor: muAnchor, makeUpOpen: true };
    expect(laterPreferredPoints(from)).toEqual([]);
    const muPt = laterPointAt(from);
    expect(muPt && [mins(muPt.at), muPt.prayer]).toEqual([675, null]);
    expect(muPt!.at.getTime()).toBeLessThan(muTimes.cutoffToday.getTime());
    expect(laterPointAt({ ...from, backupAt: hm(720) })?.at).toEqual(hm(675));
    expect(laterPointAt({ ...from, now: hm(650) })).toBeNull();
    expect(laterPointAt({ ...from, makeUpOpen: false })?.prayer).toBe("dhuhr");
    const plainMu = laterPointAt({ now: hm(660), times: timesOf(plain), prayers: null, anchor: DEFAULT_REMINDER_PREFS.anchor, makeUpOpen: true });
    expect(plainMu && mins(plainMu.at)).toBe(720);
    const home = homeLaterPoint({ ...from, language: "en" });
    expect(home && [mins(home.at), home.prayerName]).toEqual([675, null]);

    // Later cap room (3.5)
    const plan = planNotifications(plain);
    const todaySlots = plan.slots.filter((s) => s.localDate === TODAY);
    expect(todaySlots.map((s) => s.type)).toEqual(["wird_reminder", "streak_at_risk"]);
    expect(laterHasRoom(plain, plan.slots, todaySlots[0])).toBe(true);
    expect(laterHasRoom(plain, plan.slots, todaySlots[1])).toBe(false);
    expect(laterHasRoom(makePlannerInput({ delivered: [{ type: "wird_reminder", templateId: todaySlots[0].templateId, localDate: TODAY, at: todaySlots[0].at }] }), plan.slots, todaySlots[1])).toBe(false);
  });

  it("serializes native Later offer, backup priority, drops, waiting state, Arabic label & log parser", () => {
    const render = (slot: PlannedSlot) => {
      const { title, body } = renderNotification(slot, "en", () => null);
      return { title, body, publicTitle: null, contentKey: `${slot.type}|${slot.at.getTime()}|${body}` };
    };
    const backupOffer = buildLaterOffer({ planner: makePlannerInput({ now: hm(540), prayers: winterPrayers, prefs: { ...DEFAULT_REMINDER_PREFS, backup: 1080 } }), log: [], scheduled: [], language: "en", showNumbers: true, render });
    expect(backupOffer.points[0]).toMatchObject({ at: hm(1080).getTime(), prayer: null });
    expect(backupOffer.points.slice(1).some((p) => p.prayer === "isha")).toBe(true);

    const planner = makePlannerInput({
      now: hm(540), prayers: winterPrayers,
      prefs: { ...DEFAULT_REMINDER_PREFS, anchor: { kind: "prayer", prayer: "fajr", offsetMinutes: 0 } },
      delivered: [{ type: "wird_reminder", templateId: "notifTWirdP1", localDate: TODAY, at: hm(WINTER.fajr) }],
    });
    const evening = planNotifications(planner).slots.find((s) => s.type === "streak_at_risk" && s.localDate === TODAY)!;
    const scheduled = [{ osId: "os-evening", data: { source: "hafiz-reminder" as const, logId: "log-evening", type: evening.type, localDate: TODAY, route: "wird" as const, at: evening.at.getTime(), contentKey: "k" } }];
    const offer = buildLaterOffer({ planner, log: [], scheduled, language: "en", showNumbers: true, render });
    expect(offer).toMatchObject({ version: 1, date: TODAY, from: RIYADH.at(TODAY, 0).getTime(), until: RIYADH.at(addDays(TODAY, 1), 0).getTime(), gateMs: 30 * 60_000, waiting: null });
    expect(offer.points.map((p) => [mins(new Date(p.at)), p.prayer])).toEqual([[WINTER.dhuhr, "dhuhr"], [WINTER.asr, "asr"], [WINTER.maghrib, "maghrib"], [WINTER.isha, "isha"]]);
    for (const p of offer.points) {
      expect(p.title).toBe("Your reminder");
      expect(p.body.length).toBeGreaterThan(0);
      const near = Math.abs(p.at - evening.at.getTime()) < 30 * 60_000;
      expect([p.prayer, p.drops]).toEqual([p.prayer, near ? [] : ["os-evening"]]);
      expect(p.key).toBe(`remind_later|${p.at}|${p.body}`);
    }
    expect(offer.points[0].label).toBe("Later: 11:45\u00A0AM");
    expect(offer.fallback!.body).not.toMatch(/\d:\d\d|after/i);
    expect(mins(new Date(offer.fallback!.marks[0].at))).toBe(660);
    expect(offer.fallback!.marks.at(-1)!.label).toBe("Later: 10:30\u00A0PM");
    expect(offer.fallback!.marks.every((m) => m.key === `remind_later|${m.at}|${offer.fallback!.body}`)).toBe(true);

    const p2 = makePlannerInput({ now: hm(540), prayers: winterPrayers });
    const o2 = buildLaterOffer({ planner: p2, log: [], scheduled: [], language: "en", showNumbers: true, render });
    const atDhuhr = planNotifications({ ...p2, horizonDays: 1, remindLater: { at: new Date(o2.points[0].at).toISOString(), local_date: TODAY, fingerprint: o2.fingerprint, prayer: "dhuhr" } }).slots.find((s) => s.type === "remind_later")!;
    expect(atDhuhr.vars.prayer).toBe("dhuhr");
    expect(renderNotification({ ...atDhuhr, templateId: "notifTLaterP2" }, "en", () => null).body).toBe("After Dhuhr: your wird is ready.");

    const rl = { at: hm(705).toISOString(), local_date: TODAY, fingerprint: "f" };
    const used = buildLaterOffer({ planner: { ...p2, remindLater: rl }, log: [], scheduled: [], language: "en", showNumbers: true, planned: hm(705), render });
    expect(used).toMatchObject({ points: [], fallback: null, waiting: { from: used.from, until: used.until, at: hm(705).getTime(), label: "Later: 11:45\u00A0AM" } });
    expect(buildLaterOffer({ planner: { ...p2, remindLater: rl }, log: [], scheduled: [], language: "en", showNumbers: true, planned: null, render }).waiting).toBeNull();
    expect(buildLaterOffer({ planner: p2, log: [{ type: "remind_later", local_date: TODAY }], scheduled: [], language: "en", showNumbers: true, render }).points).toEqual([]);

    for (const p of [
      makePlannerInput({ now: hm(540), habit: { days: [...streakDays(5), { localDate: TODAY, status: "done", fullMet: false }], pause: null } }),
      makePlannerInput({ now: hm(540), prefs: { ...DEFAULT_REMINDER_PREFS, enabled: false } }),
      makePlannerInput({ now: hm(540), prefs: { ...DEFAULT_REMINDER_PREFS, types: { ...DEFAULT_REMINDER_PREFS.types, remind_later: false } } }),
    ]) expect(buildLaterOffer({ planner: p, log: [], scheduled: [], language: "en", showNumbers: true, render })).toMatchObject({ points: [], fallback: null });

    expect(laterLabel(hm(1115), RIYADH, "ar", true)).toBe("لاحقًا: ٦:٣٥\u00A0م");
    expect(laterLabel(hm(1115), RIYADH, "en", false)).toBe("");

    const good = { logId: "a", osId: "o", at: 1, date: TODAY, templateId: "notifTLaterP1", fingerprint: "f", source: "widget", tappedAt: 0 };
    const posted = { logId: "c", kind: "posted", fromLogId: "notif-1", postedAt: 5 };
    const parsed = parseLaterLog(JSON.stringify([good, { logId: "b", at: "bad" }, 7, posted]));
    expect(parsed.entries.map((e) => e.logId)).toEqual(["a"]);
    expect(parsed.posted).toEqual([posted]);
    expect(parsed.ids).toEqual(["a", "b", "c"]);
    expect(parseLaterLog("not json")).toEqual({ entries: [], posted: [], ids: [] });
  });
});

// ─── Second-sitting picker (REMIND-07) ───────────────────────────────────────

describe("second sitting picker (REMIND-07)", () => {
  const after = (prayer: "fajr" | "dhuhr" | "asr" | "maghrib" | "isha", offsetMinutes = 20): ReminderAnchor => ({ kind: "prayer", prayer, offsetMinutes });
  const at = (minutes: number): ReminderAnchor => ({ kind: "clock", minutes });
  const fallbackDay: SittingDay = { clock: RIYADH, prayers: () => null, date: TODAY };
  const allowed = (day: SittingDay, main: ReminderAnchor) => SITTING_CHIPS.filter((c) => reviewChipAllowed(day, main, c));

  it("filters later chips by allowlist, defaults, high-latitude/Kashgar prayer times, Ramadan Taraweeh & midnight cutoff", () => {
    expect(allowed(fallbackDay, after("fajr"))).toEqual(["morning", "dhuhr", "asr", "maghrib", "evening", "isha"]);
    expect(allowed(fallbackDay, at(480))).toEqual(["dhuhr", "asr", "maghrib", "evening", "isha"]);
    expect(allowed(fallbackDay, after("dhuhr"))).toEqual(["asr", "maghrib", "evening", "isha"]);
    expect(allowed(fallbackDay, after("asr"))).toEqual(["maghrib", "evening", "isha"]);
    expect(allowed(fallbackDay, after("maghrib"))).toEqual(["isha"]);
    expect(reviewChipAllowed(fallbackDay, after("maghrib"), "evening")).toBe(false);
    expect(allowed(fallbackDay, after("maghrib", 0))).toEqual(["isha"]);
    expect(allowed(fallbackDay, after("isha"))).toEqual([]);
    expect(defaultReviewChip(fallbackDay, after("isha"))).toBeNull();
    expect(allowed(fallbackDay, at(1200))).toEqual([]);
    expect(defaultReviewChip(fallbackDay, at(1200))).toBeNull();
    expect([after("fajr"), at(480), after("dhuhr"), after("asr"), after("maghrib")].map((m) => defaultReviewChip(fallbackDay, m))).toEqual(["maghrib", "maghrib", "maghrib", "isha", "isha"]);
    expect(allowed(fallbackDay, at(840))).toEqual(["asr", "maghrib", "evening", "isha"]);
    expect(defaultReviewChip(fallbackDay, at(840))).toBe("asr");

    const reykjavik: SittingDay = {
      clock: zonedClock("Atlantic/Reykjavik"),
      prayers: createPrayerTimesLookup({ latitude: 64.15, longitude: -21.94, method: "MuslimWorldLeague", madhab: "shafi", source: "manual" } as PrayerLocation),
      date: "2026-12-21",
    };
    expect(reykjavik.clock.minutesOf(reykjavik.prayers(reykjavik.date)!.fajr) + 20).toBe(532);
    expect(reviewChipAllowed(reykjavik, after("fajr"), "morning")).toBe(false);
    expect(allowed(reykjavik, after("fajr"))).toEqual(["dhuhr", "asr", "maghrib", "evening", "isha"]);
    expect(defaultReviewChip(reykjavik, after("fajr"))).toBe("maghrib");

    const kashgar: SittingDay = {
      clock: zonedClock("Asia/Shanghai"),
      prayers: createPrayerTimesLookup({ latitude: 39.47, longitude: 75.99, method: "MuslimWorldLeague", madhab: "hanafi", source: "manual" } as PrayerLocation),
      date: "2026-06-21",
    };
    expect(kashgar.clock.dateOf(kashgar.prayers(kashgar.date)!.isha)).toBe("2026-06-22");
    expect(allowed(kashgar, after("maghrib"))).toEqual([]);
    expect(defaultReviewChip(kashgar, after("maghrib"))).toBeNull();
    expect(kashgar.clock.minutesOf(kashgar.prayers(kashgar.date)!.asr) + 20).toBe(1230);
    expect(allowed(kashgar, after("asr"))).toEqual(["maghrib"]);
    expect(defaultReviewChip(kashgar, after("asr"))).toBe("maghrib");

    const ramadan = buildDayTimes({ clock: RIYADH, prayers: () => null, anchor: after("fajr"), reviewAnchor: chipAnchor("isha"), ramadanAnchor: "after_taraweeh", isRamadan: () => true }, TODAY);
    expect([RIYADH.minutesOf(ramadan.anchorAt), RIYADH.minutesOf(ramadan.reviewAt!)]).toEqual([1290, 1220]);
    expect(reviewFitsDay(RIYADH, TODAY, ramadan.anchorAt, ramadan.reviewAt!)).toBe(false);

    const late: SittingDay = { ...fallbackDay, prayers: (d) => ({ fajr: RIYADH.at(d, 300), sunrise: RIYADH.at(d, 360), dhuhr: RIYADH.at(d, 720), asr: RIYADH.at(d, 900), maghrib: RIYADH.at(d, 1080), isha: RIYADH.at(d, 1430) }) };
    expect(reviewChipAllowed(late, after("maghrib"), "isha")).toBe(false);
    expect(reviewChipAllowed({ ...late, prayers: () => null }, after("maghrib"), "isha")).toBe(true);
  });
});

// ─── Incremental habit projection ────────────────────────────────────────────

describe("incremental habit projection", () => {
  const OFFSET_MS = 3 * 3_600_000;
  const CLOCK: DayClock = {
    at: (date, minutes) => new Date(Date.parse(`${date}T00:00:00Z`) + minutes * 60_000 - OFFSET_MS),
    dateOf: (at) => new Date(at.getTime() + OFFSET_MS).toISOString().slice(0, 10),
    minutesOf: (at) => { const l = new Date(at.getTime() + OFFSET_MS); return l.getUTCHours() * 60 + l.getUTCMinutes(); },
    weekdayOf: (date) => new Date(`${date}T00:00:00Z`).getUTCDay(),
  };
  const driftPrayers = (date: LocalDate): DayPrayerTimes => {
    const d = Number(date.slice(8, 10)) % 7;
    const at = (m: number) => CLOCK.at(date, m + d);
    return { fajr: at(290), sunrise: at(370), dhuhr: at(705), asr: at(890), maghrib: at(1020), isha: at(1110) };
  };
  const projInput = (days: readonly HabitDay[], pause: HabitPause | null, withPrayers: boolean, rules?: HabitRules): HabitProjectionInput => ({
    habit: { days, pause, rules }, clock: CLOCK, prayers: withPrayers ? driftPrayers : () => null,
  });
  const longHistory = (count: number): HabitDay[] =>
    Array.from({ length: count }, (_, i) => ({ localDate: addDays(TODAY, i - count), status: i % 97 === 50 ? ("excused" as const) : ("done" as const), fullMet: i % 5 === 0 }));

  function expectSameAsReplay(input: HabitProjectionInput, from: LocalDate, dates: readonly LocalDate[], instants: (d: LocalDate) => Date[]) {
    const project = createHabitProjector(input, from);
    const byDate = (list: readonly HabitDay[]) => [...list].sort((x, y) => (x.localDate < y.localDate ? -1 : 1));
    const sameDays = (a: readonly HabitDay[], b: readonly HabitDay[]) => {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i += 1) {
        if (a[i].localDate !== b[i].localDate || a[i].status !== b[i].status || a[i].fullMet !== b[i].fullMet) return false;
      }
      return true;
    };
    const sameSnap = (a: ReturnType<typeof replayHabit>["snapshot"], b: ReturnType<typeof replayHabit>["snapshot"]) =>
      a.today === b.today &&
      a.restToday === b.restToday &&
      a.longest === b.longest &&
      a.graceHeld === b.graceHeld &&
      a.recentGraceDay === b.recentGraceDay &&
      a.tier === b.tier &&
      a.nextMilestone === b.nextMilestone &&
      a.streak.length === b.streak.length &&
      a.streak.startDay === b.streak.startDay &&
      a.streak.lastCoveredDay === b.streak.lastCoveredDay &&
      a.streak.todayStatus === b.streak.todayStatus &&
      a.streak.doneToday === b.streak.doneToday &&
      a.streak.atRisk === b.streak.atRisk &&
      a.streak.makeUpPending === b.streak.makeUpPending &&
      a.headline.kind === b.headline.kind &&
      JSON.stringify(a.headline) === JSON.stringify(b.headline) &&
      JSON.stringify(a.goal) === JSON.stringify(b.goal);
    for (const date of dates) {
      for (const at of instants(date)) {
        const fast = project(date, at);
        const full = replayHabit(input, date, at);
        if (!sameSnap(fast.snapshot, full.snapshot)) {
          expect({ date, at, snapshot: fast.snapshot }).toEqual({ date, at, snapshot: full.snapshot });
        }
        const fastDays = byDate(project.settledDays(date, at));
        const fullDays = byDate(full.days.filter((d) => d.localDate <= date));
        if (!sameDays(fastDays, fullDays)) {
          expect({ date, at, days: fastDays }).toEqual({ date, at, days: fullDays });
        }
        if (fast.grace) {
          const expectedGrace = graceFacts(toDayMap(full.days), date, input.habit.rules ?? DEFAULT_HABIT_RULES);
          if (fast.grace.held !== expectedGrace.held || fast.grace.nextGraceIn !== expectedGrace.nextGraceIn) {
            expect({ date, at, grace: fast.grace }).toEqual({ date, at, grace: expectedGrace });
          }
        }
      }
    }
  }

  it("settles long history once per plan, matches replay on edge cases & pre-start dates", () => {
    const settle = jest.spyOn(settleModule, "planSettlement");
    const work = (years: number) => {
      const days = longHistory(years * 365);
      let reads = 0;
      const counted = new Proxy(days, { get(t, k, r) { if (typeof k === "string" && /^\d+$/.test(k)) reads += 1; return Reflect.get(t, k, r); } });
      settle.mockClear();
      planNotifications({
        ...makePlannerInput({ clock: CLOCK, now: CLOCK.at(TODAY, 180), prayers: driftPrayers, habit: { days: counted, pause: null } }),
        prefs: { ...DEFAULT_REMINDER_PREFS, types: { ...DEFAULT_REMINDER_PREFS.types, late_reminder: true, friday_kahf: true } },
      });
      return { days: days.length, reads, passes: settle.mock.calls.length, settled: settle.mock.calls.reduce((s, [i]) => s + i.days.length, 0) };
    };
    try {
      const y1 = work(1), y5 = work(5);
      expect(y5.reads).toBeLessThanOrEqual(4 * y5.days);
      expect(y5.passes).toBe(y1.passes);
      expect(y5.settled - y1.settled).toBeLessThanOrEqual(y5.days - y1.days);
    } finally {
      settle.mockRestore();
    }

    const yesterday = addDays(TODAY, -1);
    const cases: { days: HabitDay[]; pause: HabitPause | null }[] = [
      { days: longHistory(400), pause: null },
      { days: [...longHistory(403).slice(0, 400), { localDate: yesterday, status: "done", fullMet: true }, { localDate: TODAY, status: "done", fullMet: false }], pause: null },
      { days: longHistory(200).filter((d) => d.localDate < addDays(TODAY, -40)), pause: { start: addDays(TODAY, -45), end: addDays(TODAY, 3) } },
      { days: longHistory(120).filter((d) => ![-30, -31, -32, -60].some((o) => d.localDate === addDays(TODAY, o))), pause: null },
      { days: Array.from({ length: 60 }, (_, i) => ({ localDate: addDays(TODAY, i - 70), status: "paused" as const, fullMet: false })), pause: null },
    ];
    const dates = Array.from({ length: 8 }, (_, i) => addDays(TODAY, i));
    const instants = (d: LocalDate) => [0, 700, 749, 751].map((m) => CLOCK.at(d, m));
    for (const { days, pause } of cases) {
      for (const from of [undefined, addDays(TODAY, -800), addDays(TODAY, -3)]) {
        for (const wp of [false, true]) expectSameAsReplay(projInput(days, pause, wp, from ? { from, oldRulesThrough: null } : undefined), TODAY, dates, instants);
      }
    }

    const pre = projInput(longHistory(90), null, false);
    const earlier = addDays(TODAY, -3);
    expect(createHabitProjector(pre, TODAY)(earlier, CLOCK.at(earlier, 540))).toEqual(replayHabit(pre, earlier, CLOCK.at(earlier, 540)));

    // Regression (seed 978033860): an earn-back restoration joins a 7-day run to a 3-day comeback,
    // turning the subsequent break into an 11-day broken run with a new open earn-back window.
    const chainedEarnBackDays: HabitDay[] = [
      ...Array.from({ length: 7 }, (_, i) => ({ localDate: addDays(TODAY, -12 + i), status: "grace" as const, fullMet: false })),
      { localDate: addDays(TODAY, -4), status: "done", fullMet: true },
      { localDate: addDays(TODAY, -3), status: "grace", fullMet: true },
      { localDate: addDays(TODAY, -2), status: "done", fullMet: true },
    ];
    const chainedInput = projInput(chainedEarnBackDays, null, false);
    expectSameAsReplay(chainedInput, TODAY, [TODAY, addDays(TODAY, 1)], instants);
    const chainedSnap = createHabitProjector(chainedInput, TODAY)(TODAY, CLOCK.at(TODAY, 751)).snapshot;
    expect(chainedSnap.headline.kind).toBe("earn_back");
    if (chainedSnap.headline.kind === "earn_back") {
      expect(chainedSnap.headline.earnBack.brokenLength).toBe(11);
      expect(chainedSnap.headline.earnBack.lastDay).toBe(addDays(TODAY, -2));
    }

    // Regression (D-05 comebackIsNewRun): when earn-back joins an old-rule run to a new-rule comeback,
    // any grace settled on the comeback's first-day grant is undone and re-walked.
    const comebackDays: HabitDay[] = [
      ...Array.from({ length: 7 }, (_, i) => ({ localDate: addDays(TODAY, -12 + i), status: "grace" as const, fullMet: false })),
      { localDate: addDays(TODAY, -4), status: "done", fullMet: true },
      { localDate: addDays(TODAY, -3), status: "done", fullMet: true },
    ];
    const comebackRules: HabitRules = { from: addDays(TODAY, -5), oldRulesThrough: null };
    expectSameAsReplay(projInput(comebackDays, null, false, comebackRules), TODAY, [TODAY, addDays(TODAY, 1)], instants);
  });

  it("matches full replay across 150 generated histories", () => {
    const statusArb = fc.constantFrom<DayStatus>("done", "done", "done", "made_up", "excused", "grace", "paused", "earned_back");
    const historyArb = fc.record({
      segments: fc.array(fc.record({ gap: fc.integer({ min: 0, max: 4 }), length: fc.integer({ min: 1, max: 70 }), pattern: fc.array(statusArb, { minLength: 1, maxLength: 4 }), fullEvery: fc.integer({ min: 0, max: 3 }) }), { maxLength: 6 }),
      endOffset: fc.integer({ min: -9, max: 2 }),
      pause: fc.option(fc.record({ start: fc.integer({ min: -60, max: 6 }), length: fc.integer({ min: -2, max: 20 }) }), { nil: null }),
      withPrayers: fc.boolean(),
      rulesFrom: fc.option(fc.integer({ min: -400, max: 10 }), { nil: null }),
      markOld: fc.option(fc.nat({ max: 8 }), { nil: null }),
      dateOffset: fc.integer({ min: 0, max: 7 }),
      minutes: fc.array(fc.integer({ min: 0, max: 1439 }), { minLength: 1, maxLength: 3 }),
    });
    fc.assert(
      fc.property(historyArb, (sc) => {
        const days: HabitDay[] = [];
        let cursor = addDays(TODAY, sc.endOffset);
        for (const seg of [...sc.segments].reverse()) {
          for (let i = seg.length - 1; i >= 0; i -= 1) {
            const status = seg.pattern[i % seg.pattern.length];
            if (cursor <= TODAY || status === "excused") days.push({ localDate: cursor, status, fullMet: seg.fullEvery > 0 && i % seg.fullEvery === 0 });
            cursor = addDays(cursor, -1);
          }
          cursor = addDays(cursor, -seg.gap);
        }
        days.reverse();
        const pause = sc.pause ? { start: addDays(TODAY, sc.pause.start), end: addDays(TODAY, sc.pause.start + sc.pause.length) } : null;
        const starts = runStartsThrough(toDayMap(days), addDays(TODAY, 30));
        const rules: HabitRules | undefined = sc.rulesFrom === null ? undefined : { from: addDays(TODAY, sc.rulesFrom), oldRulesThrough: sc.markOld === null ? null : (starts[sc.markOld] ?? null) };
        expectSameAsReplay(projInput(days, pause, sc.withPrayers, rules), TODAY, [TODAY, addDays(TODAY, sc.dateOffset)], (d) => [
          ...sc.minutes.map((m) => CLOCK.at(d, m)), CLOCK.at(d, 749), CLOCK.at(d, 751),
        ]);
      }),
      { numRuns: 150 },
    );
  });
});
