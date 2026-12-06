import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitDay } from "@/lib/habit/types";
import { PAGE_UNITS } from "@/lib/habit/minimum";
import { strings } from "@/lib/i18n/strings";
import type { RealDeadline } from "@/lib/engagement/deadline";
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
import { buildWidgetTimeline } from "@/lib/widget/timeline";
import type { MonthGoal } from "@/lib/engagement/month";
import { WIDGET_STATES, type WidgetEntry, type WidgetState } from "@/lib/widget/types";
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

/** A history and instant that lead to each state on Monday D, with a page plan where it matters. */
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
  const timeline = buildWidgetTimeline(widgetInput(scenario));
  return entryAt(timeline, scenario.now ?? at(D, 9));
}

/** Every state, both languages, Show numbers and Show streak on and off. */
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

describe("engagement 4.2 states", () => {
  it("reaches every state from its scenario", () => {
    for (const state of WIDGET_STATES) expect([state, entryFor(state).state]).toEqual([state, state]);
  });

  it("chooses the sky, Zayt's set, the lamp and the tap of each state (4.2 to 4.4)", () => {
    const expected: Record<WidgetState, [string, string, string, string]> = {
      begin: ["morning", "calm", "unlit", "wird"],
      // A fresh start after 7 or more days away opens Home, whose welcome back opens the step (7.4).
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
      const poses: readonly string[] = WIDGET_POSE_SETS[set as keyof typeof WIDGET_POSE_SETS];
      expect([state, entry.scene, poses.includes(entry.pose!), entry.flame, entry.tap]).toEqual([
        state,
        scene,
        true,
        flame,
        tap,
      ]);
    }
  });

  it("opens Home from a fresh start only after 7 or more days away, and the step after a shorter gap (7.4)", () => {
    const away = entryFor("fresh_start");
    expect(away).toMatchObject({ state: "fresh_start", tap: "home" });
    expect(away.contentDescription.endsWith(`${strings.en["w.a11y.home"]}.`)).toBe(true);
    const short = entryFor("fresh_start", { days: done(addDays(D, -6), addDays(D, -5)), now: at(D, 14) });
    expect(short).toMatchObject({ state: "fresh_start", tap: "wird" });
    // LS-E (2.6): Home shows no welcome back while the wird is kept elsewhere, so the tap opens the step.
    expect(entryFor("fresh_start", { elsewhere: true })).toMatchObject({ state: "fresh_start", tap: "wird" });
  });

  it("gives begin and fresh starts no count, never 0, and earn-back the streak Home shows (P-05)", () => {
    expect(entryFor("begin").count).toBeNull();
    expect(entryFor("fresh_start").count).toBeNull();
    // The broken run is not the streak: a window with nothing recited yet shows no count.
    expect(entryFor("earn_back_open").count).toBeNull();
    expect(entryFor("earn_back_done").count).toBe("1");
    expect(entryFor("earn_back_done", { language: "ar" }).count).toBe("١");
  });

  it("gives day_off one line for excused days, rest days, pauses and kept_today, never naming a reason", () => {
    const excused = entryFor("day_off");
    const paused = entryFor("day_off", {
      days: [...done("2026-11-11", "2026-11-22"), day(D, "paused")],
      pause: { start: D, end: addDays(D, 2) },
    });
    for (const entry of [excused, paused]) {
      expect(entry).toMatchObject({ state: "day_off", line: strings.en["w.dayoff"], scene: "calm", flame: "outline" });
    }
  });

  it("lights the lamp and today's mark when today was recited while yesterday awaits a make-up", () => {
    const entry = entryFor("make_up", { days: [...done("2026-11-11", "2026-11-21"), day(D, "done")] });
    expect([entry.state, entry.flame, entry.week[6].mark]).toEqual(["make_up", "lit", "lit"]);
  });
});

describe("engagement 8.7 lines", () => {
  it("keeps lines to 30 and notes to 40 at the worst-case values, in every state and language", () => {
    const extreme: WidgetOptions = {
      prayers: (date) => {
        // Dhuhr at 12:59 makes the longest cutoff, "12:59 PM" / "١٢:٥٩ م".
        const times = prayerTimes(date);
        return { ...times, dhuhr: CLOCK.at(date, 12 * 60 + 59) };
      },
      minimum: { pages: 0.25, minutes: 5 },
    };
    // A 9,999-day history for the states that print the count; the rest at their own history.
    const counted: ReadonlySet<WidgetState> = new Set<WidgetState>([
      "open_evening",
      "make_up",
      "done",
      "earn_back_open",
    ]);
    for (const state of WIDGET_STATES) {
      const scenario = SCENARIOS[state];
      const first = scenario.days?.[0]?.localDate;
      const long =
        first && counted.has(state)
          ? [...done(addDays(first, -9_999), addDays(first, -1)), ...scenario.days!]
          : scenario.days;
      for (const language of ["en", "ar"] as const) {
        const timeline = buildWidgetTimeline(widgetInput({ ...scenario, ...extreme, days: long, language }));
        for (const entry of timeline.entries) {
          const where = `${language} ${entry.state} ${entry.line}`;
          expect([where, (entry.line ?? "").length <= WIDGET_LINE_MAX]).toEqual([where, true]);
          expect([where, (entry.note ?? "").length <= WIDGET_NOTE_MAX]).toEqual([where, true]);
          expect([where, entry.contentDescription.length <= 400, (entry.count ?? "").length <= 12]).toEqual([
            where,
            true,
            true,
          ]);
        }
      }
    }
  });

  it("never names an excuse, leaves no placeholder and uses each language's digits", () => {
    for (const { language, state, entry } of everyEntry()) {
      for (const text of entryTexts(entry)) {
        const where = `${language} ${state}: ${text}`;
        expect([where, /excus|عذر|معذور|illness|travel|menstruation|مرض|سفر|حيض/i.test(text)]).toEqual([where, false]);
        expect([where, text.includes("{{")]).toEqual([where, false]);
        expect([where, (language === "ar" ? /[0-9]/ : /[٠-٩]/).test(text)]).toEqual([where, false]);
      }
    }
  });

  it("keeps every figure of the user's out of the text and label when Show numbers is off", () => {
    for (const { language, showNumbers, state, entry } of everyEntry({ plan: pagePlan(D, 37) })) {
      if (showNumbers) continue;
      const where = `${language} ${state}: ${entryTexts(entry).join(" | ")}`;
      expect([where, entry.count]).toEqual([where, null]);
      // The earn-back path names the way back (8.2.9), a rule's figure, not the user's.
      if (entry.state.startsWith("earn_back")) continue;
      for (const text of entryTexts(entry)) expect([where, /[0-9٠-٩]/.test(text)]).toEqual([where, false]);
    }
  });

  it("speaks the line the screen shows, once, in every state and language", () => {
    for (const { language, state, entry } of everyEntry()) {
      if (entry.line === null) continue;
      const where = `${language} ${state}`;
      expect([where, entry.contentDescription.split(entry.line).length - 1]).toEqual([where, 1]);
    }
  });

  it("with Show streak off counts wird days, says so aloud and shows no stake line (6.10, D-17)", () => {
    const entry = entryFor("open_evening", { showStreak: false });
    // 83 wird days from September 1 to November 22.
    expect(entry.count).toBe("83");
    expect(entry.contentDescription).toContain("83 wird days so far");
    expect(entry.contentDescription).not.toMatch(/Streak/);
    expect(["calm", "steady"]).toContain(entry.level);
    const graceOrEager = Object.keys(strings.en).filter((key) => /^w\.(graceStake|eager|antsy)/.test(key));
    for (const key of graceOrEager) expect(entry.line).not.toBe(strings.en[key as keyof typeof strings.en]);
  });

  it("names how near a milestone is on a milestone evening from V, and the step before it", () => {
    // 12 days: two to the 14-day milestone.
    const options: WidgetOptions = { days: done("2026-11-11", "2026-11-22"), now: at(D, 15) };
    const timeline = buildWidgetTimeline(widgetInput(options));
    expect(entryAt(timeline, at(D, 21)).line).toBe("2 days to 14 days");
    expect(entryAt(timeline, at(D, 21)).lineKey).toBe(true);
    expect(entryAt(timeline, at(D, 19)).line).not.toMatch(/to 14/);
  });

  it("names the wird days the month ring needs on a month evening from V, and the day it fills (WP-19)", () => {
    // 20 days: no streak or lifetime milestone within 3 days, grace held, so the month kind leads.
    const close = { stillPossible: true, met: false, need: 3, count: 21, target: 24 } as unknown as MonthGoal;
    const options: WidgetOptions = { days: done("2026-11-03", "2026-11-22"), now: at(D, 15), monthGoal: () => close };
    const timeline = buildWidgetTimeline(widgetInput(options));
    // A number keeps its noun on the same line (a no-break space after it).
    expect(entryAt(timeline, at(D, 21)).line).toBe("3\u00a0wird days to fill the ring");
    expect(entryAt(timeline, at(D, 21)).lineKey).toBe(true);
    expect(entryAt(timeline, at(D, 19)).line).not.toMatch(/ring/);
    const ar = buildWidgetTimeline(widgetInput({ ...options, language: "ar" }));
    expect(entryAt(ar, at(D, 21)).line).toBe("يبقى ٣\u00a0أيام للدائرة");
    // Show numbers off hides the count, so the line falls back to the step.
    expect(entryAt(buildWidgetTimeline(widgetInput({ ...options, showNumbers: false })), at(D, 21)).line).not.toMatch(/ring/);

    const filled = { stillPossible: true, met: true, need: 0, count: 24, target: 24 } as unknown as MonthGoal;
    // 21 days, not the eve of a milestone, which would come first.
    const doneDays = done("2026-11-03", D);
    expect(entryFor("done", { days: doneDays, monthGoal: () => filled }).line).toBe("Month goal met!");
    expect(entryFor("done", { days: doneDays, monthGoal: () => filled, language: "ar" }).line).toBe("تحقّق هدف الشهر!");
    // A later wird day in a month already met says the usual done line.
    expect(entryFor("done", { days: doneDays, monthGoal: () => ({ ...filled, count: 25 }) as MonthGoal }).line).not.toBe(
      "Month goal met!",
    );
  });

  it("carries the 4 by 2 month ring with w.note.month while the goal can fill or has filled (GR1-06, 4.5)", () => {
    const goal = (extra: Partial<MonthGoal>) =>
      ({ planned: 30, stillPossible: true, met: false, need: 6, count: 18, target: 24, ...extra }) as unknown as MonthGoal;
    const open = entryFor("open_day", { monthGoal: () => goal({}) });
    expect(open.month).toEqual({ label: "This month: 18 of 24", short: "18 of 24", percent: 75 });
    // The spoken label names the month too, since the ring's label may not fit (4.5).
    expect(open.contentDescription).toContain("This month: 18 of 24.");
    const ar = entryFor("open_day", { monthGoal: () => goal({}), language: "ar" });
    expect(ar.month).toEqual({ label: "هذا الشهر: ١٨ من ٢٤", short: "١٨ من ٢٤", percent: 75 });
    // Met shows a full ring; out of reach, Show numbers off or the goal off show none.
    const doneDays = done("2026-11-03", D);
    expect(entryFor("done", { days: doneDays, monthGoal: () => goal({ met: true, need: 0, count: 24 }) }).month?.percent).toBe(100);
    expect(entryFor("open_day", { monthGoal: () => goal({ stillPossible: false }) }).month).toBeNull();
    expect(entryFor("open_day", { monthGoal: () => goal({}), showNumbers: false }).month).toBeNull();
    expect(entryFor("open_day").month).toBeNull();
    // A share just under the target never rounds up to the full ring.
    expect(entryFor("open_day", { monthGoal: () => goal({ count: 239, target: 240 }) }).month?.percent).toBe(99);
  });

  it("holds the milestone still on the done widget the day the month ring fills, as Home does (GR1-06, 5.3)", () => {
    const filled = { planned: 30, stillPossible: true, met: true, need: 0, count: 24, target: 24 } as unknown as MonthGoal;
    const doneDays = done("2026-11-03", D);
    expect(entryFor("done", { days: doneDays, monthGoal: () => filled }).pose).toBe("milestone");
    expect(entryFor("done", { days: doneDays, monthGoal: () => ({ ...filled, count: 25 }) as MonthGoal }).pose).not.toBe("milestone");
  });

  it("answers when the next sitting is aloud on a done day with a prayer anchor, and names no clock time", () => {
    const options: WidgetOptions = {
      ...SCENARIOS.done,
      prayers: prayerTimes,
      anchor: { kind: "prayer", prayer: "fajr", offsetMinutes: 20 },
    };
    expect(entryFor("done", options).note).toBe("Next: tomorrow after Fajr");
    expect(entryFor("done", { ...options, language: "ar" }).note).toBe("التالي: غدًا بعد الفجر");
    expect(entryFor("done").note).not.toMatch(/Next/);
  });

  it("puts the step, what is left of it or the honest deadline on every open state's line, Zayt on or off", () => {
    const informative = /[0-9٠-٩]|page|minute|midnight|صفح|دقي|منتصف/;
    const open: ReadonlySet<WidgetState> = new Set<WidgetState>([
      "begin",
      "fresh_start",
      "open_day",
      "open_evening",
      "rest",
      "make_up",
    ]);
    for (const showZayt of [true, false]) {
      for (const { language, showNumbers, state, entry } of everyEntry({ showZayt })) {
        if (!showNumbers || !open.has(entry.state) || entry.line === null) continue;
        const where = `${language} ${state} ${entry.level} zayt=${showZayt}: ${entry.line}`;
        expect([where, informative.test(entry.line)]).toEqual([where, true]);
      }
    }
    // A stake evening names the step with Zayt on, where it used to be a joke.
    const stake = entryFor("open_evening");
    expect(stake.level).toBe("eager");
    expect(["Keep grace: 1\u00a0page", "Tonight or 2\u00a0pages tomorrow"]).toContain(stake.line);
  });

  it("says what is left of the minimum after partial progress, so it never looks like a fresh day", () => {
    const options: WidgetOptions = { ...SCENARIOS.open_day, minimum: { pages: 2, minutes: 10 } };
    const fresh = entryFor("open_day", { ...options, plan: { ...pagePlan(D, 5), tally: null } });
    const partial = entryFor("open_day", {
      ...options,
      plan: { ...pagePlan(D, 5), tally: { pageUnits: PAGE_UNITS, countedMs: 0, memorizeStep: false } },
    });
    // Numbers keep their unit on the same line with a no-break space.
    expect(fresh.line).toMatch(/2\u00a0pages/);
    expect(partial.line).toBe("Left today: 1\u00a0page");
    expect(partial.lineKey).toBe(true);
    expect(partial.contentDescription).toContain("Left today: 1\u00a0page");
    const arabic = entryFor("open_day", {
      ...options,
      language: "ar",
      showZayt: false,
      plan: { ...pagePlan(D, 5), tally: { pageUnits: PAGE_UNITS, countedMs: 0, memorizeStep: false } },
    });
    expect(arabic.line).toBe("بقي اليوم: صفحة واحدة");
    // Progress read on another date does not carry over: that date needs the whole minimum.
    const stale = entryFor("open_day", {
      ...options,
      plan: { ...pagePlan(addDays(D, -1), 5), tally: { pageUnits: PAGE_UNITS, countedMs: 0, memorizeStep: false } },
    });
    expect(stale.line).toMatch(/2\u00a0pages/);
  });

  it("names Home's step on a memorize day, today and on later study days, instead of the minimum (GR3)", () => {
    // A new user: nothing memorized, today's step is 7 new lines, the plan memorizes every weekday.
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
    for (const language of ["en", "ar"] as const) {
      const options: WidgetOptions = { days: [], plan: pagePlan(D, 0), showZayt: false, language, stepSource };
      const timeline = buildWidgetTimeline(widgetInput(options));
      const today = entryAt(timeline, at(D, 9));
      expect(today.line).toMatch(language === "en" ? /7\u00a0new lines/ : /٧\u00a0أسطر جديدة/);
      expect(today.line).not.toMatch(/page|صفح/);
      // Partial review on a memorize day keeps the step Home names, as Home's card does.
      const partial = entryAt(
        buildWidgetTimeline(
          widgetInput({ ...options, plan: { ...pagePlan(D, 0), tally: { pageUnits: PAGE_UNITS / 2, countedMs: 0, memorizeStep: false } } }),
        ),
        at(D, 9),
      );
      expect(partial.line).toMatch(language === "en" ? /7\u00a0new lines/ : /٧\u00a0أسطر جديدة/);
      const tomorrow = timeline.entries.find((entry) => entry.startsAt >= at(addDays(D, 1), 9).getTime());
      expect(tomorrow?.line ?? "").not.toMatch(/page|صفح/);
    }
    // Without a step source (a failed read) the widget names the minimum, as before.
    const fallback = entryFor("begin", { showZayt: false });
    expect(fallback.line).toMatch(/1 page/);
  });

  it("shows the full-day line on a full day and the eve line before a milestone", () => {
    expect(
      entryFor("done", { days: [...done("2026-11-12", "2026-11-22"), { localDate: D, status: "done", fullMet: true }] })
        .line,
    ).toBe("Full wird done!");
    expect(entryFor("done", { days: done("2026-11-18", D) }).line).toBe("Tomorrow could be 7 days");
  });
});

describe("engagement 4.3 levels and 4.4 poses", () => {
  const deadline = (overrides: Partial<RealDeadline>): RealDeadline =>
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

  it("maps the deadline's phase and escalation to levels, and caps them at steady", () => {
    expect(widgetLevel("open_day", deadline({ phase: "morning" }), false)).toBe("calm");
    expect(widgetLevel("open_day", deadline({ phase: "evening" }), false)).toBe("steady");
    expect(widgetLevel("open_day", deadline({ phase: "eager", escalation: "eager" }), false)).toBe("eager");
    expect(widgetLevel("open_day", deadline({ phase: "last", escalation: "eager" }), false)).toBe("last");
    expect(widgetLevel("open_day", deadline({ phase: "last", escalation: "ready" }), false)).toBe("last");
    expect(widgetLevel("open_day", deadline({ phase: "last", escalation: "ready" }), true)).toBe("steady");
    expect(widgetLevel("open_day", deadline({ phase: "rest", escalation: "steady" }), false)).toBe("rest");
    expect(widgetLevel("make_up", deadline({ phase: "makeupEager", escalation: "eager" }), false)).toBe("eager");
    expect(widgetLevel("make_up", deadline({ phase: "makeupEager", escalation: "eager" }), true)).toBe("calm");
    expect(widgetLevel("done", deadline({}), false)).toBe("none");
  });

  it("never repeats the pose the set before showed that day, and lights night skies with halos", () => {
    for (let offset = 0; offset < 60; offset += 1) {
      const date = addDays(D, offset);
      expect(widgetPose("warm", date, "day")).not.toBe(widgetPose("calm", date, "morning"));
      expect(widgetPose("done", date, "radiant_night")).toBe("shimmer_halo");
      expect(["warm_halo", "open_halo", "glow_halo"]).toContain(widgetPose("warm", date, "night"));
    }
  });

  it("picks the same variant for a date and key every time, and spreads variants over days", () => {
    expect(widgetVariant(D, "calm", 2)).toBe(widgetVariant(D, "calm", 2));
    expect(new Set(Array.from({ length: 14 }, (_, index) => widgetVariant(addDays(D, index), "calm", 2)))).toEqual(
      new Set([0, 1]),
    );
  });
});

describe("the 4 by 2 widget's week row (spec 4.7)", () => {
  it("marks recited days lit, grace, excuses and pauses kept, and nothing as an empty ring", () => {
    const week = widgetWeek(
      [
        day("2026-11-17", "done"),
        day("2026-11-18", "grace"),
        day("2026-11-20", "made_up"),
        day("2026-11-21", "excused"),
      ],
      D,
      false,
      "en",
    );
    expect(week.map((entry) => entry.mark)).toEqual(["lit", "kept", "empty", "lit", "kept", "empty", "open"]);
    expect(week.map((entry) => entry.label).join("")).toBe("TWTFSSM");
  });

  it("shows a day restored by earn-back as kept, lights today once it counts, and writes Arabic letters", () => {
    expect(widgetWeek([day("2026-11-21", "earned_back")], D, false, "en")[4].mark).toBe("kept");
    expect(widgetWeek([], D, true, "en")[6].mark).toBe("lit");
    expect(widgetWeek([day(D, "excused")], D, true, "en")[6].mark).toBe("kept");
    expect(
      widgetWeek([], D, false, "ar")
        .map((entry) => entry.label)
        .join(""),
    ).toBe("ثرخجسحن");
  });
});

describe("widget copy helpers", () => {
  it("formats a date in the interface language, on the stored local date", () => {
    expect(formatWidgetDate("2026-11-25", "en")).toBe("Nov 25");
    expect(formatWidgetDate("2026-11-25", "ar")).toMatch(/^٢٥ /);
  });

  it("joins sentences with one period each", () => {
    expect(joinSentences(["Hafiz", " Streak: 12 days ", "Done.", null, "", "Note"])).toBe(
      "Hafiz. Streak: 12 days. Done. Note.",
    );
    expect(joinSentences(["Wird time?", "Last hour!", "وقت الوِرد؟"])).toBe("Wird time? Last hour! وقت الوِرد؟");
    expect(joinSentences(["Ready, set...", "Note."])).toBe("Ready, set... Note.");
  });
});
