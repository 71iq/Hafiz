import fs from "node:fs";
import path from "node:path";
import type { RealDeadline } from "@/lib/engagement/deadline";
import type { MonthGoal } from "@/lib/engagement/month";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { PAGE_UNITS } from "@/lib/habit/minimum";
import type { HabitDay } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";
import {
  formatWidgetDate,
  joinSentences,
  WIDGET_LINE_MAX,
  WIDGET_NOTE_MAX,
  WIDGET_POSE_SETS,
  widgetLevel,
  widgetPose,
  widgetVariant,
  widgetWeek,
} from "@/lib/widget/copy";
import {
  buildPageWidgetTimeline,
  PAGE_WIDGET_DETAIL_MAX,
  PAGE_WIDGET_TITLE_MAX,
  PAGE_WIDGET_VERSION,
  serializePageWidgetTimeline,
  type PageWidgetEntry,
  type PageWidgetFacts,
  type PageWidgetTimeline,
} from "@/lib/widget/page";
import { WIDGET_PALETTES } from "@/lib/widget/palette";
import { WidgetTimelineError } from "@/lib/widget/schema";
import { buildWidgetTimeline, widgetSittingPrayer, type WidgetBuildInput } from "@/lib/widget/timeline";
import {
  WIDGET_FLAMES,
  WIDGET_LEVELS,
  WIDGET_LINE_TAPS,
  WIDGET_MAX_TIER,
  WIDGET_POSES,
  WIDGET_SCENES,
  WIDGET_STATES,
  WIDGET_TAPS,
  type WidgetEntry,
  type WidgetState,
  type WidgetTimeline,
} from "@/lib/widget/types";
import {
  at,
  CLOCK,
  D,
  days,
  entryAt,
  entryTexts,
  pagePlan,
  prayerTimes,
  widgetInput,
  type WidgetOptions,
} from "../jest/widget-input";

const done = (from: LocalDate, to: LocalDate) => days("done", from, to);
const day = (localDate: LocalDate, status: HabitDay["status"]): HabitDay => ({ localDate, status, fullMet: false });

describe("widget states, copy, levels, poses, and week row (engagement 4.2-4.7, 8.7)", () => {
  const SCENARIOS: Record<WidgetState, WidgetOptions> = {
    begin: { days: [], plan: pagePlan(D, 3) },
    fresh_start: { days: done("2026-11-01", "2026-11-15") },
    open_day: { days: done("2026-11-11", "2026-11-22") },
    open_evening: { days: done("2026-09-01", "2026-11-22"), now: at(D, 21, 30) },
    rest: { days: done("2026-09-01", "2026-11-22"), now: at(D, 23, 30) },
    make_up: { days: done("2026-11-11", "2026-11-21") },
    earn_back_open: { days: done("2026-11-08", "2026-11-19"), now: at(D, 13) },
    earn_back_done: { days: [...done("2026-11-08", "2026-11-19"), day(D, "done")], now: at(D, 13) },
    done: { days: done("2026-11-11", D) },
    welcome: { days: [...done("2026-11-01", "2026-11-10"), day(D, "done")] },
    safe: { days: done("2026-11-11", D), plan: pagePlan(D, 3) },
    milestone: { days: done("2026-11-17", D) },
    day_off: { days: [...done("2026-11-11", "2026-11-22"), day(D, "excused")] },
  };

  function entryFor(state: WidgetState, options: WidgetOptions = {}): WidgetEntry {
    const scenario = { ...SCENARIOS[state], ...options };
    return entryAt(buildWidgetTimeline(widgetInput(scenario)), scenario.now ?? at(D, 9));
  }

  function* everyEntry(extra: WidgetOptions = {}) {
    for (const language of ["en", "ar"] as const) {
      for (const showNumbers of [true, false]) {
        for (const showStreak of [true, false]) {
          for (const state of WIDGET_STATES) {
            const timeline = buildWidgetTimeline(
              widgetInput({ ...SCENARIOS[state], language, showNumbers, showStreak, ...extra }),
            );
            for (const entry of timeline.entries) yield { language, showNumbers, showStreak, state, entry };
          }
        }
      }
    }
  }

  it("reaches every state with expected sky/pose/flame/tap, fresh-start gap, counts, day_off, and make_up", () => {
    const expected: Record<WidgetState, [string, keyof typeof WIDGET_POSE_SETS, string, string]> = {
      begin: ["morning", "calm", "unlit", "wird"],
      fresh_start: ["morning", "welcome", "unlit", "home"],
      open_day: ["morning", "calm", "unlit", "wird"],
      open_evening: ["dusk", "eager", "glow", "wird"],
      rest: ["midnight", "rest", "unlit", "wird"],
      make_up: ["dawn", "calm", "unlit", "wird"],
      earn_back_open: ["day", "calm", "unlit", "wird"],
      earn_back_done: ["radiant", "done", "lit", "wird"],
      done: ["radiant", "done", "lit", "wird"],
      welcome: ["sunrise", "welcome", "lit", "wird"],
      safe: ["radiant", "done", "lit", "wird"],
      milestone: ["milestone", "milestone", "lit", "wird"],
      day_off: ["calm", "dayOff", "outline", "home"],
    };
    for (const state of WIDGET_STATES) {
      const entry = entryFor(state);
      const [scene, set, flame, tap] = expected[state];
      expect([state, entry.state, entry.scene, (WIDGET_POSE_SETS[set] as readonly string[]).includes(entry.pose!), entry.flame, entry.tap]).toEqual([
        state,
        state,
        scene,
        true,
        flame,
        tap,
      ]);
    }

    const away = entryFor("fresh_start");
    expect(away).toMatchObject({ state: "fresh_start", tap: "home" });
    expect(away.contentDescription.endsWith(`${strings.en["w.a11y.home"]}.`)).toBe(true);
    expect(entryFor("fresh_start", { days: done(addDays(D, -6), addDays(D, -5)), now: at(D, 14) })).toMatchObject({
      state: "fresh_start",
      tap: "wird",
    });
    expect(entryFor("fresh_start", { elsewhere: true })).toMatchObject({ state: "fresh_start", tap: "wird" });

    for (const state of ["begin", "fresh_start", "earn_back_open"] as const) {
      const en = entryFor(state);
      const ar = entryFor(state, { language: "ar" });
      expect(en.count).toBe("0");
      expect(en.contentDescription).toContain("Streak: 0 days");
      expect(ar.count).toBe("٠");
      expect(ar.contentDescription).toContain("السلسلة: ٠ يوم");
    }
    expect(entryFor("earn_back_done").count).toBe("1");
    expect(entryFor("earn_back_done", { language: "ar" }).count).toBe("١");

    const paused = entryFor("day_off", {
      days: [...done("2026-11-11", "2026-11-22"), day(D, "paused")],
      pause: { start: D, end: addDays(D, 2) },
    });
    for (const entry of [entryFor("day_off"), paused]) {
      expect(entry).toMatchObject({ state: "day_off", line: strings.en["w.dayoff"], scene: "calm", flame: "outline" });
    }

    const makeUpLit = entryFor("make_up", { days: [...done("2026-11-11", "2026-11-21"), day(D, "done")] });
    expect([makeUpLit.state, makeUpLit.flame, makeUpLit.week[6].mark]).toEqual(["make_up", "lit", "lit"]);
  });

  it("enforces length bounds, excuse/placeholder/digit hygiene, Show numbers off, spoken line, and informative open lines", () => {
    const extreme: WidgetOptions = {
      prayers: (date) => ({ ...prayerTimes(date), dhuhr: CLOCK.at(date, 12 * 60 + 59) }),
      minimum: { pages: 0.25, minutes: 5 },
    };
    const problems: string[] = [];
    const counted = new Set<WidgetState>(["open_evening", "make_up", "done", "earn_back_open"]);
    for (const state of WIDGET_STATES) {
      const scenario = SCENARIOS[state];
      const first = scenario.days?.[0]?.localDate;
      const long =
        first && counted.has(state)
          ? [...done(addDays(first, -9_999), addDays(first, -1)), ...scenario.days!]
          : scenario.days;
      for (const language of ["en", "ar"] as const) {
        for (const entry of buildWidgetTimeline(widgetInput({ ...scenario, ...extreme, days: long, language })).entries) {
          const where = `${language} ${entry.state} ${entry.line}`;
          if ((entry.line ?? "").length > WIDGET_LINE_MAX) problems.push(`line too long: ${where}`);
          if ((entry.note ?? "").length > WIDGET_NOTE_MAX) problems.push(`note too long: ${where}`);
          if (entry.contentDescription.length > 400 || (entry.count ?? "").length > 12) {
            problems.push(`a11y/count too long: ${where}`);
          }
        }
      }
    }

    const informative = /[0-9٠-٩]|page|minute|midnight|صفح|دقي|منتصف/;
    const openStates = new Set<WidgetState>(["begin", "fresh_start", "open_day", "open_evening", "rest", "make_up"]);
    const excuseRe = /excus|عذر|معذور|illness|travel|menstruation|مرض|سفر|حيض/i;
    for (const { language, showNumbers, state, entry } of everyEntry({ plan: pagePlan(D, 37) })) {
      const wrongDigitRe = language === "ar" ? /[0-9]/ : /[٠-٩]/;
      const texts = entryTexts(entry);
      for (const text of texts) {
        if (excuseRe.test(text)) problems.push(`excuse leak: ${language} ${state}: ${text}`);
        if (text.includes("{{")) problems.push(`placeholder leak: ${language} ${state}: ${text}`);
        if (wrongDigitRe.test(text)) problems.push(`wrong digits: ${language} ${state}: ${text}`);
      }
      if (entry.line !== null && entry.contentDescription.split(entry.line).length - 1 !== 1) {
        problems.push(`spoken line count != 1: ${language} ${state}`);
      }
      if (!showNumbers) {
        if (entry.count !== null) problems.push(`count shown when showNumbers=false: ${language} ${state}`);
        if (!entry.state.startsWith("earn_back")) {
          for (const text of texts) {
            if (/[0-9٠-٩]/.test(text)) problems.push(`digits when showNumbers=false: ${language} ${state}: ${text}`);
          }
        }
      } else if (openStates.has(entry.state) && entry.line !== null && !informative.test(entry.line)) {
        problems.push(`uninformative open line (zayt=true): ${language} ${state}: ${entry.line}`);
      }
    }
    for (const language of ["en", "ar"] as const) {
      for (const showStreak of [true, false]) {
        for (const state of WIDGET_STATES) {
          for (const entry of buildWidgetTimeline(
            widgetInput({ ...SCENARIOS[state], language, showNumbers: true, showStreak, showZayt: false }),
          ).entries) {
            if (openStates.has(entry.state) && entry.line !== null && !informative.test(entry.line)) {
              problems.push(`uninformative open line (zayt=false): ${language} ${state}: ${entry.line}`);
            }
          }
        }
      }
    }
    expect(problems).toEqual([]);
    const stake = entryFor("open_evening");
    expect(stake.level).toBe("eager");
    expect(["Save grace · 1\u00a0page", "Keep a grace day · 1\u00a0page"]).toContain(stake.line);
  });

  it("handles Show streak off, milestones, month ring/goal, prayer next sitting, partial progress, memorize step, and full/eve lines", () => {
    const fresh = entryFor("fresh_start", { showStreak: false });
    expect(fresh.count).toBe("15");
    expect(fresh.contentDescription).toContain("15 wird days so far");
    expect(fresh.contentDescription).not.toMatch(/streak/i);
    const noStreak = entryFor("open_evening", { showStreak: false });
    expect(noStreak.count).toBe("83");
    expect(noStreak.contentDescription).toContain("83 wird days so far");
    expect(noStreak.contentDescription).not.toMatch(/Streak/);
    expect(["calm", "steady"]).toContain(noStreak.level);
    for (const key of Object.keys(strings.en).filter((k) => /^w\.(graceStake|eager|antsy)/.test(k))) {
      expect(noStreak.line).not.toBe(strings.en[key as keyof typeof strings.en]);
    }

    const nearMilestone = buildWidgetTimeline(widgetInput({ days: done("2026-11-11", "2026-11-22"), now: at(D, 15) }));
    expect(entryAt(nearMilestone, at(D, 21)).line).toBe("2\u00a0days to 14\u00a0days");
    expect(entryAt(nearMilestone, at(D, 21)).lineKey).toBe(true);
    expect(entryAt(nearMilestone, at(D, 19)).line).not.toMatch(/to 14/);

    const close = { stillPossible: true, met: false, need: 3, count: 21, target: 24 } as unknown as MonthGoal;
    const monthOpts: WidgetOptions = { days: done("2026-11-03", "2026-11-22"), now: at(D, 15), monthGoal: () => close };
    const monthTl = buildWidgetTimeline(widgetInput(monthOpts));
    expect(entryAt(monthTl, at(D, 21)).line).toBe("3\u00a0wird days to fill the ring");
    expect(entryAt(monthTl, at(D, 21)).lineKey).toBe(true);
    expect(entryAt(monthTl, at(D, 19)).line).not.toMatch(/ring/);
    expect(entryAt(buildWidgetTimeline(widgetInput({ ...monthOpts, language: "ar" })), at(D, 21)).line).toBe("يبقى ٣\u00a0أيام للدائرة");
    expect(entryAt(buildWidgetTimeline(widgetInput({ ...monthOpts, showNumbers: false })), at(D, 21)).line).not.toMatch(/ring/);

    const filled = { planned: 30, stillPossible: true, met: true, need: 0, count: 24, target: 24 } as unknown as MonthGoal;
    const doneDays = done("2026-11-03", D);
    expect(entryFor("done", { days: doneDays, monthGoal: () => filled }).line).toBe("Month goal met!");
    expect(entryFor("done", { days: doneDays, monthGoal: () => filled, language: "ar" }).line).toBe("تحقّق هدف الشهر!");
    expect(entryFor("done", { days: doneDays, monthGoal: () => ({ ...filled, count: 25 }) as MonthGoal }).line).not.toBe(
      "Month goal met!",
    );
    expect(entryFor("done", { days: doneDays, monthGoal: () => filled }).pose).toBe("milestone");
    expect(entryFor("done", { days: doneDays, monthGoal: () => ({ ...filled, count: 25 }) as MonthGoal }).pose).not.toBe("milestone");

    const goal = (extra: Partial<MonthGoal>) =>
      ({ planned: 30, stillPossible: true, met: false, need: 6, count: 18, target: 24, ...extra }) as unknown as MonthGoal;
    const ringOpen = entryFor("open_day", { monthGoal: () => goal({}) });
    expect(ringOpen.month).toEqual({ label: "This month: 18 of 24", short: "18 of 24", percent: 75 });
    expect(ringOpen.contentDescription).toContain("This month: 18 of 24.");
    expect(entryFor("open_day", { monthGoal: () => goal({}), language: "ar" }).month).toEqual({
      label: "هذا الشهر: ١٨ من ٢٤",
      short: "١٨ من ٢٤",
      percent: 75,
    });
    expect(entryFor("done", { days: doneDays, monthGoal: () => goal({ met: true, need: 0, count: 24 }) }).month?.percent).toBe(100);
    expect(entryFor("open_day", { monthGoal: () => goal({ stillPossible: false }) }).month).toBeNull();
    expect(entryFor("open_day", { monthGoal: () => goal({}), showNumbers: false }).month).toBeNull();
    expect(entryFor("open_day").month).toBeNull();
    expect(entryFor("open_day", { monthGoal: () => goal({ count: 239, target: 240 }) }).month?.percent).toBe(99);

    const prayerOpts: WidgetOptions = { ...SCENARIOS.done, prayers: prayerTimes, anchor: { kind: "prayer", prayer: "fajr", offsetMinutes: 20 } };
    expect(entryFor("done", prayerOpts).note).toBe("Next: tomorrow after Fajr");
    expect(entryFor("done", { ...prayerOpts, language: "ar" }).note).toBe("التالي: غدًا بعد الفجر");
    expect(entryFor("done").note).not.toMatch(/Next/);

    const partialBase: WidgetOptions = { ...SCENARIOS.open_day, minimum: { pages: 2, minutes: 10 } };
    expect(entryFor("open_day", { ...partialBase, plan: { ...pagePlan(D, 5), tally: null } }).line).toMatch(/2\u00a0pages/);
    const partial = entryFor("open_day", {
      ...partialBase,
      plan: { ...pagePlan(D, 5), tally: { pageUnits: PAGE_UNITS, countedMs: 0, memorizeStep: false } },
    });
    expect(partial.line).toBe("Left today: 1\u00a0page");
    expect(partial.lineKey).toBe(true);
    expect(partial.contentDescription).toContain("Left today: 1\u00a0page");
    expect(
      entryFor("open_day", {
        ...partialBase,
        language: "ar",
        showZayt: false,
        plan: { ...pagePlan(D, 5), tally: { pageUnits: PAGE_UNITS, countedMs: 0, memorizeStep: false } },
      }).line,
    ).toBe("بقي اليوم: صفحة واحدة");
    expect(
      entryFor("open_day", {
        ...partialBase,
        plan: { ...pagePlan(addDays(D, -1), 5), tally: { pageUnits: PAGE_UNITS, countedMs: 0, memorizeStep: false } },
      }).line,
    ).toMatch(/2\u00a0pages/);

    const stepSource = {
      todayStep: {
        key: "memorize" as const,
        step: { unit: "newLines" as const, lines: 7 },
        fullStep: null,
        lighterStep: { unit: "pages" as const, pages: 0.5 },
        surah: null,
      },
      plan: { method: "standard", unit: "page", newPerDay: 0.5, studyDays: [0, 1, 2, 3, 4, 5, 6] },
      hasMemorized: false,
    } as const;
    // The longest steps must still fit alongside the right stake in the last hour.
    const atRisk = [
      ...done("2026-11-10", "2026-11-19"),
      ...days("grace", "2026-11-20", "2026-11-21"),
      ...done("2026-11-22", "2026-11-22"),
    ];
    for (const history of [SCENARIOS.open_evening.days, atRisk]) {
      const late = { days: history, now: at(D, 22, 30) };
      const remainder = entryFor("open_evening", {
        ...late,
        plan: { ...pagePlan(), tally: { pageUnits: 6, countedMs: 0, memorizeStep: false } },
      });
      const stake = history === atRisk ? /streak/i : /grace/i;
      expect(remainder.line).toMatch(stake);
      expect(remainder.line).toMatch(/less than a page/);
      const lines = entryFor("open_evening", {
        ...late,
        stepSource: {
          ...stepSource,
          todayStep: { ...stepSource.todayStep, step: { unit: "newLines", lines: 15 } },
        },
      });
      expect(lines.line).toMatch(stake);
      expect(lines.line).toContain("15\u00a0new lines");
    }
    for (const language of ["en", "ar"] as const) {
      const opts: WidgetOptions = { days: [], plan: pagePlan(D, 0), showZayt: false, language, stepSource };
      const tl = buildWidgetTimeline(widgetInput(opts));
      expect(entryAt(tl, at(D, 9)).line).toMatch(language === "en" ? /7\u00a0new lines/ : /٧\u00a0أسطر جديدة/);
      expect(entryAt(tl, at(D, 9)).line).not.toMatch(/page|صفح/);
      const partialMem = entryAt(
        buildWidgetTimeline(
          widgetInput({ ...opts, plan: { ...pagePlan(D, 0), tally: { pageUnits: PAGE_UNITS / 2, countedMs: 0, memorizeStep: false } } }),
        ),
        at(D, 9),
      );
      expect(partialMem.line).toMatch(language === "en" ? /7\u00a0new lines/ : /٧\u00a0أسطر جديدة/);
      expect(tl.entries.find((e) => e.startsAt >= at(addDays(D, 1), 9).getTime())?.line ?? "").not.toMatch(/page|صفح/);
    }
    expect(entryFor("begin", { showZayt: false }).line).toMatch(/1\u00a0page/);

    expect(
      entryFor("done", { days: [...done("2026-11-12", "2026-11-22"), { localDate: D, status: "done", fullMet: true }] }).line,
    ).toBe("Full wird done!");
    expect(entryFor("done", { days: done("2026-11-18", D) }).line).toBe("Tomorrow could be 7\u00a0days");
  });

  it("maps levels, poses, variants, week marks, and date/sentence helpers", () => {
    const dl = (overrides: Partial<RealDeadline>): RealDeadline =>
      ({
        target: "today",
        endsAt: null,
        recoverableUntil: null,
        stake: "streak",
        afterDeadline: "restart",
        phase: "day",
        eagerStartsAt: new Date(0),
        escalation: "steady",
        lossWords: false,
        graceStakeWords: false,
        bedtime: false,
        nightOf: null,
        namesToday: true,
        ...overrides,
      }) as RealDeadline;
    expect(widgetLevel("open_day", dl({ phase: "morning" }), false)).toBe("calm");
    expect(widgetLevel("open_day", dl({ phase: "evening" }), false)).toBe("steady");
    expect(widgetLevel("open_day", dl({ phase: "eager", escalation: "eager" }), false)).toBe("eager");
    expect(widgetLevel("open_day", dl({ phase: "last", escalation: "eager" }), false)).toBe("last");
    expect(widgetLevel("open_day", dl({ phase: "last", escalation: "ready" }), false)).toBe("last");
    expect(widgetLevel("open_day", dl({ phase: "last", escalation: "ready" }), true)).toBe("steady");
    expect(widgetLevel("open_day", dl({ phase: "rest", escalation: "steady" }), false)).toBe("rest");
    expect(widgetLevel("make_up", dl({ phase: "makeupEager", escalation: "eager" }), false)).toBe("eager");
    expect(widgetLevel("make_up", dl({ phase: "makeupEager", escalation: "eager" }), true)).toBe("calm");
    expect(widgetLevel("done", dl({}), false)).toBe("none");

    for (let offset = 0; offset < 60; offset += 1) {
      const date = addDays(D, offset);
      expect(widgetPose("warm", date, "day")).not.toBe(widgetPose("calm", date, "morning"));
      expect(widgetPose("warm", date, "night")).toBe(`${widgetPose("warm", date, "day")}_halo`);
      expect(widgetPose("done", date, "radiant_night")).toBe("shimmer_halo");
      expect(["warm_halo", "open_halo", "glow_halo"]).toContain(widgetPose("warm", date, "night"));
    }
    expect(widgetVariant(D, "calm", 2)).toBe(widgetVariant(D, "calm", 2));
    expect(new Set(Array.from({ length: 14 }, (_, i) => widgetVariant(addDays(D, i), "calm", 2)))).toEqual(new Set([0, 1]));

    const week = widgetWeek(
      [day("2026-11-17", "done"), day("2026-11-18", "grace"), day("2026-11-20", "made_up"), day("2026-11-21", "excused")],
      D,
      false,
      "en",
    );
    expect(week.map((e) => e.mark)).toEqual(["lit", "kept", "empty", "lit", "kept", "empty", "open"]);
    expect(week.map((e) => e.label).join("")).toBe("TWTFSSM");
    expect(widgetWeek([day("2026-11-21", "earned_back")], D, false, "en")[4].mark).toBe("kept");
    expect(widgetWeek([], D, true, "en")[6].mark).toBe("lit");
    expect(widgetWeek([day(D, "excused")], D, true, "en")[6].mark).toBe("kept");
    expect(widgetWeek([], D, false, "ar").map((e) => e.label).join("")).toBe("ثرخجسحن");

    expect(formatWidgetDate("2026-11-25", "en")).toBe("Nov 25");
    expect(formatWidgetDate("2026-11-25", "ar")).toMatch(/^٢٥ /);
    expect(joinSentences(["Hafiz", " Streak: 12 days ", "Done.", null, "", "Note"])).toBe("Hafiz. Streak: 12 days. Done. Note.");
    expect(joinSentences(["Wird time?", "Last hour!", "وقت الوِرد؟"])).toBe("Wird time? Last hour! وقت الوِرد؟");
    expect(joinSentences(["Ready, set...", "Note."])).toBe("Ready, set... Note.");
  });
});

describe("Today's page widget (engagement 4.10, D-24)", () => {
  const PAGE: PageWidgetFacts = { first: { page: 562, surah: "Surah Al-Mulk" }, start: null };
  const PAGE_AR: PageWidgetFacts = { first: { page: 562, surah: "سورة الملك" }, start: null };
  const OPEN = `${strings.en["w.a11y.open"]}.`;
  const HOME = `${strings.en["w.a11y.home"]}.`;

  function build(options: WidgetOptions = {}): { main: WidgetTimeline; page: PageWidgetTimeline | null } {
    const input: WidgetBuildInput = widgetInput({ plan: pagePlan(D, 3), page: PAGE, ...options });
    const main = buildWidgetTimeline(input);
    const page = buildPageWidgetTimeline(main, {
      clock: input.clockInput.clock,
      plan: input.plan,
      page: input.page ?? null,
      language: input.language,
      showNumbers: input.showNumbers,
      minimum: input.minimum,
      lighter: input.lighter,
      sittingPrayer: (date) => widgetSittingPrayer(input.clockInput, date),
    });
    return { main, page };
  }
  function rawPageAt(timeline: PageWidgetTimeline, instant: Date): PageWidgetEntry {
    let found: PageWidgetEntry | null = null;
    for (const e of timeline.entries) if (e.startsAt <= instant.getTime()) found = e;
    if (!found || instant.getTime() >= timeline.expiresAt) throw new Error(`No page entry at ${instant.toISOString()}`);
    return found;
  }
  function pageAt(timeline: PageWidgetTimeline, instant: Date): PageWidgetEntry {
    const f = rawPageAt(timeline, instant);
    const plain = (t: string) => t.replace(/\u00a0/g, " ");
    return { ...f, title: plain(f.title), detail: f.detail === null ? null : plain(f.detail), contentDescription: plain(f.contentDescription) };
  }
  const entry = (options: WidgetOptions = {}, instant: Date = options.now ?? at(D, 9)) => pageAt(build(options).page!, instant);

  it("formats open, Arabic, NBSP, later dates, lighter week, ayah plan, moreDueAt, done/prayer, review-left, beginner, make-up, day-off, and neutral states", () => {
    const open = entry({ days: done("2026-11-11", "2026-11-22") });
    expect(open).toMatchObject({ title: "Surah Al-Mulk, page 562", detail: "Today: 3 pages, minimum 1 page", tap: "wird" });
    expect(open.contentDescription).toBe(`Surah Al-Mulk, page 562. Today: 3 pages, minimum 1 page. ${OPEN}`);
    expect(rawPageAt(build({ days: done("2026-11-11", "2026-11-22") }).page!, at(D, 9))).toMatchObject({
      title: "Surah Al-Mulk, page\u00a0562",
      detail: "Today: 3\u00a0pages, minimum 1\u00a0page",
    });
    expect(rawPageAt(build({ days: done("2026-11-11", "2026-11-22"), language: "ar", page: PAGE_AR }).page!, at(D, 9)).title).toBe(
      "سورة الملك، صفحة\u00a0٥٦٢",
    );
    const arOpen = entry({ days: done("2026-11-11", "2026-11-22"), language: "ar", page: PAGE_AR });
    expect(arOpen.title).toBe("سورة الملك، صفحة ٥٦٢");
    expect(arOpen.detail).toBe("اليوم ٣ صفحات، والحد الأدنى صفحة واحدة");
    expect(arOpen.contentDescription.endsWith(`${strings.ar["w.a11y.open"]}.`)).toBe(true);

    const later = new Map([
      [addDays(D, 1), { page: 3, surah: "Surah Al-Baqarah", pages: 4 }],
      [addDays(D, 2), { page: 40, surah: "Surah Al-Baqarah", pages: 1 }],
    ]);
    const withLater = build({ days: done("2026-11-11", D), plan: { ...pagePlan(D, 0), reviewLeft: false }, page: { ...PAGE, later } }).page!;
    expect(pageAt(withLater, at(D, 20))).toMatchObject({ title: "Done today", detail: "Tomorrow: Surah Al-Baqarah, page 3", tap: "home" });
    expect(pageAt(withLater, at(addDays(D, 1), 9))).toMatchObject({
      title: "Surah Al-Baqarah, page 3",
      detail: "Today: 4 pages, minimum 1 page",
      tap: "wird",
    });
    expect(pageAt(withLater, at(addDays(D, 2), 9))).toMatchObject({ title: "Surah Al-Baqarah, page 40" });
    expect(pageAt(withLater, at(addDays(D, 3), 9))).toMatchObject({ title: "Your review is ready" });
    const ayahLater = build({ days: done("2026-11-11", D), plan: { ...pagePlan(D, 0), plan: "ayah", reviewLeft: false }, page: { ...PAGE, later } }).page!;
    expect(pageAt(ayahLater, at(addDays(D, 1), 9)).title).toBe("Your review is ready");

    const plainDone = build({ days: done("2026-11-11", D), plan: { ...pagePlan(D, 0), reviewLeft: false } }).page!;
    expect(pageAt(plainDone, at(addDays(D, 1), 9))).toMatchObject({ title: "Your review is ready", detail: "Minimum: 1 page", tap: "wird" });
    for (const item of plainDone.entries.filter((e) => CLOCK.dateOf(new Date(e.startsAt)) !== D)) expect(item.title).not.toMatch(/page \d/);

    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: D, previous: { pages: 1, minutes: 5 } };
    expect(
      pageAt(build({ days: done("2026-11-11", D), plan: { ...pagePlan(D, 0), reviewLeft: false }, minimum: { pages: 1, minutes: 5 }, lighter }).page!, at(addDays(D, 1), 9)),
    ).toMatchObject({ title: "Your review is ready", detail: "Minimum: 1 page" });
    expect(pageAt(build({ days: done("2026-11-11", "2026-11-22"), minimum: { pages: 1, minutes: 5 }, lighter }).page!, at(D, 9)).detail).toBe(
      "Today: 3 pages, minimum half a page",
    );

    expect(entry({ days: done("2026-11-11", "2026-11-22"), plan: { ...pagePlan(D, 0), plan: "ayah" }, page: null })).toMatchObject({
      title: "Your review is ready",
      detail: "Minimum: 5 minutes",
      tap: "wird",
    });

    const moreDue = build({ days: done("2026-11-11", "2026-11-22"), plan: { ...pagePlan(D, 3), moreDueAt: at(D, 15) } }).page!;
    expect(pageAt(moreDue, at(D, 9)).title).toBe("Surah Al-Mulk, page 562");
    expect(pageAt(moreDue, at(D, 15)).title).toBe("Your review is ready");

    const doneOpts: WidgetOptions = { days: done("2026-11-11", D), plan: { ...pagePlan(D, 0), reviewLeft: false } };
    expect(entry(doneOpts)).toMatchObject({ title: "Done today", detail: null, tap: "home" });
    expect(entry(doneOpts).contentDescription).toBe(`Done today. ${HOME}`);
    const prayerOpts: WidgetOptions = { ...doneOpts, prayers: prayerTimes, anchor: { kind: "prayer", prayer: "fajr", offsetMinutes: 20 } };
    expect(entry(prayerOpts)).toMatchObject({ title: "Done today", detail: "Next: tomorrow after Fajr" });
    expect(entry({ ...prayerOpts, language: "ar" })).toMatchObject({ title: "تمّ وِرد اليوم", detail: "التالي: غدًا بعد الفجر" });

    expect(entry({ days: done("2026-11-11", D), plan: pagePlan(D, 3) })).toMatchObject({
      title: "Surah Al-Mulk, page 562",
      detail: "Today counts. Review left",
      tap: "wird",
    });

    const start: PageWidgetFacts = { first: null, start: { surah: "Surah An-Nas", newLines: 3 } };
    expect(entry({ days: [], plan: pagePlan(D, 0), page: start })).toMatchObject({
      title: "Your first lines: Surah An-Nas",
      detail: "3 new lines",
      tap: "wird",
    });
    expect(entry({ days: [], plan: pagePlan(D, 0), page: start, showNumbers: false }).detail).toBeNull();

    const day2Start: WidgetOptions = { days: done("2026-11-22", "2026-11-22"), plan: pagePlan(D, 0), page: start };
    expect(entryAt(build(day2Start).main, at(D, 9)).state).toBe("open_day");
    expect(entry(day2Start)).toMatchObject({ title: "Your first lines: Surah An-Nas", detail: "3 new lines", tap: "wird" });
    const day2Page = build(day2Start).page!;
    expect(pageAt(day2Page, at(D, 21, 30)).title).toBe("Your first lines: Surah An-Nas");
    for (const item of day2Page.entries) expect(item.title).not.toBe("Your review is ready");
    const keptStart = { ...day2Start, days: done("2026-11-22", D), plan: { ...pagePlan(D, 0), reviewLeft: true } };
    expect(entry(keptStart)).toMatchObject({ title: "Your first lines: Surah An-Nas", detail: "Today counts. Review left" });
    expect(pageAt(build(keptStart).page!, at(addDays(D, 1), 9))).toMatchObject({
      title: "Your first lines: Surah An-Nas",
      detail: null,
      tap: "wird",
    });
    expect(entry({ ...day2Start, language: "ar", page: { first: null, start: { surah: "سورة الناس", newLines: 3 } } }).title).not.toBe(
      strings.ar["wp.ayah"],
    );

    const specialCases: Record<"milestone" | "welcome" | "earn_back_done", WidgetOptions> = {
      milestone: { days: done("2026-11-17", D) },
      welcome: { days: [...done("2026-11-01", "2026-11-10"), day(D, "done")] },
      earn_back_done: { days: [...done("2026-11-08", "2026-11-19"), day(D, "done")], now: at(D, 13) },
    };
    for (const [state, base] of Object.entries(specialCases)) {
      const instant = base.now ?? at(D, 9);
      const left = { ...base, plan: pagePlan(D, 2) };
      expect(entryAt(build(left).main, instant).state).toBe(state);
      expect(entry(left, instant)).toMatchObject({ title: "Surah Al-Mulk, page 562", detail: "Today counts. Review left", tap: "wird" });
      expect(entry({ ...base, plan: { ...pagePlan(D, 0), reviewLeft: false } }, instant)).toMatchObject({ title: "Done today", tap: "home" });
    }
    const laterDue = { ...specialCases.milestone, plan: { ...pagePlan(D, 0), reviewLeft: false, moreDueAt: at(D, 15) } };
    expect(entry(laterDue, at(D, 9)).title).toBe("Done today");
    expect(entry(laterDue, at(D, 16))).toMatchObject({ title: "Your review is ready", detail: "Today counts. Review left" });

    const makeUp = entry({ days: done("2026-11-11", "2026-11-21") });
    expect(makeUp).toMatchObject({ title: "Surah Al-Mulk, page 562", detail: "Yesterday still counts", tap: "wird" });
    expect(makeUp.contentDescription.endsWith(HOME)).toBe(true);
    expect(entry({ days: [...done("2026-11-11", "2026-11-22"), day(D, "excused")] })).toMatchObject({
      title: "Surah Al-Mulk, page 562",
      detail: null,
      tap: "home",
    });
    expect(entry({ days: done("2026-11-11", "2026-11-22"), showNumbers: false })).toMatchObject({
      title: "Surah Al-Mulk, page 562",
      detail: null,
    });
    expect(build({ plan: { ...pagePlan(D, 0), plan: "none" } }).page).toBeNull();

    const urgent = /midnight|tonight|hurry|left today|streak|\d+ (hours|days)/i;
    for (const opts of [
      { days: done("2026-09-01", "2026-11-22"), now: at(D, 21, 30) },
      { days: done("2026-09-01", "2026-11-22"), now: at(D, 23, 30) },
      { days: done("2026-11-08", "2026-11-19"), now: at(D, 13) },
    ] satisfies WidgetOptions[]) {
      for (const item of build(opts).page!.entries) {
        expect([item.title, urgent.test(item.title)]).toEqual([item.title, false]);
        expect([item.detail, urgent.test(item.detail ?? "")]).toEqual([item.detail, false]);
      }
    }
  });

  it("matches Zayt timeline alignment, fits all 114 surah names in both locales, validates Kotlin contract, and rejects bad payloads", () => {
    for (const language of ["en", "ar"] as const) {
      const { main, page } = build({ days: done("2026-11-11", "2026-11-22"), language, page: language === "ar" ? PAGE_AR : PAGE });
      expect(page!.generatedAt).toBe(main.generatedAt);
      expect(page!.expiresAt).toBe(main.expiresAt);
      expect(page!.entries.length).toBeLessThanOrEqual(main.entries.length);
      const starts = new Set(main.entries.map((i) => i.startsAt));
      for (const item of page!.entries) expect(starts.has(item.startsAt)).toBe(true);
      for (let i = 1; i < page!.entries.length; i += 1) {
        const [a, b] = [page!.entries[i - 1], page!.entries[i]];
        expect([a.title, a.detail, a.tap]).not.toEqual([b.title, b.detail, b.tap]);
      }
      for (const item of main.entries) if (item.state === "done") expect(pageAt(page!, new Date(item.startsAt)).tap).toBe("home");
      expect(page!.direction).toBe(language === "ar" ? "rtl" : "ltr");
      expect(() => serializePageWidgetTimeline(page!)).not.toThrow();
    }

    const { main, page: openPage } = build({ days: done("2026-11-11", "2026-11-22"), now: at(D, 9) });
    expect(entryAt(main, at(D, 9)).tap).toBe(pageAt(openPage!, at(D, 9)).tap);

    const english = (
      JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../assets/data/surah-english-names.json"), "utf8")) as {
        name_english: string;
      }[]
    ).map((r) => `Surah ${r.name_english}`);
    const arabic = (
      JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../assets/data/quran-data.json"), "utf8")) as {
        tables: { surahs: { name_arabic: string }[] };
      }
    ).tables.surahs.map((r) => `سورة ${r.name_arabic}`);
    expect(english).toHaveLength(114);
    expect(english).toContain("Surah The Rivalry in World Increase");
    const minimum = { pages: 20, minutes: 240 };
    for (const [language, names] of [
      ["en", english],
      ["ar", arabic],
    ] as const) {
      const reviewBase = widgetInput({ days: done("2026-11-11", "2026-11-22"), language, minimum, plan: pagePlan(D, 99) });
      const reviewMain = buildWidgetTimeline(reviewBase);
      const startBase = widgetInput({ days: [], language, plan: pagePlan(D, 0) });
      const startMain = buildWidgetTimeline(startBase);
      const pageOpts = (base: WidgetBuildInput, page: PageWidgetFacts) => ({
        clock: base.clockInput.clock,
        plan: base.plan,
        page,
        language: base.language,
        showNumbers: base.showNumbers,
        minimum: base.minimum,
        lighter: base.lighter,
        sittingPrayer: (date: LocalDate) => widgetSittingPrayer(base.clockInput, date),
      });
      for (const surah of names) {
        for (const tl of [
          buildPageWidgetTimeline(reviewMain, pageOpts(reviewBase, { first: { page: 604, surah }, start: null }))!,
          buildPageWidgetTimeline(startMain, pageOpts(startBase, { first: null, start: { surah, newLines: 15 } }))!,
        ]) {
          for (const item of tl.entries) {
            expect([surah, item.title.length <= PAGE_WIDGET_TITLE_MAX]).toEqual([surah, true]);
            expect([surah, (item.detail ?? "").length <= PAGE_WIDGET_DETAIL_MAX]).toEqual([surah, true]);
          }
          expect(() => serializePageWidgetTimeline(tl)).not.toThrow();
        }
      }
    }

    const bad = (change: (copy: Record<string, unknown>) => void) => {
      const copy = JSON.parse(JSON.stringify(openPage!)) as Record<string, unknown>;
      change(copy);
      return () => serializePageWidgetTimeline(copy as unknown as PageWidgetTimeline);
    };
    expect(bad((c) => (c.version = 2))).toThrow(WidgetTimelineError);
    expect(bad((c) => ((c.entries as Record<string, unknown>[])[0].extra = 1))).toThrow(WidgetTimelineError);
    expect(bad((c) => ((c.entries as Record<string, unknown>[])[0].title = "x".repeat(65)))).toThrow(WidgetTimelineError);
    expect(bad((c) => ((c.entries as Record<string, unknown>[])[0].tap = "kahf"))).toThrow(WidgetTimelineError);
    expect(bad((c) => (c.direction = "rtl"))).toThrow(WidgetTimelineError);
    expect(bad((c) => ((c.entries as Record<string, unknown>[])[0].startsAt = openPage!.generatedAt + 1))).toThrow(WidgetTimelineError);

    const kotlin = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/anonymous/hafiz/widget/WidgetTimeline.kt"),
      "utf8",
    );
    expect(kotlin).toContain(`const val VERSION = ${PAGE_WIDGET_VERSION}`);
    expect(kotlin).toContain(`const val TITLE_MAX = ${PAGE_WIDGET_TITLE_MAX}`);
    expect(kotlin).toContain(`const val DETAIL_MAX = ${PAGE_WIDGET_DETAIL_MAX}`);
    expect(kotlin).toMatch(/private val ENTRY_KEYS = setOf\("startsAt", "title", "detail", "contentDescription", "tap"\)/);
    expect(Object.keys(openPage!.entries[0]).sort()).toEqual(["contentDescription", "detail", "startsAt", "tap", "title"]);
  });
});

describe("Android widget resources match lib/widget (spec 5.1, 9.5)", () => {
  const root = path.resolve(__dirname, "../..");
  const res = path.join(root, "android/app/src/main/res");
  const widgetDir = path.join(root, "android/app/src/main/java/com/anonymous/hafiz/widget");
  const readRes = (file: string) => fs.readFileSync(path.join(res, file), "utf8");
  const readKt = (file: string) => fs.readFileSync(path.join(widgetDir, file), "utf8");
  const resources = (file: string, tag: "color" | "string") =>
    new Map([...readRes(file).matchAll(new RegExp(`<${tag} name="([^"]+)"[^>]*>([^<]*)</${tag}>`, "g"))].map((m) => [m[1], m[2]]));
  function attributes(xml: string, tag: string): Map<string, string> {
    const element = new RegExp(`<${tag}\\b([^>]*)>`).exec(xml);
    if (!element) throw new Error(`No <${tag}>`);
    return new Map([...element[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  }

  it("matches palette colors, bilingual strings, scenes/flames/night variants, props, and layouts", () => {
    const light = resources("values/colors.xml", "color");
    const dark = resources("values-night/colors.xml", "color");
    for (const [role, name] of [
      ["surface", "hafiz_widget_surface"],
      ["textPrimary", "hafiz_widget_text_primary"],
      ["textSecondary", "hafiz_widget_text_secondary"],
      ["accent", "hafiz_widget_accent"],
      ["accentText", "hafiz_widget_accent_text"],
    ] as const) {
      expect([name, light.get(name)]).toEqual([name, WIDGET_PALETTES.white[role]]);
      expect([name, dark.get(name)]).toEqual([name, WIDGET_PALETTES.dark[role]]);
    }

    const english = resources("values/strings.xml", "string");
    const arabic = resources("values-ar/strings.xml", "string");
    const widgetNames = (values: Map<string, string>) => [...values.keys()].filter((n) => n.startsWith("hafiz_widget_")).sort();
    expect(widgetNames(arabic)).toEqual(widgetNames(english));
    expect(widgetNames(english)).toEqual(
      expect.arrayContaining([
        "hafiz_widget_small_label",
        "hafiz_widget_medium_label",
        "hafiz_widget_small_description",
        "hafiz_widget_medium_description",
        "hafiz_widget_open_app",
        "hafiz_widget_preview_count",
      ]),
    );
    for (const name of widgetNames(arabic)) expect([name, /[؀-ۿ]/.test(arabic.get(name)!)]).toEqual([name, true]);
    expect(english.get("hafiz_widget_small_label")).toBe("Hafiz streak");
    expect(arabic.get("hafiz_widget_medium_label")).toBe("وِرد حافظ");

    const artKt = readKt("WidgetArt.kt");
    const rendererKt = readKt("WidgetRenderer.kt");
    for (const scene of WIDGET_SCENES) {
      for (const crop of ["sq", "wide"]) {
        const name = `hafiz_widget_scene_${scene}_${crop}`;
        expect([name, fs.existsSync(path.join(res, `drawable-nodpi/${name}.webp`)), artKt.includes(`R.drawable.${name}`)]).toEqual([
          name,
          true,
          true,
        ]);
      }
    }
    for (const layout of artKt.matchAll(/R\.layout\.(hafiz_widget_\w+)/g)) {
      expect([layout[1], fs.existsSync(path.join(res, `layout/${layout[1]}.xml`))]).toEqual([layout[1], true]);
    }
    for (const flame of [...Array.from({ length: WIDGET_MAX_TIER + 1 }, (_, t) => `lit_t${t}`), "unlit", "out"]) {
      const name = `hafiz_widget_flame_${flame}`;
      expect([name, fs.existsSync(path.join(res, `drawable/${name}.xml`)), artKt.includes(`R.drawable.${name}`)]).toEqual([name, true, true]);
    }

    const mapping = /fun nightScene\(scene: String\): String =\s*when \(scene\) \{([\s\S]*?)\n    \}/.exec(artKt)![1];
    const nightOf = (scene: string): string => {
      for (const [, keys, value] of mapping.matchAll(/^\s*(.+?) -> ("\w+"|scene)$/gm)) {
        if (keys.trim() === "else" || [...keys.matchAll(/"(\w+)"/g)].some((m) => m[1] === scene)) {
          return value === "scene" ? scene : value.slice(1, -1);
        }
      }
      throw new Error(`No night scene for ${scene}`);
    };
    const inks = new Map([...artKt.matchAll(/"(\w+)" -> Ink\(color\("#([0-9A-F]{6})"\)/g)].map((m) => [m[1], m[2]] as const));
    const lum = (hex: string) => {
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    for (const scene of WIDGET_SCENES) {
      const night = nightOf(scene);
      expect([scene, (WIDGET_SCENES as readonly string[]).includes(night)]).toEqual([scene, true]);
      expect([scene, night, lum(inks.get(night)!) > 0.5]).toEqual([scene, night, true]);
      if (lum(inks.get(scene) ?? "000000") > 0.5) expect([scene, night]).toEqual([scene, scene]);
    }
    expect(nightOf("radiant")).toBe("radiant_night");
    expect(rendererKt).toContain("views.setColorInt(id, method, tone.day, tone.night)");
    expect(rendererKt).toContain('views.setIcon(id, "setImageIcon"');
    expect(rendererKt).toContain("Resources.getSystem().configuration.uiMode");
    expect(rendererKt).not.toMatch(/WidgetArt\.ink\(entry\.scene\)/);

    const nodpi = fs.readdirSync(path.join(res, "drawable-nodpi"));
    for (const mood of ["wave", "warm", "eager", "ready", "shimmer"]) expect(nodpi).toContain(`zayt_n_${mood}.webp`);
    for (let tier = 1; tier <= 8; tier++) expect(nodpi.filter((n) => n.startsWith(`hafiz_widget_prop_t${tier}_`))).toHaveLength(4);
    const frames = [...readRes("drawable/hafiz_widget_anim_warm_bounce.xml").matchAll(/@drawable\/(hafiz_widget_zayt_\w+)" android:duration="(\d+)"/g)];
    expect(frames.map((m) => m[1])).toEqual(["hafiz_widget_zayt_warm_loop_00", "hafiz_widget_zayt_warm_loop_01"]);
    expect(frames.reduce((s, m) => s + Number(m[2]), 0)).toBe(1800);
    for (const [, name] of frames) expect(nodpi).toContain(`${name}.webp`);

    const propFn = /fun prop\(tier: Int, darkSky: Boolean\)[\s\S]*?\n    }\n/.exec(artKt)![0];
    const branches = [...propFn.matchAll(/^      (\d|else) -> (.*)$/gm)];
    expect(branches.map((m) => m[1])).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "else"]);
    expect(branches[0][2]).toBe("0");
    const growth = ["shelf", "sprig_cup", "second_olive", "grove_window", "woven_rug", "window_star", "lantern_ring", "grove_in_bloom"];
    expect(growth).toHaveLength(WIDGET_MAX_TIER);
    for (const [idx, name] of growth.entries()) {
      const tier = idx + 1;
      const art = `hafiz_widget_prop_t${tier}_${name}`;
      expect([tier, branches[tier][2]]).toEqual([tier, `if (darkSky) R.drawable.${art}_dark else R.drawable.${art}`]);
      for (const file of [art, `${art}_dark`]) expect([file, fs.existsSync(path.join(res, `drawable-nodpi/${file}.webp`))]).toEqual([file, true]);
    }
    const buckets = [...rendererKt.matchAll(/^    ([A-Z_]+)\(R\.layout\.(\w+), R\.layout\.(\w+), R\.layout\.(\w+),([^\n]*)$/gm)];
    const aliases = new Map([...readRes("values/hafiz_widget_layouts.xml").matchAll(/name="(\w+)">@layout\/(\w+)</g)].map((m) => [m[1], m[2]]));
    expect(buckets.length).toBeGreaterThan(10);
    for (const [, bucket, scene, , , rest] of buckets) {
      expect([bucket, scene, readRes(`layout/${aliases.get(scene) ?? scene}.xml`).includes('android:id="@+id/widget_prop"')]).toEqual([
        bucket,
        scene,
        rest.includes("propView = true"),
      ]);
    }
    expect(buckets.filter(([, , , , , rest]) => rest.includes("propView = true") && !rest.includes("propRoom = false")).map((m) => m[1]).sort()).toEqual([
      "TALL",
      "TALL_ROOMY",
      "TILE",
    ]);
    expect(rendererKt).toContain("if (bucket.propView && pose != null) {");
    expect(rendererKt).toContain("val prop = if (zayt != null && bucket.propRoom && sky != null) sky.ink { WidgetArt.prop(entry.tier");
  });

  it("verifies Zayt layout geometry, 3D stills, clips and loops, retired-art absence, and Later/al-Kahf/month wiring", () => {
    const rendererKt = readKt("WidgetRenderer.kt");
    const body = (f: string) => readRes(`layout/${f}.xml`).replace(/^<\?xml[^>]*>\n<!--[\s\S]*?-->/, "");
    const regular = body("hafiz_widget_wide");
    const roomy = body("hafiz_widget_wide_roomy");
    expect(regular).toContain('android:maxWidth="112dp"');
    expect(roomy).toContain('android:maxWidth="165dp"');
    expect(roomy.replace('android:maxWidth="165dp"', 'android:maxWidth="112dp"')).toBe(regular);

    const artLayouts = new Set([...rendererKt.matchAll(/^    [A-Z_]+\(R\.layout\.(hafiz_widget_\w+),[^\n]*art = true/gm)].map((m) => m[1]));
    expect([...artLayouts].sort()).toEqual(
      ["hafiz_widget_compact", "hafiz_widget_short", "hafiz_widget_strip", "hafiz_widget_tile", "hafiz_widget_wide", "hafiz_widget_wide_low", "hafiz_widget_wide_roomy", "hafiz_widget_wide_tall"].sort(),
    );
    expect(readRes("values/dimens.xml")).toMatch(/<dimen name="hafiz_widget_zayt_ground">[1-9]\d*dp<\/dimen>/);
    for (const layout of artLayouts) {
      const xml = readRes(`layout/${layout}.xml`);
      const art = attributes(xml.slice(xml.indexOf('android:id="@+id/widget_art"') - 40), "FrameLayout");
      for (const [name, val] of art) if (name.startsWith("android:layout_margin")) expect([layout, name, val.startsWith("-")]).toEqual([layout, name, false]);
      const frame = attributes(xml.slice(xml.indexOf('android:id="@+id/widget_art"')), "FrameLayout");
      if (layout === "hafiz_widget_wide_tall") expect(frame.get("android:layout_gravity")).toBe("center");
      else {
        expect([layout, art.get("android:layout_marginBottom")]).toEqual([layout, "@dimen/hafiz_widget_zayt_ground"]);
        expect([layout, frame.get("android:layout_gravity")?.split("|").includes("bottom")]).toEqual([layout, true]);
      }
    }

    const tallXml = readRes("layout/hafiz_widget_wide_tall.xml");
    const column = attributes(tallXml.slice(tallXml.indexOf("<!-- The line and the Later time")), "LinearLayout");
    const dp = (v: string | undefined) => Number(/^(\d+)dp$/.exec(v ?? "")?.[1] ?? NaN);
    for (const id of ["widget_line", "widget_later"]) {
      const view = attributes(tallXml.slice(tallXml.indexOf(`android:id="@+id/${id}"`) - 40), "TextView");
      expect([id, dp(column.get("android:paddingStart")) + dp(view.get("android:maxWidth")) <= dp(column.get("android:minWidth"))]).toEqual([id, true]);
    }
    const tallArt = attributes(tallXml.slice(tallXml.indexOf('android:id="@+id/widget_art"') - 40), "FrameLayout");
    expect([tallArt.get("android:layout_width"), tallArt.get("android:layout_weight")]).toEqual(["0dp", "1"]);

    const zaytKt = readKt("WidgetZayt.kt");
    const poses = [...zaytKt.matchAll(/^  [A-Z_]+\(R\.drawable\.(hafiz_(?:widget_)?zayt_\w+), R\.id\.(\w+)\)/gm)];
    const stills = poses.map((m) => m[1]);
    const player = readRes("layout/hafiz_zayt_player.xml");
    expect([...player.matchAll(/android:id="@\+id\/(zayt_layer_\w+)"/g)].map((m) => m[1])).toEqual(poses.map((m) => m[2]));
    const layers = [...player.matchAll(/android:(?:src|indeterminateDrawable)="@drawable\/(\w+)"/g)];
    expect(stills.length).toBeGreaterThan(0);
    expect(layers).toHaveLength(stills.length);
    // The launcher can inflate hidden layers too. Bound the distinct compact frame
    // pixels, independently of WebP file size. The full-size poster is selected separately.
    const playerFrames = new Set<string>();
    const webp = (name: string) => {
      const data = fs.readFileSync(path.join(res, "drawable-nodpi", name + ".webp"));
      expect(data.toString("ascii", 8, 16)).toBe("WEBPVP8X");
      const width = data.readUIntLE(24, 3) + 1;
      const height = data.readUIntLE(27, 3) + 1;
      expect([name, width * 6]).toEqual([name, height * 5]);
      return width * height;
    };
    for (const [idx, [attr, layer]] of layers.entries()) {
      const still = stills[idx];
      expect(webp(still)).toBe(500 * 600);
      const first = still + "_hold";
      if (attr.includes("android:src=")) {
        expect(layer).toBe(first);
        playerFrames.add(layer);
        continue;
      }
      const xml = readRes(`drawable/${layer}.xml`);
      const frames = [...xml.matchAll(/<item android:drawable="@drawable\/(\w+)" android:duration="(\d+)"/g)];
      expect(frames[0][1]).toBe(first);
      expect(frames.length).toBeGreaterThanOrEqual(4);
      for (const [, frame, ms] of frames) {
        playerFrames.add(frame);
        expect(Number(ms)).toBeGreaterThanOrEqual(50);
      }
      const hop = layer === "hafiz_zayt_hop" || layer.startsWith("hafiz_zayt_hop_");
      const once = hop || ["hafiz_zayt_wave", "hafiz_zayt_turn"].includes(layer);
      expect(xml).toContain(`android:oneshot="${once}"`);
      if (once) expect(frames[frames.length - 1][1]).toBe(first);
      if (layer.startsWith("hafiz_zayt_hop_")) {
        expect(frames.some(([, frame]) => frame.startsWith("hafiz_zayt_done_"))).toBe(false);
        expect(frames.filter(([, frame]) => frame === first).length).toBeGreaterThan(2);
      }
      if (layer === "hafiz_zayt_turn" || hop) {
        expect(frames.filter(([, frame]) => frame.endsWith("_blink"))).toHaveLength(2);
        expect(frames.reduce((ms, frame) => ms + Number(frame[2]), 0)).toBeGreaterThanOrEqual(12000);
      }
    }
    expect([...playerFrames].reduce((bytes, name) => bytes + 4 * webp(name), 0)).toBeLessThan(18 * 1024 * 1024);
    for (const size of ["small", "medium"]) {
      expect(readRes(`layout/hafiz_widget_preview_${size}.xml`)).toContain('android:src="@drawable/hafiz_zayt_done"');
      expect(readRes(`drawable/hafiz_widget_preview_${size}.xml`)).toContain('android:drawable="@drawable/hafiz_zayt_done"');
    }

    const forEntry = /fun forEntry[\s\S]*?else -> openDay\(entry\)/.exec(zaytKt)![0];
    const openDay = /private fun openDay[\s\S]*?\n    }\n/.exec(zaytKt)![0];
    const stateLabels = forEntry.split("\n").map((line) => line.split("->")[0]).join(" ");
    expect([[...stateLabels.matchAll(/"(\w+)"/g)].map((m) => m[1]), "begin", "open_day", "open_evening", "make_up", "earn_back_open"].flat().sort()).toEqual(
      [...WIDGET_STATES].sort(),
    );
    for (const level of WIDGET_LEVELS.filter((l) => l !== "none" && l !== "calm")) expect([level, openDay.includes(`"${level}" ->`)]).toEqual([level, true]);
    const openPoses = new Set<string>([
      ...WIDGET_POSE_SETS.calm,
      ...WIDGET_POSE_SETS.warm,
      ...WIDGET_POSE_SETS.eager,
      ...WIDGET_POSE_SETS.ready,
      ...WIDGET_POSE_SETS.welcome,
      "worried", "anxious", "panicked", "wistful", "startled", "flustered",
      "bashful", "balance", "hopeful", "curious", "sleepy",
    ]);
    for (const [, pose] of openDay.matchAll(/"(\w+)"(?= ->|,)/g)) {
      if (!(WIDGET_LEVELS as readonly string[]).includes(pose)) expect([pose, openPoses.has(pose)]).toEqual([pose, true]);
    }
    const layerOf = new Map([...zaytKt.matchAll(/^  ([A-Z_]+)\(R\.drawable\.\w+, R\.id\.(\w+)\)/gm)].map((m) => [m[1], m[2]]));
    const lastLayers = [.../"last" -> when \(pose\) \{[\s\S]*?\n        \}/.exec(openDay)![0].matchAll(/-> ([A-Z_]+)/g)].map((m) => m[1]);
    expect(lastLayers.sort()).toEqual(["BOUNCE_UP_STILL", "EAGER_STILL", "LEAN_IN_STILL", "READY", "READY_SET"]);
    for (const name of lastLayers) expect([name, new RegExp(`<ImageView android:id="@\\+id/${layerOf.get(name)!}"`).test(player)]).toEqual([name, true]);

    const retiredPoses = ["relieved", "lonely", "fretful", "nervous", "frantic", "impatient"];
    for (const [set, setPoses] of Object.entries(WIDGET_POSE_SETS)) {
      for (const pose of setPoses as readonly string[]) {
        expect([set, pose, (WIDGET_POSES as readonly string[]).includes(pose)]).toEqual([set, pose, true]);
        expect([set, pose, retiredPoses.includes(pose)]).toEqual([set, pose, false]);
      }
    }
    const retired = /(relieved|lonely|fretful|nervous|frantic|impatient|ember_red|ember_\w+_(dim|loop)|dawn_red|flame_motion)/;
    expect(["drawable", "drawable-nodpi", "layout"].flatMap((d) => fs.readdirSync(path.join(res, d))).filter((n) => retired.test(n))).toEqual([]);
    const sources = [
      ...["drawable", "layout"].flatMap((d) => fs.readdirSync(path.join(res, d)).map((n) => path.join(res, d, n))),
      ...fs.readdirSync(widgetDir).map((n) => path.join(widgetDir, n)),
    ];
    for (const file of sources) {
      const text = fs.readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect([path.basename(file), retired.exec(text)?.[0] ?? null]).toEqual([path.basename(file), null]);
    }

    const laterLayouts = new Set([...rendererKt.matchAll(/^\s+\w+\(R\.layout\.(hafiz_widget_\w+),[^\n]*laterView = true/gm)].map((m) => m[1]));
    expect([...laterLayouts].sort()).toEqual(["hafiz_widget_wide", "hafiz_widget_wide_roomy", "hafiz_widget_wide_tall"]);
    for (const l of laterLayouts) expect([l, readRes(`layout/${l}.xml`).includes('android:id="@+id/widget_later"')]).toEqual([l, true]);
    for (const l of ["hafiz_widget_tile", "hafiz_widget_short", "hafiz_widget_strip", "hafiz_widget_compact"]) {
      expect([l, readRes(`layout/${l}.xml`).includes("widget_later")]).toEqual([l, false]);
    }

    const bucketLine = (name: string) => new RegExp(`^\\s+${name}\\(R\\.layout[^\\n]*`, "m").exec(rendererKt)![0];
    expect(bucketLine("COMPACT")).toContain("lineWithCount = false");
    expect(bucketLine("TINY")).toContain("lineWithCount = false");
    expect(bucketLine("TILE_SMALL")).toContain("lineBesideZayt = false");
    expect(rendererKt).toContain("val lineTap = entry.lineTap?.takeIf { line != null }");
    expect(rendererKt).toContain(
      "views.setContentDescription(android.R.id.background, if (lineTap != null) entry.lineDescription else entry.contentDescription)",
    );
    expect(rendererKt).toContain("views.setOnClickPendingIntent(android.R.id.background, tapIntent(context, lineTap ?: entry.tap))");
    expect(rendererKt).not.toContain("tapIntent(context, entry.tap)");
  });

  it("verifies scheduler, Kotlin parser enum parity, month ring, manifest receivers, provider metadata, page widget layouts, and no autoSize", () => {
    const schedulerKt = readKt("WidgetScheduler.kt");
    expect(schedulerKt).toContain("AlarmManager.RTC,");
    expect(schedulerKt).not.toMatch(/setExact|RTC_WAKEUP|setAlarmClock/);

    const timelineKt = readKt("WidgetTimeline.kt");
    const ktSet = (name: string) =>
      [...new RegExp(`val ${name} = setOf\\(([^)]*)\\)`).exec(timelineKt)![1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(ktSet("STATES")).toEqual([...WIDGET_STATES].sort());
    expect(ktSet("SCENES")).toEqual([...WIDGET_SCENES].sort());
    expect(ktSet("POSES")).toEqual([...WIDGET_POSES].sort());
    expect(ktSet("FLAMES")).toEqual([...WIDGET_FLAMES].sort());
    expect(ktSet("LEVELS")).toEqual([...WIDGET_LEVELS].sort());
    expect(ktSet("TAPS")).toEqual([...WIDGET_TAPS].sort());
    expect(ktSet("LINE_TAPS")).toEqual([...WIDGET_LINE_TAPS].sort());
    expect(timelineKt).toContain(`const val MAX_TIER = ${WIDGET_MAX_TIER}`);
    expect(timelineKt).toContain("const val VERSION = 6");
    expect(timelineKt).toContain('private val MONTH_KEYS = setOf("label", "short", "percent")');
    expect(timelineKt).toMatch(/"week",\s+"month", "contentDescription"/);

    const rendererKt = readKt("WidgetRenderer.kt");
    for (const b of ["TALL_ROOMY", "TALL"]) expect(new RegExp(`${b}\\(R\\.layout[^\\n]*monthView = true, monthWithWeek = true`).test(rendererKt)).toBe(true);
    for (const b of ["WIDE_ROOMY", "WIDE", "WIDE_LOW"]) {
      const line = new RegExp(`\\n    ${b}\\(R\\.layout[^\\n]*`).exec(rendererKt)![0];
      expect(line).toContain("monthView = true");
      expect(line).not.toContain("monthWithWeek = true");
    }
    expect(rendererKt).toContain("R.drawable.hafiz_widget_month_ring_dark else R.drawable.hafiz_widget_month_ring");
    for (const n of ["hafiz_widget_wide_tall", "hafiz_widget_wide", "hafiz_widget_wide_roomy", "hafiz_widget_wide_low"]) {
      expect(readRes(`layout/${n}.xml`)).toContain('layout="@layout/hafiz_widget_month"');
    }
    const monthXml = readRes("layout/hafiz_widget_month.xml");
    expect(monthXml).toContain('android:id="@+id/widget_month_label"');
    expect(monthXml).toContain('android:maxLines="1"');
    expect(monthXml).toContain('android:visibility="gone"');

    const manifest = fs.readFileSync(path.join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
    for (const receiver of [
      ".widget.HafizWidgetSmallProvider",
      ".widget.HafizWidgetMediumProvider",
      ".widget.HafizPageWidgetProvider",
      ".widget.HafizWidgetSystemReceiver",
    ]) {
      const el = new RegExp(`<receiver android:name="${receiver.replace(/\./g, "\\.")}"([^>]*)>`).exec(manifest);
      expect([receiver, el?.[1].includes('android:exported="false"')]).toEqual([receiver, true]);
    }
    expect(manifest).toContain('<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED"/>');
    expect(manifest).toContain('<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM"/>');
    expect(manifest).not.toMatch(/android:name="android.permission.USE_EXACT_ALARM"/);
    for (const action of ["BOOT_COMPLETED", "MY_PACKAGE_REPLACED", "TIMEZONE_CHANGED", "TIME_SET", "LOCALE_CHANGED"]) {
      expect(manifest).toContain(`<action android:name="android.intent.action.${action}"/>`);
    }

    const providers = {
      small: { "android:minWidth": "110dp", "android:minHeight": "110dp", "android:targetCellWidth": "2", "android:targetCellHeight": "2", "android:minResizeWidth": "100dp", "android:minResizeHeight": "40dp", "android:maxResizeWidth": "400dp", "android:maxResizeHeight": "300dp" },
      medium: { "android:minWidth": "250dp", "android:minHeight": "130dp", "android:targetCellWidth": "4", "android:targetCellHeight": "2", "android:minResizeWidth": "250dp", "android:minResizeHeight": "130dp", "android:maxResizeWidth": "560dp", "android:maxResizeHeight": "300dp" },
      page: { "android:minWidth": "110dp", "android:minHeight": "110dp", "android:targetCellWidth": "2", "android:targetCellHeight": "2", "android:minResizeWidth": "110dp", "android:minResizeHeight": "110dp", "android:maxResizeWidth": "560dp", "android:maxResizeHeight": "300dp" },
    };
    for (const kind of ["small", "medium", "page"] as const) {
      expect(Object.fromEntries(attributes(readRes(`xml/hafiz_widget_${kind}_info.xml`), "appwidget-provider"))).toEqual({
        "xmlns:android": "http://schemas.android.com/apk/res/android",
        ...providers[kind],
        "android:resizeMode": "horizontal|vertical",
        "android:updatePeriodMillis": "3600000",
        "android:initialLayout": "@layout/hafiz_widget_message",
        "android:previewLayout": `@layout/hafiz_widget_preview_${kind}`,
        "android:previewImage": `@drawable/hafiz_widget_preview_${kind}`,
        "android:description": `@string/hafiz_widget_${kind}_description`,
        "android:widgetCategory": "home_screen",
      });
    }

    const english = resources("values/strings.xml", "string");
    const arabic = resources("values-ar/strings.xml", "string");
    expect(english.get("hafiz_widget_page_label")).toBe("Today\\'s page");
    expect(arabic.get("hafiz_widget_page_label")).toBe("صفحة اليوم");
    expect(english.get("hafiz_widget_page_description")).toBe("Today\\'s first page in your review.");
    expect(arabic.get("hafiz_widget_page_description")).toBe("أول صفحة في مراجعة اليوم.");
    expect(manifest).toMatch(
      /<receiver android:name="\.widget\.HafizPageWidgetProvider" android:exported="false" android:label="@string\/hafiz_widget_page_label">[\s\S]*?android:resource="@xml\/hafiz_widget_page_info"\/>/,
    );
    for (const layout of ["hafiz_widget_page", "hafiz_widget_page_wide", "hafiz_widget_preview_page"]) {
      const xml = readRes(`layout/${layout}.xml`);
      for (const id of ["widget_zayt", "widget_count", "widget_flame", "widget_art", "widget_scene"]) {
        expect([layout, id, xml.includes(id)]).toEqual([layout, id, false]);
      }
    }
    for (const layout of ["hafiz_widget_page", "hafiz_widget_page_wide"]) {
      const xml = readRes(`layout/${layout}.xml`);
      for (const id of ["widget_bg", "widget_page_label", "widget_page_title", "widget_page_detail"]) {
        expect([layout, id, xml.includes(`android:id="@+id/${id}"`)]).toEqual([layout, id, true]);
      }
    }
    const aliases = readRes("values/hafiz_widget_layouts.xml");
    expect(aliases).toContain('<item type="layout" name="hafiz_widget_page_system">@layout/hafiz_widget_page</item>');
    expect(aliases).toContain('<item type="layout" name="hafiz_widget_page_wide_system">@layout/hafiz_widget_page_wide</item>');
    const pageRenderer = readKt("PageWidgetRenderer.kt");
    expect(pageRenderer).toContain("SQUARE(R.layout.hafiz_widget_page, R.layout.hafiz_widget_page_system, 110f, 110f, detail = false)");
    expect(pageRenderer).toContain("WIDE(R.layout.hafiz_widget_page_wide, R.layout.hafiz_widget_page_wide_system, 250f, 110f, detail = true)");
    expect(pageRenderer).toContain("WidgetRenderer.tapIntent(context, entry.tap)");
    const work = readKt("WidgetWork.kt");
    expect(work).toContain("PageWidgetRenderer.renderAll(context, manager, pageIds, page, pageSelection, appearance)");
    expect(work).toContain("pageSelection?.nextBoundary");

    for (const file of fs.readdirSync(path.join(res, "layout")).filter((n) => n.startsWith("hafiz_widget_"))) {
      expect([file, /autoSize/.test(readRes(`layout/${file}`))]).toEqual([file, false]);
    }
  });
});
