import * as fc from "fast-check";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { ARC_KEYS, premiseArcAllows } from "@/lib/engagement/premise-arcs";
import {
  EXPLORATION_FLOOR,
  lineSeed,
  lineWeights,
  NO_REPEAT_DAYS,
  NOVELTY_BONUS,
  pooledStats,
  seededRandom,
  selectLine,
  successWeight,
  SUCCESS_WEIGHT_MAX,
  SUCCESS_WEIGHT_MIN,
  VARIETY_MAX_USES,
  VARIETY_WINDOW_DAYS,
  type LineStats,
  type LineUse,
} from "@/lib/engagement/select";
import { addDays, diffDays, type LocalDate } from "@/lib/habit/dates";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import { planNotifications, type PlannerInput } from "@/lib/notifications/planner";
import {
  chooseTemplate,
  NOTIFICATION_TEMPLATES,
  renderNotification,
  templateById,
  type TemplateFamily,
  type TemplateUse,
  type TemplateVars,
} from "@/lib/notifications/templates";
import { DEFAULT_REMINDER_PREFS, type NotificationType } from "@/lib/notifications/types";
import { zonedClock } from "@/tests/jest/zoned-clock";

/**
 * Engagement spec v4, 3.9 and 8.0 (WP-10): how a reminder's line is chosen. The 10-day rule per
 * surface, month-2 variety, the capped success weight, recency and novelty, the seeded pick, stored
 * picks across replans, the predicates WP-10 adds, premise arcs and the child floor per family.
 */

const RIYADH = zonedClock("Asia/Riyadh");
const TODAY: LocalDate = "2026-11-12";
const DAY = 86_400_000;
const NOW = RIYADH.at(TODAY, 5 * 60);

/** A morning slot's values: the step, Show Zayt, the streak and the record, before noon. */
const MORNING: TemplateVars = {
  step: "pages:1",
  zayt: 1,
  awake: 1,
  am: 1,
  streakShown: 1,
  days: 12,
  l3: 1,
  lifetime: 40,
  hasPlan: 1,
  adult: 1,
  prayer: "fajr",
  surah: 67,
};
/** A clock anchor and no due surah: the fewest Zayt morning lines a month-2 user with a plan can have. */
const CLOCK_MORNING: TemplateVars = { ...MORNING, prayer: undefined, surah: undefined };
const EVENING: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, streakShown: 1, days: 12, l3: 1, adult: 1 };

function keyOf(id: string): string {
  return templateById(id)?.key ?? id;
}

/** Daily picks for one slot over `count` days, each seeded by salt, date and slot, as the planner does. */
function daily(
  type: NotificationType,
  family: TemplateFamily,
  vars: TemplateVars,
  salt: string,
  count: number,
  history: TemplateUse[] = [],
): { date: LocalDate; key: string }[] {
  const picks: { date: LocalDate; key: string }[] = [];
  for (let offset = 0; offset < count; offset += 1) {
    const date = addDays(TODAY, offset);
    const at = RIYADH.at(date, 5 * 60);
    const chosen = chooseTemplate({
      type,
      family,
      at,
      vars,
      history,
      random: seededRandom(lineSeed({ salt, surface: "notification", date, slot: type })),
    })!;
    history.push({ templateId: chosen.id, at });
    picks.push({ date, key: chosen.key });
  }
  return picks;
}

function varietyProblems(picks: readonly { date: LocalDate; key: string }[]): string[] {
  const problems: string[] = [];
  const byKey = new Map<string, LocalDate[]>();
  for (const pick of picks) byKey.set(pick.key, [...(byKey.get(pick.key) ?? []), pick.date]);
  for (const [key, dates] of byKey) {
    for (let index = 1; index < dates.length; index += 1) {
      const gap = diffDays(dates[index - 1], dates[index]);
      if (gap < NO_REPEAT_DAYS) problems.push(`${key} again after ${gap} days`);
    }
    for (let index = VARIETY_MAX_USES; index < dates.length; index += 1) {
      const span = diffDays(dates[index - VARIETY_MAX_USES], dates[index]);
      if (span < VARIETY_WINDOW_DAYS) problems.push(`${key} ${VARIETY_MAX_USES + 1} times within ${span + 1} days`);
    }
  }
  return problems;
}

describe("the 10-day rule and month-2 variety (3.9, 8.0)", () => {
  it("never shows a line again within 10 days on one surface while another is allowed", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0, max: 0.999999, noNaN: true }), { minLength: 1, maxLength: 40 }),
        (rolls) => {
          const history: TemplateUse[] = [];
          rolls.forEach((roll, index) => {
            const at = new Date(NOW.getTime() + index * DAY);
            const chosen = chooseTemplate({ type: "wird_reminder", at, vars: MORNING, history, random: () => roll })!;
            const recent = new Set(
              history
                .filter((use) => at.getTime() - use.at.getTime() < NO_REPEAT_DAYS * DAY)
                .map((use) => keyOf(use.templateId)),
            );
            const pool = NOTIFICATION_TEMPLATES.filter(
              (template) =>
                template.family === "wird" && template.zayt && template.needs.every((name) => name in MORNING),
            );
            if (pool.some((template) => !recent.has(template.key))) expect(recent.has(chosen.key)).toBe(false);
            history.push({ templateId: chosen.id, at });
          });
        },
      ),
    );
  });

  it("keeps a daily Zayt family to at most 3 showings of a line in any 30 days, for every install (8.0 floors)", () => {
    for (const salt of ["a", "install-2", "x9", "salt-with-more-characters", "7"]) {
      const morning = daily("wird_reminder", "wird", MORNING, salt, 90);
      expect({ salt, morning: varietyProblems(morning) }).toEqual({ salt, morning: [] });
      const clock = daily("wird_reminder", "wird", CLOCK_MORNING, salt, 90);
      expect({ salt, clock: varietyProblems(clock) }).toEqual({ salt, clock: [] });
      const evening = daily("streak_at_risk", "gain", EVENING, salt, 90);
      expect({ salt, evening: varietyProblems(evening) }).toEqual({ salt, evening: [] });
    }
  });

  it("counts lines by surface: a line the banner showed yesterday is still fresh for the notification", () => {
    const pool = NOTIFICATION_TEMPLATES.filter((template) => template.family === "kahf");
    const bannerHistory: TemplateUse[] = pool
      .slice(1)
      .map((template, index) => ({ templateId: template.id, at: new Date(NOW.getTime() - (index + 1) * DAY) }));
    // Every al-Kahf line but the first is recent on the banner, so the banner must use the first.
    expect(
      chooseTemplate({ type: "friday_kahf", at: NOW, vars: {}, history: bannerHistory, random: () => 0.99 })?.key,
    ).toBe(pool[0].key);
    // The notification surface has its own history, so every line stays open to it.
    const picked = new Set(
      [0, 0.3, 0.6, 0.99].map(
        (roll) => chooseTemplate({ type: "friday_kahf", at: NOW, vars: {}, history: [], random: () => roll })!.key,
      ),
    );
    expect(picked.size).toBeGreaterThan(1);
  });

  it("falls back to lines shown fewer than 3 times in 30 days, then to any line but the last one", () => {
    const lines = ["a", "b", "c", "d"];
    const history: LineUse[] = [];
    for (let index = 0; index < 60; index += 1) {
      const at = new Date(NOW.getTime() + index * DAY);
      const chosen = selectLine({
        candidates: lines,
        keyOf: (line) => line,
        at,
        history,
        random: seededRandom(`r${index}`),
      })!;
      const last = history.at(-1)?.key;
      expect(chosen).not.toBe(last);
      const inWindow = (key: string) =>
        history.filter((use) => use.key === key && at.getTime() - use.at < VARIETY_WINDOW_DAYS * DAY).length;
      const roomy = lines.filter((line) => line !== last && inWindow(line) < VARIETY_MAX_USES);
      if (roomy.length > 0) expect(roomy).toContain(chosen);
      history.push({ key: chosen, at: at.getTime() });
    }
    // A pool of one repeats its line rather than sending nothing.
    expect(
      selectLine({
        candidates: ["only"],
        keyOf: (line) => line,
        at: NOW,
        history: [{ key: "only", at: NOW.getTime() - DAY }],
        random: () => 0.5,
      }),
    ).toBe("only");
  });
});

describe("the last line shown is the pool's own (3.9)", () => {
  it("keeps yesterday's line of a family out on a relaxed day when the surface history mixes families", () => {
    const morning = ["m1", "m2", "m3"];
    const evening = ["e1", "e2", "e3"];
    const history: LineUse[] = [];
    for (let index = 0; index < 60; index += 1) {
      for (const [pool, hour, slot] of [
        [morning, 8, "am"],
        [evening, 20, "pm"],
      ] as const) {
        const at = NOW.getTime() + index * DAY + hour * 3_600_000;
        const chosen = selectLine({
          candidates: pool,
          keyOf: (line) => line,
          at: new Date(at),
          history,
          random: seededRandom(`mixed|${index}|${slot}`),
        })!;
        const ownLast = [...history].reverse().find((use) => pool.includes(use.key))?.key;
        expect({ index, slot, chosen }).not.toEqual({ index, slot, chosen: ownLast });
        history.push({ key: chosen, at });
      }
    }
  });

  it("never sends a family's line on two days in a row with the real bank, morning and evening on one history", () => {
    // A new user: Show streak off, before L3+, a clock anchor and a plan; few Zayt morning lines.
    const newMorning: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, am: 1, lifetime: 3, hasPlan: 1, adult: 1 };
    const newEvening: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, adult: 1 };
    for (const salt of ["a", "b", "c", "d", "e"]) {
      const history: TemplateUse[] = [];
      const last = new Map<string, string>();
      for (let offset = 0; offset < 120; offset += 1) {
        const date = addDays(TODAY, offset);
        for (const [type, family, vars, minutes] of [
          ["wird_reminder", "wird", newMorning, 5 * 60],
          ["streak_at_risk", "gain", newEvening, 20 * 60],
        ] as const) {
          const at = RIYADH.at(date, minutes);
          const chosen = chooseTemplate({
            type,
            family,
            at,
            vars,
            history,
            random: seededRandom(lineSeed({ salt, surface: "notification", date, slot: type })),
          })!;
          expect({ salt, date, type, key: chosen.key }).not.toEqual({ salt, date, type, key: last.get(type) });
          last.set(type, chosen.key);
          history.push({ templateId: chosen.id, at });
        }
      }
    }
  });
});

describe("weights (3.9)", () => {
  const stats = fc.record({ sends: fc.integer({ min: 0, max: 400 }), starts: fc.integer({ min: 0, max: 400 }) });

  it("keeps the success weight within 0.8 and 1.25, and every allowed line above the exploration floor", () => {
    fc.assert(
      fc.property(
        fc.array(stats, { minLength: 2, maxLength: 12 }),
        fc.array(fc.integer({ min: 0, max: 200 }), { maxLength: 12 }),
        (lines, ages) => {
          const keys = lines.map((_, index) => `k${index}`);
          const byKey = new Map(keys.map((key, index) => [key, lines[index]] as const));
          const family = pooledStats(keys, byKey);
          for (const key of keys) {
            const weight = successWeight(byKey.get(key), family);
            expect(weight).toBeGreaterThanOrEqual(SUCCESS_WEIGHT_MIN);
            expect(weight).toBeLessThanOrEqual(SUCCESS_WEIGHT_MAX);
          }
          const history: LineUse[] = ages.map((age, index) => ({
            key: keys[index % keys.length],
            at: NOW.getTime() - age * DAY,
          }));
          const weights = lineWeights(keys, { at: NOW.getTime(), history, stats: byKey, family });
          const best = Math.max(...weights);
          expect(best).toBeGreaterThan(0);
          for (const weight of weights) expect(weight).toBeGreaterThanOrEqual(EXPLORATION_FLOOR * best - 1e-12);
        },
      ),
    );
  });

  it("picks a line that led to sessions a little more often than one that did not", () => {
    const byKey = new Map<string, LineStats>([
      ["works", { sends: 30, starts: 24 }],
      ["ignored", { sends: 30, starts: 0 }],
    ]);
    const family = pooledStats(byKey.keys(), byKey);
    const [works, ignored] = lineWeights(["works", "ignored"], {
      at: NOW.getTime(),
      history: [],
      stats: byKey,
      family,
    });
    expect(works / ignored).toBeCloseTo(SUCCESS_WEIGHT_MAX / SUCCESS_WEIGHT_MIN, 5);
    let count = 0;
    for (let index = 0; index < 2000; index += 1) {
      const chosen = selectLine({
        candidates: ["works", "ignored"],
        keyOf: (line) => line,
        at: NOW,
        history: [],
        random: seededRandom(`s${index}`),
        stats: byKey,
        family,
      });
      if (chosen === "works") count += 1;
    }
    // 1.25 / (1.25 + 0.8) is about 61 percent: preferred, never exclusive.
    expect(count / 2000).toBeGreaterThan(0.55);
    expect(count / 2000).toBeLessThan(0.67);
  });

  it("lets a line never shown outweigh one shown long ago, and an older showing outweigh a recent one", () => {
    const at = NOW.getTime();
    const [never, longAgo] = lineWeights(["never", "longAgo"], {
      at,
      history: [{ key: "longAgo", at: at - 300 * DAY }],
    });
    expect(never / longAgo).toBeCloseTo(NOVELTY_BONUS, 2);
    const [older, recent] = lineWeights(["older", "recent"], {
      at,
      history: [
        { key: "older", at: at - 40 * DAY },
        { key: "recent", at: at - 11 * DAY },
      ],
    });
    expect(older).toBeGreaterThan(recent);
  });
});

describe("the seeded pick and stored picks (3.9 line memory)", () => {
  function streak(count: number): HabitDay[] {
    return Array.from({ length: count }, (_, index) => ({
      localDate: addDays(TODAY, -1 - index),
      status: "done" as DayStatus,
      fullMet: false,
    }));
  }

  function input(overrides: Partial<PlannerInput> = {}): PlannerInput {
    return {
      now: RIYADH.at(TODAY, 3 * 60),
      clock: RIYADH,
      prefs: DEFAULT_REMINDER_PREFS,
      prayers: () => null,
      isRamadan: () => false,
      isRamadanStart: () => false,
      habit: { days: streak(20), pause: null },
      minimum: { pages: 1, minutes: 5 },
      showZayt: true,
      weekStart: 1,
      backoff: 0,
      delivered: [],
      remindLater: null,
      facts: () => ({}),
      salt: "install-a",
      ...overrides,
    };
  }

  const texts = (plan: ReturnType<typeof planNotifications>) =>
    plan.slots.map((slot) => `${slot.localDate} ${slot.type} ${renderNotification(slot, "en", () => null).body}`);

  it("draws the same lines for the same install, date and slot, and different lines for another install", () => {
    const first = planNotifications(input());
    expect(texts(planNotifications(input()))).toEqual(texts(first));
    const others = ["install-b", "install-c", "install-d"].map((salt) => texts(planNotifications(input({ salt }))));
    expect(others.some((other) => other.join("\n") !== texts(first).join("\n"))).toBe(true);
  });

  it("produces identical text on a replan with no state change, with or without the stored picks", () => {
    const first = planNotifications(input());
    const stored = new Map(first.slots.map((slot) => [`${slot.type}|${slot.localDate}`, slot.templateId] as const));
    const later = { now: RIYADH.at(TODAY, 3 * 60 + 40) };
    expect(texts(planNotifications(input(later)))).toEqual(texts(first));
    expect(texts(planNotifications(input({ ...later, preferredTemplates: stored, salt: "a-new-salt" })))).toEqual(
      texts(first),
    );
  });

  it("re-picks only when the state behind the stored line changed: Show Zayt off takes the plain pool", () => {
    const first = planNotifications(input());
    const stored = new Map(first.slots.map((slot) => [`${slot.type}|${slot.localDate}`, slot.templateId] as const));
    expect(first.slots.every((slot) => templateById(slot.templateId)?.zayt)).toBe(true);
    const plain = planNotifications(input({ showZayt: false, preferredTemplates: stored }));
    expect(plain.slots.length).toBe(first.slots.length);
    expect(plain.slots.every((slot) => templateById(slot.templateId)?.zayt === false)).toBe(true);
  });

  it("counts a stored pick whose instant passed as shown, so the next day draws another line", () => {
    const first = planNotifications(input({ horizonDays: 1 }));
    const morning = first.slots.find((slot) => slot.type === "wird_reminder")!;
    // The morning reminder was cancelled before it fired, but its stored pick still counts (3.9).
    const tomorrow = addDays(TODAY, 1);
    const next = planNotifications(
      input({
        now: RIYADH.at(tomorrow, 3 * 60),
        habit: { days: [{ localDate: TODAY, status: "done", fullMet: false }, ...streak(20)], pause: null },
        horizonDays: 1,
        lineHistory: [{ templateId: morning.templateId, at: morning.at }],
      }),
    );
    const nextMorning = next.slots.find((slot) => slot.type === "wird_reminder")!;
    expect(templateById(nextMorning.templateId)?.key).not.toBe(templateById(morning.templateId)?.key);
  });
});

describe("predicates WP-10 adds (3.3, 8.0)", () => {
  it("sends the best-streak comeback line only when the best streak is not the run that just ended and is 7 days or more", () => {
    const best = templateById("notifTBackSZ5")!;
    expect(best.needs).toEqual(expect.arrayContaining(["best", "longestDays", "streakShown", "zayt"]));
    const vars: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, streakShown: 1 };
    const pick = (extra: TemplateVars) =>
      chooseTemplate({
        type: "comeback",
        family: "comebackShort",
        at: NOW,
        vars: { ...vars, ...extra },
        history: [],
        random: () => 0,
        preferredId: best.id,
      })?.id;
    expect(pick({ best: 1, longestDays: 9 })).toBe(best.id);
    expect(pick({ longestDays: 9 })).not.toBe(best.id);
    expect(pick({ best: 1 })).not.toBe(best.id);
    expect(
      renderNotification(
        { type: "comeback", templateId: best.id, vars: { ...vars, best: 1, longestDays: 9 } },
        "en",
        () => null,
      ).body,
    ).toBe("Your best streak, 9 days, is a record worth beating. Today starts the next.");
  });

  it("plans the best-streak values from the real record, only while the streak is shown", () => {
    // A 9-day best a month ago, then a 2-day run that ended 5 days ago.
    const history: HabitDay[] = [
      ...Array.from({ length: 9 }, (_, index) => ({
        localDate: addDays(TODAY, -40 - index),
        status: "done" as DayStatus,
        fullMet: false,
      })),
      { localDate: addDays(TODAY, -6), status: "done", fullMet: false },
      { localDate: addDays(TODAY, -5), status: "done", fullMet: false },
    ];
    const base: PlannerInput = {
      now: RIYADH.at(TODAY, 3 * 60),
      clock: RIYADH,
      prefs: DEFAULT_REMINDER_PREFS,
      prayers: () => null,
      isRamadan: () => false,
      isRamadanStart: () => false,
      habit: { days: history, pause: null },
      minimum: { pages: 1, minutes: 5 },
      showZayt: true,
      weekStart: 1,
      backoff: 0,
      delivered: [],
      remindLater: null,
      facts: () => ({}),
      horizonDays: 1,
    };
    const plan = planNotifications(base);
    const comeback = plan.slots.find((slot) => slot.type === "comeback");
    // The planner reads the record's own longest streak (a grace day can lengthen the old run).
    expect(comeback?.vars).toEqual(expect.objectContaining({ best: 1 }));
    expect(Number(comeback?.vars.longestDays)).toBeGreaterThanOrEqual(9);
    const hidden = planNotifications({ ...base, showStreak: false }).slots.find((slot) => slot.type === "comeback");
    expect(hidden?.vars.longestDays).toBeUndefined();
  });

  it("marks Ramadan dates for `!ramadan` lines and leaves no `!ramadan` line eligible in Ramadan", () => {
    const plan = planNotifications({
      now: RIYADH.at(TODAY, 3 * 60),
      clock: RIYADH,
      prefs: DEFAULT_REMINDER_PREFS,
      prayers: () => null,
      isRamadan: () => true,
      isRamadanStart: () => false,
      habit: { days: [{ localDate: addDays(TODAY, -1), status: "done", fullMet: false }], pause: null },
      minimum: { pages: 1, minutes: 5 },
      weekStart: 1,
      backoff: 0,
      delivered: [],
      remindLater: null,
      facts: () => ({}),
      horizonDays: 1,
    });
    expect(plan.slots.length).toBeGreaterThan(0);
    for (const slot of plan.slots) expect(slot.vars.ramadan).toBe(1);
    for (const [key, meta] of Object.entries(COPY_META) as [string, CopyMeta][]) {
      if (meta.surface !== "notification" || !(meta.preds ?? []).includes("!ramadan")) continue;
      const template = templateById(key);
      if (template) expect(template.without).toContain("ramadan");
    }
  });

  it("keeps lines tagged adult away from a child profile", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 0.999999, noNaN: true }),
        fc.constantFrom<TemplateFamily>("makeUp", "gain", "calm", "comebackShort"),
        (roll, family) => {
          const type = NOTIFICATION_TEMPLATES.find((template) => template.family === family)!.type;
          const vars: TemplateVars = {
            step: "pages:1",
            makeUpStep: "pages:2",
            zayt: 1,
            awake: 1,
            streakShown: 1,
            days: 5,
            cutoff: "dhuhr",
            lossWords: 1,
            restart: 1,
          };
          const chosen = chooseTemplate({ type, family, at: NOW, vars, history: [], random: () => roll });
          if (chosen) expect(chosen.needs).not.toContain("adult");
        },
      ),
    );
  });
});

describe("premise arcs (D-57)", () => {
  it("drops the borrowed-stopwatch line once Zayt can read the stopwatch (tier 3), and never brings it back", () => {
    expect(ARC_KEYS).toContain("notifTGainZ4");
    const vars: TemplateVars = { ...EVENING };
    const pick = (lifetimeTier: number) =>
      chooseTemplate({
        type: "streak_at_risk",
        family: "gain",
        at: NOW,
        vars: { ...vars, lifetimeTier },
        history: [],
        random: () => 0,
        preferredId: "notifTGainZ4",
      })?.id;
    expect(pick(0)).toBe("notifTGainZ4");
    expect(pick(2)).toBe("notifTGainZ4");
    for (const tier of [3, 4, 8, 12]) expect(pick(tier)).not.toBe("notifTGainZ4");
    // Lines outside every arc are always allowed.
    expect(premiseArcAllows("notifTGainZ1", { lifetimeTier: 9 })).toBe(true);
  });

  it("plans the arc stage from the lifetime before the date", () => {
    const history: HabitDay[] = Array.from({ length: 120 }, (_, index) => ({
      localDate: addDays(TODAY, -1 - index),
      status: "done" as DayStatus,
      fullMet: false,
    }));
    const plan = planNotifications({
      now: RIYADH.at(TODAY, 3 * 60),
      clock: RIYADH,
      prefs: DEFAULT_REMINDER_PREFS,
      prayers: () => null,
      isRamadan: () => false,
      isRamadanStart: () => false,
      habit: { days: history, pause: null },
      minimum: { pages: 1, minutes: 5 },
      showZayt: true,
      weekStart: 1,
      backoff: 0,
      delivered: [],
      remindLater: null,
      facts: () => ({}),
      horizonDays: 7,
      preferredTemplates: new Map(
        Array.from({ length: 7 }, (_, offset) => [`streak_at_risk|${addDays(TODAY, offset)}`, "notifTGainZ4"] as const),
      ),
    });
    expect(plan.slots.length).toBeGreaterThan(0);
    for (const slot of plan.slots) {
      expect(slot.vars.lifetimeTier).toBe(3);
      expect(slot.templateId).not.toBe("notifTGainZ4");
    }
  });
});

describe("child eligibility floor per family (8.0)", () => {
  /** 8.0: the grace-stake evening, the streak evening and bedtime are adult families. */
  const ADULT_FAMILIES = new Set(["graceStake", "streakEvening", "bedtime"]);

  it("leaves every family a child can reach at least 4 child-eligible lines and a child-eligible * line", () => {
    // Line pools only: the cheer clauses (8.2.17) complete a cheer and are chosen by the slot's stake.
    const pools = new Set(NOTIFICATION_TEMPLATES.map((template) => template.family as string));
    const families = new Map<string, { lines: [string, CopyMeta][] }>();
    for (const [key, meta] of Object.entries(COPY_META) as [string, CopyMeta][]) {
      if (meta.surface !== "notification" || !pools.has(meta.family)) continue;
      const family = families.get(meta.family) ?? { lines: [] };
      family.lines.push([key, meta]);
      families.set(meta.family, family);
    }
    for (const [name, { lines }] of families) {
      const adult = lines.filter(([, meta]) => meta.adult);
      if (ADULT_FAMILIES.has(name)) {
        expect({ name, allAdult: adult.length === lines.length }).toEqual({ name, allAdult: true });
        continue;
      }
      // A family with no adult line gives a child the same pool as anyone, so only the adult filter
      // can shrink it: wherever it does, at least 4 lines and a `*` line stay.
      if (adult.length === 0) continue;
      const child = lines.filter(([, meta]) => !meta.adult);
      expect({ name, child: child.length >= 4 }).toEqual({ name, child: true });
      const fallbacks = lines.filter(([, meta]) => meta.fallback);
      if (fallbacks.length > 0) {
        expect({ name, childFallback: child.some(([, meta]) => meta.fallback) }).toEqual({ name, childFallback: true });
      }
    }
  });
});

describe("one showing reported twice (3.9)", () => {
  it("counts a delivered reminder and its stored pick at the same instant once", () => {
    const at = NOW.getTime();
    const shown = (key: string, ...daysAgo: number[]): LineUse[] =>
      daysAgo.map((days) => ({ key, at: at - days * DAY }));
    // "a" showed twice in 30 days, each reported twice; "c" showed 3 times; "b" showed last.
    const history = [...shown("a", 5, 5, 20, 20), ...shown("c", 3, 15, 25), ...shown("b", 1)];
    for (const roll of [0, 0.25, 0.5, 0.75, 0.999]) {
      expect(
        selectLine({ candidates: ["a", "b", "c"], keyOf: (line) => line, at: NOW, history, random: () => roll }),
      ).toBe("a");
    }
  });
});

describe("the due page after a line that names its surah (GR1-05, LR-2 and LR-5 fallback)", () => {
  const surahNames = (surah: number, language: "en" | "ar") =>
    surah === 67 ? (language === "ar" ? "سورة الملك" : "Surah al-Mulk") : null;
  const vars = { surah: 67, page: 562, pageCount: 3, awake: 1 } as const;

  it("adds the page and the day's count to the wird, make-up and evening lines that name the surah", () => {
    expect(renderNotification({ type: "wird_reminder", templateId: "notifTWirdP2", vars }, "en", surahNames).body).toBe(
      "Surah al-Mulk is first in today's review. From page 562, 3 pages in all.",
    );
    expect(renderNotification({ type: "wird_reminder", templateId: "notifTWirdP2", vars }, "ar", surahNames).body).toBe(
      "أول مراجعة اليوم: سورة الملك. من صفحة ٥٦٢، والمجموع ٣ صفحات.",
    );
    expect(
      renderNotification(
        { type: "streak_at_risk", templateId: "notifTEveP2c", vars: { ...vars, pageCount: 1 } },
        "en",
        surahNames,
      ).body,
    ).toBe("Surah al-Mulk is first in tonight's review. Page 562.");
    expect(
      renderNotification(
        { type: "makeup_window", templateId: "notifTMakeUpZ3", vars: { ...vars, cutoff: "12:00", zayt: 1 } },
        "en",
        surahNames,
      ).body,
    ).toMatch(/ From page 562, 3 pages in all\.$/);
  });

  it("leaves lines without the surah, other types and slots without a page as they were", () => {
    expect(
      renderNotification(
        { type: "wird_reminder", templateId: "notifTWirdP1", vars: { ...vars, step: "p:1" } },
        "en",
        surahNames,
      ).body,
    ).not.toMatch(/page 562/);
    expect(
      renderNotification(
        { type: "wird_reminder", templateId: "notifTWirdP2", vars: { surah: 67, awake: 1 } },
        "en",
        surahNames,
      ).body,
    ).toBe("Surah al-Mulk is first in today's review.");
    expect(
      renderNotification({ type: "comeback", templateId: "notifTBackSP3", vars }, "en", surahNames).body,
    ).not.toMatch(/page 562/);
  });

  it("plans page and count only with the surah of that page", () => {
    const base: PlannerInput = {
      now: RIYADH.at(TODAY, 3 * 60),
      clock: RIYADH,
      prefs: DEFAULT_REMINDER_PREFS,
      prayers: () => null,
      isRamadan: () => false,
      isRamadanStart: () => false,
      habit: { days: [], pause: null },
      minimum: { pages: 1, minutes: 5 },
      showZayt: true,
      weekStart: 1,
      backoff: 0,
      delivered: [],
      remindLater: null,
      facts: () => ({ surah: 67, page: 562, pages: 3 }),
      salt: "install-a",
    };
    const plan = planNotifications(base);
    const named = plan.slots.filter((slot) => slot.vars.surah === 67);
    expect(named.length).toBeGreaterThan(0);
    for (const slot of named) expect(slot.vars).toMatchObject({ page: 562, pageCount: 3 });
    const bare = planNotifications({ ...base, facts: () => ({ surah: 67 }) });
    for (const slot of bare.slots) expect(slot.vars.page).toBeUndefined();
  });
});

describe("the morning pool floor (8.0 pool floors, GR1-05)", () => {
  it("gives a new user with the streak hidden at least 15 Zayt morning lines", () => {
    // What every morning slot can prove for someone with no history, no surah due, no prayer anchor
    // and Show streak off: Zayt talking, the step, the morning, awake, a plan and an adult profile.
    const known = new Set(["zayt", "step", "am", "awake", "hasPlan", "adult", "lifetimeTier"]);
    const pool = NOTIFICATION_TEMPLATES.filter(
      (template) =>
        template.type === "wird_reminder" &&
        template.family === "wird" &&
        template.zayt &&
        template.needs.every((name) => known.has(name)) &&
        premiseArcAllows(template.key, { lifetimeTier: 0 }),
    );
    expect(pool.length).toBeGreaterThanOrEqual(15);
    // A child sees the same lines unless a line is adult-only.
    expect(pool.filter((template) => !template.needs.includes("adult")).length).toBeGreaterThanOrEqual(15);
  });
});
